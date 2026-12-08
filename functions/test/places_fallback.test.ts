import { describe, expect, it } from "vitest";
import { haversine_meters } from "../src/branch_selection";
import { FALLBACK_PAGE_SIZE } from "../src/config";
import type { LocationBias } from "../src/google_places";
import {
  count_in_circle,
  create_google_places_fallback,
  merge_branch_lists,
  needs_fallback,
  type FallbackCounter,
} from "../src/places_fallback";
import type { LatLng, Place } from "../src/types";

const CENTER: LatLng = { lat: 40.05462, lng: -83.12404 };
const RADIUS = 15000;

function place(id: string, name: string, lat: number, lng: number, extra: Partial<Place> = {}): Place {
  return { id, name, address: `${id} address`, location: { lat, lng }, business_status: null, ...extra };
}

// The real branches around the 2026-12-08 search (docs/diagnosis_7brew.md).
const POLARIS = place("geo_polaris", "7-Brew", 40.1342038, -83.0161536);
const HIGH_ST = place("geo_high", "7 Brew Coffee", 40.0055822, -83.008993);
const G_CEMETERY = place("g_cemetery", "7 Brew Coffee", 40.0328255, -83.1304358, { business_status: "OPERATIONAL" });
const G_SAWMILL = place("g_sawmill", "7 Brew Coffee", 40.0932066, -83.0913214, { business_status: "OPERATIONAL" });
// Google's copy of the Polaris branch, 3 m from Geoapify's.
const G_POLARIS = place("g_polaris", "7 Brew Coffee", 40.1341632, -83.0161249);
const G_FAR = place("g_lancaster", "7 Brew Coffee", 39.731, -82.6154);

// Geoapify's ALDIs near the same start, 1.75 and 1.78 mi away.
const ALDI_1 = place("aldi_cemetery", "ALDI", 40.0308636, -83.1354617);
const ALDI_2 = place("aldi_sawmill", "ALDI", 40.0632449, -83.092292);

describe("needs_fallback: fewer than 2 matching branches inside the circle, or the nearest more than 5 mi away", () => {
  it.each([
    [[], true],
    [[POLARIS], true],
    [[ALDI_1], true],
    [[ALDI_1, ALDI_2], false],
    [[ALDI_1, POLARIS], false],
    // Both of Geoapify's 7 Brews are 7-8 mi away: the real 2026-12-08 case.
    [[POLARIS, HIGH_ST], true],
    // One of the two is outside the circle.
    [[POLARIS, G_FAR], true],
    // A place without a location can't be routed.
    [[ALDI_1, { ...ALDI_2, location: null }], true],
  ])("%#", (places, expected) => {
    expect(needs_fallback(places as Place[], CENTER, RADIUS)).toBe(expected);
  });

  it("counts only branches inside the circle", () => {
    expect(count_in_circle([POLARIS, HIGH_ST, G_FAR], CENTER, RADIUS)).toBe(2);
  });
});

describe("merge_branch_lists", () => {
  it("drops Google's copy of a Geoapify branch within 100 m and keeps Geoapify's", () => {
    expect(haversine_meters(POLARIS.location!, G_POLARIS.location!)).toBeLessThan(100);
    const merged = merge_branch_lists([POLARIS], [G_POLARIS, G_CEMETERY], CENTER, RADIUS, 20);
    expect(merged.map((p) => p.id)).toEqual(["g_cemetery", "geo_polaris"]);
  });

  it("keeps branches more than 100 m apart", () => {
    const near = place("g_near", "7 Brew Coffee", POLARIS.location!.lat + 0.0015, POLARIS.location!.lng);
    expect(haversine_meters(POLARIS.location!, near.location!)).toBeGreaterThan(100);
    expect(merge_branch_lists([POLARIS], [near], CENTER, RADIUS, 20)).toHaveLength(2);
  });

  it("sorts nearest to the search center first, drops places outside the circle and caps to the limit", () => {
    const merged = merge_branch_lists([POLARIS, HIGH_ST], [G_FAR, G_SAWMILL, G_CEMETERY, G_POLARIS], CENTER, RADIUS, 3);
    expect(merged.map((p) => p.id)).toEqual(["g_cemetery", "g_sawmill", "geo_high"]);
  });

  it("dedupes repeated IDs", () => {
    expect(merge_branch_lists([POLARIS], [POLARIS], CENTER, RADIUS, 20)).toHaveLength(1);
  });
});

function counter(allowed: number): FallbackCounter & { reserved: number } {
  const state = {
    reserved: 0,
    async reserve() {
      if (state.reserved >= allowed) {
        return false;
      }
      state.reserved += 1;
      return true;
    },
  };
  return state;
}

function fake_search(results: Place[]) {
  const calls: { key: string; query: string; page_size: number; bias: LocationBias }[] = [];
  const search = async (key: string, query: string, page_size: number, bias: LocationBias) => {
    calls.push({ key, query, page_size, bias });
    return results;
  };
  return { calls, search };
}

describe("create_google_places_fallback", () => {
  it("makes one Text Search near the center, keeps matching branches inside the circle and marks them google", async () => {
    const off_brand = place("g_other", "Brew Brothers Coffee", 40.05, -83.12);
    const { calls, search } = fake_search([G_CEMETERY, off_brand, G_SAWMILL, G_FAR, { ...POLARIS, id: "g_7brew" }]);
    const fallback = create_google_places_fallback({ api_key: "k" }, counter(5), search);
    const result = await fallback("7 Brew", CENTER, RADIUS);
    expect(calls).toEqual([{ key: "k", query: "7 Brew", page_size: FALLBACK_PAGE_SIZE, bias: { center: CENTER, radius_meters: RADIUS } }]);
    expect(result.outcome).toBe("used");
    expect(result.google_calls).toBe(1);
    // "7 Brew Coffee" and "7-Brew" are both exact spellings of 7 Brew; Lancaster is outside the circle.
    expect(result.places.map((p) => p.id)).toEqual(["g_cemetery", "g_sawmill", "g_7brew"]);
    expect(result.places.every((p) => p.source === "google")).toBe(true);
  });

  it("skips quietly once the daily cap is reached, without calling Google", async () => {
    const { calls, search } = fake_search([G_CEMETERY]);
    const capped = counter(2);
    const fallback = create_google_places_fallback({ api_key: "k" }, capped, search);
    expect((await fallback("7 Brew", CENTER, RADIUS)).outcome).toBe("used");
    expect((await fallback("7 Brew", CENTER, RADIUS)).outcome).toBe("used");
    const third = await fallback("7 Brew", CENTER, RADIUS);
    expect(third).toEqual({ outcome: "daily_cap", google_calls: 0, places: [] });
    expect(calls).toHaveLength(2);
    expect(capped.reserved).toBe(2);
  });

  it("is disabled without a key and never throws when Google or the counter fails", async () => {
    const { calls, search } = fake_search([G_CEMETERY]);
    expect(await create_google_places_fallback({ api_key: "" }, counter(5), search)("7 Brew", CENTER, RADIUS)).toEqual({
      outcome: "disabled",
      google_calls: 0,
      places: [],
    });
    expect(calls).toHaveLength(0);
    const failing = async () => {
      throw new Error("HTTP 500");
    };
    expect(await create_google_places_fallback({ api_key: "k" }, counter(5), failing)("7 Brew", CENTER, RADIUS)).toEqual({
      outcome: "error",
      google_calls: 1,
      places: [],
    });
    const broken_counter = { reserve: async (): Promise<boolean> => Promise.reject(new Error("firestore down")) };
    expect(await create_google_places_fallback({ api_key: "k" }, broken_counter, search)("7 Brew", CENTER, RADIUS)).toMatchObject({
      outcome: "error",
      google_calls: 0,
    });
  });
});
