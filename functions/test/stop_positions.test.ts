import { describe, expect, it } from "vitest";
import { needed_pairs, pair_key, plan_matrix_requests, GEOAPIFY_MATRIX_BILLING, type MatrixPair } from "../src/matrix_plan";
import { allowed_orders, find_best_plan, permutations, type StopOptions } from "../src/optimizer";
import type { LegCost, StopPosition } from "../src/types";

/** Every valid lock combination: each stop any/first/last, at most one first and one last. */
function lock_combinations(stop_count: number): StopPosition[][] {
  let combos: StopPosition[][] = [[]];
  for (let index = 0; index < stop_count; index += 1) {
    combos = combos.flatMap((combo) => (["any", "first", "last"] as const).map((position) => [...combo, position]));
  }
  return combos.filter(
    (combo) => combo.filter((p) => p === "first").length <= 1 && combo.filter((p) => p === "last").length <= 1,
  );
}

function respects(order: number[], positions: StopPosition[]): boolean {
  return positions.every(
    (position, stop) =>
      position === "any" ||
      (position === "first" && order[0] === stop) ||
      (position === "last" && order[order.length - 1] === stop),
  );
}

function factorial(n: number): number {
  return n <= 1 ? 1 : n * factorial(n - 1);
}

/** Stops named a, b, c... with branches a1, a2, b1, b2... */
function stops_of(count: number): { branch_ids: string[] }[] {
  return Array.from({ length: count }, (_, stop_index) => {
    const letter = String.fromCharCode(97 + stop_index);
    return { branch_ids: [`${letter}1`, `${letter}2`] };
  });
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

function keys_of(pairs: MatrixPair[]): Set<string> {
  return new Set(pairs.map((pair) => pair_key(pair.from_id, pair.to_id)));
}

/** The cheapest plan by brute force over every permutation that respects the locks. */
function brute_force_best(stops: { branch_ids: string[] }[], positions: StopPosition[]): number {
  let best = Infinity;
  for (const order of permutations(stops.length).filter((o) => respects(o, positions))) {
    const pick = (stop: number, mask: number) => stops[stop].branch_ids[(mask >> stop) & 1];
    for (let mask = 0; mask < 1 << stops.length; mask += 1) {
      const nodes = ["start", ...order.map((stop) => pick(stop, mask)), "end"];
      let total = 0;
      for (let i = 0; i < nodes.length - 1; i += 1) {
        total += scrambled_cost(nodes[i], nodes[i + 1]).seconds;
      }
      best = Math.min(best, total);
    }
  }
  return best;
}

function label(positions: StopPosition[]): string {
  return positions.join(",");
}

describe("lock combinations", () => {
  it("has 7 valid combinations for 2 stops and 13 for 3 stops", () => {
    expect(lock_combinations(2)).toHaveLength(7);
    expect(lock_combinations(3)).toHaveLength(13);
  });
});

for (const stop_count of [2, 3]) {
  describe(`${stop_count} stops`, () => {
    const stops = stops_of(stop_count);

    for (const positions of lock_combinations(stop_count)) {
      it(`[${label(positions)}] allows only orders that respect the locks`, () => {
        const orders = allowed_orders(stop_count, positions);
        const locks = positions.filter((p) => p !== "any").length;
        expect(orders).toHaveLength(factorial(stop_count - locks));
        expect(orders.every((order) => respects(order, positions))).toBe(true);
        expect(orders).toEqual(permutations(stop_count).filter((order) => respects(order, positions)));
      });

      it(`[${label(positions)}] the optimizer picks the cheapest locked plan`, () => {
        const plan = find_best_plan({
          start_id: "start",
          end_id: "end",
          stops: optimizer_stops(stops),
          leg_cost: scrambled_cost,
          keep_order: false,
          positions,
        });
        expect(plan).not.toBeNull();
        expect(respects(plan!.order, positions)).toBe(true);
        expect(plan!.total_seconds).toBe(brute_force_best(stops, positions));
        expect(plan!.plans_tried).toBe(allowed_orders(stop_count, positions).length * 2 ** stop_count);
      });

      it(`[${label(positions)}] the matrix plan skips pairs no allowed order needs, with the same best plan`, () => {
        const pairs = needed_pairs("start", "end", stops, false, positions);
        const keys = keys_of(pairs);
        const unlocked = keys_of(needed_pairs("start", "end", stops, false));
        expect([...keys].every((key) => unlocked.has(key))).toBe(true);

        // Exactly the pairs some allowed order uses.
        const used = new Set<string>();
        for (const order of allowed_orders(stop_count, positions)) {
          const nodes = [["start"], ...order.map((stop) => stops[stop].branch_ids), ["end"]];
          for (let i = 0; i < nodes.length - 1; i += 1) {
            nodes[i].forEach((from) => nodes[i + 1].forEach((to) => used.add(pair_key(from, to))));
          }
        }
        expect(keys).toEqual(used);

        const first = positions.indexOf("first");
        const last = positions.indexOf("last");
        if (first !== -1) {
          expect(pairs.filter((pair) => pair.from_id === "start").every((pair) => stops[first].branch_ids.includes(pair.to_id))).toBe(true);
        }
        if (last !== -1) {
          expect(pairs.filter((pair) => pair.to_id === "end").every((pair) => stops[last].branch_ids.includes(pair.from_id))).toBe(true);
        }
        if (positions.some((p) => p !== "any")) {
          expect(keys.size).toBeLessThan(unlocked.size);
        }

        const smaller = find_best_plan({
          start_id: "start",
          end_id: "end",
          stops: optimizer_stops(stops),
          leg_cost: (from, to) => (keys.has(pair_key(from, to)) ? scrambled_cost(from, to) : null),
          keep_order: false,
          positions,
        });
        expect(smaller!.total_seconds).toBe(brute_force_best(stops, positions));

        // Every planned request covers the needed pairs.
        const covered = new Set<string>();
        for (const request of plan_matrix_requests(pairs, GEOAPIFY_MATRIX_BILLING)) {
          request.origin_ids.forEach((from) => request.destination_ids.forEach((to) => covered.add(pair_key(from, to))));
        }
        expect([...keys].every((key) => covered.has(key))).toBe(true);
      });

      it(`[${label(positions)}] keep_order still locks everything`, () => {
        const identity = Array.from({ length: stop_count }, (_, i) => i);
        expect(allowed_orders(stop_count, positions, true)).toEqual([identity]);
        expect(keys_of(needed_pairs("start", "end", stops, true, positions))).toEqual(
          keys_of(needed_pairs("start", "end", stops, true)),
        );
      });
    }
  });
}
