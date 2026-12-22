// The planner form as data: what each stop became (store or address), picked addresses, and the
// fresh form Clear all returns to. Pure, so it can be tested without a page.
//
// Every stop is one field. Picking a store or an address from its dropdown decides what it is.
// Unpicked text is guessed: a known brand is a store, text that looks like an address is an
// address (looked up at search time), anything else is a store search. Tapping the stop's label
// overrides the guess.

import { looks_like_address } from "./address_detection";
import { clean_picked, pick_still_matches, type AddressSuggestion, type PickedPlace } from "./address_lookup";
import type { Fix } from "./location";
import type { SavedTrip } from "./saved_trips";
import { clean_stop_positions, type StopPosition } from "./stop_positions";

export type StopKind = "store" | "address";

/** Everything about one stop besides its text and its Any/First/Last lock. */
export interface StopDetail {
  /** What the stop is right now: picked, tapped, or guessed from its text. */
  kind: StopKind;
  /** The address or place picked for an Address stop; null until one is picked. */
  picked: PickedPlace | null;
  /** The store picked from the dropdown, while the field still shows it; null otherwise. */
  store_pick: string | null;
  /** True once the user tapped the label to choose Store or Address: no more guessing. */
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
  return { kind: "store", picked: null, store_pick: null, kind_chosen: false, choices: [], error: null };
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

/** A fresh page: no start, one blank stop, no end, default settings. */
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
    form.stop_details.every((detail) => detail.kind === "store" && detail.picked === null && !detail.kind_chosen) &&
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

/**
 * Details for `count` stops from saved data; anything unknown becomes a fresh stop. Snapshots from
 * the old Store / Address toggle (with `auto_switched`, no `store_pick`) load the same way.
 */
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
      store_pick: kind === "store" && typeof raw.store_pick === "string" && raw.store_pick.trim() ? raw.store_pick : null,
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
 * What unpicked text counts as: a known brand is a store, text that looks like an address is an
 * address, and anything else is a store search.
 */
export function guess_stop_kind(text: string, is_known_store: (text: string) => boolean): StopKind {
  return looks_like_address(text, is_known_store) ? "address" : "store";
}

/** The kind a stop has for `text`: its pick, else the user's tap, else the guess. */
function decided_kind(detail: StopDetail, text: string, is_known_store: (text: string) => boolean): StopKind {
  if (detail.picked) {
    return "address";
  }
  if (detail.store_pick !== null || detail.kind_chosen) {
    return detail.kind;
  }
  return guess_stop_kind(text, is_known_store);
}

/**
 * A stop after the user typed `text`. Typing over a pick drops it (the text is guessed again
 * unless the user tapped the label), and search-time choices and errors go away. An emptied
 * field starts fresh.
 */
export function stop_after_typing(detail: StopDetail, text: string, is_known_store: (text: string) => boolean): StopDetail {
  if (!text.trim()) {
    return new_stop_detail();
  }
  const next: StopDetail = { ...detail, choices: [], error: null };
  if (!pick_still_matches(next.picked, text)) {
    next.picked = null;
  }
  if (next.store_pick !== null && next.store_pick.trim() !== text.trim()) {
    next.store_pick = null;
  }
  next.kind = decided_kind(next, text, is_known_store);
  return next;
}

/**
 * The user tapped the stop's label to make it a store or an address. That holds until the field
 * is emptied. Making it a store drops an address pick; making it an address drops a store pick.
 */
export function set_stop_kind(detail: StopDetail, kind: StopKind): StopDetail {
  return {
    ...detail,
    kind,
    picked: kind === "address" ? detail.picked : null,
    store_pick: kind === "store" ? detail.store_pick : null,
    kind_chosen: true,
    choices: [],
    error: null,
  };
}

/** The user picked an address or place from the dropdown (or a search-time choice): a fixed stop. */
export function pick_stop_address(detail: StopDetail, picked: PickedPlace): StopDetail {
  return { ...detail, kind: "address", picked, store_pick: null, choices: [], error: null };
}

/** The user picked a store from the dropdown: a store stop, branch chosen at search time. */
export function pick_stop_store(detail: StopDetail, label: string): StopDetail {
  return { ...detail, kind: "store", picked: null, store_pick: label, kind_chosen: false, choices: [], error: null };
}

/**
 * Decides every unpicked, untapped stop from its text at search time, when the full store list has
 * had time to load. Picks, taps, choices and errors are kept.
 */
export function settle_stop_kinds(
  stops: readonly string[],
  details: readonly StopDetail[],
  is_known_store: (text: string) => boolean,
): StopDetail[] {
  return stops.map((text, index) => {
    const detail = details[index] ?? new_stop_detail();
    const kind = decided_kind(detail, text, is_known_store);
    return kind === detail.kind ? detail : { ...detail, kind };
  });
}

/** Details for a saved trip's stops: a saved pick is a fixed address, anything else a picked store. */
export function details_for_trip(trip: Pick<SavedTrip, "stops" | "stop_places">): StopDetail[] {
  return trip.stops.map((stop, index) => {
    const place = trip.stop_places?.[index] ?? null;
    return place ? pick_stop_address(new_stop_detail(), { ...place, label: stop }) : pick_stop_store(new_stop_detail(), stop);
  });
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
