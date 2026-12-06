import { describe, expect, it } from "vitest";
import {
  detour_meters,
  haversine_meters,
  midpoint,
  search_center,
  search_radius_meters,
  select_branches,
} from "../src/branch_selection";
import { BRANCHES_PER_STOP, MAX_SEARCH_RADIUS_METERS, MIN_SEARCH_RADIUS_METERS } from "../src/config";
import type { LatLng, Place } from "../src/types";

const START: LatLng = { lat: 40.0, lng: -83.0 };
const END: LatLng = { lat: 40.0, lng: -82.9 };

function place(id: string, lat: number, lng: number, business_status: string | null = "OPERATIONAL"): Place {
  return { id, name: `Place ${id}`, address: `${id} Main St`, location: { lat, lng }, business_status };
}

describe("haversine_meters", () => {
  it("is zero for the same point", () => {
    expect(haversine_meters(START, START)).toBe(0);
  });

  it("matches a known distance (one degree of latitude is about 111.2 km)", () => {
    expect(haversine_meters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111195, -2);
  });
});

describe("midpoint and search_center", () => {
  it("finds the midpoint on the equator", () => {
    const center = midpoint({ lat: 0, lng: 0 }, { lat: 0, lng: 10 });
    expect(center.lat).toBeCloseTo(0, 6);
    expect(center.lng).toBeCloseTo(5, 6);
  });

  it("uses the start when the end has no location", () => {
    expect(search_center(START, null)).toEqual(START);
  });
});

describe("search_radius_meters", () => {
  it("clamps short routes up to the minimum", () => {
    expect(search_radius_meters(START, START)).toBe(MIN_SEARCH_RADIUS_METERS);
    expect(search_radius_meters(START, null)).toBe(MIN_SEARCH_RADIUS_METERS);
  });

  it("uses half the distance plus 10 km in the middle of the range", () => {
    // About 30 km apart: 15 km + 10 km = 25 km.
    const far_end = { lat: START.lat + 30000 / 111195, lng: START.lng };
    const expected = haversine_meters(START, far_end) / 2 + 10000;
    expect(search_radius_meters(START, far_end)).toBeCloseTo(expected, 6);
    expect(expected).toBeGreaterThan(MIN_SEARCH_RADIUS_METERS);
    expect(expected).toBeLessThan(MAX_SEARCH_RADIUS_METERS);
  });

  it("clamps long routes down to the maximum", () => {
    expect(search_radius_meters({ lat: 40, lng: -83 }, { lat: 42, lng: -87 })).toBe(MAX_SEARCH_RADIUS_METERS);
  });
});

describe("detour_meters", () => {
  it("returns to the start when the end has no location", () => {
    const branch = { lat: 40.05, lng: -83.0 };
    expect(detour_meters(START, branch, null)).toBeCloseTo(2 * haversine_meters(START, branch), 6);
  });
});

describe("select_branches", () => {
  it("drops permanently and temporarily closed places", () => {
    const result = select_branches(
      [
        place("closed_forever", 40.0, -82.95, "CLOSED_PERMANENTLY"),
        place("closed_now", 40.0, -82.96, "CLOSED_TEMPORARILY"),
        place("open", 40.2, -82.95),
        place("no_status", 40.3, -82.95, null),
      ],
      START,
      END,
    );
    expect(result.map((branch) => branch.id)).toEqual(["open", "no_status"]);
  });

  it("keeps the 2 smallest detours", () => {
    const result = select_branches(
      [
        place("far", 40.5, -82.95),
        place("on_route", 40.0, -82.95),
        place("near_route", 40.02, -82.95),
        place("farther", 41.0, -82.95),
      ],
      START,
      END,
    );
    expect(BRANCHES_PER_STOP).toBe(2);
    expect(result.map((branch) => branch.id)).toEqual(["on_route", "near_route"]);
  });

  it("handles fewer results than BRANCHES_PER_STOP", () => {
    expect(select_branches([place("only", 40.0, -82.95)], START, END).map((branch) => branch.id)).toEqual(["only"]);
    expect(select_branches([], START, END)).toEqual([]);
  });

  it("skips places without a location and duplicate IDs", () => {
    const no_location: Place = { ...place("nowhere", 0, 0), location: null };
    const result = select_branches([no_location, place("dup", 40.0, -82.95), place("dup", 40.0, -82.95)], START, END);
    expect(result.map((branch) => branch.id)).toEqual(["dup"]);
  });

  it("ranks by return-to-start detour when the end has no location", () => {
    const result = select_branches([place("east", 40.0, -82.9), place("close", 40.0, -82.99)], START, null);
    expect(result[0].id).toBe("close");
  });
});
