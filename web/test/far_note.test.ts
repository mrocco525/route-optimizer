import { describe, expect, it } from "vitest";
import { far_note } from "../src/ui";

describe("far_note", () => {
  it("says how far the closest branch found is, to 0.1 mi", () => {
    expect(far_note(7.9)).toBe("Closest we found is 7.9 mi away");
    expect(far_note(12)).toBe("Closest we found is 12.0 mi away");
  });
});
