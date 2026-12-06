// Plans which drive-time pairs to ask for, and how to group them into provider requests. Pure.
//
// The optimizer only ever looks up:
//   start -> any branch, branch -> branch of a different stop, any branch -> end.
// With keep_order it only looks up consecutive pairs:
//   start -> stop 1 branches, stop k branches -> stop k+1 branches, last stop branches -> end.
// With a first or last lock it only asks for the pairs some allowed order uses (start -> the
// first stop, the last stop -> end, and no pair leaving the last stop or entering the first).
// A provider request is a rectangle (every origin x every destination) and is billed as one,
// so the pairs are grouped into rectangles that cost the least under that provider's rule.

import { allowed_orders } from "./optimizer";
import type { StopPosition } from "./types";

export interface MatrixPair {
  from_id: string;
  to_id: string;
}

/** One provider request: every origin to every destination. */
export interface MatrixRequestPlan {
  origin_ids: string[];
  destination_ids: string[];
}

export interface MatrixBillingRule {
  name: string;
  /** Billed units (elements or credits) for one request of this shape. */
  request_cost: (origins: number, destinations: number) => number;
  /** Largest origins x destinations one request may hold. */
  max_elements: number;
}

/** Google Compute Route Matrix: billed per element. 625 elements per request without traffic. */
export const GOOGLE_MATRIX_BILLING: MatrixBillingRule = {
  name: "google",
  request_cost: (origins, destinations) => origins * destinations,
  max_elements: 625,
};

/** Geoapify Route Matrix: max(sources, targets) x min(sources, targets, 10) credits, up to 1,000 pairs. */
export const GEOAPIFY_MATRIX_BILLING: MatrixBillingRule = {
  name: "geoapify",
  request_cost: (origins, destinations) => Math.max(origins, destinations) * Math.min(origins, destinations, 10),
  max_elements: 1000,
};

export interface StopBranchIds {
  branch_ids: string[];
}

export function pair_key(from_id: string, to_id: string): string {
  return `${from_id}>${to_id}`;
}

/** The pairs consecutive stops use in at least one of `orders`, in a stable order. */
export function pairs_for_orders(start_id: string, end_id: string, stops: StopBranchIds[], orders: number[][]): MatrixPair[] {
  const pairs: MatrixPair[] = [];
  const seen = new Set<string>();
  const add = (from_id: string, to_id: string): void => {
    const key = pair_key(from_id, to_id);
    if (!seen.has(key)) {
      seen.add(key);
      pairs.push({ from_id, to_id });
    }
  };
  for (const order of orders) {
    const nodes = [[start_id], ...order.map((stop_index) => stops[stop_index].branch_ids), [end_id]];
    for (let index = 0; index < nodes.length - 1; index += 1) {
      for (const from_id of nodes[index]) {
        for (const to_id of nodes[index + 1]) {
          add(from_id, to_id);
        }
      }
    }
  }
  return pairs;
}

/** Every pair the optimizer can look up, in a stable order. */
export function needed_pairs(
  start_id: string,
  end_id: string,
  stops: StopBranchIds[],
  keep_order: boolean,
  positions: readonly StopPosition[] = [],
): MatrixPair[] {
  const pairs: MatrixPair[] = [];
  if (stops.length === 0) {
    return pairs;
  }
  if (!keep_order && positions.some((position) => position !== "any")) {
    return pairs_for_orders(start_id, end_id, stops, allowed_orders(stops.length, positions));
  }
  if (keep_order) {
    for (const to_id of stops[0].branch_ids) {
      pairs.push({ from_id: start_id, to_id });
    }
    for (let index = 0; index < stops.length - 1; index += 1) {
      for (const from_id of stops[index].branch_ids) {
        for (const to_id of stops[index + 1].branch_ids) {
          pairs.push({ from_id, to_id });
        }
      }
    }
    for (const from_id of stops[stops.length - 1].branch_ids) {
      pairs.push({ from_id, to_id: end_id });
    }
    return pairs;
  }

  for (const stop of stops) {
    for (const to_id of stop.branch_ids) {
      pairs.push({ from_id: start_id, to_id });
    }
  }
  stops.forEach((stop, stop_index) => {
    for (const from_id of stop.branch_ids) {
      stops.forEach((other, other_index) => {
        if (other_index === stop_index) {
          return;
        }
        for (const to_id of other.branch_ids) {
          pairs.push({ from_id, to_id });
        }
      });
      pairs.push({ from_id, to_id: end_id });
    }
  });
  return pairs;
}

function request_cost(request: MatrixRequestPlan, rule: MatrixBillingRule): number {
  return rule.request_cost(request.origin_ids.length, request.destination_ids.length);
}

/** Total billed units (elements or credits) for a set of requests. */
export function plan_cost(requests: MatrixRequestPlan[], rule: MatrixBillingRule): number {
  return requests.reduce((total, request) => total + request_cost(request, rule), 0);
}

/** Total origins x destinations across requests. */
export function plan_elements(requests: MatrixRequestPlan[]): number {
  return requests.reduce((total, request) => total + request.origin_ids.length * request.destination_ids.length, 0);
}

function union(a: string[], b: string[]): string[] {
  const seen = new Set(a);
  return [...a, ...b.filter((id) => !seen.has(id))];
}

function merge(a: MatrixRequestPlan, b: MatrixRequestPlan): MatrixRequestPlan {
  return { origin_ids: union(a.origin_ids, b.origin_ids), destination_ids: union(a.destination_ids, b.destination_ids) };
}

/**
 * Groups pairs into requests. Starts from one request per set of origins that share exactly the
 * same destinations (no wasted cells), then merges two requests whenever that does not raise the
 * cost under `rule`, preferring the merge that saves the most. The result costs no more than the
 * exact grouping and uses as few requests as that allows. Every pair is covered.
 */
export function plan_matrix_requests(pairs: MatrixPair[], rule: MatrixBillingRule): MatrixRequestPlan[] {
  const destinations_by_origin = new Map<string, string[]>();
  for (const pair of pairs) {
    const destinations = destinations_by_origin.get(pair.from_id) ?? [];
    if (!destinations.includes(pair.to_id)) {
      destinations.push(pair.to_id);
    }
    destinations_by_origin.set(pair.from_id, destinations);
  }

  const by_destination_set = new Map<string, MatrixRequestPlan>();
  for (const [origin_id, destination_ids] of destinations_by_origin) {
    const signature = [...destination_ids].sort().join("\u0000");
    const existing = by_destination_set.get(signature);
    if (existing) {
      existing.origin_ids.push(origin_id);
    } else {
      by_destination_set.set(signature, { origin_ids: [origin_id], destination_ids: [...destination_ids] });
    }
  }
  const requests = [...by_destination_set.values()].filter(
    (request) => request.origin_ids.length * request.destination_ids.length <= rule.max_elements,
  );
  // Requests too big for one call are split by origin.
  for (const request of by_destination_set.values()) {
    if (request.origin_ids.length * request.destination_ids.length > rule.max_elements) {
      for (const origin_id of request.origin_ids) {
        requests.push({ origin_ids: [origin_id], destination_ids: [...request.destination_ids] });
      }
    }
  }

  for (;;) {
    let best: { i: number; j: number; saving: number; merged: MatrixRequestPlan } | null = null;
    for (let i = 0; i < requests.length; i += 1) {
      for (let j = i + 1; j < requests.length; j += 1) {
        const merged = merge(requests[i], requests[j]);
        if (merged.origin_ids.length * merged.destination_ids.length > rule.max_elements) {
          continue;
        }
        const saving = request_cost(requests[i], rule) + request_cost(requests[j], rule) - request_cost(merged, rule);
        if (saving >= 0 && (best === null || saving > best.saving)) {
          best = { i, j, saving, merged };
        }
      }
    }
    if (best === null) {
      return requests;
    }
    requests.splice(best.j, 1);
    requests[best.i] = best.merged;
  }
}
