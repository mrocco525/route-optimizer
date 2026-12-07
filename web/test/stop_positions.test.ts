import { describe, expect, it } from "vitest";
import { clean_stop_positions, set_stop_position } from "../src/stop_positions";

describe("set_stop_position", () => {
  it("moves a First or Last lock off the stop that had it", () => {
    expect(set_stop_position(["first", "any", "any"], 2, "first")).toEqual(["any", "any", "first"]);
    expect(set_stop_position(["first", "last", "any"], 2, "last")).toEqual(["first", "any", "last"]);
    expect(set_stop_position(["first", "last"], 0, "last")).toEqual(["last", "any"]);
  });

  it("setting Any leaves the other locks alone", () => {
    expect(set_stop_position(["first", "last", "any"], 0, "any")).toEqual(["any", "last", "any"]);
  });
});

describe("clean_stop_positions", () => {
  it("restores saved locks and fixes bad or duplicate ones", () => {
    expect(clean_stop_positions(["any", "last", "first"], 3)).toEqual(["any", "last", "first"]);
    expect(clean_stop_positions(["first", "first", "middle"], 3)).toEqual(["first", "any", "any"]);
    expect(clean_stop_positions(undefined, 2)).toEqual(["any", "any"]);
    expect(clean_stop_positions(["last"], 2)).toEqual(["last", "any"]);
  });
});

describe("move_item", () => {
  it("moves an item down, up, or leaves the list alone", async () => {
    const { move_item } = await import("../src/stop_positions");
    expect(move_item(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(move_item(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(move_item(["a", "b", "c"], 1, 1)).toEqual(["a", "b", "c"]);
    expect(move_item(["a", "b", "c"], 0, 5)).toEqual(["a", "b", "c"]);
  });

  it("keeps a lock with its stop", async () => {
    const { move_item } = await import("../src/stop_positions");
    const stops = ["Kohl's", "Target", "Chick-fil-A"];
    const positions = ["any", "any", "last"] as const;
    expect(move_item(stops, 2, 0)).toEqual(["Chick-fil-A", "Kohl's", "Target"]);
    expect(move_item([...positions], 2, 0)).toEqual(["last", "any", "any"]);
  });
});
