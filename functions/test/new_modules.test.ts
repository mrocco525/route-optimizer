import { afterEach, describe, expect, it, vi } from "vitest";

const logged: unknown[] = [];
vi.mock("firebase-functions", () => ({
  logger: { error: (...args: unknown[]) => logged.push(args), info: () => undefined },
}));

import { create_fuel_price_lookup, FUEL_FIELD_MASK, fuel_search_body, parse_fuel_prices } from "../src/fuel_prices";
import { check_hours, format_clock, wall_clock } from "../src/opening_hours_check";
import { create_geoapify_provider, to_geoapify_place } from "../src/providers/geoapify_provider";
import { render_route_map, route_line, static_map_body, thin_line } from "../src/route_map";
import { find_stop_category, STOP_CATEGORIES } from "../src/stop_categories";
import { store_key } from "../src/providers/name_matching";
import { validate_departure, validate_end, validate_map_points, ValidationError } from "../src/validation";

afterEach(() => {
  vi.unstubAllGlobals();
  logged.length = 0;
});

describe("stop categories", () => {
  it.each([
    ["gas", "gas"],
    ["Gas Station", "gas"],
    ["Any gas station", "gas"],
    ["coffee", "coffee"],
    ["any coffee shop", "coffee"],
    ["Pharmacy", "pharmacy"],
    ["groceries", "grocery"],
    ["ATM", "atm"],
    ["post office", "post_office"],
    ["car wash", "car_wash"],
  ])("%s is the %s category", (typed, id) => {
    expect(find_stop_category(typed)?.id).toBe(id);
  });

  it("leaves store names alone", () => {
    expect(find_stop_category("Target")).toBeNull();
    expect(find_stop_category("Starbucks")).toBeNull();
    expect(find_stop_category("Gas Depot")).toBeNull();
  });

  it("never maps one typed form to two categories", () => {
    const seen = new Map<string, string>();
    for (const category of STOP_CATEGORIES) {
      for (const typed of [category.label, ...category.typed]) {
        expect(seen.get(store_key(typed)) ?? category.id).toBe(category.id);
        seen.set(store_key(typed), category.id);
      }
    }
  });
});

describe("opening hours", () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 7, h, m); // Monday Dec 7, local wall clock

  it("turns an instant into the wall clock of a time zone", () => {
    const columbus = wall_clock(Date.UTC(2026, 11, 7, 20, 30), "America/New_York");
    expect([columbus.getHours(), columbus.getMinutes(), columbus.getDate()]).toEqual([15, 30, 7]);
    const la = wall_clock(Date.UTC(2026, 11, 7, 2, 0), "America/Los_Angeles");
    expect([la.getHours(), la.getDate()]).toEqual([18, 6]);
  });

  it("formats clock times", () => {
    expect(format_clock(at(21))).toBe("9 PM");
    expect(format_clock(at(9, 30))).toBe("9:30 AM");
    expect(format_clock(at(0))).toBe("12 AM");
    expect(format_clock(at(12, 5))).toBe("12:05 PM");
  });

  it("is open, closing soon or closed at the arrival time", () => {
    const hours = "Mo-Sa 08:00-21:00; Su 10:00-18:00";
    expect(check_hours(hours, at(15), at(15, 15))).toEqual({ status: "open", note: "Open until 9 PM" });
    expect(check_hours(hours, at(20, 40), at(20, 55))).toEqual({ status: "closes_soon", note: "Closes 9 PM" });
    expect(check_hours(hours, at(7), at(7, 15))).toEqual({ status: "closed", note: "Closed when you arrive (opens 8 AM)" });
    expect(check_hours(hours, at(22), at(22, 15))).toEqual({ status: "closed", note: "Closed when you arrive (opens 8 AM tomorrow)" });
  });

  it("handles 24/7 and gives unknown for missing or unreadable hours", () => {
    expect(check_hours("24/7", at(3), at(3, 15))).toEqual({ status: "open", note: "Open 24 hours" });
    expect(check_hours(null, at(3), at(3, 15)).status).toBe("unknown");
    expect(check_hours("ask the manager", at(3), at(3, 15)).status).toBe("unknown");
  });
});

describe("gas prices", () => {
  const RESPONSE = {
    places: [
      {
        id: "g1",
        fuelOptions: {
          fuelPrices: [
            { type: "PREMIUM", price: { currencyCode: "USD", units: "3", nanos: 790000000 }, updateTime: "2026-12-07T14:00:00Z" },
            { type: "REGULAR_UNLEADED", price: { currencyCode: "USD", units: "2", nanos: 899000000 }, updateTime: "2026-12-07T14:00:00Z" },
            { type: "DIESEL", price: { currencyCode: "CAD", units: "4" } },
            { type: "LPG", price: { currencyCode: "USD", units: "1" } },
          ],
        },
      },
    ],
  };

  it("keeps US dollar prices, Regular first", () => {
    expect(parse_fuel_prices(RESPONSE)).toEqual([
      { label: "Regular", price: 2.899, updated_at: "2026-12-07T14:00:00Z" },
      { label: "Premium", price: 3.79, updated_at: "2026-12-07T14:00:00Z" },
    ]);
    expect(parse_fuel_prices({ places: [] })).toEqual([]);
    expect(parse_fuel_prices(null)).toEqual([]);
  });

  it("asks only for fuelOptions, for the station's name and address near its spot", () => {
    expect(FUEL_FIELD_MASK).toBe("places.id,places.fuelOptions");
    expect(fuel_search_body({ name: "Speedway", address: "1 Fuel Rd", location: { lat: 40, lng: -83 } })).toEqual({
      textQuery: "Speedway, 1 Fuel Rd",
      pageSize: 1,
      locationBias: { circle: { center: { latitude: 40, longitude: -83 }, radius: 150 } },
    });
  });

  it("stops at the daily cap, when turned off, and on errors", async () => {
    const station = { name: "Speedway", address: "1 Fuel Rd", location: { lat: 40, lng: -83 } };
    let calls = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls += 1;
      expect((init.headers as Record<string, string>)["X-Goog-FieldMask"]).toBe(FUEL_FIELD_MASK);
      return new Response(JSON.stringify(RESPONSE), { status: 200 });
    });
    let left = 1;
    const counter = { reserve: async () => left-- > 0 };
    const lookup = create_fuel_price_lookup({ enabled: true, api_key: "k" }, counter);
    expect((await lookup(station))?.[0].price).toBe(2.899);
    expect(await lookup(station)).toBeNull();
    expect(calls).toBe(1);
    expect(await create_fuel_price_lookup({ enabled: false, api_key: "k" }, counter)(station)).toBeNull();
    vi.stubGlobal("fetch", async () => new Response("denied", { status: 403 }));
    expect(await create_fuel_price_lookup({ enabled: true, api_key: "k" }, { reserve: async () => true })(station)).toBeNull();
  });
});

describe("route map", () => {
  const POINTS = [
    { lat: 40.095, lng: -83.061, label: "S" },
    { lat: 40.071, lng: -83.092, label: "1" },
    { lat: 40.033, lng: -83.159, label: "E" },
  ];

  it("flattens route geometry and thins it", () => {
    const line = route_line({ features: [{ geometry: { type: "MultiLineString", coordinates: [[[1, 2], [3, 4]], [[5, 6]]] } }] });
    expect(line).toEqual([[1, 2], [3, 4], [5, 6]]);
    expect(route_line({})).toEqual([]);
    const thinned = thin_line(Array.from({ length: 1000 }, (_, i) => i), 150);
    expect(thinned).toHaveLength(150);
    expect(thinned[0]).toBe(0);
    expect(thinned[149]).toBe(999);
  });

  it("draws the line and a labelled pin per place, or straight lines without a route", () => {
    const body = static_map_body(POINTS, [[-83.061, 40.095], [-83.08, 40.08], [-83.159, 40.033]]);
    expect(body).toMatchObject({ width: 600, height: 300, scaleFactor: 2 });
    const geometries = body.geometries as { value: { lon: number; lat: number }[] }[];
    expect(geometries[0].value).toHaveLength(3);
    expect((body.markers as { text: string }[]).map((marker) => marker.text)).toEqual(["S", "1", "E"]);
    const straight = static_map_body(POINTS, []).geometries as { value: unknown[] }[];
    expect(straight[0].value).toEqual(POINTS.map((p) => ({ lon: p.lng, lat: p.lat })));
  });

  it("routes, then posts the map and returns a data URL without logging the key", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input));
      urls.push(`${url.origin}${url.pathname}`);
      if (url.pathname === "/v1/routing") {
        expect(url.searchParams.get("waypoints")).toBe("40.095,-83.061|40.071,-83.092|40.033,-83.159");
        return new Response(JSON.stringify({ features: [{ geometry: { type: "LineString", coordinates: [[-83.061, 40.095], [-83.159, 40.033]] } }] }));
      }
      expect(init?.method).toBe("POST");
      return new Response(new Uint8Array([255, 216, 255]), { headers: { "Content-Type": "image/jpeg" } });
    });
    expect(await render_route_map("secret-key", POINTS)).toBe("data:image/jpeg;base64,/9j/");
    expect(urls).toEqual(["https://api.geoapify.com/v1/routing", "https://maps.geoapify.com/v1/staticmap"]);
    expect(JSON.stringify(logged)).not.toContain("secret-key");
  });

  it("still draws a map when routing fails", async () => {
    vi.stubGlobal("fetch", async (input: URL | string) => {
      if (String(input).includes("/v1/routing")) {
        return new Response("down", { status: 500 });
      }
      return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/jpeg" } });
    });
    expect(await render_route_map("secret-key", POINTS)).toMatch(/^data:image\/jpeg;base64,/);
  });
});

describe("validation for the new inputs", () => {
  it("accepts a round trip end", () => {
    expect(validate_end({ kind: "start" })).toEqual({ kind: "start" });
  });

  it("checks the departure", () => {
    const now = Date.UTC(2026, 11, 7, 15);
    expect(validate_departure(undefined, now)).toBeUndefined();
    expect(validate_departure({ epoch_ms: now, time_zone: "America/New_York", dwell_minutes: 15.4 }, now)).toEqual({
      epoch_ms: now,
      time_zone: "America/New_York",
      dwell_minutes: 15,
    });
    expect(() => validate_departure({ epoch_ms: now + 3 * 86_400_000, time_zone: "America/New_York", dwell_minutes: 15 }, now)).toThrow(ValidationError);
    expect(() => validate_departure({ epoch_ms: now, time_zone: "Mars/Olympus", dwell_minutes: 15 }, now)).toThrow(ValidationError);
    expect(() => validate_departure({ epoch_ms: now, time_zone: "UTC", dwell_minutes: 500 }, now)).toThrow(ValidationError);
  });

  it("checks map points", () => {
    expect(validate_map_points({ points: [{ lat: 40, lng: -83, label: "S" }, { lat: 40.1, lng: -83.1, label: "E" }] })).toHaveLength(2);
    expect(() => validate_map_points({ points: [{ lat: 40, lng: -83, label: "S" }] })).toThrow(ValidationError);
    expect(() => validate_map_points({ points: [{ lat: 40, lng: -83, label: "S" }, { lat: 91, lng: 0, label: "E" }] })).toThrow(ValidationError);
    expect(() => validate_map_points({ points: [{ lat: 40, lng: -83, label: "<b>" }, { lat: 40, lng: -83, label: "E" }] })).toThrow(ValidationError);
  });
});

describe("Geoapify category search and opening hours", () => {
  it("searches by category without a name filter and reads opening hours", async () => {
    const calls: URL[] = [];
    vi.stubGlobal("fetch", async (input: URL | string) => {
      calls.push(new URL(String(input)));
      return new Response(
        JSON.stringify({
          type: "FeatureCollection",
          features: [
            { properties: { place_id: "g1", name: "Speedway", lat: 40.06, lon: -83.1, opening_hours: "24/7" } },
            { properties: { place_id: "g2", name: "Speedway", lat: 40.0601, lon: -83.1001 } },
          ],
        }),
      );
    });
    const category = find_stop_category("gas")!;
    const result = await create_geoapify_provider("k").find_category(category, { lat: 40.05, lng: -83.1 }, 15000, 20);
    expect(calls[0].searchParams.get("categories")).toBe("service.vehicle.fuel");
    expect(calls[0].searchParams.has("name")).toBe(false);
    expect(result.places.map((place) => place.id)).toEqual(["g1"]);
    expect(result.places[0].opening_hours).toBe("24/7");
  });

  it("falls back to the raw opening_hours tag", () => {
    const place = to_geoapify_place({ place_id: "t", name: "Target", lat: 40, lon: -83, datasource: { raw: { opening_hours: "Mo-Su 08:00-22:00" } } });
    expect(place?.opening_hours).toBe("Mo-Su 08:00-22:00");
  });
});
