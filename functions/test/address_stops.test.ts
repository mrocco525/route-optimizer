import { describe, expect, it } from "vitest";
import { choose_address_match, parse_address_suggestions, type AddressSuggestion } from "../src/address_autocomplete";
import { haversine_meters } from "../src/branch_selection";
import { create_memory_branch_cache } from "../src/branch_cache";
import { AUTOCOMPLETE_PER_USER_DAILY_CAP } from "../src/config";
import { GEOAPIFY_MATRIX_BILLING, pair_key } from "../src/matrix_plan";
import type { MapProvider, ProviderMatrixRequest } from "../src/providers/types";
import { plan_route } from "../src/route_planner";
import type { LatLng, LegCost, Place, RouteRequest } from "../src/types";
import { next_user_day_count } from "../src/usage_limits";
import { validate_autocomplete_request, validate_route_request, ValidationError } from "../src/validation";

// ---- Suggestion parsing ----

const AUTOCOMPLETE_RESPONSE = {
  results: [
    {
      place_id: "p_library",
      name: "Hilliard Branch Library",
      address_line1: "Hilliard Branch Library",
      address_line2: "4500 Hickory Chase Way, Hilliard, OH 43026, United States of America",
      formatted: "Hilliard Branch Library, 4500 Hickory Chase Way, Hilliard, OH 43026, United States of America",
      lat: 40.0331,
      lon: -83.1512,
      rank: { confidence: 0.9 },
    },
    {
      place_id: "p_house",
      address_line1: "5123 Main Street",
      address_line2: "Hilliard, OH 43026, United States of America",
      formatted: "5123 Main Street, Hilliard, OH 43026, United States of America",
      lat: 40.03,
      lon: -83.16,
      rank: { confidence: 1 },
    },
    // A street name that Geoapify puts in `name` is still a plain address.
    {
      place_id: "p_street",
      name: "Main Street",
      address_line1: "Main Street",
      address_line2: "Hilliard, OH 43026, United States of America",
      formatted: "Main Street, Hilliard, OH 43026, United States of America",
      lat: 40.031,
      lon: -83.158,
    },
    // No coordinates: dropped.
    { place_id: "p_bad", formatted: "Nowhere" },
    // Same name and address as the first: dropped.
    {
      place_id: "p_library_2",
      name: "Hilliard Branch Library",
      address_line1: "Hilliard Branch Library",
      address_line2: "4500 Hickory Chase Way, Hilliard, OH 43026, United States of America",
      lat: 40.0331,
      lon: -83.1512,
    },
  ],
};

describe("parse_address_suggestions", () => {
  it("keeps the place name apart from the street address and strips the country", () => {
    const [library, house] = parse_address_suggestions(AUTOCOMPLETE_RESPONSE);
    expect(library).toEqual({
      place_id: "p_library",
      name: "Hilliard Branch Library",
      address: "4500 Hickory Chase Way, Hilliard, OH 43026",
      lat: 40.0331,
      lng: -83.1512,
      confidence: 0.9,
    });
    expect(house).toMatchObject({ name: null, address: "5123 Main Street, Hilliard, OH 43026", confidence: 1 });
  });

  it("treats a street name as a plain address, drops results without coordinates and repeats", () => {
    const suggestions = parse_address_suggestions(AUTOCOMPLETE_RESPONSE);
    expect(suggestions.map((s) => s.place_id)).toEqual(["p_library", "p_house", "p_street"]);
    expect(suggestions[2]).toMatchObject({ name: "Main Street", confidence: null });
  });

  it("stops at the limit and survives junk", () => {
    expect(parse_address_suggestions(AUTOCOMPLETE_RESPONSE, 1)).toHaveLength(1);
    expect(parse_address_suggestions(null)).toEqual([]);
    expect(parse_address_suggestions({ results: "nope" })).toEqual([]);
    expect(parse_address_suggestions({ results: [null] })).toEqual([]);
  });
});

describe("choose_address_match", () => {
  const suggestion = (place_id: string, confidence: number | null): AddressSuggestion => ({
    place_id,
    name: null,
    address: `${place_id} address`,
    lat: 40,
    lng: -83,
    confidence,
  });

  it("uses exactly one good match", () => {
    expect(choose_address_match([suggestion("a", 0.95), suggestion("b", 0.3)])).toEqual({
      status: "one",
      place: suggestion("a", 0.95),
    });
  });

  it("offers up to 3, good ones first, when several match", () => {
    const match = choose_address_match([suggestion("weak", 0.4), suggestion("a", 0.9), suggestion("b", 0.85), suggestion("c", 0.9)]);
    expect(match.status).toBe("choose");
    expect(match.status === "choose" && match.choices.map((c) => c.place_id)).toEqual(["a", "b", "c"]);
  });

  it("asks to confirm when only weak matches came back, and says none when nothing did", () => {
    expect(choose_address_match([suggestion("weak", 0.3)]).status).toBe("choose");
    expect(choose_address_match([])).toEqual({ status: "none" });
  });
});

// ---- Per-user autocomplete cap ----

describe("next_user_day_count", () => {
  it("counts up within the day and refuses at the cap", () => {
    expect(next_user_day_count(undefined, "2026-12-22", 300)).toBe(1);
    expect(next_user_day_count({ day_key: "2026-12-22", count: 41 }, "2026-12-22", 300)).toBe(42);
    expect(next_user_day_count({ day_key: "2026-12-22", count: 299 }, "2026-12-22", 300)).toBe(300);
    expect(next_user_day_count({ day_key: "2026-12-22", count: 300 }, "2026-12-22", 300)).toBeNull();
    expect(next_user_day_count({ day_key: "2026-12-22", count: 9000 }, "2026-12-22", 300)).toBeNull();
  });

  it("starts again on a new day and ignores bad counts", () => {
    expect(next_user_day_count({ day_key: "2026-12-21", count: 300 }, "2026-12-22", 300)).toBe(1);
    expect(next_user_day_count({ day_key: "2026-12-22", count: "lots" }, "2026-12-22", 300)).toBe(1);
    expect(next_user_day_count({ day_key: "2026-12-22", count: -5 }, "2026-12-22", 300)).toBe(1);
  });

  it("defaults to 300 lookups a day", () => {
    expect(AUTOCOMPLETE_PER_USER_DAILY_CAP).toBe(300);
  });
});

// ---- Validation ----

const PICKED = { lat: 40.03, lng: -83.16, label: "Sam's house", address: "5123 Main Street, Hilliard, OH 43026" };

describe("address validation", () => {
  it("accepts picked start, end and Address stops, with long addresses for Address stops only", () => {
    const long_address = "5123 Main Street, Apartment 4B, Hilliard, Franklin County, OH 43026";
    const request = validate_route_request({
      start: { kind: "place", ...PICKED },
      end: { kind: "place", ...PICKED },
      stops: ["Target", long_address],
      stop_places: [null, { ...PICKED, label: long_address }],
    });
    expect(request.start).toEqual({ kind: "place", ...PICKED });
    expect(request.stop_places).toEqual([null, { ...PICKED, label: long_address }]);
    expect(() => validate_route_request({ start: request.start, end: { kind: "start" }, stops: [long_address] })).toThrow(
      ValidationError,
    );
  });

  it("leaves stop_places off when every stop is a store, and rejects bad places", () => {
    const base = { start: { kind: "text", text: "Home" }, end: { kind: "start" }, stops: ["Target"] };
    expect(validate_route_request({ ...base, stop_places: [null] })).not.toHaveProperty("stop_places");
    expect(() => validate_route_request({ ...base, stop_places: [{ ...PICKED, lat: 200 }] })).toThrow(ValidationError);
    expect(() => validate_route_request({ ...base, stop_places: [null, null] })).toThrow(ValidationError);
  });

  it("checks autocomplete requests", () => {
    expect(validate_autocomplete_request({ text: " 5123 Ma " })).toEqual({ text: "5123 Ma", bias: null, mode: "suggest" });
    expect(validate_autocomplete_request({ text: "5123 Main", bias: { lat: 40, lng: -83 }, mode: "match" }).mode).toBe("match");
    expect(() => validate_autocomplete_request({ text: "ab" })).toThrow(ValidationError);
    expect(() => validate_autocomplete_request({ text: "abcd", bias: { lat: 100, lng: 0 } })).toThrow(ValidationError);
    expect(() => validate_autocomplete_request({ text: "abcd", mode: "other" })).toThrow(ValidationError);
  });
});

/** Every query value of a Maps link, decoded. */
const link_text = (url: string) => [...new URL(url).searchParams.values()].join(" | ");

// ---- A route mixing Store and Address stops ----

const HOME: LatLng = { lat: 40.0334, lng: -83.1585 };
const ALDI: Place[] = [
  { id: "g_aldi_near", name: "ALDI", address: "Near ALDI", location: { lat: 40.04, lng: -83.14 }, business_status: null },
  { id: "g_aldi_far", name: "ALDI", address: "Far ALDI", location: { lat: 40.09, lng: -83.1 }, business_status: null },
];
const BREW: Place[] = [
  { id: "g_brew", name: "7 Brew", address: "Brew Rd", location: { lat: 40.02, lng: -83.12 }, business_status: null },
];
const FRIEND = { lat: 40.06, lng: -83.18, label: "Friend's house", address: "100 Friend Ln, Hilliard, OH 43026" };

function straight_line_provider(): MapProvider & { searched: string[]; matrix_ids: string[] } {
  const searched: string[] = [];
  const matrix_ids: string[] = [];
  return {
    provider_name: "geoapify",
    attribution: [],
    matrix_billing: GEOAPIFY_MATRIX_BILLING,
    has_google_place_ids: false,
    can_cache_branches: true,
    searched,
    matrix_ids,
    async geocode() {
      throw new Error("a picked or GPS start needs no geocoding");
    },
    async find_branches(query: string) {
      searched.push(query);
      return { places: query === "ALDI" ? ALDI : query === "7 Brew" ? BREW : [], path: "category" as const };
    },
    async find_category() {
      return { places: [], path: "category" as const };
    },
    async route_matrix(batch: ProviderMatrixRequest[]) {
      const legs = new Map<string, LegCost | null>();
      for (const request of batch) {
        for (const origin of request.origins) {
          matrix_ids.push(origin.id);
          for (const destination of request.destinations) {
            const meters = haversine_meters(origin.location!, destination.location!);
            legs.set(pair_key(origin.id, destination.id), { seconds: meters / 20, meters });
          }
        }
      }
      return legs;
    },
    usage() {
      return { geocode_requests: 0, place_search_requests: 0, matrix_requests: 0, matrix_elements: 0, credits: 0 };
    },
  };
}

describe("plan_route with Address stops", () => {
  const request: RouteRequest = {
    start: { kind: "coords", ...HOME },
    end: { kind: "start" },
    stops: ["7 Brew", "ALDI", FRIEND.label],
    stop_places: [null, null, FRIEND],
    stop_positions: ["any", "any", "first"],
    keep_order: false,
  };

  it("routes the Address stop like a chosen branch, honours its First lock and never searches or caches it", async () => {
    const provider = straight_line_provider();
    const cache = create_memory_branch_cache();
    const { route, stats } = await plan_route(provider, request, { time_factor: 1, branch_cache: cache });

    expect(provider.searched.sort()).toEqual(["7 Brew", "ALDI"]);
    expect(provider.matrix_ids).toContain("stop_2_branch_0");
    expect(stats.stops[2]).toMatchObject({ path: "fixed", branches_found: 1 });

    const first = route.stops_in_order[0];
    expect(first).toMatchObject({
      query: "Friend's house",
      name: "Friend's house",
      address: "100 Friend Ln, Hilliard, OH 43026",
      fixed: true,
      position: "first",
      locked: true,
      location: { lat: FRIEND.lat, lng: FRIEND.lng },
      category_label: null,
      far_nearest_miles: null,
    });
    expect(route.stops_in_order.filter((stop) => !stop.fixed).map((stop) => stop.name).sort()).toEqual(["7 Brew", "ALDI"]);
    expect(route.stops_in_order.find((stop) => stop.name === "ALDI")?.address).toBe("Near ALDI");

    // Only the store stops went into the 30-day cache.
    const cached = await Promise.all(
      ["7 Brew", "ALDI", FRIEND.label].map((store) =>
        cache.get({ provider: "geoapify", store, center: { lat: HOME.lat, lng: HOME.lng }, radius_m: 15000 }),
      ),
    );
    expect(cached[2]).toBeNull();

    // No swap is offered for the Address stop, and the map links carry its address.
    expect(route.alternatives.every((alternative) => alternative.stop_query !== FRIEND.label)).toBe(true);
    expect(link_text(route.maps_url)).toContain("100 Friend Ln, Hilliard, OH 43026");
    expect(route.apple_maps_url === null || link_text(route.apple_maps_url).includes("100 Friend Ln")).toBe(true);
  });

  it("puts a Last-locked Address stop last and a picked start in the labels and links", async () => {
    const provider = straight_line_provider();
    const { route } = await plan_route(
      provider,
      {
        ...request,
        start: { kind: "place", ...HOME, label: "Home", address: "4000 Home Ct, Hilliard, OH 43026" },
        stop_positions: ["first", "any", "last"],
      },
      { time_factor: 1 },
    );
    expect(route.stops_in_order.map((stop) => stop.query)).toEqual(["7 Brew", "ALDI", "Friend's house"]);
    expect(route.legs[0].from_label).toBe("Home");
    expect(route.end_label).toBe("Home");
    expect(link_text(route.maps_url)).toContain("4000 Home Ct");
  });
});
