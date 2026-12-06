import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-functions", () => ({ logger: { error: vi.fn(), info: vi.fn() } }));

import { ENDPOINT_FIELD_MASK, ROUTE_MATRIX_URL, STOP_FIELD_MASK } from "../src/config";
import { GOOGLE_MATRIX_BILLING, pair_key } from "../src/matrix_plan";
import { create_google_provider, to_google_waypoint } from "../src/providers/google_provider";

const API_KEY = "test-google-key-456";

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function json_response(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

describe("to_google_waypoint", () => {
  it("prefers the Google place ID and falls back to coordinates", () => {
    expect(to_google_waypoint({ id: "a", location: { lat: 1, lng: 2 }, google_place_id: "pid" })).toEqual({
      kind: "place_id",
      place_id: "pid",
    });
    expect(to_google_waypoint({ id: "a", location: { lat: 1, lng: 2 }, google_place_id: null })).toEqual({
      kind: "lat_lng",
      lat: 1,
      lng: 2,
    });
    expect(() => to_google_waypoint({ id: "a", location: null, google_place_id: null })).toThrow();
  });
});

describe("create_google_provider", () => {
  let calls: Call[];
  let responses: Response[];

  beforeEach(() => {
    calls = [];
    responses = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(String(init.body)),
      });
      return responses.shift() as Response;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("describes itself", () => {
    const provider = create_google_provider(API_KEY);
    expect(provider.provider_name).toBe("google");
    expect(provider.has_google_place_ids).toBe(true);
    expect(provider.matrix_billing).toBe(GOOGLE_MATRIX_BILLING);
    expect(provider.attribution).toEqual([{ label: "Google Maps", url: null }]);
  });

  it("geocodes with a one-result Text Search, as before", async () => {
    responses.push(
      json_response({
        places: [
          { id: "pid_1", displayName: { text: "Thims Ct" }, formattedAddress: "Thims Ct, Hilliard, OH", location: { latitude: 40, longitude: -83 } },
        ],
      }),
    );
    const place = await create_google_provider(API_KEY).geocode("Thims Ct, Hilliard, OH", { lat: 1, lng: 1 });
    expect(place).toEqual({
      id: "pid_1",
      name: "Thims Ct",
      address: "Thims Ct, Hilliard, OH",
      location: { lat: 40, lng: -83 },
      business_status: null,
    });
    expect(calls[0].body).toEqual({ textQuery: "Thims Ct, Hilliard, OH", pageSize: 1 });
    expect(calls[0].headers["X-Goog-FieldMask"]).toBe(ENDPOINT_FIELD_MASK);
  });

  it("finds branches with a location-biased Text Search, as before", async () => {
    responses.push(json_response({ places: [] }));
    await create_google_provider(API_KEY).find_branches("Target", { lat: 40, lng: -83 }, 15000, 5);
    expect(calls[0].body).toEqual({
      textQuery: "Target",
      pageSize: 5,
      locationBias: { circle: { center: { latitude: 40, longitude: -83 }, radius: 15000 } },
    });
    expect(calls[0].headers["X-Goog-FieldMask"]).toBe(STOP_FIELD_MASK);
  });

  it("runs every matrix request and maps indexes back to pair keys", async () => {
    responses.push(
      json_response([
        { originIndex: 0, destinationIndex: 0, duration: "100s", distanceMeters: 1000, condition: "ROUTE_EXISTS" },
        { originIndex: 0, destinationIndex: 1, duration: "200s", distanceMeters: 2000, condition: "ROUTE_EXISTS" },
      ]),
      json_response([{ originIndex: 1, destinationIndex: 0, condition: "ROUTE_NOT_FOUND" }]),
    );
    const provider = create_google_provider(API_KEY);
    const legs = await provider.route_matrix([
      {
        origins: [{ id: "start", location: { lat: 40, lng: -83 }, google_place_id: null }],
        destinations: [
          { id: "a1", location: null, google_place_id: "pid_a1" },
          { id: "b1", location: null, google_place_id: "pid_b1" },
        ],
      },
      {
        origins: [
          { id: "a1", location: null, google_place_id: "pid_a1" },
          { id: "a2", location: null, google_place_id: "pid_a2" },
        ],
        destinations: [{ id: "end", location: null, google_place_id: "pid_end" }],
      },
    ]);
    expect(legs.get(pair_key("start", "a1"))).toEqual({ seconds: 100, meters: 1000 });
    expect(legs.get(pair_key("start", "b1"))).toEqual({ seconds: 200, meters: 2000 });
    expect(legs.get(pair_key("a2", "end"))).toBeNull();
    // Not in the response at all: also no route.
    expect(legs.get(pair_key("a1", "end"))).toBeNull();
    expect(calls.map((call) => call.url)).toEqual([ROUTE_MATRIX_URL, ROUTE_MATRIX_URL]);
    expect(calls[0].body.origins).toEqual([
      { waypoint: { location: { latLng: { latitude: 40, longitude: -83 } } } },
    ]);
    expect(calls[1].body.destinations).toEqual([{ waypoint: { placeId: "pid_end" } }]);
    expect(provider.usage()).toEqual({
      geocode_requests: 0,
      place_search_requests: 0,
      matrix_requests: 2,
      matrix_elements: 4,
      credits: null,
    });
  });
});
