import { describe, expect, it } from "vitest";
import { add_recent_stops, clean_saved_trips, default_trip_name, remove_trip, save_trip, type SavedTrip } from "../src/saved_trips";
import { match_rank, suggest_stops } from "../src/store_suggestions";
import { departure_ms, finish_line, trip_times } from "../src/trip_times";

const labels = (typed: string, recent: string[] = []) => suggest_stops(typed, recent).map((s) => s.label);

describe("autofill", () => {
  it.each([
    ["tar", "Target"],
    ["targ", "Target"],
    ["TAR", "Target"],
    ["kohls", "Kohl's"],
    ["kohl", "Kohl's"],
    ["tj", "T.J. Maxx"],
    ["tjmaxx", "T.J. Maxx"],
    ["chick", "Chick-fil-A"],
    ["whole", "Whole Foods Market"],
    ["trader", "Trader Joe's"],
    ["home d", "Home Depot"],
    ["gas", "Any gas station"],
    ["coffee", "Any coffee shop"],
  ])("%s suggests %s first", (typed, first) => {
    expect(labels(typed)[0]).toBe(first);
  });

  it("matches later words too, after names that start with the text", () => {
    const results = labels("foods");
    expect(results).toContain("Whole Foods Market");
    expect(labels("depot")).toEqual(expect.arrayContaining(["Home Depot", "Office Depot"]));
  });

  it("puts recent stops first and shows them on an empty field", () => {
    expect(labels("ta", ["Taco Bell"])[0]).toBe("Taco Bell");
    expect(suggest_stops("", ["Kroger", "Target"])).toEqual([
      { label: "Kroger", kind: "recent" },
      { label: "Target", kind: "recent" },
    ]);
    expect(suggest_stops("", [])).toEqual([]);
  });

  it("returns at most 6 and never the same store twice", () => {
    const results = labels("s", ["Starbucks"]);
    expect(results.length).toBeLessThanOrEqual(6);
    expect(new Set(results).size).toBe(results.length);
  });

  it("ranks exact, then starts-with, then later words", () => {
    expect(match_rank("Target", "target")).toBe(0);
    expect(match_rank("Target", "tar")).toBe(1);
    expect(match_rank("Home Depot", "dep")).toBe(2);
    expect(match_rank("Target", "xyz")).toBeNull();
  });
});

describe("recent stops and saved trips", () => {
  it("keeps the newest stops first without duplicates", () => {
    expect(add_recent_stops(["Kroger", "Target", "Costco"], ["target", "Meijer"])).toEqual(["target", "Meijer", "Kroger", "Costco"]);
    expect(add_recent_stops([], Array.from({ length: 12 }, (_, i) => `Store ${i}`))).toHaveLength(8);
  });

  const trip: SavedTrip = { name: "Weekly groceries", stops: ["Kroger", "Costco"], stop_positions: ["any", "last"], keep_order: false, end: { kind: "start" } };

  it("saves, replaces by name and removes trips", () => {
    const saved = save_trip([], trip);
    expect(saved).toEqual([trip]);
    const replaced = save_trip(saved, { ...trip, name: "weekly groceries", stops: ["Aldi"] , stop_positions: ["any"] });
    expect(replaced).toHaveLength(1);
    expect(replaced[0].stops).toEqual(["Aldi"]);
    expect(remove_trip(replaced, "weekly groceries")).toEqual([]);
  });

  it("drops malformed saved trips from storage", () => {
    expect(
      clean_saved_trips([
        trip,
        { name: "", stops: ["x"], end: { kind: "start" } },
        { name: "No stops", stops: [], end: { kind: "start" } },
        { name: "Bad end", stops: ["x"], end: { kind: "moon" } },
        "nonsense",
      ]),
    ).toEqual([trip]);
    expect(clean_saved_trips(null)).toEqual([]);
  });

  it("names a trip after its stops", () => {
    expect(default_trip_name(["Target", "Any gas station"])).toBe("Target, gas station");
    expect(default_trip_name(["Dick's Sporting Goods", "Bath & Body Works", "Barnes & Noble"]).length).toBeLessThanOrEqual(40);
  });
});

describe("arrival times", () => {
  const now = new Date(2026, 11, 7, 14, 0).getTime();

  it("leaves now, at a picked time today, or tomorrow when that time has passed", () => {
    expect(departure_ms("", now)).toBe(now);
    expect(departure_ms("16:30", now)).toBe(new Date(2026, 11, 7, 16, 30).getTime());
    expect(departure_ms("13:45", now)).toBe(new Date(2026, 11, 7, 13, 45).getTime());
    expect(departure_ms("09:00", now)).toBe(new Date(2026, 11, 8, 9, 0).getTime());
  });

  it("adds each drive and the time at each stop", () => {
    const times = trip_times(now, [10, 5, 12], 2, 15);
    expect(times.arrive_ms).toEqual([now + 10 * 60_000, now + 30 * 60_000]);
    expect(times.finish_ms).toBe(now + 57 * 60_000);
    expect(times.departure_ms).toBe(now);
  });

  it("says back by or done by, and tomorrow when it rolls over", () => {
    expect(finish_line(new Date(2026, 11, 7, 15, 40).getTime(), now, true)).toBe("Back by 3:40 PM");
    expect(finish_line(new Date(2026, 11, 7, 15, 40).getTime(), now, false)).toBe("Done by 3:40 PM");
    expect(finish_line(new Date(2026, 11, 8, 0, 20).getTime(), now, true)).toBe("Back by 12:20 AM tomorrow");
  });
});

describe("autofill with the full store list", () => {
  it("knows thousands of US stores, folded into the familiar spellings", async () => {
    const { prepare_stores } = await import("../src/store_suggestions");
    const { default: list } = await import("../src/data/us_stores.json");
    const stores = prepare_stores(list as string[][]);
    expect(stores.length).toBeGreaterThan(3000);
    const suggest = (typed: string) => suggest_stops(typed, [], 6, stores).map((s) => s.label);

    expect(suggest("tar")[0]).toBe("Target");
    expect(suggest("tj")[0]).toBe("T.J. Maxx");
    expect(suggest("home depot")).toEqual(["Home Depot"]);
    expect(suggest("kohls")[0]).toBe("Kohl's");
    // Lesser-known chains that aren't in the popular list.
    expect(suggest("naf naf")).toContain("Naf Naf Grill");
    expect(suggest("visionworks")).toContain("Visionworks");
    expect(suggest("monarch dent")).toContain("Monarch Dental");
    // Never the same store twice.
    const results = suggest("star");
    expect(new Set(results).size).toBe(results.length);
  });

  it("answers a keystroke quickly", async () => {
    const { prepare_stores } = await import("../src/store_suggestions");
    const { default: list } = await import("../src/data/us_stores.json");
    const stores = prepare_stores(list as string[][]);
    const started = performance.now();
    for (const typed of ["t", "ta", "tar", "targ", "s", "st", "sta", "w", "wa", "wal"]) {
      suggest_stops(typed, [], 6, stores);
    }
    expect((performance.now() - started) / 10).toBeLessThan(25);
  });
});
