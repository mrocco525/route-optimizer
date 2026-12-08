import { describe, expect, it } from "vitest";
import { haversine_meters } from "../src/branch_selection";
import { GEOAPIFY_MATRIX_BILLING, GOOGLE_MATRIX_BILLING, pair_key } from "../src/matrix_plan";
import type { MapProvider, ProviderMatrixRequest, ProviderUsage } from "../src/providers/types";
import { create_memory_branch_cache, type BranchCache } from "../src/branch_cache";
import { plan_route, shown_times, stop_times } from "../src/route_planner";
import type { RouteTimer, TimingPoint } from "../src/route_timing";
import type { StopCategory } from "../src/stop_categories";
import type { LatLng, LegCost, Place } from "../src/types";

const PLACES: Record<string, Place> = {
  start: { id: "p_start", name: "2060 Crown Plaza Drive", address: "2060 Crown Plaza Drive, Columbus, OH 43235", location: { lat: 40.095, lng: -83.061 }, business_status: null },
  end: { id: "p_end", name: "Thims Court", address: "Thims Court, Hilliard, OH 43026", location: { lat: 40.033, lng: -83.159 }, business_status: null },
};

const BRANCHES: Record<string, Place[]> = {
  Target: [
    { id: "p_t1", name: "Target", address: "3600 Park Mill Run Dr, Hilliard, OH", location: { lat: 40.029, lng: -83.135 }, business_status: null },
    { id: "p_t2", name: "Target", address: "3955 Sawmill Rd, Columbus, OH", location: { lat: 40.071, lng: -83.092 }, business_status: null },
    { id: "p_t3", name: "Target", address: "Far away", location: { lat: 40.4, lng: -82.7 }, business_status: null },
  ],
  "Whole Foods": [
    { id: "p_w1", name: "Whole Foods Market", address: "3670 W Dublin Granville Rd, Columbus, OH", location: { lat: 40.099, lng: -83.065 }, business_status: null },
  ],
};

/** A fake provider: drive cost is straight-line distance, so the plan is predictable. */
function fake_provider(
  kind: "google" | "geoapify",
): MapProvider & { requests: ProviderMatrixRequest[]; geocoded: string[]; searched: string[] } {
  const requests: ProviderMatrixRequest[] = [];
  const geocoded: string[] = [];
  const searched: string[] = [];
  return {
    provider_name: kind,
    attribution: [{ label: kind, url: null }],
    matrix_billing: kind === "google" ? GOOGLE_MATRIX_BILLING : GEOAPIFY_MATRIX_BILLING,
    has_google_place_ids: kind === "google",
    can_cache_branches: kind !== "google",
    requests,
    geocoded,
    searched,
    async geocode(text: string, _bias: LatLng | null) {
      geocoded.push(text);
      return text.startsWith("2060") ? PLACES.start : PLACES.end;
    },
    async find_branches(query: string) {
      searched.push(query);
      return { places: BRANCHES[query] ?? [], path: "category" as const };
    },
    async find_category(category: StopCategory) {
      searched.push(`category:${category.id}`);
      return { places: BRANCHES[`category:${category.id}`] ?? [], path: "category" as const };
    },
    async route_matrix(batch: ProviderMatrixRequest[]) {
      requests.push(...batch);
      const legs = new Map<string, LegCost | null>();
      for (const request of batch) {
        for (const origin of request.origins) {
          for (const destination of request.destinations) {
            const from = origin.location ?? PLACES.start.location!;
            const to = destination.location ?? PLACES.end.location!;
            const meters = haversine_meters(from, to);
            legs.set(pair_key(origin.id, destination.id), { seconds: meters / 20, meters });
          }
        }
      }
      return legs;
    },
    usage(): ProviderUsage {
      return { geocode_requests: 0, place_search_requests: 0, matrix_requests: 0, matrix_elements: 0, credits: null };
    },
  };
}

const OPTIONS = { time_factor: 1.35 };

const REQUEST = {
  start: { kind: "text" as const, text: "2060 Crown Plaza Dr, Columbus, OH 43235" },
  end: { kind: "text" as const, text: "Thims Ct, Hilliard, OH" },
  stops: ["Target", "Whole Foods"],
  keep_order: false,
};

describe("plan_route", () => {
  it("asks only for the needed pairs (16 for 2 stops with 2 + 1 branches) and builds links without place IDs for Geoapify", async () => {
    const provider = fake_provider("geoapify");
    const { route, stats } = await plan_route(provider, REQUEST, OPTIONS);
    const elements = provider.requests.reduce((sum, r) => sum + r.origins.length * r.destinations.length, 0);
    // start -> 3 branches, 2 Target branches -> Whole Foods + end, Whole Foods -> 2 Targets + end.
    expect(elements).toBe(3 + 2 * 2 + 3);
    expect(stats.matrix_requests).toBe(provider.requests.length);
    expect(route.provider).toBe("geoapify");
    expect(route.attribution).toEqual([{ label: "geoapify", url: null }]);
    expect(route.stops_in_order.every((stop) => stop.place_id === null)).toBe(true);
    expect(route.maps_url).not.toContain("place_id");
    expect(route.apple_maps_url).toContain("https://maps.apple.com/directions?");
    expect(route.end_place_id).toBe("p_end");
    for (const request of provider.requests) {
      for (const point of [...request.origins, ...request.destinations]) {
        expect(point.google_place_id).toBeNull();
        expect(point.location).not.toBeNull();
      }
    }
  });

  it("finds a saved Geoapify home again by its label", async () => {
    const provider = fake_provider("geoapify");
    const { route } = await plan_route(
      provider,
      { ...REQUEST, end: { kind: "place_id", place_id: "p_end", label: "Thims Ct, Hilliard, OH" } },
      OPTIONS,
    );
    expect(provider.geocoded).toContain("Thims Ct, Hilliard, OH");
    expect(route.end_label).toBe("Thims Ct, Hilliard, OH");
  });

  it("keeps Google place IDs in links and matrix points, and does not look up a saved Google home", async () => {
    const provider = fake_provider("google");
    const { route } = await plan_route(provider, { ...REQUEST, end: { kind: "place_id", place_id: "home_pid", label: "Home" } }, OPTIONS);
    expect(provider.geocoded).toEqual(["2060 Crown Plaza Dr, Columbus, OH 43235"]);
    expect(route.maps_url).toContain("destination_place_id=home_pid");
    expect(route.maps_url).toContain("waypoint_place_ids=");
    expect(route.stops_in_order.every((stop) => stop.place_id !== null)).toBe(true);
    const end_points = provider.requests.flatMap((r) => r.destinations).filter((point) => point.id === "end");
    expect(end_points[0]).toEqual({ id: "end", location: null, google_place_id: "home_pid" });
  });

  it("uses 12 pairs for 3 stops with keep_order", async () => {
    const provider = fake_provider("geoapify");
    BRANCHES.Kroger = [BRANCHES.Target[0], BRANCHES.Target[1]].map((place, index) => ({ ...place, id: `p_k${index}`, name: "Kroger" }));
    BRANCHES["Whole Foods"] = [...BRANCHES["Whole Foods"], { ...BRANCHES["Whole Foods"][0], id: "p_w2", location: { lat: 40.06, lng: -83.1 } }];
    await plan_route(provider, { ...REQUEST, stops: ["Target", "Whole Foods", "Kroger"], keep_order: true }, OPTIONS);
    const elements = provider.requests.reduce((sum, r) => sum + r.origins.length * r.destinations.length, 0);
    expect(elements).toBe(12);
  });
});

// ---- Drive times: Google timing, padded fallback ----

describe("plan_route timing", () => {
  const google_timing = {
    total_seconds: 1620,
    total_meters: 15450,
    legs: [
      { seconds: 600, meters: 5000 },
      { seconds: 420, meters: 3450 },
      { seconds: 600, meters: 7000 },
    ],
  };

  it("shows Google's total and per-leg times for the route Geoapify picked", async () => {
    const provider = fake_provider("geoapify");
    const timed_points: TimingPoint[][] = [];
    const route_timer: RouteTimer = async (points) => {
      timed_points.push(points);
      return { source: "google", timing: google_timing };
    };
    const { route, stats } = await plan_route(provider, REQUEST, { ...OPTIONS, route_timer });
    expect(route.timing_source).toBe("google");
    expect(route.total_minutes).toBe(27);
    expect(route.total_miles).toBe(9.6);
    expect(route.legs.map((leg) => leg.minutes)).toEqual([10, 7, 10]);
    expect(stats.timing_source).toBe("google");
    expect(stats.google_timing_ms).not.toBeNull();
    // Start, the chosen stops in visiting order, then end, all with coordinates.
    expect(timed_points).toHaveLength(1);
    expect(timed_points[0]).toHaveLength(4);
    expect(timed_points[0][0].location).toEqual(PLACES.start.location);
    expect(timed_points[0][3].location).toEqual(PLACES.end.location);
    // Branch choice and order still come from the matrix: the same as without timing.
    const { route: padded } = await plan_route(fake_provider("geoapify"), REQUEST, OPTIONS);
    expect(route.stops_in_order).toEqual(padded.stops_in_order);
  });

  it("pads Geoapify's times by the factor when Google timing falls back", async () => {
    const provider = fake_provider("geoapify");
    const route_timer: RouteTimer = async () => ({ source: "padded", reason: "daily_cap" });
    const { route, stats } = await plan_route(provider, REQUEST, { ...OPTIONS, route_timer });
    expect(route.timing_source).toBe("padded");
    expect(stats.timing_fallback_reason).toBe("daily_cap");
    expect(route.total_minutes).toBe(Math.round((stats.raw_total_seconds! * 1.35) / 60));
    expect(stats.shown_total_seconds).toBeCloseTo(stats.raw_total_seconds! * 1.35, 6);
    // Distances are not padded.
    expect(stats.shown_total_meters).toBe(stats.raw_total_meters);
  });

  it("never fails the search when the timer throws", async () => {
    const route_timer: RouteTimer = async () => {
      throw new Error("boom");
    };
    const { route, stats } = await plan_route(fake_provider("geoapify"), REQUEST, { ...OPTIONS, route_timer });
    expect(route.timing_source).toBe("padded");
    expect(stats.timing_fallback_reason).toBe("error");
  });

  it("pads when no timer is given", async () => {
    const { route, stats } = await plan_route(fake_provider("geoapify"), REQUEST, OPTIONS);
    expect(route.timing_source).toBe("padded");
    expect(stats.timing_fallback_reason).toBe("disabled");
  });

  it("uses Google's own matrix times for the Google provider and never calls the timer", async () => {
    let called = false;
    const route_timer: RouteTimer = async () => {
      called = true;
      return { source: "google", timing: google_timing };
    };
    const { route, stats } = await plan_route(fake_provider("google"), REQUEST, { ...OPTIONS, route_timer });
    expect(called).toBe(false);
    expect(route.timing_source).toBe("google");
    expect(route.total_minutes).toBe(Math.round(stats.raw_total_seconds! / 60));
    expect(stats.google_timing_ms).toBeNull();
  });
});

describe("shown_times", () => {
  const raw = [
    { from_id: "start", to_id: "a", seconds: 600, meters: 5000 },
    { from_id: "a", to_id: "end", seconds: 400, meters: 3000 },
  ];

  it("multiplies every leg by the factor when padded", () => {
    const shown = shown_times(raw, { source: "padded", reason: "error" }, 1.35);
    expect(shown.source).toBe("padded");
    expect(shown.legs.map((leg) => leg.seconds)).toEqual([810, 540]);
    expect(shown.total).toEqual({ seconds: 1350, meters: 8000 });
  });

  it("passes the provider's own times through when there is no outcome", () => {
    expect(shown_times(raw, null, 1.35)).toMatchObject({ source: "google", total: { seconds: 1000, meters: 8000 } });
  });
});

// ---- Branch cache ----

describe("plan_route branch cache", () => {
  it("searches once, then answers the same stops from the cache", async () => {
    const branch_cache = create_memory_branch_cache();
    const first = fake_provider("geoapify");
    const { stats: first_stats } = await plan_route(first, REQUEST, { ...OPTIONS, branch_cache });
    expect(first.searched).toEqual(["Target", "Whole Foods"]);
    expect(first_stats.stops.map((stop) => stop.path)).toEqual(["category", "category"]);

    const second = fake_provider("geoapify");
    const { route, stats } = await plan_route(second, REQUEST, { ...OPTIONS, branch_cache });
    expect(second.searched).toEqual([]);
    expect(stats.stops.map((stop) => stop.path)).toEqual(["cache", "cache"]);
    expect(route.stops_in_order.map((stop) => stop.address)).toHaveLength(2);
  });

  it("caches 'none nearby' too, so the next search doesn't run the slow path", async () => {
    const branch_cache = create_memory_branch_cache();
    const request = { ...REQUEST, stops: ["Nowhere Mart"] };
    await expect(plan_route(fake_provider("geoapify"), request, { ...OPTIONS, branch_cache })).rejects.toThrow(
      "Couldn't find Nowhere Mart near your route",
    );
    const second = fake_provider("geoapify");
    await expect(plan_route(second, request, { ...OPTIONS, branch_cache })).rejects.toThrow("Nowhere Mart");
    expect(second.searched).toEqual([]);
  });

  it("never caches for the Google provider", async () => {
    const branch_cache = create_memory_branch_cache();
    await plan_route(fake_provider("google"), REQUEST, { ...OPTIONS, branch_cache });
    const second = fake_provider("google");
    await plan_route(second, REQUEST, { ...OPTIONS, branch_cache });
    expect(second.searched).toEqual(["Target", "Whole Foods"]);
  });

  it("searches normally when the cache fails", async () => {
    const broken: BranchCache = {
      get: async () => {
        throw new Error("firestore down");
      },
      set: async () => {
        throw new Error("firestore down");
      },
    };
    const provider = fake_provider("geoapify");
    const { route } = await plan_route(provider, REQUEST, { ...OPTIONS, branch_cache: broken });
    expect(provider.searched).toEqual(["Target", "Whole Foods"]);
    expect(route.stops_in_order).toHaveLength(2);
  });
});

// ---- Store aliases and stop locks ----

describe("plan_route store names", () => {
  it("sends a known chain by its canonical name and caches it under that name", async () => {
    BRANCHES["Kohl's"] = [{ ...BRANCHES.Target[1], id: "p_kohls", name: "Kohl's" }];
    const branch_cache = create_memory_branch_cache();
    const provider = fake_provider("geoapify");
    const { route } = await plan_route(provider, { ...REQUEST, stops: ["kohls"] }, { ...OPTIONS, branch_cache });
    expect(provider.searched).toEqual(["Kohl's"]);
    expect(route.stops_in_order[0]).toMatchObject({ query: "kohls", name: "Kohl's" });

    const second = fake_provider("geoapify");
    await plan_route(second, { ...REQUEST, stops: ["Kohl's"] }, { ...OPTIONS, branch_cache });
    expect(second.searched).toEqual([]);
  });

  it("names a store it can't find and suggests checking the spelling", async () => {
    await expect(plan_route(fake_provider("geoapify"), { ...REQUEST, stops: ["Targit"] }, OPTIONS)).rejects.toThrow(
      "Couldn't find Targit near your route. Check the spelling and try again.",
    );
  });
});

describe("plan_route stop locks", () => {
  /** The order of Google Maps waypoints and Apple Maps waypoint parameters. */
  function link_order(route: { maps_url: string; apple_maps_url: string | null }): { google: string[]; apple: string[] } {
    const google = new URL(route.maps_url).searchParams.get("waypoints")?.split("|") ?? [];
    const apple = new URL(route.apple_maps_url!).searchParams.getAll("waypoint");
    return { google, apple };
  }

  it("follows a First lock in the result, the links and the lock flags", async () => {
    const free = await plan_route(fake_provider("geoapify"), REQUEST, OPTIONS);
    const natural = free.route.stops_in_order.map((stop) => stop.query);
    const forced_first = natural[1];

    const positions = REQUEST.stops.map((stop) => (stop === forced_first ? "first" : "any")) as ("first" | "any")[];
    const { route } = await plan_route(fake_provider("geoapify"), { ...REQUEST, stop_positions: positions }, OPTIONS);
    expect(route.stops_in_order.map((stop) => stop.query)).toEqual([natural[1], natural[0]]);
    expect(route.stops_in_order.map((stop) => stop.locked)).toEqual([true, false]);
    expect(route.stops_in_order[0].position).toBe("first");
    expect(route.total_minutes).toBeGreaterThanOrEqual(free.route.total_minutes);

    const links = link_order(route);
    expect(links.google[0]).toContain(route.stops_in_order[0].name);
    expect(links.apple[0]).toContain(route.stops_in_order[0].name);
    expect(links.google[1]).toContain(route.stops_in_order[1].name);
  });

  it("follows a Last lock and asks for fewer matrix pairs", async () => {
    const unlocked = fake_provider("geoapify");
    await plan_route(unlocked, REQUEST, OPTIONS);
    const provider = fake_provider("geoapify");
    const { route } = await plan_route(provider, { ...REQUEST, stop_positions: ["last", "any"] }, OPTIONS);
    expect(route.stops_in_order.map((stop) => stop.query)).toEqual(["Whole Foods", "Target"]);
    expect(route.stops_in_order[1]).toMatchObject({ position: "last", locked: true });
    const pairs = (p: typeof provider) => p.requests.flatMap((r) => r.origins.flatMap((o) => r.destinations.map((d) => `${o.id}>${d.id}`)));
    expect(new Set(pairs(provider)).size).toBeLessThan(new Set(pairs(unlocked)).size);
    expect(pairs(provider).some((key) => key.startsWith("start>stop_0"))).toBe(false);
  });

  it("marks every stop locked with keep_order", async () => {
    const { route } = await plan_route(fake_provider("geoapify"), { ...REQUEST, keep_order: true }, OPTIONS);
    expect(route.stops_in_order.map((stop) => stop.locked)).toEqual([true, true]);
    expect(route.stops_in_order.map((stop) => stop.position)).toEqual(["any", "any"]);
  });
});

// ---- Round trips, "any" stops, alternatives, opening hours ----

describe("plan_route round trip", () => {
  it("ends at the start without looking the end up", async () => {
    const provider = fake_provider("geoapify");
    const { route } = await plan_route(provider, { ...REQUEST, end: { kind: "start" } }, OPTIONS);
    expect(provider.geocoded).toEqual(["2060 Crown Plaza Dr, Columbus, OH 43235"]);
    expect(route.end_label).toBe(PLACES.start.name);
    expect(route.end_location).toEqual(PLACES.start.location);
    expect(route.legs[route.legs.length - 1].to_label).toBe(PLACES.start.name);
    expect(new URL(route.maps_url).searchParams.get("destination")).toContain("2060 Crown Plaza Drive");
    expect(route.end_place_id).toBe("start");
  });

  it("uses the GPS position as the destination for a round trip from my location", async () => {
    const provider = fake_provider("geoapify");
    const { route } = await plan_route(
      provider,
      { ...REQUEST, start: { kind: "coords", lat: 40.1, lng: -83.05 }, end: { kind: "start" } },
      OPTIONS,
    );
    expect(provider.geocoded).toEqual([]);
    expect(new URL(route.maps_url).searchParams.get("destination")).toBe("40.1,-83.05");
    expect(route.end_label).toBe("Your location");
  });
});

describe("plan_route any-kind stops", () => {
  const STATIONS: Place[] = [
    { id: "p_gas1", name: "Speedway", address: "1 Fuel Rd, Columbus, OH", location: { lat: 40.08, lng: -83.08 }, business_status: null },
    { id: "p_gas2", name: "Shell", address: "2 Fuel Rd, Hilliard, OH", location: { lat: 40.04, lng: -83.14 }, business_status: null },
  ];

  it("searches the category and labels the stop", async () => {
    BRANCHES["category:gas"] = STATIONS;
    const provider = fake_provider("geoapify");
    const { route } = await plan_route(provider, { ...REQUEST, stops: ["gas", "Target"] }, OPTIONS);
    expect(provider.searched).toContain("category:gas");
    const gas = route.stops_in_order.find((stop) => stop.query === "gas")!;
    expect(gas.category_label).toBe("Any gas station");
    expect(["Speedway", "Shell"]).toContain(gas.name);
    expect(route.alternatives.some((alt) => alt.stop_query === "gas")).toBe(true);
  });

  it("names the kind of place it couldn't find", async () => {
    BRANCHES["category:car_wash"] = [];
    await expect(plan_route(fake_provider("geoapify"), { ...REQUEST, stops: ["car wash"] }, OPTIONS)).rejects.toThrow(
      "Couldn't find a car wash near your route.",
    );
  });

});

describe("plan_route alternatives", () => {
  it("offers the other Target branch with the extra minutes and a full route", async () => {
    const { route } = await plan_route(fake_provider("geoapify"), REQUEST, OPTIONS);
    const target = route.alternatives.filter((alt) => alt.stop_query === "Target");
    expect(target).toHaveLength(1);
    const alt = target[0];
    const chosen = route.stops_in_order.find((stop) => stop.query === "Target")!;
    expect(alt.replaces_name).toBe(chosen.name);
    expect(alt.address).not.toBe(chosen.address);
    expect(alt.route.stops_in_order.find((stop) => stop.query === "Target")?.address).toBe(alt.address);
    expect(alt.route.timing_source).toBe("padded");
    expect(alt.delta_minutes).toBeGreaterThanOrEqual(0);
    expect(alt.route.maps_url).not.toBe(route.maps_url);
    // One alternative per branch that wasn't chosen.
    expect(route.alternatives.every((a) => route.stops_in_order.some((stop) => stop.name === a.replaces_name))).toBe(true);
  });

  it("keeps the locks in alternative routes", async () => {
    const { route } = await plan_route(fake_provider("geoapify"), { ...REQUEST, stop_positions: ["last", "any"] }, OPTIONS);
    for (const alt of route.alternatives) {
      expect(alt.route.stops_in_order[alt.route.stops_in_order.length - 1].query).toBe("Target");
    }
  });
});

describe("plan_route opening hours", () => {
  it("flags a stop that is closed when you'd arrive, using the departure and time zone", async () => {
    const saved = BRANCHES["Whole Foods"];
    BRANCHES["Whole Foods"] = saved.map((place) => ({ ...place, opening_hours: "Mo-Su 08:00-21:00" }));
    // 9:50 PM in Columbus on 2026-12-07 (UTC-5).
    const departure = { epoch_ms: Date.UTC(2026, 11, 8, 2, 50), time_zone: "America/New_York", dwell_minutes: 15 };
    const { route } = await plan_route(fake_provider("geoapify"), { ...REQUEST, departure }, OPTIONS);
    const whole_foods = route.stops_in_order.find((stop) => stop.query === "Whole Foods")!;
    expect(whole_foods.hours).toEqual({ status: "closed", note: "Closed when you arrive (opens 8 AM tomorrow)" });
    const target = route.stops_in_order.find((stop) => stop.query === "Target")!;
    expect(target.hours).toBeNull();
    BRANCHES["Whole Foods"] = saved;
  });

  it("says when a stop is open until", async () => {
    const saved = BRANCHES["Whole Foods"];
    BRANCHES["Whole Foods"] = saved.map((place) => ({ ...place, opening_hours: "Mo-Su 08:00-21:00" }));
    const departure = { epoch_ms: Date.UTC(2026, 11, 7, 15, 0), time_zone: "America/New_York", dwell_minutes: 15 };
    const { route } = await plan_route(fake_provider("geoapify"), { ...REQUEST, departure }, OPTIONS);
    expect(route.stops_in_order.find((stop) => stop.query === "Whole Foods")?.hours).toEqual({ status: "open", note: "Open until 9 PM" });
    BRANCHES["Whole Foods"] = saved;
  });
});

describe("stop_times", () => {
  it("adds each leg, then the time at the stop", () => {
    const times = stop_times({ epoch_ms: 0, time_zone: "UTC", dwell_minutes: 10 }, [{ seconds: 600, meters: 0 }, { seconds: 300, meters: 0 }, { seconds: 60, meters: 0 }], 2);
    expect(times).toEqual([
      { arrive_ms: 600_000, leave_ms: 1_200_000 },
      { arrive_ms: 1_500_000, leave_ms: 2_100_000 },
    ]);
  });
});

// ---- Google Places fallback (docs/diagnosis_7brew.md) ----

const HILLIARD = { lat: 40.05462005683614, lng: -83.12404220838317 };
const ROUND_TRIP = {
  start: { kind: "coords" as const, ...HILLIARD },
  end: { kind: "start" as const },
  stops: ["7 Brew", "ALDI"],
  keep_order: false,
};
const GEO_POLARIS: Place = { id: "geo_polaris", name: "7-Brew", address: "Dillmont Drive, Columbus, OH 43240", location: { lat: 40.1342038, lng: -83.0161536 }, business_status: null };
const GOOGLE_CEMETERY: Place = { id: "ChIJ_cemetery", name: "7 Brew Coffee", address: "4266 Cemetery Rd, Hilliard, OH 43026, USA", location: { lat: 40.0328255, lng: -83.1304358 }, business_status: "OPERATIONAL", source: "google" };
const GOOGLE_POLARIS: Place = { ...GEO_POLARIS, id: "ChIJ_polaris", name: "7 Brew Coffee", location: { lat: 40.1341632, lng: -83.0161249 }, source: "google" };
const ALDIS: Place[] = [
  { id: "aldi_cemetery", name: "ALDI", address: "4489 Cemetery Road, Hilliard", location: { lat: 40.0308636, lng: -83.1354617 }, business_status: null },
  { id: "aldi_sawmill", name: "ALDI", address: "4664 Sawmill Road, Columbus", location: { lat: 40.0632449, lng: -83.092292 }, business_status: null },
];

function thin_provider() {
  const provider = fake_provider("geoapify");
  provider.find_branches = async (query: string) => {
    provider.searched.push(query);
    return { places: query === "7 Brew" ? [GEO_POLARIS] : query === "ALDI" ? ALDIS : [], path: "address" as const };
  };
  return provider;
}

function fallback_spy(places: Place[], outcome: "used" | "daily_cap" = "used") {
  const calls: string[] = [];
  const places_fallback = async (query: string) => {
    calls.push(query);
    return outcome === "used" ? { outcome, google_calls: 1, places } : { outcome, google_calls: 0, places: [] };
  };
  return { calls, places_fallback };
}

describe("plan_route Google Places fallback", () => {
  it("runs the fallback when Geoapify's two branches are both more than 5 mi away", async () => {
    const geo_high: Place = { id: "geo_high", name: "7 Brew Coffee", address: "North High Street, Columbus, OH 43235", location: { lat: 40.0055822, lng: -83.008993 }, business_status: null };
    const provider = thin_provider();
    provider.find_branches = async (query: string) => ({ places: query === "7 Brew" ? [geo_high, GEO_POLARIS] : ALDIS, path: "category" as const });
    const { calls, places_fallback } = fallback_spy([GOOGLE_CEMETERY]);
    const { route, stats } = await plan_route(provider, ROUND_TRIP, { ...OPTIONS, places_fallback });
    expect(calls).toEqual(["7 Brew"]);
    expect(stats.stops[0].branches_found).toBe(3);
    expect(route.stops_in_order.find((stop) => stop.query === "7 Brew")!.place_id).toBe("ChIJ_cemetery");
  });

  it("runs one fallback for the thin stop only, merges and dedupes, and picks the near Google branch", async () => {
    const { calls, places_fallback } = fallback_spy([GOOGLE_CEMETERY, GOOGLE_POLARIS]);
    const { route, stats } = await plan_route(thin_provider(), ROUND_TRIP, { ...OPTIONS, places_fallback });
    expect(calls).toEqual(["7 Brew"]);
    expect(stats.google_places_calls).toBe(1);
    expect(stats.stops.map((stop) => stop.fallback)).toEqual(["used", "not_needed"]);
    // Google's Polaris copy is 3 m from Geoapify's and is dropped.
    expect(stats.stops[0].branches_found).toBe(2);
    const brew = route.stops_in_order.find((stop) => stop.query === "7 Brew")!;
    expect(brew.address).toBe("4266 Cemetery Rd, Hilliard, OH 43026, USA");
    // A Google branch carries its place ID into the Maps links.
    expect(brew.place_id).toBe("ChIJ_cemetery");
    expect(brew.far_nearest_miles).toBeNull();
    expect(route.attribution).toContainEqual({ label: "Google Maps", url: null });
  });

  it("doesn't run for kind-of-place stops, with Google as the provider, or on a cache hit", async () => {
    const google = fallback_spy([GOOGLE_CEMETERY]);
    await plan_route(fake_provider("google"), REQUEST, { ...OPTIONS, places_fallback: google.places_fallback });
    expect(google.calls).toEqual([]);

    const branch_cache = create_memory_branch_cache();
    const describe_location = async () => "4266 Cemetery Road, Hilliard, OH 43026";
    const first = fallback_spy([GOOGLE_CEMETERY]);
    await plan_route(thin_provider(), ROUND_TRIP, { ...OPTIONS, branch_cache, describe_location, places_fallback: first.places_fallback });
    const second = fallback_spy([GOOGLE_CEMETERY]);
    const { route, stats } = await plan_route(thin_provider(), ROUND_TRIP, { ...OPTIONS, branch_cache, describe_location, places_fallback: second.places_fallback });
    expect(first.calls).toEqual(["7 Brew"]);
    expect(second.calls).toEqual([]);
    expect(stats.stops.map((stop) => stop.path)).toEqual(["cache", "cache"]);
    // The cached copy has only Google's place ID and coordinates: our store name and a Geoapify address.
    const brew = route.stops_in_order.find((stop) => stop.query === "7 Brew")!;
    expect(brew).toMatchObject({ name: "7 Brew", address: "4266 Cemetery Road, Hilliard, OH 43026", place_id: "ChIJ_cemetery" });
  });

  it("doesn't cache a fallback branch it can't describe without Google's address", async () => {
    const branch_cache = create_memory_branch_cache();
    const { places_fallback } = fallback_spy([GOOGLE_CEMETERY]);
    await plan_route(thin_provider(), ROUND_TRIP, { ...OPTIONS, branch_cache, places_fallback, describe_location: async () => null });
    const key = { provider: "geoapify" as const, center: HILLIARD, radius_m: 15000 };
    expect(await branch_cache.get({ ...key, store: "7 Brew" })).toBeNull();
    expect(await branch_cache.get({ ...key, store: "ALDI" })).toHaveLength(2);
  });

  it("past the daily cap keeps Geoapify's branch, notes how far it is and caches it for 1 day only", async () => {
    let now = new Date("2026-12-08T14:22:00Z");
    const branch_cache = create_memory_branch_cache(() => now);
    const { places_fallback } = fallback_spy([], "daily_cap");
    const { route, stats } = await plan_route(thin_provider(), ROUND_TRIP, { ...OPTIONS, branch_cache, places_fallback });
    expect(stats.stops[0].fallback).toBe("daily_cap");
    expect(stats.google_places_calls).toBe(0);
    const brew = route.stops_in_order.find((stop) => stop.query === "7 Brew")!;
    expect(brew.address).toBe("Dillmont Drive, Columbus, OH 43240");
    expect(brew.far_nearest_miles).toBe(7.9);
    expect(route.stops_in_order.find((stop) => stop.query === "ALDI")!.far_nearest_miles).toBeNull();
    expect(route.attribution).not.toContainEqual({ label: "Google Maps", url: null });
    const key = { provider: "geoapify" as const, center: HILLIARD, radius_m: 15000 };
    now = new Date("2026-12-09T15:00:00Z");
    expect(await branch_cache.get({ ...key, store: "7 Brew" })).toBeNull();
    expect(await branch_cache.get({ ...key, store: "ALDI" })).toHaveLength(2);
  });
});
