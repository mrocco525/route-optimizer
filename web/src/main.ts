// App entry: wires the form, sign-in and the find_best_route call together.

import "./styles.css";
import type { User } from "firebase/auth";
import {
  find_best_route,
  finish_redirect_sign_in,
  get_usage,
  sign_in_with_google,
  sign_out_user,
  watch_auth_state,
  type RouteRequest,
  type UsageSummary,
} from "./firebase_client";
import {
  MAX_STOPS,
  clear_message,
  friendly_error,
  get_element,
  render_account,
  render_result,
  render_stops,
  set_busy,
  SEARCH_STATUS_STEPS,
  show_message,
  show_search_status,
} from "./ui";

const HOME_STORAGE_KEY = "route_optimizer_home";
const PENDING_SEARCH_KEY = "route_optimizer_pending_search";
const GEOLOCATION_TIMEOUT_MS = 10_000;

interface Coords {
  lat: number;
  lng: number;
  accuracy: number;
}

/** Only the label the user typed and the place ID the server returned. No coordinates or other map data. */
interface SavedHome {
  label: string;
  place_id: string;
}

/** Form values kept in sessionStorage while the user signs in. */
interface FormSnapshot {
  start_text: string;
  start_coords: Coords | null;
  stops: string[];
  keep_order: boolean;
  end_text: string;
  use_home: boolean;
  save_home: boolean;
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
const sign_in_button = get_element<HTMLButtonElement>("sign_in_button");
const message_sign_in_button = get_element<HTMLButtonElement>("message_sign_in_button");
const sign_out_button = get_element<HTMLButtonElement>("sign_out_button");

// ---- State ----

let current_user: User | null = null;
let current_usage: UsageSummary | null = null;
let start_coords: Coords | null = null;
let stops: string[] = [""];
let use_home = false;
let searching = false;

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

// ---- Rendering ----

function refresh_stops(focus_index?: number): void {
  render_stops(stops_list, stops, {
    on_input: (index, value) => {
      stops[index] = value;
    },
    on_remove: (index) => {
      stops.splice(index, 1);
      refresh_stops(Math.min(index, stops.length - 1));
    },
    on_move: (index, direction) => {
      const target = index + direction;
      [stops[index], stops[target]] = [stops[target], stops[index]];
      refresh_stops(target);
    },
  });
  add_stop_button.hidden = stops.length >= MAX_STOPS;
  if (focus_index !== undefined) {
    document.getElementById(`stop_input_${focus_index}`)?.focus();
  }
}

function refresh_keep_order_hint(): void {
  keep_order_hint.textContent = keep_order_toggle.checked
    ? "On: we visit stops in the order listed."
    : "Off: we try every order.";
}

function refresh_location(): void {
  if (start_coords) {
    location_text.textContent = `Using your location (±${Math.round(start_coords.accuracy)} m)`;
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
    stops: [...stops],
    keep_order: keep_order_toggle.checked,
    end_text: end_input.value,
    use_home,
    save_home: save_home_checkbox.checked,
  };
}

function restore_form(snapshot: FormSnapshot): void {
  start_input.value = snapshot.start_text ?? "";
  start_coords = snapshot.start_coords ?? null;
  stops = Array.isArray(snapshot.stops) && snapshot.stops.length > 0 ? snapshot.stops.slice(0, MAX_STOPS) : [""];
  keep_order_toggle.checked = Boolean(snapshot.keep_order);
  end_input.value = snapshot.end_text ?? "";
  use_home = Boolean(snapshot.use_home) && load_home() !== null;
  save_home_checkbox.checked = Boolean(snapshot.save_home);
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
  const home = load_home();
  const end_text = end_input.value.trim();
  if (!(use_home && home) && !end_text) {
    show_message("Add where you want to end up.");
    end_input.focus();
    return null;
  }
  return {
    start: start_coords ? { kind: "coords", lat: start_coords.lat, lng: start_coords.lng } : { kind: "text", text: start_text },
    end: use_home && home ? { kind: "place_id", place_id: home.place_id, label: home.label } : { kind: "text", text: end_text },
    stops: trimmed_stops,
    keep_order: keep_order_toggle.checked,
  };
}

// ---- Search ----

async function run_search(): Promise<void> {
  if (searching) {
    return;
  }
  clear_message();
  const request = build_request();
  if (!request) {
    return;
  }
  const save_home = save_home_checkbox.checked && request.end.kind === "text";
  searching = true;
  set_busy(true);
  result_card.hidden = true;
  const status_timers = SEARCH_STATUS_STEPS.map((step) =>
    window.setTimeout(() => show_search_status(step.text), step.after_ms),
  );
  try {
    const result = await find_best_route(request);
    render_result(result_card, result);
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
    const friendly = friendly_error(error);
    show_message(friendly.text, { show_sign_in: friendly.show_sign_in });
    const details = (error as { code?: string; details?: { searches_left?: number } }).details;
    if (current_usage && details?.searches_left === 0) {
      current_usage = { ...current_usage, searches_left: 0 };
      refresh_account();
    }
  } finally {
    status_timers.forEach((timer) => window.clearTimeout(timer));
    show_search_status(null);
    searching = false;
    set_busy(false);
  }
}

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
    stops.push("");
    refresh_stops(stops.length - 1);
  }
});

keep_order_toggle.addEventListener("change", refresh_keep_order_hint);

start_input.addEventListener("input", () => {
  if (start_coords && start_input.value.trim()) {
    start_coords = null;
    refresh_location();
  }
});

clear_location_button.addEventListener("click", () => {
  start_coords = null;
  refresh_location();
  start_input.focus();
});

use_location_button.addEventListener("click", () => {
  clear_message();
  if (!("geolocation" in navigator)) {
    show_message("This browser can't share your location. Type a start address instead.");
    return;
  }
  use_location_button.disabled = true;
  navigator.geolocation.getCurrentPosition(
    (position) => {
      use_location_button.disabled = false;
      start_coords = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      };
      start_input.value = "";
      refresh_location();
    },
    (error) => {
      use_location_button.disabled = false;
      const messages: Record<number, string> = {
        1: "Location permission is off. Allow it in your browser settings or type a start address.",
        2: "Couldn't find your location. Type a start address instead.",
        3: "Finding your location took too long. Try again or type a start address.",
      };
      show_message(messages[error.code] ?? messages[2]);
    },
    { enableHighAccuracy: true, timeout: GEOLOCATION_TIMEOUT_MS, maximumAge: 60_000 },
  );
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
  const home = load_home();
  if (use_home && (!home || end_input.value !== home.label)) {
    use_home = false;
    refresh_home();
  }
});

// ---- Start-up ----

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
  refresh_location();
  render_account({ state: "loading" });
  register_service_worker();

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

  const pending = read_json<FormSnapshot>(session_storage, PENDING_SEARCH_KEY);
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
