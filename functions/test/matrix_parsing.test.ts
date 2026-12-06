import { describe, expect, it } from "vitest";
import { index_matrix_elements, matrix_key, parse_duration_seconds } from "../src/matrix_parsing";

describe("parse_duration_seconds", () => {
  it("parses duration strings", () => {
    expect(parse_duration_seconds("754s")).toBe(754);
    expect(parse_duration_seconds("0s")).toBe(0);
    expect(parse_duration_seconds("12.5s")).toBe(12.5);
  });

  it("rejects malformed durations", () => {
    expect(parse_duration_seconds(undefined)).toBeNull();
    expect(parse_duration_seconds("754")).toBeNull();
    expect(parse_duration_seconds("abc")).toBeNull();
  });
});

describe("index_matrix_elements", () => {
  it("indexes out-of-order elements and treats omitted indexes as 0", () => {
    const indexed = index_matrix_elements([
      { originIndex: 1, destinationIndex: 1, duration: "60s", distanceMeters: 900, condition: "ROUTE_EXISTS" },
      { duration: "754s", distanceMeters: 12000, condition: "ROUTE_EXISTS", status: {} },
      { originIndex: 1, duration: "30s", condition: "ROUTE_EXISTS" },
    ]);
    expect(indexed.get(matrix_key(0, 0))).toEqual({ seconds: 754, meters: 12000 });
    expect(indexed.get(matrix_key(1, 1))).toEqual({ seconds: 60, meters: 900 });
    expect(indexed.get(matrix_key(1, 0))).toEqual({ seconds: 30, meters: 0 });
  });

  it("marks missing routes and error statuses as null", () => {
    const indexed = index_matrix_elements([
      { originIndex: 0, destinationIndex: 1, condition: "ROUTE_NOT_FOUND" },
      { originIndex: 1, destinationIndex: 0, duration: "10s", condition: "ROUTE_EXISTS", status: { code: 5, message: "x" } },
    ]);
    expect(indexed.get(matrix_key(0, 1))).toBeNull();
    expect(indexed.get(matrix_key(1, 0))).toBeNull();
  });
});
