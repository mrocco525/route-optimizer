// find_best_route and get_usage against the Firestore emulator, with every map API call mocked.
// Run with: npm run test:integration:emulator
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ID = process.env.GCLOUD_PROJECT ?? "route-optimizer-32d15";

// Params and secrets are read from process.env when the handler runs, so setting them here (after
// the hoisted imports) is in time. Fake keys: every request goes to fake_fetch.
Object.assign(process.env, {
  GCLOUD_PROJECT: PROJECT_ID,
  MAP_PROVIDER: "geoapify",
  GOOGLE_TIMING: "false",
  GEOAPIFY_TIME_FACTOR: "1.35",
  GOOGLE_TIMING_DAILY_CAP: "300",
  GEOAPIFY_API_KEY: "fake-geoapify-key",
  GOOGLE_MAPS_API_KEY: "fake-google-key",
});

vi.mock("firebase-functions", async (original) => {
  const actual = await original<typeof import("firebase-functions")>();
  return { ...actual, logger: { ...actual.logger, info: () => undefined, error: () => undefined, warn: () => undefined } };
});

import type { CallableRequest } from "firebase-functions/v2/https";
import { getFirestore } from "firebase-admin/firestore";
import { FREE_SEARCHES_PER_MONTH, GLOBAL_DAILY_SEARCH_CAP } from "../src/config";
import * as index from "../src/index";
import { day_key, month_key, resets_on } from "../src/usage_dates";

const FREE = FREE_SEARCHES_PER_MONTH.geoapify;
const REQUEST = {
  start: { kind: "text", text: "2060 Crown Plaza Dr, Columbus, OH 43235" },
  end: { kind: "text", text: "Thims Ct, Hilliard, OH" },
  stops: ["Target", "Whole Foods"],
  keep_order: false,
};

type Auth = CallableRequest["auth"];

function google_user(uid: string): Auth {
  return { uid, token: { firebase: { sign_in_provider: "google.com" } } as never, rawToken: "test" };
}

function call<T>(fn: { run: (request: CallableRequest) => unknown }, data: unknown, auth: Auth): Promise<T> {
  return Promise.resolve(fn.run({ data, auth, rawRequest: {} as never, acceptsStreaming: false } as CallableRequest)) as Promise<T>;
}

// ---- Fake Geoapify ----

let fail_places = false;
let map_calls = 0;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

async function fake_fetch(input: URL | string, init?: RequestInit): Promise<Response> {
  map_calls += 1;
  const url = new URL(String(input));
  if (url.pathname === "/v1/geocode/search") {
    const text = url.searchParams.get("text") ?? "";
    const crown = text.startsWith("2060");
    return json({
      results: [
        {
          place_id: crown ? "p_start" : "p_end",
          formatted: crown ? "2060 Crown Plaza Drive, Columbus, OH 43235" : "Thims Court, Hilliard, OH 43026",
          address_line1: crown ? "2060 Crown Plaza Drive" : "Thims Court",
          lat: crown ? 40.095 : 40.033,
          lon: crown ? -83.061 : -83.159,
        },
      ],
    });
  }
  if (url.pathname === "/v2/places") {
    if (fail_places) {
      return new Response("upstream down", { status: 500 });
    }
    const name = url.searchParams.get("name") ?? "";
    return json({
      type: "FeatureCollection",
      features: [
        { properties: { place_id: `${name}_1`, name, address_line1: name, address_line2: "1 Main St, Hilliard, OH", lat: 40.06, lon: -83.12 } },
        { properties: { place_id: `${name}_2`, name, address_line1: name, address_line2: "2 Main St, Dublin, OH", lat: 40.09, lon: -83.1 } },
      ],
    });
  }
  if (url.pathname === "/v1/routematrix") {
    const body = JSON.parse(String(init?.body)) as { sources: unknown[]; targets: unknown[] };
    return json({
      sources_to_targets: body.sources.map((_, s) =>
        body.targets.map((_, t) => ({ source_index: s, target_index: t, time: 300 + 37 * s + 11 * t, distance: 4000 + 100 * s + 50 * t })),
      ),
    });
  }
  throw new Error(`Unexpected request to ${url.origin}${url.pathname}`);
}

// ---- Firestore helpers ----

async function clear_firestore(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!host) {
    throw new Error("FIRESTORE_EMULATOR_HOST is not set: run through firebase emulators:exec");
  }
  const response = await fetch(`http://${host}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
  if (!response.ok) {
    throw new Error(`Couldn't clear the Firestore emulator: ${response.status}`);
  }
}

async function usage_count(uid: string): Promise<number> {
  const snapshot = await getFirestore().doc(`usage/${uid}`).get();
  return (snapshot.get("search_count") as number | undefined) ?? 0;
}

async function app_count(): Promise<number> {
  const snapshot = await getFirestore().doc(`app_usage/${day_key(new Date())}`).get();
  return (snapshot.get("search_count") as number | undefined) ?? 0;
}

beforeEach(async () => {
  // Clear with the real fetch, then route every other request to the fake.
  await clear_firestore();
  fail_places = false;
  map_calls = 0;
  vi.stubGlobal("fetch", fake_fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function expect_https_error(promise: Promise<unknown>, code: string): Promise<{ details?: unknown; message: string }> {
  try {
    await promise;
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
    return error as { details?: unknown; message: string };
  }
  throw new Error(`Expected an HttpsError ${code}`);
}

describe("sign-in gate", () => {
  it("rejects a call with no auth, and an anonymous token, without calling the map provider", async () => {
    await expect_https_error(call(index.find_best_route, REQUEST, undefined), "unauthenticated");
    const anonymous: Auth = { uid: "anon", token: { firebase: { sign_in_provider: "anonymous" } } as never, rawToken: "test" };
    await expect_https_error(call(index.find_best_route, REQUEST, anonymous), "unauthenticated");
    await expect_https_error(call(index.get_usage, {}, undefined), "unauthenticated");
    await expect_https_error(call(index.reverse_geocode_location, { lat: 40, lng: -83 }, anonymous), "unauthenticated");
    expect(map_calls).toBe(0);
  });
});

describe("monthly limit", () => {
  it(`allows ${FREE} searches counting down to 0, then refuses with the reset date`, async () => {
    const uid = "free_user";
    for (let search = 1; search <= FREE; search += 1) {
      const result = await call<{ searches_left: number | null; resets_on: string }>(index.find_best_route, REQUEST, google_user(uid));
      expect(result.searches_left).toBe(FREE - search);
    }
    const error = await expect_https_error(call(index.find_best_route, REQUEST, google_user(uid)), "resource-exhausted");
    const details = error.details as { searches_left: number; resets_on: string };
    expect(details.searches_left).toBe(0);
    expect(details.resets_on).toBe(resets_on(new Date()));
    expect(details.resets_on).toMatch(/^\d{4}-\d{2}-01$/);
    expect(await usage_count(uid)).toBe(FREE);

    const usage = await call<{ searches_left: number; plan: string }>(index.get_usage, {}, google_user(uid));
    expect(usage).toMatchObject({ searches_left: 0, plan: "free", free_searches_per_month: FREE });
  });

  it("never limits a premium user and returns searches_left null", async () => {
    const uid = "premium_user";
    await getFirestore().doc(`users/${uid}`).set({ plan: "premium" });
    await getFirestore().doc(`usage/${uid}`).set({ month_key: month_key(new Date()), search_count: FREE + 10 });
    const result = await call<{ searches_left: number | null }>(index.find_best_route, REQUEST, google_user(uid));
    expect(result.searches_left).toBeNull();
    const usage = await call<{ searches_left: number | null; plan: string }>(index.get_usage, {}, google_user(uid));
    expect(usage).toMatchObject({ searches_left: null, plan: "premium" });
  });

  it("starts a new month at zero", async () => {
    const uid = "last_month_user";
    await getFirestore().doc(`usage/${uid}`).set({ month_key: "2000-01", search_count: FREE });
    const result = await call<{ searches_left: number }>(index.find_best_route, REQUEST, google_user(uid));
    expect(result.searches_left).toBe(FREE - 1);
    const snapshot = await getFirestore().doc(`usage/${uid}`).get();
    expect(snapshot.get("month_key")).toBe(month_key(new Date()));
    expect(snapshot.get("search_count")).toBe(1);
  });
});

describe("failures and the daily cap", () => {
  it("refunds the monthly count when the map provider fails, but keeps the daily app count", async () => {
    const uid = "unlucky_user";
    await call(index.find_best_route, REQUEST, google_user(uid));
    expect(await usage_count(uid)).toBe(1);
    expect(await app_count()).toBe(1);

    fail_places = true;
    await expect_https_error(call(index.find_best_route, { ...REQUEST, stops: ["Kroger"] }, google_user(uid)), "unavailable");
    expect(await usage_count(uid)).toBe(1);
    expect(await app_count()).toBe(2);
  });

  it(`refuses everyone once the app reaches ${GLOBAL_DAILY_SEARCH_CAP} searches today, before any map call`, async () => {
    await getFirestore().doc(`app_usage/${day_key(new Date())}`).set({ search_count: GLOBAL_DAILY_SEARCH_CAP });
    const error = await expect_https_error(call(index.find_best_route, REQUEST, google_user("any_user")), "resource-exhausted");
    expect(error.message).toMatch(/busy|tomorrow/i);
    expect(map_calls).toBe(0);
    expect(await usage_count("any_user")).toBe(0);
  });
});

describe("reverse_geocode_location", () => {
  it("returns the street address for a signed-in user without using a search", async () => {
    vi.stubGlobal("fetch", async (input: URL | string) => {
      expect(new URL(String(input)).pathname).toBe("/v1/geocode/reverse");
      return json({ results: [{ formatted: "5 Elm St, Dublin, OH 43017, United States" }] });
    });
    const result = await call<{ address: string | null }>(index.reverse_geocode_location, { lat: 40.1, lng: -83.1 }, google_user("geo_user"));
    expect(result.address).toBe("5 Elm St, Dublin, OH 43017");
    expect(await usage_count("geo_user")).toBe(0);
    const daily = await getFirestore().doc(`usage_daily/${day_key(new Date())}`).get();
    expect(daily.get("reverse_geocode_calls")).toBe(1);
  });
});

describe("route_map", () => {
  const POINTS = { points: [{ lat: 40.095, lng: -83.061, label: "S" }, { lat: 40.033, lng: -83.159, label: "E" }] };

  it("needs Google sign-in", async () => {
    await expect_https_error(call(index.route_map, POINTS, undefined), "unauthenticated");
  });

  it("returns a map image and counts it, without using a search", async () => {
    vi.stubGlobal("fetch", async (input: URL | string) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/routing") {
        return json({ features: [{ geometry: { type: "LineString", coordinates: [[-83.061, 40.095], [-83.159, 40.033]] } }] });
      }
      return new Response(new Uint8Array([255, 216, 255]), { headers: { "Content-Type": "image/jpeg" } });
    });
    const result = await call<{ image: string | null }>(index.route_map, POINTS, google_user("map_user"));
    expect(result.image).toBe("data:image/jpeg;base64,/9j/");
    expect(await usage_count("map_user")).toBe(0);
    const daily = await getFirestore().doc(`usage_daily/${day_key(new Date())}`).get();
    expect(daily.get("map_calls")).toBe(1);
  });
});
