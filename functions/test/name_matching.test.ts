import { describe, expect, it } from "vitest";
import { filter_by_name, match_name, merge_same_store, normalize_name } from "../src/providers/name_matching";

function named(...names: string[]): { name: string }[] {
  return names.map((name) => ({ name }));
}

describe("normalize_name", () => {
  it("lowercases, joins punctuation and spells out &", () => {
    expect(normalize_name("  Trader Joe’s ")).toBe("trader joes");
    expect(normalize_name("Barnes & Noble")).toBe("barnes and noble");
    expect(normalize_name("Wal-Mart")).toBe("wal mart");
    expect(normalize_name("Café")).toBe("cafe");
  });
});

describe("match_name", () => {
  it("matches the whole name case-insensitively", () => {
    expect(match_name("TARGET", "target")).toBe("exact");
    expect(match_name("Target", "Target")).toBe("exact");
  });

  it("matches whole words only", () => {
    expect(match_name("Target Optical", "Target")).toBe("whole_word");
    expect(match_name("Whole Foods Market", "whole foods")).toBe("whole_word");
    expect(match_name("Targeted Fitness", "Target")).toBe("none");
    expect(match_name("Super Target", "Target")).toBe("whole_word");
    expect(match_name("Kroger", "Meijer")).toBe("none");
  });

  it("never matches blank text", () => {
    expect(match_name("", "Target")).toBe("none");
    expect(match_name("Target", "  ")).toBe("none");
  });
});

describe("filter_by_name", () => {
  it("drops Target Optical when there is a Target", () => {
    expect(filter_by_name(named("Target Optical", "Target", "TARGET", "Targeted Fitness"), "Target")).toEqual(
      named("Target", "TARGET"),
    );
  });

  it("keeps Target Optical when it is the only match", () => {
    expect(filter_by_name(named("Target Optical", "Targeted Fitness"), "Target")).toEqual(named("Target Optical"));
  });

  it("keeps whole-word matches when no name is exact", () => {
    expect(filter_by_name(named("Whole Foods Market", "Foods Plus"), "Whole Foods")).toEqual(named("Whole Foods Market"));
  });

  it("returns nothing when nothing matches", () => {
    expect(filter_by_name(named("Kroger", "ALDI"), "Meijer")).toEqual([]);
  });
});

describe("merge_same_store", () => {
  const supercenter = { name: "Walmart Supercenter", location: { lat: 40.0601, lng: -83.0401 } };
  const garden = { name: "Walmart Garden Center", location: { lat: 40.0603, lng: -83.0403 } };
  const dublin = { name: "Walmart Supercenter", location: { lat: 40.0998, lng: -83.1402 } };

  it("keeps one place per store, preferring the shorter name", () => {
    expect(merge_same_store([garden, supercenter, dublin], 200)).toEqual([supercenter, dublin]);
  });

  it("keeps places that are far apart and places without a location", () => {
    const unknown = { name: "Walmart", location: null };
    expect(merge_same_store([supercenter, dublin, unknown], 200)).toEqual([supercenter, dublin, unknown]);
  });
});
