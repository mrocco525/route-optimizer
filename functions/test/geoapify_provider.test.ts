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

import { GEOAPIFY_BRANCH_CATEGORIES, GEOAPIFY_BROAD_CATEGORIES, GEOAPIFY_CATERING_CATEGORIES, MAP_TIMEOUT_MS } from "../src/config";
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
    // Store categories first, then cafes and fast food in a parallel request.
    responses.push(json_response(fixture("geoapify_places_target.json")), json_response({ type: "FeatureCollection", features: [] }));
    const provider = create_geoapify_provider(API_KEY);
    const result = await provider.find_branches("target", { lat: 40.05, lng: -83.1 }, 15000.4, 20);
    expect(result.path).toBe("category");
    expect(result.places.map((place) => place.id)).toEqual(["51target0001", "51target0002"]);
    const params = calls[0].url.searchParams;
    expect(`${calls[0].url.origin}${calls[0].url.pathname}`).toBe("https://api.geoapify.com/v2/places");
    expect(params.get("name")).toBe("target");
    expect(params.get("categories")).toBe(GEOAPIFY_BRANCH_CATEGORIES);
    expect(params.get("filter")).toBe("circle:-83.1,40.05,15000");
    expect(params.get("bias")).toBe("proximity:-83.1,40.05");
    expect(params.get("limit")).toBe("20");
    expect(calls).toHaveLength(2);
    expect(calls[1].url.searchParams.get("categories")).toBe(GEOAPIFY_CATERING_CATEGORIES);
    expect(calls[1].url.searchParams.get("name")).toBe("target");
  });

  // ---- The parallel fallback: address lookup and broad category start together ----

  type Responder = (call: Call) => Promise<Response>;

  /** Routes each request by kind: the specific-category search, the broad search or the address lookup. */
  function route_by_kind(handlers: { category: Responder; broad: Responder; address: Responder }): void {
    vi.stubGlobal("fetch", (input: URL | string, init: RequestInit) => {
      const call = { url: new URL(String(input)), init };
      calls.push(call);
      if (call.url.pathname === "/v1/geocode/search") {
        return handlers.address(call);
      }
      const categories = call.url.searchParams.get("categories");
      return categories === GEOAPIFY_BROAD_CATEGORIES ? handlers.broad(call) : handlers.category(call);
    });
  }

  /** Never answers until the request is aborted, like a slow broad search. */
  function hang_until_aborted(call: Call): Promise<Response> {
    return new Promise((_resolve, reject) => {
      call.init.signal?.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    });
  }

  const empty_places = async () => json_response({ type: "FeatureCollection", features: [] });
  const COSTCO_NEAR = { place_id: "near", name: "Costco Wholesale", address_line1: "Costco Wholesale", address_line2: "1 Rd, Columbus, OH", lat: 40.06, lon: -83.1 };

  it("takes the address result first and cancels the slow broad search", async () => {
    route_by_kind({
      category: empty_places,
      broad: hang_until_aborted,
      address: async () =>
        json_response({
          results: [
            COSTCO_NEAR,
            { place_id: "far", name: "Costco Wholesale", address_line1: "Costco Wholesale", address_line2: "9 Rd, Cleveland, OH", lat: 41.5, lon: -81.7 },
            { place_id: "other", name: "Costa Coffee", lat: 40.05, lon: -83.1 },
          ],
        }),
    });
    const provider = create_geoapify_provider(API_KEY);
    const result = await provider.find_branches("Costco", { lat: 40.05, lng: -83.1 }, 20000, 20);
    expect(result).toMatchObject({ path: "address" });
    expect(result.places.map((place) => place.id)).toEqual(["near"]);

    const address = calls.find((call) => call.url.pathname === "/v1/geocode/search")!;
    expect(address.url.searchParams.get("text")).toBe("Costco");
    expect(address.url.searchParams.get("limit")).toBe("5");
    expect(address.url.searchParams.get("bias")).toBe("proximity:-83.1,40.05");
    const broad = calls.find((call) => call.url.searchParams.get("categories") === GEOAPIFY_BROAD_CATEGORIES)!;
    expect(broad.url.searchParams.get("name")).toBe("Costco");
    expect(broad.init.signal?.aborted).toBe(true);
    // The cancelled search is not logged as a failure.
    expect(logged).toHaveLength(0);
  });

  it("starts the address lookup and the broad search at the same time", async () => {
    let release_address: (() => void) | null = null;
    route_by_kind({
      category: empty_places,
      broad: async () => json_response(fixture("geoapify_places_target.json")),
      address: () =>
        new Promise((resolve) => {
          release_address = () => resolve(json_response({ results: [] }));
        }),
    });
    const provider = create_geoapify_provider(API_KEY);
    const pending = provider.find_branches("Target", { lat: 40.05, lng: -83.1 }, 20000, 20);
    // Two step-1 requests (stores, cafes and fast food), then the address lookup and the broad search.
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    expect(release_address).not.toBeNull();
    release_address!();
    const result = await pending;
    expect(result.path).toBe("broad");
    expect(result.places.map((place) => place.id)).toEqual(["51target0001", "51target0002"]);
  });

  it("waits for the broad search when the address lookup finds nothing in the circle", async () => {
    route_by_kind({
      category: empty_places,
      address: async () => json_response({ results: [{ place_id: "polaris", name: "Costco", lat: 40.15, lon: -82.99 }] }),
      broad: async () =>
        json_response({
          type: "FeatureCollection",
          features: [
            { properties: { place_id: "plain_city", name: "Costco", address_line1: "Costco", address_line2: "7300 Dublin-Plain City Road, Plain City, OH 43064", lat: 40.1, lon: -83.22 } },
          ],
        }),
    });
    const provider = create_geoapify_provider(API_KEY);
    const result = await provider.find_branches("Costco", { lat: 40.0334, lng: -83.1588 }, 15000, 20);
    expect(result.path).toBe("broad");
    expect(result.places.map((place) => place.id)).toEqual(["plain_city"]);
    expect(calls).toHaveLength(4);
    expect(provider.usage()).toMatchObject({ place_search_requests: 3, geocode_requests: 1, credits: 4 });
  });

  it("uses the broad search when the address lookup fails, and fails only when both fail", async () => {
    route_by_kind({
      category: empty_places,
      address: async () => new Response("oops", { status: 500 }),
      broad: async () => json_response(fixture("geoapify_places_target.json")),
    });
    const found = await create_geoapify_provider(API_KEY).find_branches("Target", { lat: 40.05, lng: -83.1 }, 20000, 20);
    expect(found.path).toBe("broad");

    route_by_kind({
      category: empty_places,
      address: async () => new Response("oops", { status: 500 }),
      broad: async () => new Response("down", { status: 503 }),
    });
    await expect(
      create_geoapify_provider(API_KEY).find_branches("Target", { lat: 40.05, lng: -83.1 }, 20000, 20),
    ).rejects.toBeInstanceOf(MapApiError);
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

  // ---- Brand fields and store aliases ----

  it("keeps places whose OpenStreetMap brand or brand:wikidata matches, even when the name doesn't", async () => {
    responses.push(
      json_response({
        type: "FeatureCollection",
        features: [
          { properties: { place_id: "k1", name: "Kohls", lat: 40.06, lon: -83.1, datasource: { raw: { brand: "Kohl's" } } } },
          { properties: { place_id: "k2", name: "Store #812", lat: 40.2, lon: -83.3, datasource: { raw: { "brand:wikidata": "Q967265" } } } },
          { properties: { place_id: "x1", name: "Kohl's Optical", lat: 40.07, lon: -83.2, datasource: { raw: { brand: "Optical World" } } } },
        ],
      }),
      json_response({ type: "FeatureCollection", features: [] }),
    );
    const result = await create_geoapify_provider(API_KEY).find_branches("Kohl's", { lat: 40.05, lng: -83.1 }, 30000, 20);
    expect(result.places.map((place) => place.id)).toEqual(["k1", "k2"]);
    expect(result.places[0]).toMatchObject({ brand: "Kohl's" });
    expect(result.places[1]).toMatchObject({ brand_wikidata: "Q967265" });
    expect(calls[0].url.searchParams.get("name")).toBe("Kohl's");
  });
});

describe("to_geoapify_place brand fields", () => {
  it("reads brand and brand:wikidata from datasource.raw, and leaves them out when missing", () => {
    const place = to_geoapify_place({
      place_id: "t1",
      name: "T.J. Maxx",
      lat: 40,
      lon: -83,
      datasource: { raw: { brand: " T.J. Maxx ", "brand:wikidata": "Q10860683" } },
    });
    expect(place).toMatchObject({ brand: "T.J. Maxx", brand_wikidata: "Q10860683" });
    const plain = to_geoapify_place({ place_id: "t2", name: "Corner Shop", lat: 40, lon: -83 });
    expect(plain?.brand).toBeUndefined();
    expect(plain?.brand_wikidata).toBeUndefined();
  });
});

describe("find_branches with alias spellings (docs/diagnosis_7brew.md)", () => {
  it("sends every 7 Brew spelling, searches cafes and fast food, keeps '7 Brew Coffee' next to '7-Brew' and times the step", async () => {
    const names: string[] = [];
    const categories: string[] = [];
    vi.stubGlobal("fetch", async (input: URL | string) => {
      const url = new URL(String(input));
      const name = url.searchParams.get("name") ?? "";
      names.push(name);
      categories.push(url.searchParams.get("categories") ?? "");
      // Geoapify's name filter is a literal substring match: "7 Brew" doesn't find "7-Brew".
      const features =
        name === "7 Brew"
          ? [{ properties: { place_id: "high", name: "7 Brew Coffee", lat: 40.0056, lon: -83.009 } }]
          : name === "7-Brew"
            ? [{ properties: { place_id: "polaris", name: "7-Brew", lat: 40.1342, lon: -83.0162, datasource: { raw: { "brand:wikidata": "Q131838275" } } } }]
            : [];
      return json_response({ type: "FeatureCollection", features });
    });
    const result = await create_geoapify_provider(API_KEY).find_branches("7 Brew", { lat: 40.0546, lng: -83.124 }, 15000, 20);
    // Each spelling goes once with the store categories and once with cafes and fast food.
    expect(names.sort()).toEqual(["7 Brew", "7 Brew", "7-Brew", "7-Brew", "7Brew", "7Brew"]);
    expect(categories.filter((sent) => sent === GEOAPIFY_BRANCH_CATEGORIES)).toHaveLength(3);
    expect(categories.filter((sent) => sent === GEOAPIFY_CATERING_CATEGORIES)).toHaveLength(3);
    expect(GEOAPIFY_BRANCH_CATEGORIES).not.toContain("catering");
    expect(result.path).toBe("category");
    expect(result.places.map((place) => place.id).sort()).toEqual(["high", "polaris"]);
    expect(result.steps?.map((step) => step.step)).toEqual(["category"]);
    expect(result.steps?.[0].ms).toBeGreaterThanOrEqual(0);
  });

  it("finds OpenStreetMap's 'TJ Maxx' for T.J. Maxx", async () => {
    vi.stubGlobal("fetch", async (input: URL | string) => {
      const name = new URL(String(input)).searchParams.get("name");
      const features = name === "TJ Maxx" ? [{ properties: { place_id: "tj1", name: "TJ Maxx", lat: 40.06, lon: -83.1 } }] : [];
      return json_response({ type: "FeatureCollection", features });
    });
    const result = await create_geoapify_provider(API_KEY).find_branches("T.J. Maxx", { lat: 40.05, lng: -83.1 }, 15000, 20);
    expect(result.places.map((place) => place.id)).toEqual(["tj1"]);
  });
});

describe("find_branches when one of its parallel requests fails", () => {
  it("keeps what the other spellings and categories found", async () => {
    vi.stubGlobal("fetch", async (input: URL | string) => {
      const url = new URL(String(input));
      if (url.searchParams.get("name") === "7Brew") {
        const error = new Error("timed out");
        error.name = "TimeoutError";
        throw error;
      }
      const features =
        url.searchParams.get("name") === "7 Brew" && url.searchParams.get("categories") === GEOAPIFY_CATERING_CATEGORIES
          ? [{ properties: { place_id: "cemetery", name: "7 Brew Coffee", lat: 40.0328, lon: -83.1304 } }]
          : [];
      return json_response({ type: "FeatureCollection", features });
    });
    const result = await create_geoapify_provider(API_KEY).find_branches("7 Brew", { lat: 40.0546, lng: -83.124 }, 15000, 20);
    expect(result.path).toBe("category");
    expect(result.places.map((place) => place.id)).toEqual(["cemetery"]);
  });

  it("fails only when every request failed", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    await expect(create_geoapify_provider(API_KEY).find_branches("7 Brew", { lat: 40.05, lng: -83.1 }, 15000, 20)).rejects.toBeInstanceOf(MapApiError);
  });
});
