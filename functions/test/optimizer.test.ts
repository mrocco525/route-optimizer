import { describe, expect, it } from "vitest";
import { branch_combinations, find_best_plan, permutations, type StopOptions } from "../src/optimizer";
import type { LegCost } from "../src/types";

type CostTable = Record<string, LegCost>;

function lookup_from(table: CostTable) {
  return (from_id: string, to_id: string): LegCost | null => table[`${from_id}>${to_id}`] ?? null;
}

/** Builds a complete table from a function, for every ordered pair of distinct nodes. */
function full_table(node_ids: string[], cost: (from: string, to: string) => LegCost): CostTable {
  const table: CostTable = {};
  for (const from of node_ids) {
    for (const to of node_ids) {
      if (from !== to) {
        table[`${from}>${to}`] = cost(from, to);
      }
    }
  }
  return table;
}

/** Points on a line: distance between positions is the cost. */
function line_cost(positions: Record<string, number>) {
  return (from: string, to: string): LegCost => {
    const distance = Math.abs(positions[from] - positions[to]);
    return { seconds: distance * 60, meters: distance * 1000 };
  };
}

function stop(query: string, ...branch_ids: string[]): StopOptions<{ id: string }> {
  return { query, branches: branch_ids.map((id) => ({ id })) };
}

describe("permutations and combinations", () => {
  it("counts permutations", () => {
    expect(permutations(0)).toEqual([[]]);
    expect(permutations(1)).toEqual([[0]]);
    expect(permutations(3)).toHaveLength(6);
  });

  it("counts branch combinations", () => {
    expect(branch_combinations([2, 2, 2])).toHaveLength(8);
    expect(branch_combinations([1, 2])).toEqual([
      [0, 0],
      [0, 1],
    ]);
  });
});

describe("find_best_plan", () => {
  // start at 0, end at 10. A at 8, B at 2: best order is B then A.
  const positions = { start: 0, a: 8, b: 2, end: 10 };
  const table = full_table(Object.keys(positions), line_cost(positions));

  it("finds the best order when any order is allowed", () => {
    const result = find_best_plan({
      start_id: "start",
      end_id: "end",
      stops: [stop("A", "a"), stop("B", "b")],
      leg_cost: lookup_from(table),
      keep_order: false,
    });
    expect(result).not.toBeNull();
    expect(result!.order).toEqual([1, 0]);
    expect(result!.branches.map((branch) => branch.id)).toEqual(["b", "a"]);
    expect(result!.total_seconds).toBe(10 * 60);
    expect(result!.legs.map((leg) => `${leg.from_id}>${leg.to_id}`)).toEqual(["start>b", "b>a", "a>end"]);
  });

  it("keeps the given order when keep_order is on", () => {
    const result = find_best_plan({
      start_id: "start",
      end_id: "end",
      stops: [stop("A", "a"), stop("B", "b")],
      leg_cost: lookup_from(table),
      keep_order: true,
    });
    expect(result!.order).toEqual([0, 1]);
    expect(result!.branches.map((branch) => branch.id)).toEqual(["a", "b"]);
    // 0 -> 8 -> 2 -> 10
    expect(result!.total_seconds).toBe((8 + 6 + 8) * 60);
    expect(result!.plans_tried).toBe(1);
  });

  it("picks the nearer branch", () => {
    const branch_positions = { start: 0, far: 20, near: 5, end: 10 };
    const result = find_best_plan({
      start_id: "start",
      end_id: "end",
      stops: [stop("Target", "far", "near")],
      leg_cost: lookup_from(full_table(Object.keys(branch_positions), line_cost(branch_positions))),
      keep_order: false,
    });
    expect(result!.branches[0].id).toBe("near");
    expect(result!.plans_tried).toBe(2);
  });

  it("skips plans with a missing leg", () => {
    const partial = { ...table };
    // The best order (start > b > a > end) is now impossible.
    delete partial["b>a"];
    const result = find_best_plan({
      start_id: "start",
      end_id: "end",
      stops: [stop("A", "a"), stop("B", "b")],
      leg_cost: lookup_from(partial),
      keep_order: false,
    });
    expect(result!.order).toEqual([0, 1]);
    expect(result!.plans_tried).toBe(2);
  });

  it("returns null when no plan is complete", () => {
    const result = find_best_plan({
      start_id: "start",
      end_id: "end",
      stops: [stop("A", "a"), stop("B", "b")],
      leg_cost: () => null,
      keep_order: false,
    });
    expect(result).toBeNull();
  });

  it("returns null with no stops", () => {
    expect(
      find_best_plan({ start_id: "start", end_id: "end", stops: [], leg_cost: () => null, keep_order: false }),
    ).toBeNull();
  });

  it("handles one stop", () => {
    const result = find_best_plan({
      start_id: "start",
      end_id: "end",
      stops: [stop("A", "a")],
      leg_cost: lookup_from(table),
      keep_order: false,
    });
    expect(result!.order).toEqual([0]);
    expect(result!.legs).toHaveLength(2);
    expect(result!.total_meters).toBe(10 * 1000);
    expect(result!.plans_tried).toBe(1);
  });

  it("tries 48 plans for 3 stops with 2 branches each", () => {
    const ids = ["start", "a1", "a2", "b1", "b2", "c1", "c2", "end"];
    const result = find_best_plan({
      start_id: "start",
      end_id: "end",
      stops: [stop("A", "a1", "a2"), stop("B", "b1", "b2"), stop("C", "c1", "c2")],
      leg_cost: lookup_from(full_table(ids, () => ({ seconds: 60, meters: 100 }))),
      keep_order: false,
    });
    expect(result!.plans_tried).toBe(48);
    expect(result!.legs).toHaveLength(4);
  });

  it("tries 8 plans for 3 stops with 2 branches each when keep_order is on", () => {
    const ids = ["start", "a1", "a2", "b1", "b2", "c1", "c2", "end"];
    const result = find_best_plan({
      start_id: "start",
      end_id: "end",
      stops: [stop("A", "a1", "a2"), stop("B", "b1", "b2"), stop("C", "c1", "c2")],
      leg_cost: lookup_from(full_table(ids, () => ({ seconds: 60, meters: 100 }))),
      keep_order: true,
    });
    expect(result!.plans_tried).toBe(8);
    expect(result!.order).toEqual([0, 1, 2]);
  });

  it("breaks ties on total seconds with fewer meters", () => {
    const tie_table: CostTable = {
      "start>x": { seconds: 300, meters: 5000 },
      "x>end": { seconds: 300, meters: 5000 },
      "start>y": { seconds: 300, meters: 4000 },
      "y>end": { seconds: 300, meters: 4000 },
    };
    const result = find_best_plan({
      start_id: "start",
      end_id: "end",
      stops: [stop("Store", "x", "y")],
      leg_cost: lookup_from(tie_table),
      keep_order: false,
    });
    expect(result!.branches[0].id).toBe("y");
    expect(result!.total_seconds).toBe(600);
    expect(result!.total_meters).toBe(8000);
  });
});
