// DOM rendering helpers. No Firebase calls here.

import { attach_address_autocomplete, type AddressFetchResult } from "./address_autocomplete";
import type { AddressSuggestion } from "./address_lookup";
import { attach_autocomplete } from "./autocomplete";
import type { AlternativeRoute, RouteResult, RouteView, StopInOrder, UsageSummary } from "./firebase_client";
import type { SavedTrip } from "./saved_trips";
import type { Suggestion } from "./store_suggestions";
import { finish_line, format_time, type TripTimes } from "./trip_times";
import { new_stop_detail, type StopDetail, type StopKind } from "./planner_state";
import { STOP_POSITION_LABELS, type StopPosition } from "./stop_positions";

export const MAX_STOPS = 3;
const SHARE_STATUS_MS = 3000;

/** The status line under the search button changes on these client-side timers. */
export const SEARCH_STATUS_STEPS: readonly { after_ms: number; text: string }[] = [
  { after_ms: 0, text: "Finding stores near you..." },
  { after_ms: 4000, text: "Picking the fastest order..." },
  { after_ms: 10000, text: "Still looking, one store is hard to find..." },
];
export const MAX_STOP_LENGTH = 60;
/** An Address stop holds a whole street address. Matches MAX_TEXT_LENGTH on the server. */
export const MAX_ADDRESS_LENGTH = 200;

export function get_element<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing element #${id}`);
  }
  return element as T;
}

function create_element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  class_name?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (class_name) {
    element.className = class_name;
  }
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

// ---- Dates and numbers ----

/** "2027-01-01" -> "January 1, 2027" (the date is a UTC calendar day). */
export function format_reset_date(resets_on: string): string {
  const date = new Date(`${resets_on}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return resets_on;
  }
  return date.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function format_minutes(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}

/** "25 min", or "about 25 min" when the time is an estimate. */
function format_drive_time(minutes: number, timing_source: RouteResult["timing_source"]): string {
  return timing_source === "padded" ? `about ${format_minutes(minutes)}` : format_minutes(minutes);
}

function format_miles(miles: number): string {
  return `${miles.toFixed(1)} mi`;
}

// ---- Stops list ----

export interface StopHandlers {
  on_input: (index: number, value: string) => void;
  on_remove: (index: number) => void;
  /** Moves the stop at `from` to `to`. `from_keyboard` keeps focus on its handle afterwards. */
  on_move: (from: number, to: number, from_keyboard: boolean) => void;
  on_position: (index: number, position: StopPosition) => void;
  /** The user chose Store or Address for a stop. */
  on_kind: (index: number, kind: StopKind) => void;
  /** The user picked an address suggestion (or a search-time choice) for an Address stop. */
  on_pick_address: (index: number, suggestion: AddressSuggestion) => void;
}

const GRIP_SVG =
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">' +
  '<circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/>' +
  '<circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>';

/**
 * The drag handle for one stop. Press and drag to move the stop: it follows the finger and the
 * others slide aside; letting go moves it. Arrow keys move it one place on a keyboard.
 */
function reorder_handle(index: number, count: number, item: HTMLLIElement, list: HTMLOListElement, handlers: StopHandlers): HTMLButtonElement {
  const handle = create_element("button", "icon_button drag_handle");
  handle.type = "button";
  handle.id = `stop_handle_${index}`;
  handle.innerHTML = GRIP_SVG;
  handle.setAttribute("aria-label", `Reorder stop ${index + 1}: drag, or use the arrow keys`);
  handle.title = "Drag to reorder";

  handle.addEventListener("keydown", (event) => {
    const to = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : null;
    if (to !== null) {
      event.preventDefault();
      if (to >= 0 && to < count) {
        handlers.on_move(index, to, true);
      }
    }
  });

  handle.addEventListener("pointerdown", (event) => {
    if (event.button > 0) {
      return;
    }
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const rows = [...list.children] as HTMLElement[];
    const rects = rows.map((row) => row.getBoundingClientRect());
    const gap = rects.length > 1 ? rects[1].top - rects[0].bottom : 0;
    const step = rects[index].height + gap;
    const start_y = event.clientY;
    let target = index;
    list.classList.add("reordering");
    item.classList.add("dragging");

    const on_pointer_move = (move: PointerEvent) => {
      const dy = move.clientY - start_y;
      item.style.transform = `translateY(${dy}px)`;
      const center = rects[index].top + rects[index].height / 2 + dy;
      target = rects.filter((rect, row) => row !== index && rect.top + rect.height / 2 < center).length;
      rows.forEach((row, row_index) => {
        if (row_index === index) {
          return;
        }
        const shift = index < target && row_index > index && row_index <= target ? -step : target < index && row_index >= target && row_index < index ? step : 0;
        row.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };
    const finish = (commit: boolean) => {
      handle.removeEventListener("pointermove", on_pointer_move);
      handle.removeEventListener("pointerup", on_up);
      handle.removeEventListener("pointercancel", on_cancel);
      rows.forEach((row) => (row.style.transform = ""));
      list.classList.remove("reordering");
      item.classList.remove("dragging");
      if (commit && target !== index) {
        handlers.on_move(index, target, false);
      }
    };
    const on_up = () => finish(true);
    const on_cancel = () => finish(false);
    handle.addEventListener("pointermove", on_pointer_move);
    handle.addEventListener("pointerup", on_up);
    handle.addEventListener("pointercancel", on_cancel);
  });
  return handle;
}

export interface StopListOptions {
  positions: readonly StopPosition[];
  /** Keep my order fixes every stop: the arrows show and the Any/First/Last pickers hide. */
  keep_order: boolean;
  /** Autofill suggestions for what's typed in a Store stop. */
  suggest: (typed: string) => Suggestion[];
  /** Aligned with the stops: Store or Address, picks, notes, choices and errors. */
  details: readonly StopDetail[];
  /** Address suggestions for what's typed in an Address stop. */
  fetch_addresses: (typed: string) => Promise<AddressFetchResult>;
}

/** Any / First / Last for one stop. */
function position_picker(index: number, options: StopListOptions, handlers: StopHandlers): HTMLSelectElement {
  const select = create_element("select", "position_select");
  select.id = `stop_position_${index}`;
  select.setAttribute("aria-label", `Where stop ${index + 1} goes`);
  for (const position of ["any", "first", "last"] as const) {
    const option = create_element("option", undefined, STOP_POSITION_LABELS[position]);
    option.value = position;
    select.append(option);
  }
  const position = options.positions[index] ?? "any";
  select.value = position;
  select.dataset.locked = String(position !== "any");
  select.title = "Where this stop goes in the route";
  select.addEventListener("change", () => handlers.on_position(index, select.value as StopPosition));
  return select;
}

function icon_button(label: string, symbol: string, disabled: boolean, on_click: () => void): HTMLButtonElement {
  const button = create_element("button", "icon_button", symbol);
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.disabled = disabled;
  button.addEventListener("click", on_click);
  return button;
}

/** Store / Address for one stop, as two pressed-or-not buttons. */
function kind_toggle(index: number, kind: StopKind, handlers: StopHandlers): HTMLDivElement {
  const group = create_element("div", "kind_toggle");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", `Stop ${index + 1} is a`);
  for (const [value, label] of [
    ["store", "Store"],
    ["address", "Address"],
  ] as const) {
    const button = create_element("button", "kind_button", label);
    button.type = "button";
    button.id = `stop_kind_${index}_${value}`;
    button.setAttribute("aria-pressed", String(kind === value));
    button.title = value === "store" ? "Find the fastest branch nearby" : "A street address or one exact place";
    button.addEventListener("click", () => {
      if (kind !== value) {
        handlers.on_kind(index, value);
      }
    });
    group.append(button);
  }
  return group;
}

/** The line under a stop: its type, the auto-switch note, a search-time error and choices. */
function stop_extra(index: number, detail: StopDetail, handlers: StopHandlers): HTMLDivElement {
  const extra = create_element("div", "stop_extra");
  extra.append(kind_toggle(index, detail.kind, handlers));
  if (detail.kind === "address" && detail.auto_switched) {
    const note = create_element("p", "stop_note");
    note.append("Looks like an address, so it's set to Address. ");
    const undo = create_element("button", "link_button inline_link", "Make it a store");
    undo.type = "button";
    undo.addEventListener("click", () => handlers.on_kind(index, "store"));
    note.append(undo);
    extra.append(note);
  } else if (detail.kind === "address" && !detail.picked && !detail.error && detail.choices.length === 0) {
    extra.append(create_element("p", "stop_note", "Pick the address from the list as you type."));
  }
  if (detail.error) {
    const error = create_element("p", "stop_error", detail.error);
    error.id = `stop_error_${index}`;
    error.setAttribute("role", "alert");
    extra.append(error);
  }
  if (detail.choices.length > 0) {
    const heading = create_element("p", "stop_note", "Which one did you mean?");
    const list = create_element("ul", "address_choices");
    list.setAttribute("aria-label", `Matches for stop ${index + 1}`);
    detail.choices.forEach((choice, choice_index) => {
      const item = create_element("li");
      const button = create_element("button", "address_choice");
      button.type = "button";
      button.id = `stop_choice_${index}_${choice_index}`;
      button.append(create_element("span", "suggestion_label", choice.name ?? choice.address));
      if (choice.name) {
        button.append(create_element("span", "suggestion_address", choice.address));
      }
      button.addEventListener("click", () => handlers.on_pick_address(index, choice));
      item.append(button);
      list.append(item);
    });
    extra.append(heading, list);
  }
  return extra;
}

/**
 * One row per stop on the route line: its number, the stop's text and the controls that matter
 * right now. Arrows only with Keep my order (the order is otherwise chosen for you), the
 * position picker only without it, and an × on every stop (a lone stop is cleared instead).
 * Under it: Store / Address, and for an Address stop its note, error or choices. A Store stop
 * gets the store autofill; an Address stop gets address suggestions.
 */
export function render_stops(
  list: HTMLOListElement,
  stops: string[],
  handlers: StopHandlers,
  options: StopListOptions,
): void {
  const several = stops.length > 1;
  list.replaceChildren(
    ...stops.map((value, index) => {
      const item = create_element("li", "stop_row");
      const position = options.positions[index] ?? "any";
      // Every stop gets the same controls; a stop without a detail yet is a fresh Store stop.
      const detail = options.details[index] ?? new_stop_detail();
      const is_address = detail.kind === "address";
      item.dataset.locked = String(options.keep_order || position !== "any");
      item.dataset.kind = is_address ? "address" : "store";
      const number = create_element("span", "stop_number spine_node", String(index + 1));
      number.setAttribute("aria-hidden", "true");

      const input = create_element("input", "text_input stop_input");
      input.type = "text";
      input.value = value;
      input.maxLength = is_address ? MAX_ADDRESS_LENGTH : MAX_STOP_LENGTH;
      input.id = `stop_input_${index}`;
      input.placeholder = is_address
        ? "Street address or place"
        : index === 0
          ? "Store, like Target"
          : index === 1
            ? "Another store, like Kohl's"
            : "Another store";
      input.setAttribute("aria-label", `Stop ${index + 1}${is_address ? ", address" : ""}`);
      if (detail.error) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", `stop_error_${index}`);
      }
      input.autocomplete = "off";
      input.enterKeyHint = "next";
      input.addEventListener("input", () => handlers.on_input(index, input.value));
      const combo = is_address
        ? attach_address_autocomplete(input, {
            fetch: options.fetch_addresses,
            on_pick: (suggestion) => handlers.on_pick_address(index, suggestion),
          }).wrapper
        : attach_autocomplete(input, {
            suggest: options.suggest,
            on_pick: (label) => handlers.on_input(index, label),
          });

      const controls = create_element("div", "stop_controls");
      if (several && options.keep_order) {
        controls.append(reorder_handle(index, stops.length, item, list, handlers));
      }
      if (several && !options.keep_order) {
        controls.append(position_picker(index, options, handlers));
      }
      const remove = icon_button(several ? `Remove stop ${index + 1}` : "Clear this stop", "×", false, () =>
        handlers.on_remove(index),
      );
      remove.classList.add("remove_button");
      controls.append(remove);

      item.append(number, combo, controls);
      if (detail) {
        item.append(stop_extra(index, detail, handlers));
      }
      return item;
    }),
  );
}

// ---- Saved trips ----

export interface SavedTripHandlers {
  on_load: (trip: SavedTrip) => void;
  on_remove: (trip: SavedTrip) => void;
}

/** One chip per saved trip: tap to fill the planner, × to forget it. Hidden when there are none. */
export function render_saved_trips(container: HTMLElement, trips: readonly SavedTrip[], handlers: SavedTripHandlers): void {
  container.hidden = trips.length === 0;
  if (trips.length === 0) {
    container.replaceChildren();
    return;
  }
  const heading = create_element("h2", "saved_trips_title", "Saved trips");
  const list = create_element("ul", "saved_trip_list");
  for (const trip of trips) {
    const item = create_element("li", "saved_trip");
    const load = create_element("button", "saved_trip_load", trip.name);
    load.type = "button";
    load.title = trip.stops.join(", ");
    load.addEventListener("click", () => handlers.on_load(trip));
    const remove = icon_button(`Forget ${trip.name}`, "×", false, () => handlers.on_remove(trip));
    remove.classList.add("saved_trip_remove");
    item.append(load, remove);
    list.append(item);
  }
  container.replaceChildren(heading, list);
}

// ---- Sharing ----

/** "<minutes> min, <miles> mi: start > stop > stop > end" ("about" for estimates), plus the Apple Maps link. */
export function share_text(result: RouteResult): string {
  const start = result.legs[0]?.from_label ?? "";
  const end = result.legs[result.legs.length - 1]?.to_label ?? result.end_label;
  const places = [start, ...result.stops_in_order.map((stop) => stop.name), end].join(" > ");
  const about = result.timing_source === "padded" ? "about " : "";
  const lines = [`${about}${result.total_minutes} min, ${result.total_miles} mi: ${places}`];
  if (result.apple_maps_url) {
    lines.push(`Apple Maps: ${result.apple_maps_url}`);
  }
  return lines.join("\n");
}

let share_status_timer: number | undefined;

function show_share_status(status: HTMLElement, text: string): void {
  status.textContent = text;
  status.hidden = false;
  window.clearTimeout(share_status_timer);
  share_status_timer = window.setTimeout(() => {
    status.hidden = true;
  }, SHARE_STATUS_MS);
}

async function copy_trip(result: RouteResult, status: HTMLElement): Promise<void> {
  const text = `${share_text(result)}\nGoogle Maps: ${result.maps_url}`;
  try {
    await navigator.clipboard.writeText(text);
    show_share_status(status, "Trip link copied");
  } catch {
    show_share_status(status, "Couldn't copy the trip link");
  }
}

/** Runs inside the tap handler so the share sheet is allowed to open. */
function share_trip(result: RouteResult, status: HTMLElement): void {
  if (typeof navigator.share === "function") {
    navigator.share({ title: "My route", text: share_text(result), url: result.maps_url }).catch((error: unknown) => {
      if ((error as { name?: string } | null)?.name === "AbortError") {
        return;
      }
      void copy_trip(result, status);
    });
    return;
  }
  void copy_trip(result, status);
}

// ---- Attribution ----

/**
 * Google keeps its plain "Google Maps" line; other providers show their links, plus
 * "Drive times by Google" when the times came from Google's computeRoutes.
 */
function render_attribution(result: RouteResult): HTMLElement[] {
  if (result.provider === "google") {
    // Required attribution when Places and Routes results are shown without a Google map.
    const google = create_element("p", "google_attribution", "Google Maps");
    google.setAttribute("translate", "no");
    return [google];
  }
  const line = create_element("p", "map_attribution");
  result.attribution.forEach((item, index) => {
    if (index > 0) {
      line.append(document.createTextNode(" · "));
    }
    if (item.url) {
      const link = create_element("a", undefined, item.label);
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      line.append(link);
    } else {
      line.append(document.createTextNode(item.label));
    }
  });
  if (result.timing_source !== "google") {
    return [line];
  }
  const timing = create_element("p", "timing_attribution", "Drive times by Google");
  timing.setAttribute("translate", "no");
  return [line, timing];
}

// ---- Result card ----

export interface ResultOptions {
  /** The route on screen: the fastest, or one with another branch swapped in. */
  view: RouteView;
  /** The swap being shown, or null for the fastest route. */
  alternative: AlternativeRoute | null;
  times: TripTimes;
  round_trip: boolean;
  now_ms: number;
  default_trip_name: string;
  on_swap: (alternative: AlternativeRoute) => void;
  on_back: () => void;
  on_save_trip: (name: string) => void;
}

/** "Closest we found is 7.9 mi away": the stop's nearest branch is far from the route. */
export function far_note(miles: number): string {
  return `Closest we found is ${miles.toFixed(1)} mi away`;
}

function lock_badge(stop: StopInOrder): HTMLElement | null {
  if (!stop.locked) {
    return null;
  }
  const label = stop.position === "first" ? "Locked first" : stop.position === "last" ? "Locked last" : "Locked in your order";
  const badge = create_element("span", "result_stop_lock", stop.position === "any" ? "Your order" : STOP_POSITION_LABELS[stop.position]);
  badge.setAttribute("aria-label", label);
  badge.title = label;
  return badge;
}

function leg_item(leg: RouteResult["legs"][number], timing_source: RouteResult["timing_source"]): HTMLLIElement {
  const item = create_element("li", "result_leg");
  item.setAttribute("aria-label", `${leg.from_label} to ${leg.to_label}`);
  item.append(
    create_element("span", "result_leg_time", format_drive_time(leg.minutes, timing_source)),
    create_element("span", "result_leg_miles", format_miles(leg.miles)),
  );
  return item;
}

function end_item(kind: "start" | "end", label: string, time_text: string | null): HTMLLIElement {
  const item = create_element("li", `result_point result_${kind}`);
  item.append(create_element("span", "spine_node", ""), create_element("span", "result_point_label", label));
  if (time_text) {
    item.append(create_element("span", "result_point_time", time_text));
  }
  return item;
}

/** Letters and digits only, lowercase: "Kohl's" and "kohls" give the same key. */
function loose_key(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** The other branch of this stop, offered as a one-tap swap with the time difference. */
function swap_button(alternative: AlternativeRoute, on_swap: (alternative: AlternativeRoute) => void): HTMLButtonElement {
  const button = create_element("button", "swap_button");
  button.type = "button";
  const delta = alternative.delta_minutes;
  const difference = delta === 0 ? "same time" : delta > 0 ? `+${delta} min` : `${delta} min`;
  const street = alternative.address.split(",")[0];
  button.append(
    create_element("span", "swap_label", `Use ${alternative.name}, ${street}`),
    create_element("span", "swap_delta", difference),
  );
  button.setAttribute("aria-label", `Use ${alternative.name} at ${alternative.address} instead, ${difference}`);
  button.addEventListener("click", () => on_swap(alternative));
  return button;
}

function save_trip_form(default_name: string, on_save: (name: string) => void, status: HTMLElement): HTMLElement {
  const wrapper = create_element("div", "save_trip");
  const open_button = create_element("button", "secondary_button", "Save trip");
  open_button.type = "button";
  const form = create_element("div", "save_trip_form");
  form.hidden = true;
  const input = create_element("input", "text_input save_trip_input");
  input.type = "text";
  input.maxLength = 40;
  input.value = default_name;
  input.setAttribute("aria-label", "Trip name");
  const save = create_element("button", "primary_button save_trip_confirm", "Save");
  save.type = "button";
  const cancel = create_element("button", "link_button", "Cancel");
  cancel.type = "button";
  form.append(input, save, cancel);
  open_button.addEventListener("click", () => {
    form.hidden = false;
    open_button.hidden = true;
    input.focus();
    input.select();
  });
  cancel.addEventListener("click", () => {
    form.hidden = true;
    open_button.hidden = false;
  });
  const confirm = () => {
    const name = input.value.trim();
    if (!name) {
      input.focus();
      return;
    }
    on_save(name);
    form.hidden = true;
    open_button.hidden = false;
    show_share_status(status, `Saved “${name}”`);
  };
  save.addEventListener("click", confirm);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      confirm();
    }
  });
  wrapper.append(open_button, form);
  return wrapper;
}

/**
 * The trip as one route line: a map, the start, each drive time on the line between places,
 * each stop with its branch, address, arrival time and hours, then the end. Each
 * stop offers its other branch. The line draws in once when it appears.
 */
export function render_result(card: HTMLElement, result: RouteResult, options: ResultOptions): void {
  const { view, alternative, times } = options;
  const shown: RouteResult = { ...result, ...view };

  const heading = create_element(
    "h2",
    "result_title",
    alternative ? `With ${alternative.name} on ${alternative.address.split(",")[0]}` : "Fastest route",
  );

  // The total is the big number; when you're done and how far you drive sit beside it.
  const totals = create_element("p", "result_totals");
  const side = create_element("span", "result_side");
  side.append(
    create_element("span", "result_finish", finish_line(times.finish_ms, options.now_ms, options.round_trip)),
    create_element("span", "result_miles", format_miles(view.total_miles)),
  );
  totals.append(create_element("span", "result_minutes", format_drive_time(view.total_minutes, view.timing_source)), side);

  const banner = alternative ? create_element("div", "swap_banner") : null;
  if (banner && alternative) {
    const delta = alternative.delta_minutes;
    banner.append(
      create_element(
        "span",
        undefined,
        `${delta > 0 ? `${delta} min longer` : delta < 0 ? `${-delta} min shorter` : "Same time"} than the fastest route.`,
      ),
    );
    const back = create_element("button", "link_button", "Back to fastest route");
    back.type = "button";
    back.addEventListener("click", options.on_back);
    banner.append(back);
  }

  const map = create_element("div", "result_map");
  map.setAttribute("aria-hidden", "true");
  const map_image = create_element("img", "result_map_image");
  map_image.id = "route_map_image";
  map_image.alt = "";
  map_image.width = 600;
  map_image.height = 300;
  map_image.hidden = true;
  map.append(map_image);

  const route = create_element("ol", "result_route");
  const start_label = view.legs[0]?.from_label ?? "Start";
  const end_label = view.legs[view.legs.length - 1]?.to_label ?? result.end_label;
  route.append(end_item("start", start_label, `Leave ${format_time(times.departure_ms)}`));
  view.stops_in_order.forEach((stop, index) => {
    const leg = view.legs[index];
    if (leg) {
      route.append(leg_item(leg, view.timing_source));
    }
    const item = create_element("li", "result_stop");
    item.dataset.locked = String(stop.locked);
    const name_line = create_element("span", "result_stop_name_line");
    name_line.append(create_element("span", "result_stop_name", stop.name));
    const badge = lock_badge(stop);
    if (badge) {
      name_line.append(badge);
    }
    item.append(create_element("span", "spine_node", String(index + 1)), name_line);
    // A picked street address is its own name; don't show it twice.
    if (!(stop.fixed && stop.address === stop.name)) {
      item.append(create_element("span", "result_stop_address", stop.address));
    }
    const meta = create_element("span", "result_stop_meta");
    meta.append(create_element("span", "result_stop_arrive", `Arrive ${format_time(times.arrive_ms[index])}`));
    if (stop.hours) {
      meta.append(create_element("span", `result_stop_hours hours_${stop.hours.status}`, stop.hours.note));
    }
    item.append(meta);
    if (typeof stop.far_nearest_miles === "number") {
      item.append(create_element("span", "result_stop_far", far_note(stop.far_nearest_miles)));
    }
    if (stop.category_label) {
      item.append(create_element("span", "result_stop_query", stop.category_label));
    } else if (!stop.fixed && !loose_key(stop.name).startsWith(loose_key(stop.query))) {
      item.append(create_element("span", "result_stop_query", `You typed “${stop.query}”`));
    }
    if (!alternative) {
      for (const other of result.alternatives.filter((alt) => alt.stop_query === stop.query && alt.replaces_name === stop.name)) {
        item.append(swap_button(other, options.on_swap));
      }
    }
    route.append(item);
  });
  const last_leg = view.legs[view.stops_in_order.length];
  if (last_leg) {
    route.append(leg_item(last_leg, view.timing_source));
  }
  route.append(end_item("end", end_label, `${options.round_trip ? "Back" : "Arrive"} ${format_time(times.finish_ms)}`));

  const actions = create_element("div", "result_actions");
  const maps_link = create_element("a", "primary_button maps_button", "Open in Google Maps");
  maps_link.href = view.maps_url;
  maps_link.target = "_blank";
  maps_link.rel = "noopener noreferrer";
  actions.append(maps_link);
  const secondary = create_element("div", "secondary_actions");
  if (view.apple_maps_url) {
    const apple_link = create_element("a", "secondary_button", "Apple Maps");
    apple_link.href = view.apple_maps_url;
    apple_link.target = "_blank";
    apple_link.rel = "noopener noreferrer";
    apple_link.setAttribute("aria-label", "Open in Apple Maps");
    secondary.append(apple_link);
  }
  const share_button = create_element("button", "secondary_button", "Share trip");
  share_button.type = "button";
  secondary.append(share_button);
  const share_status = create_element("p", "share_status");
  share_status.setAttribute("role", "status");
  share_status.hidden = true;
  share_button.addEventListener("click", () => share_trip(shown, share_status));
  actions.append(secondary, save_trip_form(options.default_trip_name, options.on_save_trip, share_status), share_status);

  const attribution = render_attribution(shown);

  card.replaceChildren(
    ...[heading, totals, banner, map, route, actions, ...attribution].filter((node): node is HTMLElement => node !== null),
  );
  card.hidden = false;
}

/** Shows the route map once it arrives; null leaves the space empty. */
export function show_route_map(image: string | null): void {
  const element = document.getElementById("route_map_image") as HTMLImageElement | null;
  if (!element) {
    return;
  }
  if (image) {
    element.src = image;
    element.hidden = false;
    element.parentElement?.classList.add("loaded");
  } else {
    element.parentElement?.setAttribute("hidden", "");
  }
}

// ---- Messages ----

export function show_message(text: string, options: { show_sign_in?: boolean; tone?: "error" | "info" } = {}): void {
  const box = get_element<HTMLDivElement>("message_box");
  get_element<HTMLParagraphElement>("message_text").textContent = text;
  get_element<HTMLButtonElement>("message_sign_in_button").hidden = !options.show_sign_in;
  box.dataset.tone = options.tone ?? "error";
  box.hidden = false;
}

export function clear_message(): void {
  get_element<HTMLDivElement>("message_box").hidden = true;
}

/** Shows the search status line, or hides it with null. */
export function show_search_status(text: string | null): void {
  const status = get_element<HTMLParagraphElement>("search_status");
  status.textContent = text ?? "";
  status.hidden = text === null;
}

export function set_busy(busy: boolean, label = "Finding fastest route…"): void {
  const button = get_element<HTMLButtonElement>("find_button");
  button.disabled = busy;
  button.setAttribute("aria-busy", String(busy));
  get_element("find_spinner").hidden = !busy;
  get_element("find_label").textContent = busy ? label : "Find fastest route";
}

// ---- Account ----

export type AccountView =
  | { state: "loading" }
  | { state: "signed_out" }
  | { state: "signed_in"; email: string; uid: string; usage: UsageSummary | null };

/** The short header line: "19 of 20 searches left" or "Premium". */
export function usage_line(usage: UsageSummary | null): string {
  if (!usage) {
    return "";
  }
  if (usage.plan === "premium" || usage.searches_left === null) {
    return "Premium";
  }
  return `${usage.searches_left} of ${usage.free_searches_per_month} searches left`;
}

/** The same, spelled out for the tooltip and screen readers. */
export function usage_detail(usage: UsageSummary | null): string {
  if (!usage) {
    return "";
  }
  if (usage.plan === "premium" || usage.searches_left === null) {
    return "Premium: unlimited searches";
  }
  return `${usage.searches_left} of ${usage.free_searches_per_month} free searches left this month`;
}

/** "19 of 20 searches left", with "searches" dropped on narrow screens by CSS. */
function render_usage_pill(element: HTMLElement, usage: UsageSummary | null): void {
  const line = usage_line(usage);
  const match = /^(\d+ of \d+ )searches( left)$/.exec(line);
  if (!match) {
    element.textContent = line;
    return;
  }
  element.replaceChildren(
    document.createTextNode(match[1]),
    create_element("span", "usage_word", "searches"),
    document.createTextNode(match[2]),
  );
}

export function render_account(view: AccountView): void {
  get_element("auth_loading").hidden = view.state !== "loading";
  get_element("sign_in_button").hidden = view.state !== "signed_out";
  get_element("signed_in_box").hidden = view.state !== "signed_in";
  get_element("footer_account").hidden = view.state !== "signed_in";
  const uid_text = get_element("uid_text");
  const usage_text = get_element("usage_text");
  if (view.state === "signed_in") {
    get_element("account_email").textContent = view.email;
    render_usage_pill(usage_text, view.usage);
    usage_text.title = usage_detail(view.usage);
    usage_text.setAttribute("aria-label", usage_detail(view.usage));
    usage_text.hidden = view.usage === null;
    uid_text.textContent = `User ID: ${view.uid}`;
    uid_text.hidden = false;
  } else {
    uid_text.textContent = "";
    uid_text.hidden = true;
  }
}

// ---- Errors ----

interface CallableErrorLike {
  code?: string;
  message?: string;
  details?: unknown;
}

export interface FriendlyError {
  text: string;
  show_sign_in: boolean;
}

/**
 * The Firebase SDK adds the HTTP status to callable error messages ("... try again. [404]",
 * "internal [0]"). The user should never see it.
 */
export function strip_status_suffix(message: string): string {
  return message.replace(/\s*\[\d{1,3}\]\s*$/, "").trim();
}

/** Maps Firebase callable and auth errors to a message for the user. */
export function friendly_error(error: unknown): FriendlyError {
  const { code = "", message = "", details } = (error ?? {}) as CallableErrorLike;
  const short_code = code.replace(/^(functions|auth)\//, "");
  const clean_message = strip_status_suffix(message);
  const server_message = clean_message && clean_message !== short_code && clean_message !== "internal" ? clean_message : "";

  switch (short_code) {
    case "resource-exhausted": {
      const { resets_on: reset, free_searches_per_month: free } =
        (details as { resets_on?: string; free_searches_per_month?: number } | undefined) ?? {};
      if (reset) {
        const used_all = typeof free === "number" ? `all ${free} free searches` : "all your free searches";
        return {
          text: `You've used ${used_all} this month. They reset on ${format_reset_date(reset)}.`,
          show_sign_in: false,
        };
      }
      return { text: server_message || "Route Optimizer is busy today. Please try again tomorrow.", show_sign_in: false };
    }
    case "not-found":
      return { text: server_message || "Couldn't find one of your places. Check the spelling and try again.", show_sign_in: false };
    case "invalid-argument":
      return { text: server_message || "Something in the form needs fixing. Check it and try again.", show_sign_in: false };
    case "unauthenticated":
      return { text: "Sign in with Google to search.", show_sign_in: true };
    case "unavailable":
    case "deadline-exceeded":
      return { text: "The maps service had a problem, try again.", show_sign_in: false };
    case "popup-closed-by-user":
    case "cancelled-popup-request":
    case "user-cancelled":
      return { text: "Sign-in was cancelled. Sign in with Google to search.", show_sign_in: true };
    case "popup-blocked":
      return { text: "Your browser blocked the sign-in window. Allow pop-ups or try again.", show_sign_in: true };
    case "network-request-failed":
      return { text: "You seem to be offline. Check your connection and try again.", show_sign_in: false };
    default:
      break;
  }
  if (short_code === "internal" && server_message) {
    return { text: server_message, show_sign_in: false };
  }
  if (!navigator.onLine || short_code === "internal" || error instanceof TypeError) {
    return { text: "Couldn't reach Route Optimizer. Check your connection and try again.", show_sign_in: false };
  }
  return { text: server_message || "Something went wrong. Please try again.", show_sign_in: false };
}
