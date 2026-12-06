import { describe, expect, it } from "vitest";
import { haversine_meters } from "../src/branch_selection";
import { GEOAPIFY_MATRIX_BILLING, GOOGLE_MATRIX_BILLING, pair_key } from "../src/matrix_plan";
import type { MapProvider, ProviderMatrixRequest, ProviderUsage } from "../src/providers/types";
import { plan_route } from "../src/route_planner";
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
function fake_provider(kind: "google" | "geoapify"): MapProvider & { requests: ProviderMatrixRequest[]; geocoded: string[] } {
  const requests: ProviderMatrixRequest[] = [];
  const geocoded: string[] = [];
  return {
    provider_name: kind,
    attribution: [{ label: kind, url: null }],
    matrix_billing: kind === "google" ? GOOGLE_MATRIX_BILLING : GEOAPIFY_MATRIX_BILLING,
    has_google_place_ids: kind === "google",
    requests,
    geocoded,
    async geocode(text: string, _bias: LatLng | null) {
      geocoded.push(text);
      return text.startsWith("2060") ? PLACES.start : PLACES.end;
    },
    async find_branches(query: string) {
      return BRANCHES[query] ?? [];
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

const REQUEST = {
  start: { kind: "text" as const, text: "2060 Crown Plaza Dr, Columbus, OH 43235" },
  end: { kind: "text" as const, text: "Thims Ct, Hilliard, OH" },
  stops: ["Target", "Whole Foods"],
  keep_order: false,
};

describe("plan_route", () => {
  it("asks only for the needed pairs (16 for 2 stops with 2 + 1 branches) and builds links without place IDs for Geoapify", async () => {
    const provider = fake_provider("geoapify");
    const { route, stats } = await plan_route(provider, REQUEST);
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
    const { route } = await plan_route(provider, {
      ...REQUEST,
      end: { kind: "place_id", place_id: "p_end", label: "Thims Ct, Hilliard, OH" },
    });
    expect(provider.geocoded).toContain("Thims Ct, Hilliard, OH");
    expect(route.end_label).toBe("Thims Ct, Hilliard, OH");
  });

  it("keeps Google place IDs in links and matrix points, and does not look up a saved Google home", async () => {
    const provider = fake_provider("google");
    const { route } = await plan_route(provider, {
      ...REQUEST,
      end: { kind: "place_id", place_id: "home_pid", label: "Home" },
    });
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
    await plan_route(provider, { ...REQUEST, stops: ["Target", "Whole Foods", "Kroger"], keep_order: true });
    const elements = provider.requests.reduce((sum, r) => sum + r.origins.length * r.destinations.length, 0);
    expect(elements).toBe(12);
  });
});
