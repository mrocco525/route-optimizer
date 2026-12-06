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
