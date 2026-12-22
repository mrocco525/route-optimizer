// App entry: wires the form, sign-in and the find_best_route call together.

import "@fontsource-variable/familjen-grotesk";
import "./styles.css";
import type { User } from "firebase/auth";
import { attach_address_autocomplete, type AddressFetchResult } from "./address_autocomplete";
import {
  choose_bias,
  pick_still_matches,
  to_picked,
  type AddressSuggestion,
  type PickedPlace,
} from "./address_lookup";
import {
  autocomplete_address,
  fetch_route_map,
  find_best_route,
  finish_redirect_sign_in,
  get_usage,
  match_address,
  reverse_geocode_location,
  sign_in_with_google,
  sign_out_user,
  watch_auth_state,
  type AlternativeRoute,
  type RouteRequest,
  type RouteResult,
  type UsageSummary,
} from "./firebase_client";
import {
  MAX_STOPS,
  MAX_STOP_LENGTH,
  clear_message,
  friendly_error,
  get_element,
  render_account,
  render_result,
  render_saved_trips,
  render_stops,
  set_busy,
  SEARCH_STATUS_STEPS,
  show_message,
  show_route_map,
  show_kind_label,
  show_search_status,
} from "./ui";
import { get_precise_fix, LocationFailure, type Fix } from "./location";
import {
  add_blank_stop,
  clean_form,
  clean_stop_details,
  details_for_trip,
  empty_form,
  is_form_empty,
  new_stop_detail,
  pick_stop_address,
  pick_stop_store,
  set_stop_kind,
  settle_stop_kinds,
  stop_after_typing,
  stop_places_for,
  unpicked_address_stops,
  type FormSnapshot,
  type StopDetail,
} from "./planner_state";
import { clean_stop_positions, move_item, set_stop_position, type StopPosition } from "./stop_positions";
import {
  add_recent_stops,
  clean_recent_stops,
  clean_saved_trips,
  default_trip_name,
  remove_trip,
  save_trip,
  type SavedEnd,
  type SavedTrip,
} from "./saved_trips";
import { is_known_store, load_all_stores, suggest_stops } from "./store_suggestions";
import { DEFAULT_DWELL_MINUTES, departure_ms, phone_time_zone, trip_times } from "./trip_times";

const HOME_STORAGE_KEY = "route_optimizer_home";
const PENDING_SEARCH_KEY = "route_optimizer_pending_search";
const RECENT_STOPS_KEY = "route_optimizer_recent_stops";
const SAVED_TRIPS_KEY = "route_optimizer_saved_trips";

type Coords = Fix;

/** Only the label the user typed and the place ID the server returned. No coordinates or other map data. */
interface SavedHome {
  label: string;
  place_id: string;
}

// ---- Elements ----

const route_form = get_element<HTMLFormElement>("route_form");
const start_input = get_element<HTMLInputElement>("start_input");
const use_location_button = get_element<HTMLButtonElement>("use_location_button");
const location_status = get_element<HTMLDivElement>("location_status");
const location_text = get_element<HTMLSpanElement>("location_text");
const clear_location_button = get_element<HTMLButtonElement>("clear_location_button");
const stops_list = get_element<HTMLOListElement>("stops_list");
const add_stop_button = get_element<HTMLButtonElement>("add_stop_button");
const keep_order_toggle = get_element<HTMLInputElement>("keep_order_toggle");
const keep_order_hint = get_element<HTMLSpanElement>("keep_order_hint");
const end_input = get_element<HTMLInputElement>("end_input");
const save_home_checkbox = get_element<HTMLInputElement>("save_home_checkbox");
const home_choice = get_element<HTMLDivElement>("home_choice");
const use_home_button = get_element<HTMLButtonElement>("use_home_button");
const forget_home_button = get_element<HTMLButtonElement>("forget_home_button");
const result_card = get_element<HTMLElement>("result_card");
const saved_trips_box = get_element<HTMLElement>("saved_trips");
const round_trip_button = get_element<HTMLButtonElement>("round_trip_button");
const round_trip_text = get_element<HTMLParagraphElement>("round_trip_text");
const end_field_row = get_element<HTMLDivElement>("end_field_row");
const save_home_row = get_element<HTMLLabelElement>("save_home_row");
const leave_select = get_element<HTMLSelectElement>("leave_select");
const leave_time_input = get_element<HTMLInputElement>("leave_time_input");
const dwell_select = get_element<HTMLSelectElement>("dwell_select");
const sign_in_button = get_element<HTMLButtonElement>("sign_in_button");
const message_sign_in_button = get_element<HTMLButtonElement>("message_sign_in_button");
const sign_out_button = get_element<HTMLButtonElement>("sign_out_button");
const clear_all_button = get_element<HTMLButtonElement>("clear_all_button");
const clear_confirm = get_element<HTMLDivElement>("clear_confirm");
const clear_confirm_button = get_element<HTMLButtonElement>("clear_confirm_button");
const clear_cancel_button = get_element<HTMLButtonElement>("clear_cancel_button");
const message_box = get_element<HTMLDivElement>("message_box");

// ---- State ----

let current_user: User | null = null;
let current_usage: UsageSummary | null = null;
let start_coords: Coords | null = null;
let stops: string[] = [""];
/** Any / First / Last for each stop, aligned with stops. */
let stop_positions: StopPosition[] = ["any"];
/** Store or address, picks, choices and errors for each stop, aligned with stops. */
let stop_details: StopDetail[] = [new_stop_detail()];
/** The start or end picked from the address suggestions, while the field still shows it. */
let start_pick: PickedPlace | null = null;
let end_pick: PickedPlace | null = null;
/** The device's position when location is already allowed, to center address suggestions. */
let device_fix: { lat: number; lng: number } | null = null;
/** Bumped by Clear all so a search still running is dropped when it answers. */
let search_generation = 0;
let status_timers: number[] = [];
/** Address suggestions already fetched, by text and rough bias, so backspacing costs nothing. */
const address_cache = new Map<string, AddressFetchResult>();
/** Shown after the accuracy line: address lookup progress or why there's no address. */
let address_note: string | null = null;
/** Bumped on every lookup so a slow, stale answer is ignored. */
let address_lookup_id = 0;
let use_home = false;
let round_trip = false;
let searching = false;
/** The last search and how it was asked for, for swaps, saved trips and arrival times. */
let last_search: { request: RouteRequest; result: RouteResult; end: SavedEnd } | null = null;
/** Map images already drawn, by their points, so swapping back doesn't draw again. */
const map_images = new Map<string, string | null>();

// ---- Storage helpers (storage can be unavailable, e.g. private mode) ----

function read_json<T>(storage: () => Storage, key: string): T | null {
  try {
    const raw = storage().getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write_json(storage: () => Storage, key: string, value: unknown): void {
  try {
    storage().setItem(key, JSON.stringify(value));
  } catch {
    // Storage is a convenience; the app works without it.
  }
}

function remove_key(storage: () => Storage, key: string): void {
  try {
    storage().removeItem(key);
  } catch {
    // Ignore unavailable storage.
  }
}

const local_storage = () => window.localStorage;
const session_storage = () => window.sessionStorage;

function load_home(): SavedHome | null {
  const home = read_json<SavedHome>(local_storage, HOME_STORAGE_KEY);
  return home && typeof home.label === "string" && typeof home.place_id === "string" && home.place_id ? home : null;
}

function load_recent_stops(): string[] {
  return clean_recent_stops(read_json<unknown>(local_storage, RECENT_STOPS_KEY));
}

function load_saved_trips(): SavedTrip[] {
  return clean_saved_trips(read_json<unknown>(local_storage, SAVED_TRIPS_KEY));
}

// ---- Rendering ----

/**
 * Focuses a stop's field with the caret at the end, after its row was drawn again while the user
 * typed. Its dropdown is asked for straight away, since the keystroke went to the old row.
 */
function focus_stop(index: number): void {
  const input = document.getElementById(`stop_input_${index}`) as HTMLInputElement | null;
  if (input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event("input"));
  }
}

/** Updates one stop's Store / Address label in place, so its field keeps focus while typing. */
function refresh_stop_label(index: number): void {
  const label = document.getElementById(`stop_kind_${index}`) as HTMLButtonElement | null;
  const detail = stop_details[index] ?? new_stop_detail();
  if (label) {
    show_kind_label(label, index, detail.kind, stops[index] ?? "");
    label.closest<HTMLElement>(".stop_row")?.setAttribute("data-kind", detail.kind);
  }
}

/** Decides every unpicked, untapped stop from its text, now that the full store list has loaded. */
function settle_stops(): void {
  stop_details = settle_stop_kinds(stops, stop_details, is_known_store);
  stops.forEach((_, index) => refresh_stop_label(index));
}

/** Where address suggestions are centered: the start, else the device, else nowhere. */
function address_bias(): { lat: number; lng: number } | null {
  return choose_bias(pick_still_matches(start_pick, start_input.value) ? start_pick : null, start_coords, device_fix);
}

/** Address and place suggestions for a stop, the start or the end. */
async function fetch_addresses(typed: string): Promise<AddressFetchResult> {
  if (!current_user) {
    return { suggestions: [], note: "Sign in to see address suggestions." };
  }
  const bias = address_bias();
  const key = `${typed.trim().toLowerCase()}|${bias ? `${bias.lat.toFixed(2)},${bias.lng.toFixed(2)}` : "none"}`;
  const cached = address_cache.get(key);
  if (cached) {
    return cached;
  }
  const { suggestions, limited } = await autocomplete_address(typed.trim(), bias);
  const result: AddressFetchResult = limited
    ? { suggestions: [], note: "Address suggestions are used up for today. Type the full address; we'll look it up when you search." }
    : { suggestions, note: null };
  address_cache.set(key, result);
  return result;
}

function refresh_stops(focus_index?: number): void {
  render_stops(stops_list, stops, {
    on_input: (index, value) => {
      stops[index] = value;
      const before = stop_details[index] ?? new_stop_detail();
      const after = stop_after_typing(before, value, is_known_store);
      stop_details[index] = after;
      // Draw the row again only when a search-time error or choices went; otherwise just its label.
      if (before.choices.length > 0 || before.error !== null) {
        refresh_stops();
        focus_stop(index);
      } else {
        refresh_stop_label(index);
      }
    },
    on_remove: (index) => {
      if (stops.length === 1) {
        // A lone stop is cleared instead of removed.
        stops = [""];
        stop_positions = ["any"];
        stop_details = [new_stop_detail()];
        refresh_stops(0);
        return;
      }
      stops.splice(index, 1);
      stop_positions.splice(index, 1);
      stop_details.splice(index, 1);
      refresh_stops(Math.min(index, stops.length - 1));
    },
    on_move: (from, to, from_keyboard) => {
      stops = move_item(stops, from, to);
      stop_positions = move_item(stop_positions, from, to);
      stop_details = move_item(stop_details, from, to);
      refresh_stops();
      if (from_keyboard) {
        document.getElementById(`stop_handle_${to}`)?.focus();
      }
    },
    on_position: (index, position) => {
      stop_positions = set_stop_position(stop_positions, index, position);
      refresh_stops();
      document.getElementById(`stop_position_${index}`)?.focus();
    },
    on_kind: (index, kind) => {
      stop_details[index] = set_stop_kind(stop_details[index] ?? new_stop_detail(), kind);
      refresh_stops();
      document.getElementById(`stop_kind_${index}`)?.focus();
    },
    on_pick_address: (index, suggestion) => {
      const picked = to_picked(suggestion);
      stops[index] = picked.label;
      stop_details[index] = pick_stop_address(stop_details[index] ?? new_stop_detail(), picked);
      refresh_stops();
      document.getElementById(`stop_input_${index}`)?.focus();
    },
    on_pick_store: (index, label) => {
      stops[index] = label;
      stop_details[index] = pick_stop_store(stop_details[index] ?? new_stop_detail(), label);
      refresh_stops();
      document.getElementById(`stop_input_${index}`)?.focus();
    },
  }, {
    positions: stop_positions,
    keep_order: keep_order_toggle.checked,
    suggest: (typed) => suggest_stops(typed, load_recent_stops()),
    details: stop_details,
    fetch_addresses,
  });
  add_stop_button.hidden = stops.length >= MAX_STOPS;
  if (focus_index !== undefined) {
    document.getElementById(`stop_input_${focus_index}`)?.focus();
  }
}

function refresh_round_trip(): void {
  round_trip_button.setAttribute("aria-pressed", String(round_trip));
  round_trip_text.hidden = !round_trip;
  end_field_row.hidden = round_trip;
  save_home_row.hidden = round_trip;
  end_input.disabled = round_trip;
}

function refresh_saved_trips(): void {
  render_saved_trips(saved_trips_box, load_saved_trips(), {
    on_load: (trip) => load_trip(trip),
    on_remove: (trip) => {
      write_json(local_storage, SAVED_TRIPS_KEY, remove_trip(load_saved_trips(), trip.name));
      refresh_saved_trips();
    },
  });
}

/** Fills the planner from a saved trip. The start stays as it is. */
function load_trip(trip: SavedTrip): void {
  clear_message();
  stops = [...trip.stops];
  stop_positions = clean_stop_positions(trip.stop_positions, stops.length);
  stop_details = details_for_trip(trip);
  keep_order_toggle.checked = trip.keep_order;
  round_trip = trip.end.kind === "start";
  const home = load_home();
  use_home = trip.end.kind === "home" && home !== null;
  end_input.value = trip.end.kind === "text" ? trip.end.text : use_home && home ? home.label : end_input.value;
  if (!pick_still_matches(end_pick, end_input.value)) {
    end_pick = null;
  }
  refresh_stops();
  refresh_keep_order_hint();
  refresh_round_trip();
  refresh_home();
}

function refresh_leave(): void {
  leave_time_input.hidden = leave_select.value !== "time";
}

/** The departure the form asks for: now, in N minutes, or at a picked time. */
function chosen_departure_ms(now_ms: number): number {
  if (leave_select.value === "time") {
    return departure_ms(leave_time_input.value, now_ms);
  }
  const minutes = Number(leave_select.value);
  return Number.isFinite(minutes) ? now_ms + minutes * 60_000 : now_ms;
}

function chosen_dwell_minutes(): number {
  const minutes = Number(dwell_select.value);
  return Number.isFinite(minutes) ? minutes : DEFAULT_DWELL_MINUTES;
}

function refresh_keep_order_hint(): void {
  keep_order_hint.textContent = keep_order_toggle.checked
    ? "On: we visit stops in this order. Drag ⠿ to reorder."
    : "Off: we try every order.";
}

function refresh_location(): void {
  if (start_coords) {
    location_text.textContent = address_note ?? "Using your current location";
    location_status.hidden = false;
    use_location_button.setAttribute("aria-pressed", "true");
  } else {
    location_status.hidden = true;
    use_location_button.setAttribute("aria-pressed", "false");
  }
}

function refresh_home(): void {
  const home = load_home();
  if (!home) {
    use_home = false;
  }
  home_choice.hidden = !home;
  forget_home_button.hidden = !home;
  use_home_button.setAttribute("aria-pressed", String(use_home));
  use_home_button.title = home ? home.label : "";
  save_home_checkbox.disabled = use_home;
  if (use_home) {
    save_home_checkbox.checked = false;
  }
}

function refresh_account(): void {
  if (current_user) {
    render_account({
      state: "signed_in",
      email: current_user.email ?? "Signed in",
      uid: current_user.uid,
      usage: current_usage,
    });
  } else {
    render_account({ state: "signed_out" });
  }
}

async function load_usage(): Promise<void> {
  try {
    current_usage = await get_usage();
  } catch {
    current_usage = null;
  }
  refresh_account();
}

// ---- Form snapshot ----

function snapshot_form(): FormSnapshot {
  return {
    start_text: start_input.value,
    start_coords,
    start_pick,
    stops: [...stops],
    stop_positions: [...stop_positions],
    stop_details: stop_details.map((detail) => ({ ...detail })),
    keep_order: keep_order_toggle.checked,
    end_text: end_input.value,
    end_pick,
    use_home,
    save_home: save_home_checkbox.checked,
    round_trip,
    leave: leave_select.value,
    leave_time: leave_time_input.value,
    dwell: dwell_select.value,
  };
}

function restore_form(raw: unknown): void {
  const snapshot = clean_form(raw, MAX_STOPS);
  start_input.value = snapshot.start_text;
  start_coords = snapshot.start_coords;
  start_pick = snapshot.start_pick;
  stops = snapshot.stops;
  stop_positions = snapshot.stop_positions;
  stop_details = clean_stop_details(snapshot.stop_details, stops.length);
  keep_order_toggle.checked = snapshot.keep_order;
  end_input.value = snapshot.end_text;
  end_pick = snapshot.end_pick;
  use_home = snapshot.use_home && load_home() !== null;
  save_home_checkbox.checked = snapshot.save_home;
  round_trip = snapshot.round_trip;
  if ([...leave_select.options].some((option) => option.value === snapshot.leave)) {
    leave_select.value = snapshot.leave;
  }
  leave_time_input.value = snapshot.leave_time;
  if ([...dwell_select.options].some((option) => option.value === snapshot.dwell)) {
    dwell_select.value = snapshot.dwell;
  }
  refresh_round_trip();
  refresh_leave();
  refresh_location();
  refresh_stops();
  refresh_keep_order_hint();
  refresh_home();
}

/** Builds the request from the form, or shows what is missing and returns null. */
function build_request(): RouteRequest | null {
  const start_text = start_input.value.trim();
  if (!start_coords && !start_text) {
    show_message("Add a start: tap “Use my location” or type an address.");
    start_input.focus();
    return null;
  }
  const trimmed_stops = stops.map((stop) => stop.trim());
  const blank_index = trimmed_stops.findIndex((stop) => stop.length === 0);
  if (blank_index !== -1) {
    show_message(
      trimmed_stops.length === 1 ? "Add a stop, like “Target”." : `Stop ${blank_index + 1} is blank. Fill it in or remove it.`,
    );
    document.getElementById(`stop_input_${blank_index}`)?.focus();
    return null;
  }
  settle_stops();
  const long_store_index = trimmed_stops.findIndex(
    (stop, index) => stop_details[index]?.kind === "store" && stop.length > MAX_STOP_LENGTH,
  );
  if (long_store_index !== -1) {
    show_message(`Stop ${long_store_index + 1} is too long for a store name. If it's an address, tap its Store label.`);
    document.getElementById(`stop_kind_${long_store_index}`)?.focus();
    return null;
  }
  const home = load_home();
  const end_text = end_input.value.trim();
  if (!round_trip && !(use_home && home) && !end_text) {
    show_message("Add where you want to end up, or tap “Back to start”.");
    end_input.focus();
    return null;
  }
  if (leave_select.value === "time" && !leave_time_input.value) {
    show_message("Pick a leave time, or choose “Now”.");
    leave_time_input.focus();
    return null;
  }
  // A picked end is sent with its coordinates, except when it is about to be saved as home: the
  // server then looks it up so the home gets a place ID.
  const save_home = save_home_checkbox.checked && !round_trip && !(use_home && home);
  return {
    start: start_coords
      ? { kind: "coords", lat: start_coords.lat, lng: start_coords.lng }
      : pick_still_matches(start_pick, start_text)
        ? { kind: "place", ...start_pick }
        : { kind: "text", text: start_text },
    end: round_trip
      ? { kind: "start" }
      : use_home && home
        ? { kind: "place_id", place_id: home.place_id, label: home.label }
        : pick_still_matches(end_pick, end_text) && !save_home
          ? { kind: "place", ...end_pick }
          : { kind: "text", text: end_text },
    stops: trimmed_stops,
    stop_positions: [...stop_positions],
    stop_places: stop_places_for(stop_details).map((place, index) =>
      pick_still_matches(place, trimmed_stops[index]) ? place : null,
    ),
    keep_order: keep_order_toggle.checked,
    departure: { epoch_ms: chosen_departure_ms(Date.now()), time_zone: phone_time_zone(), dwell_minutes: chosen_dwell_minutes() },
  };
}

function saved_end_of(request: RouteRequest): SavedEnd {
  if (request.end.kind === "start") {
    return { kind: "start" };
  }
  if (request.end.kind === "place") {
    return { kind: "text", text: request.end.label };
  }
  return request.end.kind === "place_id" ? { kind: "home" } : { kind: "text", text: request.end.text };
}

/** The map's pins for a route: start, stops in order, end (the start again for a round trip). */
function map_points(result: RouteResult, view: RouteResult | AlternativeRoute["route"]): { lat: number; lng: number; label: string }[] | null {
  const stop_points = view.stops_in_order.map((stop, index) => (stop.location ? { ...stop.location, label: String(index + 1) } : null));
  if (stop_points.some((point) => point === null)) {
    return null;
  }
  const end = result.end_location;
  return [
    { ...result.start_location, label: "S" },
    ...(stop_points as { lat: number; lng: number; label: string }[]),
    ...(end ? [{ ...end, label: "E" }] : []),
  ];
}

async function load_route_map(result: RouteResult, view: RouteResult | AlternativeRoute["route"]): Promise<void> {
  const points = map_points(result, view);
  if (!points) {
    show_route_map(null);
    return;
  }
  const key = JSON.stringify(points);
  if (map_images.has(key)) {
    show_route_map(map_images.get(key) ?? null);
    return;
  }
  let image: string | null;
  try {
    image = await fetch_route_map(points);
  } catch {
    image = null;
  }
  map_images.set(key, image);
  // Only if this view is still the one on screen.
  if (document.getElementById("route_map_image")?.dataset.key === key) {
    show_route_map(image);
  }
}

/** Shows the fastest route, or the same trip with one stop's other branch swapped in. */
function show_route(alternative: AlternativeRoute | null): void {
  if (!last_search) {
    return;
  }
  const { request, result } = last_search;
  const view = alternative ? alternative.route : result;
  const times = trip_times(
    request.departure.epoch_ms,
    view.legs.map((leg) => leg.minutes),
    view.stops_in_order.length,
    request.departure.dwell_minutes,
  );
  render_result(result_card, result, {
    view,
    alternative,
    times,
    round_trip: request.end.kind === "start",
    now_ms: Date.now(),
    default_trip_name: default_trip_name(request.stops),
    on_swap: (chosen) => show_route(chosen),
    on_back: () => show_route(null),
    on_save_trip: (name) => {
      write_json(
        local_storage,
        SAVED_TRIPS_KEY,
        save_trip(load_saved_trips(), {
          name,
          stops: request.stops,
          stop_positions: request.stop_positions,
          keep_order: request.keep_order,
          end: last_search?.end ?? { kind: "start" },
          stop_places: request.stop_places,
        }),
      );
      refresh_saved_trips();
    },
  });
  const points = map_points(result, view);
  const image = document.getElementById("route_map_image");
  if (image && points) {
    image.dataset.key = JSON.stringify(points);
  }
  void load_route_map(result, view);
}

// ---- Search ----

/**
 * Looks up each Address stop that was typed but never picked, once. One good match is used;
 * several are offered on the stop; none (or today's lookups used up) shows an error there.
 * Returns true when every Address stop now has a pick.
 */
async function resolve_typed_addresses(generation: number): Promise<boolean> {
  const unpicked = unpicked_address_stops(stops, stop_details);
  if (unpicked.length === 0) {
    return true;
  }
  const bias = address_bias();
  const outcomes = await Promise.all(
    unpicked.map(async (index) => {
      try {
        return { index, match: await match_address(stops[index].trim(), bias), failed: false };
      } catch {
        return { index, match: null, failed: true };
      }
    }),
  );
  if (generation !== search_generation) {
    return false;
  }
  let all_found = true;
  for (const { index, match, failed } of outcomes) {
    const detail = stop_details[index] ?? new_stop_detail();
    if (match?.status === "one") {
      const picked = to_picked(match.place);
      stops[index] = picked.label;
      stop_details[index] = pick_stop_address(detail, picked);
      continue;
    }
    all_found = false;
    if (match?.status === "choose") {
      stop_details[index] = { ...detail, choices: match.choices, error: null };
    } else {
      stop_details[index] = {
        ...detail,
        choices: [],
        error: failed
          ? "Couldn't look up that address right now. Try again."
          : match === null
            ? "Address lookups are used up for today. Pick it from the list, or tap its Address label to make it a store."
            : "Couldn't find that address. Check it, or pick it from the suggestions.",
      };
    }
  }
  refresh_stops();
  if (!all_found) {
    const first = outcomes.find(({ index }) => !stop_details[index]?.picked)?.index ?? 0;
    show_message(
      stop_details[first]?.choices.length ? `Pick which address you meant for stop ${first + 1}.` : `Check the address for stop ${first + 1}.`,
    );
    document.getElementById(stop_details[first]?.choices.length ? `stop_choice_${first}_0` : `stop_input_${first}`)?.focus();
  }
  return all_found;
}

function stop_status_timers(): void {
  status_timers.forEach((timer) => window.clearTimeout(timer));
  status_timers = [];
  show_search_status(null);
}

async function run_search(): Promise<void> {
  if (searching) {
    return;
  }
  clear_message();
  if (!build_request()) {
    return;
  }
  search_generation += 1;
  const generation = search_generation;
  searching = true;
  set_busy(true);
  result_card.hidden = true;
  status_timers = SEARCH_STATUS_STEPS.map((step) => window.setTimeout(() => show_search_status(step.text), step.after_ms));
  try {
    if (!(await resolve_typed_addresses(generation))) {
      return;
    }
    const request = build_request();
    if (!request) {
      return;
    }
    const save_home = save_home_checkbox.checked && request.end.kind === "text";
    const result = await find_best_route(request);
    // Clear all ran while we waited: leave the fresh page alone.
    if (generation !== search_generation) {
      return;
    }
    last_search = { request, result, end: saved_end_of(request) };
    const store_stops = request.stops.filter((_, index) => request.stop_places[index] === null);
    write_json(local_storage, RECENT_STOPS_KEY, add_recent_stops(load_recent_stops(), store_stops));
    show_route(null);
    result_card.scrollIntoView({ behavior: "smooth", block: "start" });
    if (current_usage) {
      current_usage = {
        ...current_usage,
        searches_left: result.searches_left,
        resets_on: result.resets_on,
        free_searches_per_month: result.free_searches_per_month,
      };
    } else {
      current_usage = {
        searches_left: result.searches_left,
        resets_on: result.resets_on,
        plan: result.searches_left === null ? "premium" : "free",
        free_searches_per_month: result.free_searches_per_month,
      };
    }
    refresh_account();
    if (save_home && request.end.kind === "text") {
      write_json(local_storage, HOME_STORAGE_KEY, { label: request.end.text, place_id: result.end_place_id } satisfies SavedHome);
      save_home_checkbox.checked = false;
      use_home = true;
      refresh_home();
    }
  } catch (error) {
    // The usage count still updates after Clear all; only the message is dropped.
    const details = (error as { code?: string; details?: { searches_left?: number } }).details;
    if (current_usage && details?.searches_left === 0) {
      current_usage = { ...current_usage, searches_left: 0 };
      refresh_account();
    }
    if (generation !== search_generation) {
      return;
    }
    const friendly = friendly_error(error);
    show_message(friendly.text, { show_sign_in: friendly.show_sign_in });
  } finally {
    if (generation === search_generation) {
      stop_status_timers();
      searching = false;
      set_busy(false);
    }
  }
}

// ---- Clear all ----

function close_clear_confirm(): void {
  clear_confirm.hidden = true;
  clear_all_button.setAttribute("aria-expanded", "false");
}

/**
 * Back to a fresh page: start, end, stops, stop types, locks, suggestions, results and messages.
 * A search in progress is dropped (its answer is ignored). Sign-in, the usage count, the saved
 * home and saved trips are left alone.
 */
function clear_all(): void {
  close_clear_confirm();
  search_generation += 1;
  if (searching) {
    stop_status_timers();
    searching = false;
    set_busy(false);
  }
  // Open dropdowns and pending suggestion lookups go; the stop rows are drawn again anyway.
  start_autocomplete.cancel();
  end_autocomplete.cancel();
  address_lookup_id += 1;
  address_note = null;
  last_search = null;
  result_card.hidden = true;
  result_card.replaceChildren();
  clear_message();
  restore_form(empty_form());
  start_input.focus();
}

clear_all_button.addEventListener("click", () => {
  const empty = is_form_empty(snapshot_form(), { result: !result_card.hidden, message: !message_box.hidden });
  if (empty && !searching) {
    clear_all();
    return;
  }
  clear_confirm.hidden = false;
  clear_all_button.setAttribute("aria-expanded", "true");
  clear_cancel_button.focus();
});

clear_confirm_button.addEventListener("click", () => clear_all());

clear_cancel_button.addEventListener("click", () => {
  close_clear_confirm();
  clear_all_button.focus();
});

clear_confirm.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    close_clear_confirm();
    clear_all_button.focus();
  }
});

/**
 * Signs in with Google. With search_after, the form is kept in sessionStorage so a redirect
 * sign-in can run the search when the page comes back; a popup sign-in runs it right away.
 */
async function sign_in(search_after: boolean): Promise<void> {
  if (search_after) {
    write_json(session_storage, PENDING_SEARCH_KEY, snapshot_form());
  }
  try {
    const user = await sign_in_with_google();
    // A redirect sign-in navigates away before getting here.
    if (user) {
      current_user = user;
      refresh_account();
      if (search_after) {
        remove_key(session_storage, PENDING_SEARCH_KEY);
        await run_search();
      }
    }
  } catch (error) {
    remove_key(session_storage, PENDING_SEARCH_KEY);
    const friendly = friendly_error(error);
    show_message(friendly.text, { show_sign_in: friendly.show_sign_in });
  }
}

// ---- Events ----

route_form.addEventListener("submit", (event) => {
  event.preventDefault();
  clear_message();
  if (current_user) {
    void run_search();
    return;
  }
  // Check the form before sending the user off to sign in.
  if (!build_request()) {
    return;
  }
  show_message("Sign in with Google to run your search.", { tone: "info" });
  void sign_in(true);
});

sign_in_button.addEventListener("click", () => {
  clear_message();
  void sign_in(false);
});

message_sign_in_button.addEventListener("click", () => {
  clear_message();
  void sign_in(true);
});

sign_out_button.addEventListener("click", () => {
  void sign_out_user();
});

add_stop_button.addEventListener("click", () => {
  if (stops.length < MAX_STOPS) {
    ({ stops, stop_positions, stop_details } = add_blank_stop(stops, stop_positions, stop_details));
    refresh_stops(stops.length - 1);
  }
});

round_trip_button.addEventListener("click", () => {
  round_trip = !round_trip;
  if (round_trip) {
    use_home = false;
    save_home_checkbox.checked = false;
  }
  refresh_round_trip();
  refresh_home();
});

leave_select.addEventListener("change", () => {
  refresh_leave();
  if (leave_select.value === "time") {
    leave_time_input.focus();
  }
});

keep_order_toggle.addEventListener("change", () => {
  refresh_keep_order_hint();
  refresh_stops();
});

start_input.addEventListener("input", () => {
  if (start_coords && start_input.value.trim()) {
    start_coords = null;
    refresh_location();
  }
  if (start_pick && !pick_still_matches(start_pick, start_input.value)) {
    start_pick = null;
  }
});

const start_autocomplete = attach_address_autocomplete(start_input, {
  fetch: fetch_addresses,
  on_pick: (suggestion: AddressSuggestion) => {
    start_pick = to_picked(suggestion);
    start_coords = null;
    address_note = null;
    address_lookup_id += 1;
    refresh_location();
  },
});

clear_location_button.addEventListener("click", () => {
  start_coords = null;
  start_pick = null;
  address_note = null;
  address_lookup_id += 1;
  start_input.value = "";
  refresh_location();
  start_input.focus();
});

/** Puts the fix's street address in the start field so it can be seen and edited. */
async function fill_start_address(fix: Coords): Promise<void> {
  if (!current_user) {
    address_note = "Sign in to see your street address here.";
    refresh_location();
    return;
  }
  address_lookup_id += 1;
  const lookup = address_lookup_id;
  address_note = "Looking up your street address…";
  refresh_location();
  let note: string | null;
  try {
    const address = await reverse_geocode_location(fix.lat, fix.lng);
    if (address && !start_input.value.trim()) {
      start_input.value = address;
    }
    note = address ? null : "No street address found; your GPS position will be used.";
  } catch {
    note = "Couldn't look up your street address; your GPS position will be used.";
  }
  // The user typed, cleared or asked again while we waited.
  if (lookup !== address_lookup_id || start_coords !== fix) {
    return;
  }
  address_note = note;
  refresh_location();
}

const LOCATION_FAILURE_MESSAGES: Record<LocationFailure["kind"], string> = {
  denied: "Location permission is denied for this site. Type your start address instead.",
  unavailable: "Couldn't find your location. Type a start address instead.",
  timeout: "Finding your location took too long. Try again or type a start address.",
  unsupported: "This browser can't share your location. Type a start address instead.",
};

async function use_my_location(): Promise<void> {
  clear_message();
  use_location_button.disabled = true;
  address_lookup_id += 1;
  location_text.textContent = "Finding your location…";
  location_status.hidden = false;
  try {
    const fix = await get_precise_fix("geolocation" in navigator ? navigator.geolocation : undefined);
    start_coords = fix;
    start_pick = null;
    device_fix = { lat: fix.lat, lng: fix.lng };
    start_input.value = "";
    address_note = null;
    refresh_location();
    use_location_button.disabled = false;
    await fill_start_address(fix);
  } catch (error) {
    start_coords = null;
    address_note = null;
    refresh_location();
    const kind = error instanceof LocationFailure ? error.kind : "unavailable";
    show_message(LOCATION_FAILURE_MESSAGES[kind]);
    start_input.focus();
  } finally {
    use_location_button.disabled = false;
  }
}

use_location_button.addEventListener("click", () => {
  void use_my_location();
});

use_home_button.addEventListener("click", () => {
  const home = load_home();
  if (!home) {
    return;
  }
  use_home = !use_home;
  end_input.value = use_home ? home.label : "";
  refresh_home();
});

forget_home_button.addEventListener("click", () => {
  remove_key(local_storage, HOME_STORAGE_KEY);
  if (use_home) {
    end_input.value = "";
  }
  use_home = false;
  refresh_home();
});

end_input.addEventListener("input", () => {
  if (end_pick && !pick_still_matches(end_pick, end_input.value)) {
    end_pick = null;
  }
  const home = load_home();
  if (use_home && (!home || end_input.value !== home.label)) {
    use_home = false;
    refresh_home();
  }
});

const end_autocomplete = attach_address_autocomplete(end_input, {
  fetch: fetch_addresses,
  on_pick: (suggestion: AddressSuggestion) => {
    end_pick = to_picked(suggestion);
    if (use_home) {
      use_home = false;
      refresh_home();
    }
  },
});

// ---- Start-up ----

/**
 * When location is already allowed, notes the device's rough position so address suggestions
 * start near the user before a start is set. Never asks for permission.
 */
async function note_device_position(): Promise<void> {
  try {
    const status = await navigator.permissions?.query({ name: "geolocation" });
    if (status?.state !== "granted") {
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        device_fix ??= { lat: position.coords.latitude, lng: position.coords.longitude };
      },
      () => undefined,
      { enableHighAccuracy: false, maximumAge: 10 * 60_000, timeout: 10_000 },
    );
  } catch {
    // No Permissions API: suggestions use the start once there is one.
  }
}

function register_service_worker(): void {
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // The app works without the service worker.
      });
    });
  }
}

async function start_app(): Promise<void> {
  refresh_stops();
  refresh_keep_order_hint();
  refresh_home();
  refresh_round_trip();
  refresh_leave();
  refresh_saved_trips();
  refresh_location();
  render_account({ state: "loading" });
  register_service_worker();
  // The full store list for the autofill, in the background so the page shows first.
  void load_all_stores();
  void note_device_position();

  const redirect_error = await finish_redirect_sign_in();
  const first_user = await watch_auth_state((user) => {
    const changed = user?.uid !== current_user?.uid;
    current_user = user;
    if (!user) {
      current_usage = null;
      refresh_account();
      return;
    }
    refresh_account();
    if (changed || !current_usage) {
      void load_usage();
    }
  });
  current_user = first_user;

  const pending = read_json<unknown>(session_storage, PENDING_SEARCH_KEY);
  if (pending) {
    remove_key(session_storage, PENDING_SEARCH_KEY);
    restore_form(pending);
    if (first_user) {
      await run_search();
      return;
    }
  }
  if (redirect_error) {
    const friendly = friendly_error(redirect_error);
    show_message(friendly.text, { show_sign_in: friendly.show_sign_in });
  }
}

void start_app();
