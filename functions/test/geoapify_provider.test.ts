import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged: unknown[] = [];
vi.mock("firebase-functions", () => ({
  logger: {
    error: (...args: unknown[]) => logged.push(args),
    info: (...args: unknown[]) => logged.push(args),
  },
}));

import { GEOAPIFY_BRANCH_CATEGORIES, GEOAPIFY_BROAD_CATEGORIES, MAP_TIMEOUT_MS } from "../src/config";
import { MapApiError } from "../src/map_api_error";
import { pair_key } from "../src/matrix_plan";
import {
  create_geoapify_provider,
  parse_geocode_response,
  parse_matrix_response,
  parse_places_response,
  redact_api_key,
  to_geoapify_place,
} from "../src/providers/geoapify_provider";
import type { ProviderMatrixRequest } from "../src/providers/types";

const API_KEY = "test-geoapify-key-123";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, "fixtures", name), "utf8"));
}

const MATRIX_REQUEST: ProviderMatrixRequest = {
  origins: [
    { id: "start", location: { lat: 40.0952, lng: -83.0612 }, google_place_id: null },
    { id: "a1", location: { lat: 40.0289, lng: -83.1349 }, google_place_id: null },
  ],
  destinations: [
    { id: "b1", location: { lat: 40.0712, lng: -83.0921 }, google_place_id: null },
    { id: "end", location: { lat: 40.0334, lng: -83.1588 }, google_place_id: null },
  ],
};

describe("parse_places_response", () => {
  it("reads name, street address, location and place ID, and skips features without an ID", () => {
    const places = parse_places_response(fixture("geoapify_places_target.json"));
    expect(places).toHaveLength(4);
    expect(places[1]).toEqual({
      id: "51target0001",
      name: "Target",
      address: "3600 Park Mill Run Drive, Hilliard, OH 43026",
      location: { lat: 40.0289, lng: -83.1349 },
      business_status: null,
    });
  });

  it("returns nothing for an unexpected shape", () => {
    expect(parse_places_response({})).toEqual([]);
    expect(parse_places_response(null)).toEqual([]);
  });
});

describe("parse_geocode_response", () => {
  it("uses the full formatted address for a plain address", () => {
    const [place] = parse_geocode_response(fixture("geoapify_geocode_address.json"));
    expect(place).toEqual({
      id: "51crownplaza0001",
      name: "2060 Crown Plaza Drive",
      address: "2060 Crown Plaza Drive, Columbus, OH 43235",
      location: { lat: 40.0952, lng: -83.0612 },
      business_status: null,
    });
  });

  it("returns nothing when there are no results", () => {
    expect(parse_geocode_response({ results: [] })).toEqual([]);
    expect(parse_geocode_response("nope")).toEqual([]);
  });
});

describe("to_geoapify_place", () => {
  it("leaves the location null when coordinates are missing", () => {
    expect(to_geoapify_place({ place_id: "x", name: "Kroger", formatted: "Kroger" })?.location).toBeNull();
  });
});

describe("parse_matrix_response", () => {
  it("keys costs by pair and treats null cells as missing legs", () => {
    const legs = parse_matrix_response(fixture("geoapify_matrix.json"), MATRIX_REQUEST);
    expect(legs.get(pair_key("start", "b1"))).toEqual({ seconds: 512.4, meters: 4821 });
    expect(legs.get(pair_key("start", "end"))).toEqual({ seconds: 1004, meters: 13650 });
    expect(legs.get(pair_key("a1", "b1"))).toBeNull();
    expect(legs.get(pair_key("a1", "end"))).toBeNull();
  });

  it("throws a MapApiError for an unexpected shape", () => {
    expect(() => parse_matrix_response({}, MATRIX_REQUEST)).toThrow(MapApiError);
  });
});

describe("redact_api_key", () => {
  it("removes the key from text", () => {
    expect(redact_api_key(`https://api.geoapify.com/v1/x?text=a&apiKey=${API_KEY}&b=1`)).not.toContain(API_KEY);
  });
});

// ---- Requests, with fetch stubbed ----

interface Call {
  url: URL;
  init: RequestInit;
}

function json_response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("create_geoapify_provider", () => {
  let calls: Call[];
  let responses: Response[];

  beforeEach(() => {
    calls = [];
    responses = [];
    logged.length = 0;
    vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit) => {
      calls.push({ url: new URL(String(input)), init });
      const next = responses.shift();
      if (!next) {
        throw new Error("No stubbed response left");
      }
      return next;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("geocodes with text, proximity bias, US filter, JSON format and limit 1", async () => {
    responses.push(json_response(fixture("geoapify_geocode_address.json")));
    const provider = create_geoapify_provider(API_KEY);
    const place = await provider.geocode("2060 Crown Plaza Dr", { lat: 40.1, lng: -83.05 });
    expect(place?.id).toBe("51crownplaza0001");
    const params = calls[0].url.searchParams;
    expect(`${calls[0].url.origin}${calls[0].url.pathname}`).toBe("https://api.geoapify.com/v1/geocode/search");
    expect(params.get("text")).toBe("2060 Crown Plaza Dr");
    expect(params.get("bias")).toBe("proximity:-83.05,40.1");
    expect(params.get("filter")).toBe("countrycode:us");
    expect(params.get("format")).toBe("json");
    expect(params.get("limit")).toBe("1");
    expect(params.get("apiKey")).toBe(API_KEY);
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(provider.usage()).toMatchObject({ geocode_requests: 1, credits: 1 });
  });

  it("leaves out the bias when none is known", async () => {
    responses.push(json_response({ results: [] }));
    const provider = create_geoapify_provider(API_KEY);
    expect(await provider.geocode("Nowhere", null)).toBeNull();
    expect(calls[0].url.searchParams.has("bias")).toBe(false);
  });

  it("searches places by name in a circle and keeps exact name matches only", async () => {
    responses.push(json_response(fixture("geoapify_places_target.json")));
    const provider = create_geoapify_provider(API_KEY);
    const branches = await provider.find_branches("target", { lat: 40.05, lng: -83.1 }, 15000.4, 20);
    expect(branches.map((place) => place.id)).toEqual(["51target0001", "51target0002"]);
    const params = calls[0].url.searchParams;
    expect(`${calls[0].url.origin}${calls[0].url.pathname}`).toBe("https://api.geoapify.com/v2/places");
    expect(params.get("name")).toBe("target");
    expect(params.get("categories")).toBe(GEOAPIFY_BRANCH_CATEGORIES);
    expect(params.get("filter")).toBe("circle:-83.1,40.05,15000");
    expect(params.get("bias")).toBe("proximity:-83.1,40.05");
    expect(params.get("limit")).toBe("20");
    expect(calls).toHaveLength(1);
  });

  it("retries once with geocoding inside the circle when no name matches", async () => {
    responses.push(json_response({ type: "FeatureCollection", features: [] }));
    responses.push(
      json_response({
        results: [
          { place_id: "near", name: "Costco Wholesale", address_line1: "Costco Wholesale", address_line2: "1 Rd, Columbus, OH", lat: 40.06, lon: -83.1 },
          { place_id: "far", name: "Costco Wholesale", address_line1: "Costco Wholesale", address_line2: "9 Rd, Cleveland, OH", lat: 41.5, lon: -81.7 },
          { place_id: "other", name: "Costa Coffee", lat: 40.05, lon: -83.1 },
        ],
      }),
    );
    const provider = create_geoapify_provider(API_KEY);
    const branches = await provider.find_branches("Costco", { lat: 40.05, lng: -83.1 }, 20000, 20);
    expect(branches.map((place) => place.id)).toEqual(["near"]);
    expect(calls).toHaveLength(2);
    const retry = calls[1].url.searchParams;
    expect(retry.get("text")).toBe("Costco");
    expect(retry.get("limit")).toBe("5");
    expect(retry.get("bias")).toBe("proximity:-83.1,40.05");
    expect(provider.usage()).toMatchObject({ place_search_requests: 1, geocode_requests: 1, credits: 2 });
  });

  it("falls back to the broad category when the specific search and the geocoding retry both miss", async () => {
    responses.push(json_response({ type: "FeatureCollection", features: [] }));
    responses.push(
      json_response({
        results: [{ place_id: "polaris", name: "Costco", lat: 40.15, lon: -82.99 }],
      }),
    );
    responses.push(
      json_response({
        type: "FeatureCollection",
        features: [
          { properties: { place_id: "plain_city", name: "Costco", address_line1: "Costco", address_line2: "7300 Dublin-Plain City Road, Plain City, OH 43064", lat: 40.1, lon: -83.22 } },
        ],
      }),
    );
    const provider = create_geoapify_provider(API_KEY);
    const branches = await provider.find_branches("Costco", { lat: 40.0334, lng: -83.1588 }, 15000, 20);
    expect(branches.map((place) => place.id)).toEqual(["plain_city"]);
    expect(calls).toHaveLength(3);
    expect(calls[0].url.searchParams.get("categories")).toBe(GEOAPIFY_BRANCH_CATEGORIES);
    expect(calls[2].url.searchParams.get("categories")).toBe(GEOAPIFY_BROAD_CATEGORIES);
    expect(calls[2].url.searchParams.get("name")).toBe("Costco");
    expect(provider.usage()).toMatchObject({ place_search_requests: 2, geocode_requests: 1, credits: 3 });
  });

  it("posts the matrix with drive mode, free-flow traffic and [lon, lat] locations, one request at a time", async () => {
    responses.push(json_response(fixture("geoapify_matrix.json")));
    const provider = create_geoapify_provider(API_KEY);
    const legs = await provider.route_matrix([MATRIX_REQUEST]);
    expect(legs.get(pair_key("start", "b1"))).toEqual({ seconds: 512.4, meters: 4821 });
    expect(calls[0].init.method).toBe("POST");
    expect(`${calls[0].url.origin}${calls[0].url.pathname}`).toBe("https://api.geoapify.com/v1/routematrix");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toEqual({
      mode: "drive",
      traffic: "free_flow",
      sources: [{ location: [-83.0612, 40.0952] }, { location: [-83.1349, 40.0289] }],
      targets: [{ location: [-83.0921, 40.0712] }, { location: [-83.1588, 40.0334] }],
    });
    expect(body.units).toBeUndefined();
    expect(provider.usage()).toMatchObject({ matrix_requests: 1, matrix_elements: 4, credits: 4 });
  });

  it("throws a MapApiError on an HTTP error and never logs the key", async () => {
    responses.push(new Response(`{"message":"Invalid apiKey=${API_KEY}"}`, { status: 401 }));
    const provider = create_geoapify_provider(API_KEY);
    await expect(provider.geocode("x", null)).rejects.toBeInstanceOf(MapApiError);
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain(API_KEY);
  });

  it("throws a MapApiError when the request fails or times out", async () => {
    vi.stubGlobal("fetch", async () => {
      const error = new Error(`timed out calling ?apiKey=${API_KEY}`);
      error.name = "TimeoutError";
      throw error;
    });
    const provider = create_geoapify_provider(API_KEY);
    await expect(provider.geocode("x", null)).rejects.toBeInstanceOf(MapApiError);
    expect(JSON.stringify(logged)).toContain(`${MAP_TIMEOUT_MS} ms`);
    expect(JSON.stringify(logged)).not.toContain(API_KEY);
  });
});
