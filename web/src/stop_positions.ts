// Keeps the per-stop position picks (Any, First, Last) in line with the stops list. Pure.

export type StopPosition = "any" | "first" | "last";

export const STOP_POSITION_LABELS: Readonly<Record<StopPosition, string>> = {
  any: "Any",
  first: "First",
  last: "Last",
};

/**
 * Sets one stop's position. Only one stop can be First and one Last, so picking First or Last
 * moves that lock off whichever stop had it before.
 */
export function set_stop_position(positions: readonly StopPosition[], index: number, position: StopPosition): StopPosition[] {
  return positions.map((current, current_index) => {
    if (current_index === index) {
      return position;
    }
    return position !== "any" && current === position ? "any" : current;
  });
}

/** Positions for `count` stops from saved data: unknown values become Any, duplicate locks are dropped. */
export function clean_stop_positions(value: unknown, count: number): StopPosition[] {
  let positions: StopPosition[] = Array.from({ length: count }, () => "any");
  if (!Array.isArray(value)) {
    return positions;
  }
  value.slice(0, count).forEach((position, index) => {
    if (position === "first" || position === "last") {
      if (!positions.includes(position)) {
        positions = set_stop_position(positions, index, position);
      }
    }
  });
  return positions;
}

/** The list with the item at `from` moved to `to`, everything else keeping its order. */
export function move_item<T>(items: readonly T[], from: number, to: number): T[] {
  const result = [...items];
  if (from < 0 || from >= result.length || to < 0 || to >= result.length || from === to) {
    return result;
  }
  const [moved] = result.splice(from, 1);
  result.splice(to, 0, moved);
  return result;
}
