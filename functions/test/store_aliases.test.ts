import { describe, expect, it } from "vitest";
import { filter_by_name, match_name, match_place, store_key } from "../src/providers/name_matching";
import { brand_wikidata_for, canonical_store_name, find_store_alias, STORE_ALIASES } from "../src/store_aliases";

describe("store_key: punctuation, accents, case and spacing are ignored", () => {
  it.each([
    ["kohls", "Kohl's"],
    ["KOHLS", "Kohl’s"],
    ["tj maxx", "T.J. Maxx"],
    ["TJMaxx", "T. J. Maxx"],
    ["chick fil a", "Chick-fil-A"],
    ["chickfila", "Chick-fil-A"],
    ["bath and body works", "Bath & Body Works"],
    ["bath body works", "Bath & Body Works"],
    ["home goods", "HomeGoods"],
    ["cafe", "Café"],
    ["  trader   joes ", "Trader Joe's"],
  ])("%s = %s", (typed, official) => {
    expect(store_key(typed)).toBe(store_key(official));
  });

  it("keeps different stores apart", () => {
    expect(store_key("Target")).not.toBe(store_key("Targeted Fitness"));
  });
});

describe("match_name with typed names that have no punctuation", () => {
  it.each([
    ["Kohl's", "kohls"],
    ["T.J. Maxx", "tj maxx"],
    ["T.J. Maxx", "TJ Maxx"],
    ["Chick-fil-A", "chick fil a"],
    ["Chick-fil-A", "Chick-fil-A"],
    ["Barnes & Noble", "barnes and noble"],
  ])("%s is an exact match for %s", (place, typed) => {
    expect(match_name(place, typed)).toBe("exact");
  });

  it("finds the store name as whole words inside a longer name", () => {
    expect(match_name("T.J. Maxx & HomeGoods", "tj maxx")).toBe("whole_word");
    expect(match_name("T J Maxx HomeGoods", "tjmaxx")).toBe("whole_word");
    expect(match_name("Kohl's Department Store", "kohls")).toBe("whole_word");
    expect(match_name("Walmart Supercenter", "Walmart")).toBe("whole_word");
    expect(match_name("Targeted Fitness", "Target")).toBe("none");
  });
});

describe("store aliases", () => {
  it.each([
    ["kohls", "Kohl's"],
    ["Kohl's", "Kohl's"],
    ["tj maxx", "T.J. Maxx"],
    ["TJ Maxx", "T.J. Maxx"],
    ["chick fil a", "Chick-fil-A"],
    ["walmart supercenter", "Walmart"],
    ["Walmart Supercenter", "Walmart"],
    ["trader joes", "Trader Joe's"],
    ["lowes", "Lowe's"],
    ["sams club", "Sam's Club"],
    ["bjs", "BJ's Wholesale Club"],
    ["macys", "Macy's"],
    ["dicks sporting goods", "Dick's Sporting Goods"],
    ["mcdonalds", "McDonald's"],
    ["wendys", "Wendy's"],
    ["home goods", "HomeGoods"],
    ["bath and body works", "Bath & Body Works"],
    ["barnes and noble", "Barnes & Noble"],
    ["cvs", "CVS"],
    ["walgreens", "Walgreens"],
  ])("%s is sent as %s", (typed, canonical) => {
    expect(canonical_store_name(typed)).toBe(canonical);
  });

  it("passes unknown names through unchanged, trimmed", () => {
    expect(canonical_store_name("Target")).toBe("Target");
    expect(canonical_store_name("  Joe's Corner Shop ")).toBe("Joe's Corner Shop");
    expect(find_store_alias("Joe's Corner Shop")).toBeNull();
    expect(brand_wikidata_for("Joe's Corner Shop")).toBeNull();
  });

  it("knows each chain's brand:wikidata ID", () => {
    expect(brand_wikidata_for("kohls")).toBe("Q967265");
    expect(brand_wikidata_for("Walmart")).toBe("Q483551");
    expect(STORE_ALIASES.every((alias) => alias.wikidata === null || /^Q\d+$/.test(alias.wikidata))).toBe(true);
  });

  it("never maps one typed name to two chains", () => {
    const seen = new Map<string, string>();
    for (const alias of STORE_ALIASES) {
      for (const typed of [alias.canonical, ...alias.typed]) {
        const key = store_key(typed);
        expect(seen.get(key) ?? alias.canonical).toBe(alias.canonical);
        seen.set(key, alias.canonical);
      }
    }
  });
});

describe("brand-field matching", () => {
  it("matches on brand when the name is something else", () => {
    expect(match_place({ name: "Kohl's Dublin", brand: "Kohl's" }, "kohls")).toBe("exact");
    expect(match_place({ name: "Department Store", brand: "Kohl's" }, "kohls")).toBe("exact");
    expect(match_place({ name: "Department Store", brand: null }, "kohls")).toBe("none");
  });

  it("matches on brand:wikidata when the chain's ID is known", () => {
    const place = { name: "Store 1234", brand: "Something Else", brand_wikidata: "Q967265" };
    expect(match_place(place, "Kohl's", "Q967265")).toBe("exact");
    expect(match_place(place, "Kohl's", null)).toBe("none");
    expect(match_place({ ...place, brand_wikidata: "Q1" }, "Kohl's", "Q967265")).toBe("none");
  });

  it("filter_by_name keeps brand matches and prefers exact over whole-word", () => {
    const places = [
      { name: "Kohl's Optical", brand: null },
      { name: "Kohls Store 22", brand: "Kohl's" },
      { name: "Unnamed", brand_wikidata: "Q967265" },
      { name: "Kroger", brand: "Kroger" },
    ];
    expect(filter_by_name(places, "Kohl's", "Q967265").map((p) => p.name)).toEqual(["Kohls Store 22", "Unnamed"]);
    expect(filter_by_name([places[0], places[3]], "kohls").map((p) => p.name)).toEqual(["Kohl's Optical"]);
  });
});
