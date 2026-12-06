import { describe, expect, it } from "vitest";
import {
  GEOAPIFY_MATRIX_BILLING,
  GOOGLE_MATRIX_BILLING,
  needed_pairs,
  pair_key,
  plan_cost,
  plan_elements,
  plan_matrix_requests,
  type MatrixBillingRule,
  type MatrixPair,
} from "../src/matrix_plan";
import { find_best_plan, type StopOptions } from "../src/optimizer";
import type { LegCost } from "../src/types";

/** Stops named a, b, c... with branches a1, a2, b1, b2... */
function stops_of(count: number, branches = 2): { branch_ids: string[] }[] {
  return Array.from({ length: count }, (_, stop_index) => {
    const letter = String.fromCharCode(97 + stop_index);
    return { branch_ids: Array.from({ length: branches }, (_, branch_index) => `${letter}${branch_index + 1}`) };
  });
}

function keys_of(pairs: MatrixPair[]): string[] {
  return pairs.map((pair) => pair_key(pair.from_id, pair.to_id));
}

/** Every pair a request plan covers. */
function covered_keys(plan: { origin_ids: string[]; destination_ids: string[] }[]): Set<string> {
  const keys = new Set<string>();
  for (const request of plan) {
    for (const from of request.origin_ids) {
      for (const to of request.destination_ids) {
        keys.add(pair_key(from, to));
      }
    }
  }
  return keys;
}

describe("needed_pairs", () => {
  it.each([
    [1, false, 4],
    [2, false, 16],
    [3, false, 36],
    [1, true, 4],
    [2, true, 8],
    [3, true, 12],
  ])("%i stops x 2 branches, keep_order %s: %i pairs", (stop_count, keep_order, expected) => {
    const pairs = needed_pairs("start", "end", stops_of(stop_count), keep_order);
    expect(pairs).toHaveLength(expected);
    expect(new Set(keys_of(pairs)).size).toBe(expected);
  });

  it("has no self-pairs, no same-stop pairs and no start-to-end pair", () => {
    const pairs = needed_pairs("start", "end", stops_of(3), false);
    for (const { from_id, to_id } of pairs) {
      expect(from_id).not.toBe(to_id);
      expect(from_id === "start" && to_id === "end").toBe(false);
      if (from_id !== "start" && to_id !== "end") {
        expect(from_id[0]).not.toBe(to_id[0]);
      }
      expect(to_id).not.toBe("start");
      expect(from_id).not.toBe("end");
    }
  });

  it("only asks for consecutive pairs with keep_order", () => {
    const keys = keys_of(needed_pairs("start", "end", stops_of(3), true));
    expect(keys).toEqual([
      "start>a1", "start>a2",
      "a1>b1", "a1>b2", "a2>b1", "a2>b2",
      "b1>c1", "b1>c2", "b2>c1", "b2>c2",
      "c1>end", "c2>end",
    ]);
  });

  it("returns nothing with no stops", () => {
    expect(needed_pairs("start", "end", [], false)).toEqual([]);
  });

  it("handles stops with one branch", () => {
    // start -> 3 branches, each branch -> 2 others + end.
    expect(needed_pairs("start", "end", stops_of(3, 1), false)).toHaveLength(3 + 3 * 3);
  });
});

describe("plan_matrix_requests", () => {
  const rules: MatrixBillingRule[] = [GOOGLE_MATRIX_BILLING, GEOAPIFY_MATRIX_BILLING];

  it.each(rules.map((rule) => [rule.name, rule] as const))("covers every pair for every case (%s)", (_name, rule) => {
    for (const stop_count of [1, 2, 3]) {
      for (const keep_order of [false, true]) {
        const pairs = needed_pairs("start", "end", stops_of(stop_count), keep_order);
        const plan = plan_matrix_requests(pairs, rule);
        const covered = covered_keys(plan);
        for (const key of keys_of(pairs)) {
          expect(covered.has(key)).toBe(true);
        }
      }
    }
  });

  it("uses 4 requests and 36 elements for 3 stops on Google, versus 49 for one 7 x 7 call", () => {
    const plan = plan_matrix_requests(needed_pairs("start", "end", stops_of(3), false), GOOGLE_MATRIX_BILLING);
    expect(plan).toHaveLength(4);
    expect(plan_elements(plan)).toBe(36);
    expect(plan_cost(plan, GOOGLE_MATRIX_BILLING)).toBe(36);
    expect(plan[0]).toEqual({ origin_ids: ["start"], destination_ids: ["a1", "a2", "b1", "b2", "c1", "c2"] });
    expect(plan[1]).toEqual({ origin_ids: ["a1", "a2"], destination_ids: ["b1", "b2", "c1", "c2", "end"] });
  });

  it("charges 36 Geoapify credits for 3 stops", () => {
    const plan = plan_matrix_requests(needed_pairs("start", "end", stops_of(3), false), GEOAPIFY_MATRIX_BILLING);
    expect(plan_cost(plan, GEOAPIFY_MATRIX_BILLING)).toBe(36);
  });

  it.each([
    [1, false, 4],
    [2, false, 16],
    [3, false, 36],
    [1, true, 4],
    [2, true, 8],
    [3, true, 12],
  ])("costs exactly the needed pairs: %i stops, keep_order %s = %i", (stop_count, keep_order, expected) => {
    for (const rule of rules) {
      const plan = plan_matrix_requests(needed_pairs("start", "end", stops_of(stop_count), keep_order), rule);
      expect(plan_cost(plan, rule)).toBe(expected);
      expect(plan_elements(plan)).toBe(expected);
    }
  });

  it("merges requests when the provider's rule makes it free", () => {
    // Under max(s, t) x min(s, t, 10), two 12 x 12 requests cost 120 each and one 24 x 24 request costs 240.
    const ids = (prefix: string) => Array.from({ length: 12 }, (_, index) => `${prefix}${index}`);
    const block = (origins: string[], destinations: string[]): MatrixPair[] =>
      origins.flatMap((from_id) => destinations.map((to_id) => ({ from_id, to_id })));
    const pairs = [...block(ids("x"), ids("t")), ...block(ids("y"), ids("u"))];
    const geoapify_plan = plan_matrix_requests(pairs, GEOAPIFY_MATRIX_BILLING);
    expect(geoapify_plan).toHaveLength(1);
    expect(plan_cost(geoapify_plan, GEOAPIFY_MATRIX_BILLING)).toBe(240);
    // Per element, the same merge would waste 288 elements, so Google keeps two requests.
    const google_plan = plan_matrix_requests(pairs, GOOGLE_MATRIX_BILLING);
    expect(google_plan).toHaveLength(2);
    expect(plan_cost(google_plan, GOOGLE_MATRIX_BILLING)).toBe(288);
  });

  it("keeps each request within the provider's size limit", () => {
    const tiny: MatrixBillingRule = { name: "tiny", request_cost: (o, d) => o * d, max_elements: 5 };
    const pairs = ["a", "b", "c", "d", "e"].map((to_id) => ({ from_id: "x", to_id }));
    expect(plan_matrix_requests(pairs, tiny)).toHaveLength(1);
    const two_origins = [...pairs, ...pairs.map((pair) => ({ ...pair, from_id: "y" }))];
    const plan = plan_matrix_requests(two_origins, tiny);
    expect(plan).toHaveLength(2);
    for (const request of plan) {
      expect(request.origin_ids.length * request.destination_ids.length).toBeLessThanOrEqual(5);
    }
  });
});

// ---- Same best plan as the full matrix, on the optimizer test fixtures ----

type CostTable = Record<string, LegCost>;

function full_table(node_ids: string[], cost: (from: string, to: string) => LegCost): CostTable {
  const table: CostTable = {};
  for (const from of node_ids) {
    for (const to of node_ids) {
      if (from !== to) {
        table[pair_key(from, to)] = cost(from, to);
      }
    }
  }
  return table;
}

function line_cost(positions: Record<string, number>) {
  return (from: string, to: string): LegCost => {
    const distance = Math.abs(positions[from] - positions[to]);
    return { seconds: distance * 60, meters: distance * 1000 };
  };
}

/** Uneven, asymmetric costs so ties don't hide differences. */
function scrambled_cost(from: string, to: string): LegCost {
  const code = (text: string) => [...text].reduce((sum, char) => sum * 31 + char.charCodeAt(0), 7);
  const seconds = 60 + (Math.abs(code(`${from}>${to}`)) % 1700);
  return { seconds, meters: seconds * 13 };
}

function optimizer_stops(stops: { branch_ids: string[] }[]): StopOptions<{ id: string }>[] {
  return stops.map((stop, index) => ({ query: `Stop ${index}`, branches: stop.branch_ids.map((id) => ({ id })) }));
}

function best_with(table: CostTable, stops: { branch_ids: string[] }[], keep_order: boolean, only?: Set<string>) {
  return find_best_plan({
    start_id: "start",
    end_id: "end",
    stops: optimizer_stops(stops),
    leg_cost: (from, to) => {
      const key = pair_key(from, to);
      if (only && !only.has(key)) {
        return null;
      }
      return table[key] ?? null;
    },
    keep_order,
  });
}

describe("smaller matrix gives the same best plan", () => {
  const cases: { name: string; stops: { branch_ids: string[] }[]; table: CostTable }[] = [
    {
      name: "two stops on a line",
      stops: [{ branch_ids: ["a"] }, { branch_ids: ["b"] }],
      table: full_table(["start", "a", "b", "end"], line_cost({ start: 0, a: 8, b: 2, end: 10 })),
    },
    {
      name: "nearer branch",
      stops: [{ branch_ids: ["far", "near"] }],
      table: full_table(["start", "far", "near", "end"], line_cost({ start: 0, far: 20, near: 5, end: 10 })),
    },
    {
      name: "three stops, two branches, scrambled costs",
      stops: stops_of(3),
      table: full_table(["start", "a1", "a2", "b1", "b2", "c1", "c2", "end"], scrambled_cost),
    },
    {
      name: "two stops, two branches, scrambled costs",
      stops: stops_of(2),
      table: full_table(["start", "a1", "a2", "b1", "b2", "end"], scrambled_cost),
    },
  ];

  for (const { name, stops, table } of cases) {
    for (const keep_order of [false, true]) {
      it(`${name}, keep_order ${keep_order}`, () => {
        const pairs = needed_pairs("start", "end", stops, keep_order);
        const full = best_with(table, stops, keep_order);
        const smaller = best_with(table, stops, keep_order, new Set(keys_of(pairs)));
        expect(smaller).not.toBeNull();
        expect(smaller!.order).toEqual(full!.order);
        expect(smaller!.branches).toEqual(full!.branches);
        expect(smaller!.total_seconds).toBe(full!.total_seconds);
        expect(smaller!.total_meters).toBe(full!.total_meters);
        expect(smaller!.plans_tried).toBe(full!.plans_tried);
      });
    }
  }
});
