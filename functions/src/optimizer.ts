// Brute-force route optimizer. Pure.
//
// With at most 3 stops and 2 branches per stop there are at most 3! x 2^3 = 48 plans,
// so trying every plan is instant and always finds the true optimum for the matrix we have.

import type { LegCost, StopPosition } from "./types";

export interface BranchOption {
  /** Unique node ID used with leg_cost. */
  id: string;
}

export interface StopOptions<T extends BranchOption> {
  query: string;
  branches: T[];
}

export type LegCostLookup = (from_id: string, to_id: string) => LegCost | null;

export interface OptimizerInput<T extends BranchOption> {
  start_id: string;
  end_id: string;
  stops: StopOptions<T>[];
  leg_cost: LegCostLookup;
  keep_order: boolean;
  /** Aligned with stops; missing means every stop is "any". */
  positions?: StopPosition[];
}

export interface PlannedLeg extends LegCost {
  from_id: string;
  to_id: string;
}

export interface OptimizerResult<T extends BranchOption> {
  /** Indexes into the input stops, in visiting order. */
  order: number[];
  /** The chosen branch for each visited stop, aligned with `order`. */
  branches: T[];
  legs: PlannedLeg[];
  total_seconds: number;
  total_meters: number;
  plans_tried: number;
}

/** All permutations of [0, 1, ..., n - 1], in lexicographic order. */
export function permutations(n: number): number[][] {
  if (n === 0) {
    return [[]];
  }
  const result: number[][] = [];
  const walk = (prefix: number[], remaining: number[]): void => {
    if (remaining.length === 0) {
      result.push(prefix);
      return;
    }
    remaining.forEach((value, index) => {
      walk([...prefix, value], [...remaining.slice(0, index), ...remaining.slice(index + 1)]);
    });
  };
  walk(
    [],
    Array.from({ length: n }, (_, index) => index),
  );
  return result;
}

/** Every way to pick one branch index per stop, given each stop's branch count. */
export function branch_combinations(branch_counts: number[]): number[][] {
  let combos: number[][] = [[]];
  for (const count of branch_counts) {
    const next: number[][] = [];
    for (const combo of combos) {
      for (let index = 0; index < count; index += 1) {
        next.push([...combo, index]);
      }
    }
    combos = next;
  }
  return combos;
}

/**
 * The stop orders the user allows: only the listed order with keep_order, otherwise every
 * permutation with the "first" stop first and the "last" stop last.
 */
export function allowed_orders(stop_count: number, positions: readonly StopPosition[] = [], keep_order = false): number[][] {
  if (keep_order) {
    return [Array.from({ length: stop_count }, (_, index) => index)];
  }
  const first = positions.indexOf("first");
  const last = positions.indexOf("last");
  return permutations(stop_count).filter(
    (order) => (first === -1 || order[0] === first) && (last === -1 || order[order.length - 1] === last),
  );
}

function is_better(seconds: number, meters: number, best: { total_seconds: number; total_meters: number } | null): boolean {
  if (best === null) {
    return true;
  }
  if (seconds !== best.total_seconds) {
    return seconds < best.total_seconds;
  }
  return meters < best.total_meters;
}

/**
 * Tries every allowed stop order (allowed_orders: keep_order and first/last locks) times every combination of one
 * branch per stop. Skips plans with any missing leg. Returns the plan with the lowest total
 * seconds, ties broken by fewer meters, or null when no plan is complete.
 */
export function find_best_plan<T extends BranchOption>(input: OptimizerInput<T>): OptimizerResult<T> | null {
  const { start_id, end_id, stops, leg_cost, keep_order, positions = [] } = input;
  if (stops.length === 0) {
    return null;
  }
  const orders = allowed_orders(stops.length, positions, keep_order);
  const combos = branch_combinations(stops.map((stop) => stop.branches.length));

  let best: OptimizerResult<T> | null = null;
  let plans_tried = 0;

  for (const order of orders) {
    for (const combo of combos) {
      plans_tried += 1;
      // combo[i] is the branch index for stop i (in input order).
      const branches = order.map((stop_index) => stops[stop_index].branches[combo[stop_index]]);
      const node_ids = [start_id, ...branches.map((branch) => branch.id), end_id];

      const legs: PlannedLeg[] = [];
      let total_seconds = 0;
      let total_meters = 0;
      let complete = true;
      for (let index = 0; index < node_ids.length - 1; index += 1) {
        const cost = leg_cost(node_ids[index], node_ids[index + 1]);
        if (cost === null) {
          complete = false;
          break;
        }
        legs.push({ from_id: node_ids[index], to_id: node_ids[index + 1], ...cost });
        total_seconds += cost.seconds;
        total_meters += cost.meters;
      }

      if (complete && is_better(total_seconds, total_meters, best)) {
        best = { order: [...order], branches, legs, total_seconds, total_meters, plans_tried: 0 };
      }
    }
  }

  return best === null ? null : { ...best, plans_tried };
}
