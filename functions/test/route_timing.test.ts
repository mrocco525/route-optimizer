import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged: unknown[] = [];
vi.mock("firebase-functions", () => ({
  logger: {
    error: (...args: unknown[]) => logged.push(args),
    info: (...args: unknown[]) => logged.push(args),
  },
}));

import { COMPUTE_ROUTES_FIELD_MASK, COMPUTE_ROUTES_URL, GOOGLE_TIMING_TIMEOUT_MS } from "../src/config";
import { MapApiError } from "../src/map_api_error";
import {
  compute_routes_body,
  create_google_route_timer,
  pad_seconds,
  parse_compute_routes_response,
  parse_time_factor,
  time_route_with_google,
  type RouteTiming,
  type TimingCounter,
  type TimingPoint,
} from "../src/route_timing";
import { create_firestore_timing_counter, next_timing_count } from "../src/usage_limits";

const API_KEY = "test-google-key-789";

const POINTS: TimingPoint[] = [
  { location: { lat: 40.095, lng: -83.061 }, google_place_id: null },
  { location: { lat: 40.071, lng: -83.092 }, google_place_id: null },
  { location: { lat: 40.099, lng: -83.065 }, google_place_id: null },
  { location: { lat: 40.033, lng: -83.159 }, google_place_id: null },
];

const RESPONSE = {
  routes: [
    {
      duration: "1620s",
      distanceMeters: 15450,
      legs: [
        { duration: "600s", distanceMeters: 5000 },
        { duration: "420s", distanceMeters: 3450 },
        { duration: "600s", distanceMeters: 7000 },
      ],
    },
  ],
};

describe("compute_routes_body", () => {
  it("sends start, stops in order as intermediates, then end, driving without traffic", () => {
    expect(compute_routes_body(POINTS)).toEqual({
      origin: { location: { latLng: { latitude: 40.095, longitude: -83.061 } } },
      destination: { location: { latLng: { latitude: 40.033, longitude: -83.159 } } },
      intermediates: [
        { location: { latLng: { latitude: 40.071, longitude: -83.092 } } },
        { location: { latLng: { latitude: 40.099, longitude: -83.065 } } },
      ],
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_UNAWARE",
    });
  });

  it("leaves out intermediates for a two-point route and uses Google place IDs when present", () => {
    const body = compute_routes_body([
      { location: null, google_place_id: "pid_start" },
      { location: { lat: 1, lng: 2 }, google_place_id: null },
    ]);
    expect(body.intermediates).toBeUndefined();
    expect(body.origin).toEqual({ placeId: "pid_start" });
  });

  it("needs a start and an end", () => {
    expect(() => compute_routes_body([POINTS[0]])).toThrow();
  });
});

describe("parse_compute_routes_response", () => {
  it("reads the total and every leg", () => {
    expect(parse_compute_routes_response(RESPONSE, 3)).toEqual({
      total_seconds: 1620,
      total_meters: 15450,
      legs: [
        { seconds: 600, meters: 5000 },
        { seconds: 420, meters: 3450 },
        { seconds: 600, meters: 7000 },
      ],
    });
  });

  it("rejects no route, a wrong leg count or a leg without a duration", () => {
    expect(() => parse_compute_routes_response({}, 3)).toThrow(MapApiError);
    expect(() => parse_compute_routes_response(RESPONSE, 2)).toThrow(MapApiError);
    const broken = { routes: [{ ...RESPONSE.routes[0], legs: [{}, {}, {}] }] };
    expect(() => parse_compute_routes_response(broken, 3)).toThrow(MapApiError);
  });
});

describe("time_route_with_google", () => {
  let requests: { url: string; init: RequestInit }[];

  beforeEach(() => {
    requests = [];
    logged.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts to computeRoutes with the Essentials field mask and the key in a header", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(JSON.stringify(RESPONSE), { status: 200 });
    });
    const timing = await time_route_with_google(POINTS, API_KEY);
    expect(timing.total_seconds).toBe(1620);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(COMPUTE_ROUTES_URL);
    expect(COMPUTE_ROUTES_URL).toBe("https://routes.googleapis.com/directions/v2:computeRoutes");
    expect(requests[0].init.method).toBe("POST");
    const headers = requests[0].init.headers as Record<string, string>;
    expect(headers["X-Goog-FieldMask"]).toBe(COMPUTE_ROUTES_FIELD_MASK);
    expect(COMPUTE_ROUTES_FIELD_MASK).toBe(
      "routes.duration,routes.distanceMeters,routes.legs.duration,routes.legs.distanceMeters",
    );
    expect(headers["X-Goog-Api-Key"]).toBe(API_KEY);
    expect(JSON.parse(String(requests[0].init.body))).toEqual(compute_routes_body(POINTS));
    expect(requests[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("gives up after 5 seconds", async () => {
    expect(GOOGLE_TIMING_TIMEOUT_MS).toBe(5000);
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const error = new Error("timed out");
          error.name = "TimeoutError";
          reject(error);
        });
      }),
    );
    await expect(time_route_with_google(POINTS, API_KEY, 20)).rejects.toBeInstanceOf(MapApiError);
    expect(JSON.stringify(logged)).toContain("timed out after 20 ms");
    expect(JSON.stringify(logged)).not.toContain(API_KEY);
  });
});

describe("padding", () => {
  it("parses the factor and falls back to 1.35 for bad values", () => {
    expect(parse_time_factor("1.35")).toBe(1.35);
    expect(parse_time_factor(" 1.5 ")).toBe(1.5);
    expect(parse_time_factor("")).toBe(1.35);
    expect(parse_time_factor("fast")).toBe(1.35);
    expect(parse_time_factor("0.5")).toBe(1.35);
    expect(parse_time_factor("9")).toBe(1.35);
    expect(parse_time_factor(undefined)).toBe(1.35);
  });

  it("multiplies seconds", () => {
    expect(pad_seconds(1000, 1.35)).toBe(1350);
  });
});

describe("create_google_route_timer", () => {
  const TIMING: RouteTiming = { total_seconds: 60, total_meters: 100, legs: [{ seconds: 60, meters: 100 }] };
  const always: TimingCounter = { reserve: async () => true };

  it("returns Google's timing when enabled and under the cap", async () => {
    const calls: string[] = [];
    const timer = create_google_route_timer({ enabled: true, api_key: API_KEY }, always, async (_points, key) => {
      calls.push(key);
      return TIMING;
    });
    expect(await timer(POINTS)).toEqual({ source: "google", timing: TIMING });
    expect(calls).toEqual([API_KEY]);
  });

  it("falls back without calling Google when timing is off", async () => {
    const time_route = vi.fn(async () => TIMING);
    const timer = create_google_route_timer({ enabled: false, api_key: API_KEY }, always, time_route);
    expect(await timer(POINTS)).toEqual({ source: "padded", reason: "disabled" });
    expect(time_route).not.toHaveBeenCalled();
  });

  it("falls back without calling Google once the daily cap is reached", async () => {
    const time_route = vi.fn(async () => TIMING);
    const timer = create_google_route_timer(
      { enabled: true, api_key: API_KEY },
      { reserve: async () => false },
      time_route,
    );
    expect(await timer(POINTS)).toEqual({ source: "padded", reason: "daily_cap" });
    expect(time_route).not.toHaveBeenCalled();
  });

  it("falls back when Google or the counter fails", async () => {
    const failing = create_google_route_timer({ enabled: true, api_key: API_KEY }, always, async () => {
      throw new MapApiError("down", 503);
    });
    expect(await failing(POINTS)).toEqual({ source: "padded", reason: "error" });
    const broken_counter = create_google_route_timer(
      { enabled: true, api_key: API_KEY },
      { reserve: async () => Promise.reject(new Error("firestore down")) },
      async () => TIMING,
    );
    expect(await broken_counter(POINTS)).toEqual({ source: "padded", reason: "error" });
  });
});

// ---- Daily cap counter ----

describe("next_timing_count", () => {
  it("adds one until the cap, then stops", () => {
    expect(next_timing_count(undefined, 300)).toBe(1);
    expect(next_timing_count(298, 300)).toBe(299);
    expect(next_timing_count(299, 300)).toBe(300);
    expect(next_timing_count(300, 300)).toBeNull();
    expect(next_timing_count(301, 300)).toBeNull();
    expect(next_timing_count("bad", 300)).toBe(1);
  });
});

/** Just enough of Firestore for one document in one transaction at a time. */
function fake_db() {
  const docs = new Map<string, Record<string, unknown>>();
  const db = {
    docs,
    collection: (collection: string) => ({
      doc: (id: string) => ({ path: `${collection}/${id}` }),
    }),
    runTransaction: async <T>(work: (transaction: unknown) => Promise<T>): Promise<T> =>
      work({
        get: async (ref: { path: string }) => ({ get: (field: string) => docs.get(ref.path)?.[field] }),
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          docs.set(ref.path, { ...(docs.get(ref.path) ?? {}), ...data });
        },
      }),
  };
  return db;
}

describe("create_firestore_timing_counter", () => {
  it("counts calls in usage_daily/{day}.google_timing_calls and stops at the cap", async () => {
    const db = fake_db();
    const day = new Date("2026-12-06T15:00:00Z");
    const counter = create_firestore_timing_counter(db as never, 2, () => day);
    expect(await counter.reserve()).toBe(true);
    expect(await counter.reserve()).toBe(true);
    expect(await counter.reserve()).toBe(false);
    expect(db.docs.get("usage_daily/2026-12-06")?.google_timing_calls).toBe(2);
  });

  it("starts again on a new UTC day", async () => {
    const db = fake_db();
    let now = new Date("2026-12-06T23:59:00Z");
    const counter = create_firestore_timing_counter(db as never, 1, () => now);
    expect(await counter.reserve()).toBe(true);
    expect(await counter.reserve()).toBe(false);
    now = new Date("2026-12-07T00:01:00Z");
    expect(await counter.reserve()).toBe(true);
    expect(db.docs.get("usage_daily/2026-12-07")?.google_timing_calls).toBe(1);
  });
});
