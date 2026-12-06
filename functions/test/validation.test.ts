import { describe, expect, it } from "vitest";
import { validate_route_request, ValidationError } from "../src/validation";

const VALID = {
  start: { kind: "text", text: "2060 Crown Plaza Dr, Columbus, OH 43235" },
  end: { kind: "text", text: "Thims Ct, Hilliard, OH" },
  stops: ["Target", "Whole Foods"],
  keep_order: false,
};

function expect_invalid(data: unknown): void {
  expect(() => validate_route_request(data)).toThrow(ValidationError);
}

describe("validate_route_request", () => {
  it("accepts a valid request and trims text", () => {
    const result = validate_route_request({ ...VALID, stops: ["  Target ", "Whole Foods"] });
    expect(result.stops).toEqual(["Target", "Whole Foods"]);
    expect(result.keep_order).toBe(false);
  });

  it("accepts coordinates and a saved home", () => {
    const result = validate_route_request({
      ...VALID,
      start: { kind: "coords", lat: 40.1, lng: -83.1 },
      end: { kind: "place_id", place_id: "ChIJabc-123_x", label: "Home" },
      keep_order: true,
    });
    expect(result.start).toEqual({ kind: "coords", lat: 40.1, lng: -83.1 });
    expect(result.end).toEqual({ kind: "place_id", place_id: "ChIJabc-123_x", label: "Home" });
    expect(result.keep_order).toBe(true);
  });

  it("rejects 0 stops", () => {
    expect_invalid({ ...VALID, stops: [] });
  });

  it("rejects 4 stops", () => {
    expect_invalid({ ...VALID, stops: ["a", "b", "c", "d"] });
  });

  it("rejects blank stops", () => {
    expect_invalid({ ...VALID, stops: ["Target", "   "] });
    expect_invalid({ ...VALID, stops: [""] });
  });

  it("rejects stops over 60 characters", () => {
    expect_invalid({ ...VALID, stops: ["x".repeat(61)] });
  });

  it("rejects non-string stops", () => {
    expect_invalid({ ...VALID, stops: [42] });
    expect_invalid({ ...VALID, stops: "Target" });
  });

  it("rejects bad coordinates", () => {
    expect_invalid({ ...VALID, start: { kind: "coords", lat: 91, lng: 0 } });
    expect_invalid({ ...VALID, start: { kind: "coords", lat: -91, lng: 0 } });
    expect_invalid({ ...VALID, start: { kind: "coords", lat: 0, lng: 181 } });
    expect_invalid({ ...VALID, start: { kind: "coords", lat: 0, lng: -181 } });
    expect_invalid({ ...VALID, start: { kind: "coords", lat: "40", lng: 0 } });
    expect_invalid({ ...VALID, start: { kind: "coords", lat: Number.NaN, lng: 0 } });
  });

  it("rejects text that is blank or over 200 characters", () => {
    expect_invalid({ ...VALID, start: { kind: "text", text: " " } });
    expect_invalid({ ...VALID, end: { kind: "text", text: "x".repeat(201) } });
  });

  it("rejects unknown kinds and bad place IDs", () => {
    expect_invalid({ ...VALID, start: { kind: "place_id", place_id: "abc" } });
    expect_invalid({ ...VALID, end: { kind: "coords", lat: 1, lng: 1 } });
    expect_invalid({ ...VALID, end: { kind: "place_id", place_id: "bad id!", label: "Home" } });
    expect_invalid({ ...VALID, end: { kind: "place_id", place_id: "abc", label: "" } });
  });

  it("rejects missing data and a non-boolean keep_order", () => {
    expect_invalid(null);
    expect_invalid({});
    expect_invalid({ ...VALID, keep_order: "yes" });
  });
});
