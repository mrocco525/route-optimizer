import { describe, expect, it, vi } from "vitest";

vi.mock("firebase-functions", () => ({ logger: { error: vi.fn(), info: vi.fn() } }));

import { FREE_SEARCHES_PER_MONTH, MAP_PROVIDER_NAMES } from "../src/config";
import {
  create_provider,
  free_searches_for,
  parse_provider_name,
  UnknownProviderError,
} from "../src/providers/select_provider";
import { searches_left_for } from "../src/usage_limits";

const KEYS = { google_maps_api_key: "g-key", geoapify_api_key: "a-key" };

describe("parse_provider_name", () => {
  it("accepts every provider, ignoring case and spaces", () => {
    expect(parse_provider_name("google")).toBe("google");
    expect(parse_provider_name(" Geoapify ")).toBe("geoapify");
  });

  it("defaults to google when blank", () => {
    expect(parse_provider_name("")).toBe("google");
    expect(parse_provider_name(undefined)).toBe("google");
  });

  it("rejects unknown providers", () => {
    expect(() => parse_provider_name("mapbox")).toThrow(UnknownProviderError);
  });
});

describe("per-provider free limits", () => {
  it("gives Google 5 and Geoapify 20 free searches a month", () => {
    expect(free_searches_for("google")).toBe(5);
    expect(free_searches_for("geoapify")).toBe(20);
  });

  it("has a limit for every provider", () => {
    for (const name of MAP_PROVIDER_NAMES) {
      expect(FREE_SEARCHES_PER_MONTH[name]).toBeGreaterThan(0);
    }
  });

  it("counts searches left against the active provider's limit", () => {
    expect(searches_left_for("free", 3, free_searches_for("google"))).toBe(2);
    expect(searches_left_for("free", 3, free_searches_for("geoapify"))).toBe(17);
    expect(searches_left_for("free", 25, free_searches_for("geoapify"))).toBe(0);
    expect(searches_left_for("premium", 25, free_searches_for("geoapify"))).toBeNull();
  });
});

describe("create_provider", () => {
  it("builds the named provider", () => {
    expect(create_provider("google", KEYS).provider_name).toBe("google");
    expect(create_provider("geoapify", KEYS).provider_name).toBe("geoapify");
  });

  it("only needs the active provider's key", () => {
    expect(create_provider("geoapify", { ...KEYS, google_maps_api_key: "" }).provider_name).toBe("geoapify");
    expect(() => create_provider("geoapify", { ...KEYS, geoapify_api_key: "" })).toThrow("GEOAPIFY_API_KEY");
    expect(() => create_provider("google", { ...KEYS, google_maps_api_key: "" })).toThrow("GOOGLE_MAPS_API_KEY");
  });
});
