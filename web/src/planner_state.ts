// The planner form as data: stop types, picked addresses, and the fresh form Clear all returns
// to. Pure, so it can be tested without a page.

import { looks_like_address } from "./address_detection";
import { clean_picked, pick_still_matches, type AddressSuggestion, type PickedPlace } from "./address_lookup";
import type { Fix } from "./location";
import { clean_stop_positions, type StopPosition } from "./stop_positions";

export type StopKind = "store" | "address";

/** Everything about one stop besides its text and its Any/First/Last lock. */
export interface StopDetail {
  kind: StopKind;
  /** The suggestion picked for an Address stop; null until one is picked. */
  picked: PickedPlace | null;
  /** True after the text was switched to Address automatically, to show a note that undoes it. */
  auto_switched: boolean;
  /** True once the user chose Store or Address by hand: no more automatic switching. */
  kind_chosen: boolean;
  /** Matches to pick from when a typed address had several at search time. */
  choices: AddressSuggestion[];
  /** "Couldn't find that address", shown on the stop. */
  error: string | null;
}

/** Form values: kept in sessionStorage while the user signs in, and what Clear all resets. */
export interface FormSnapshot {
  start_text: string;
  start_coords: Fix | null;
  start_pick: PickedPlace | null;
  stops: string[];
  stop_positions: StopPosition[];
  stop_details: StopDetail[];
  keep_order: boolean;
  end_text: string;
  end_pick: PickedPlace | null;
  use_home: boolean;
  save_home: boolean;
  round_trip: boolean;
  leave: string;
  leave_time: string;
  dwell: string;
}

export const DEFAULT_LEAVE = "now";
export const DEFAULT_DWELL = "15";

export function new_stop_detail(): StopDetail {
  return { kind: "store", picked: null, auto_switched: false, kind_chosen: false, choices: [], error: null };
}

/**
 * One more blank stop at the end. Stops, locks and details always grow together, so every stop
 * has its own detail (a stop without one couldn't be made an address).
 */
export function add_blank_stop(
  stops: readonly string[],
  stop_positions: readonly StopPosition[],
  stop_details: readonly StopDetail[],
): { stops: string[]; stop_positions: StopPosition[]; stop_details: StopDetail[] } {
  const count = stops.length + 1;
  return {
    stops: [...stops, ""],
    stop_positions: clean_stop_positions([...stop_positions, "any"], count),
    stop_details: [...Array.from({ length: stops.length }, (_, index) => stop_details[index] ?? new_stop_detail()), new_stop_detail()],
  };
}

/** A fresh page: no start, one blank Store stop, no end, default settings. */
export function empty_form(): FormSnapshot {
  return {
    start_text: "",
    start_coords: null,
    start_pick: null,
    stops: [""],
    stop_positions: ["any"],
    stop_details: [new_stop_detail()],
    keep_order: false,
    end_text: "",
    end_pick: null,
    use_home: false,
    save_home: false,
    round_trip: false,
    leave: DEFAULT_LEAVE,
    leave_time: "",
    dwell: DEFAULT_DWELL,
  };
}

/**
 * True when Clear all would change nothing on screen, so it can skip "Clear everything?".
 * `showing` is whether a result or a message is on screen.
 */
export function is_form_empty(form: FormSnapshot, showing: { result: boolean; message: boolean }): boolean {
  return (
    !showing.result &&
    !showing.message &&
    !form.start_text.trim() &&
    form.start_coords === null &&
    form.stops.length === 1 &&
    !form.stops[0].trim() &&
    form.stop_positions.every((position) => position === "any") &&
    form.stop_details.every((detail) => detail.kind === "store" && detail.picked === null) &&
    !form.keep_order &&
    !form.end_text.trim() &&
    !form.use_home &&
    !form.save_home &&
    !form.round_trip &&
    form.leave === DEFAULT_LEAVE &&
    !form.leave_time &&
    form.dwell === DEFAULT_DWELL
  );
}

/** Details for `count` stops from saved data; anything unknown becomes a fresh Store stop. */
export function clean_stop_details(value: unknown, count: number): StopDetail[] {
  return Array.from({ length: count }, (_, index) => {
    const raw = Array.isArray(value) ? (value[index] as Record<string, unknown> | undefined) : undefined;
    if (typeof raw !== "object" || raw === null) {
      return new_stop_detail();
    }
    const kind: StopKind = raw.kind === "address" ? "address" : "store";
    return {
      kind,
      picked: kind === "address" ? clean_picked(raw.picked) : null,
      auto_switched: kind === "address" && raw.auto_switched === true,
      kind_chosen: raw.kind_chosen === true,
      choices: [],
      error: null,
    };
  });
}

/** Restores a whole snapshot from storage, filling anything missing or bad from the empty form. */
export function clean_form(value: unknown, max_stops: number): FormSnapshot {
  const fresh = empty_form();
  if (typeof value !== "object" || value === null) {
    return fresh;
  }
  const raw = value as Partial<Record<keyof FormSnapshot, unknown>>;
  const text = (field: unknown, fallback: string) => (typeof field === "string" ? field : fallback);
  const stops =
    Array.isArray(raw.stops) && raw.stops.length > 0
      ? raw.stops.slice(0, max_stops).map((stop) => (typeof stop === "string" ? stop : ""))
      : fresh.stops;
  const coords = raw.start_coords as Partial<Fix> | null | undefined;
  return {
    start_text: text(raw.start_text, ""),
    start_coords:
      coords && typeof coords.lat === "number" && typeof coords.lng === "number"
        ? { lat: coords.lat, lng: coords.lng, accuracy: typeof coords.accuracy === "number" ? coords.accuracy : 0 }
        : null,
    start_pick: clean_picked(raw.start_pick),
    stops,
    stop_positions: clean_stop_positions(raw.stop_positions, stops.length),
    stop_details: clean_stop_details(raw.stop_details, stops.length),
    keep_order: raw.keep_order === true,
    end_text: text(raw.end_text, ""),
    end_pick: clean_picked(raw.end_pick),
    use_home: raw.use_home === true,
    save_home: raw.save_home === true,
    round_trip: raw.round_trip === true,
    leave: text(raw.leave, DEFAULT_LEAVE),
    leave_time: text(raw.leave_time, ""),
    dwell: text(raw.dwell, DEFAULT_DWELL),
  };
}

/**
 * A stop after the user typed `text`. A Store stop that looks like an address switches to Address
 * (with a note) unless the user chose its type by hand. Typing over a pick drops it, and any
 * search-time choices or error go away.
 */
export function stop_after_typing(detail: StopDetail, text: string, is_known_store: (text: string) => boolean): StopDetail {
  const next: StopDetail = { ...detail, choices: [], error: null };
  if (next.kind === "store" && !next.kind_chosen && looks_like_address(text, is_known_store)) {
    next.kind = "address";
    next.auto_switched = true;
  }
  if (!pick_still_matches(next.picked, text)) {
    next.picked = null;
  }
  return next;
}

/** The user chose Store or Address by hand. Switching to Store drops the pick. */
export function set_stop_kind(detail: StopDetail, kind: StopKind): StopDetail {
  return {
    ...detail,
    kind,
    picked: kind === "address" ? detail.picked : null,
    auto_switched: false,
    kind_chosen: true,
    choices: [],
    error: null,
  };
}

/** The user picked a suggestion for an Address stop. */
export function pick_stop_address(detail: StopDetail, picked: PickedPlace): StopDetail {
  return { ...detail, kind: "address", picked, choices: [], error: null };
}

/** stop_places for the request: each Address stop's pick, null for Store stops. */
export function stop_places_for(details: readonly StopDetail[]): (PickedPlace | null)[] {
  return details.map((detail) => (detail.kind === "address" ? detail.picked : null));
}

/** Address stops with text but no pick yet: these are looked up once at search time. */
export function unpicked_address_stops(stops: readonly string[], details: readonly StopDetail[]): number[] {
  return details.flatMap((detail, index) =>
    detail.kind === "address" && !pick_still_matches(detail.picked, stops[index] ?? "") && (stops[index] ?? "").trim()
      ? [index]
      : [],
  );
}
