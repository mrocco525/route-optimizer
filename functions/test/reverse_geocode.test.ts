import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged: unknown[] = [];
vi.mock("firebase-functions", () => ({
  logger: {
    error: (...args: unknown[]) => logged.push(args),
    info: (...args: unknown[]) => logged.push(args),
  },
}));

import { MapApiError } from "../src/map_api_error";
import { parse_reverse_geocode_response, reverse_geocode } from "../src/reverse_geocode";

const API_KEY = "test-geoapify-key-456";

describe("parse_reverse_geocode_response", () => {
  it("uses the formatted street address without the country", () => {
    expect(
      parse_reverse_geocode_response({
        results: [{ formatted: "2060 Crown Plaza Drive, Columbus, OH 43235, United States of America" }],
      }),
    ).toBe("2060 Crown Plaza Drive, Columbus, OH 43235");
  });

  it("drops a business name and keeps the street", () => {
    expect(
      parse_reverse_geocode_response({
        results: [
          {
            name: "Starbucks",
            address_line1: "Starbucks",
            address_line2: "1 Main St, Columbus, OH 43215, United States",
            formatted: "Starbucks, 1 Main St, Columbus, OH 43215, United States",
          },
        ],
      }),
    ).toBe("1 Main St, Columbus, OH 43215");
  });

  it("returns null when nothing was found", () => {
    expect(parse_reverse_geocode_response({ results: [] })).toBeNull();
    expect(parse_reverse_geocode_response(null)).toBeNull();
  });
});

describe("reverse_geocode", () => {
  let calls: URL[];

  beforeEach(() => {
    calls = [];
    logged.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls /v1/geocode/reverse with lat, lon and JSON format", async () => {
    vi.stubGlobal("fetch", async (input: URL | string) => {
      calls.push(new URL(String(input)));
      return new Response(JSON.stringify({ results: [{ formatted: "5 Elm St, Dublin, OH 43017, United States" }] }), {
        status: 200,
      });
    });
    expect(await reverse_geocode(API_KEY, { lat: 40.1, lng: -83.1 })).toEqual({ address: "5 Elm St, Dublin, OH 43017" });
    expect(`${calls[0].origin}${calls[0].pathname}`).toBe("https://api.geoapify.com/v1/geocode/reverse");
    expect(calls[0].searchParams.get("lat")).toBe("40.1");
    expect(calls[0].searchParams.get("lon")).toBe("-83.1");
    expect(calls[0].searchParams.get("format")).toBe("json");
  });

  it("throws a MapApiError on an HTTP error and never logs the key", async () => {
    vi.stubGlobal("fetch", async () => new Response(`{"message":"bad apiKey=${API_KEY}"}`, { status: 401 }));
    await expect(reverse_geocode(API_KEY, { lat: 40, lng: -83 })).rejects.toBeInstanceOf(MapApiError);
    expect(JSON.stringify(logged)).not.toContain(API_KEY);
  });
});
