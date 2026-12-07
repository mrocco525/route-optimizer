// DOM rendering helpers. No Firebase calls here.

import type { RouteResult, UsageSummary } from "./firebase_client";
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
  on_move: (index: number, direction: -1 | 1) => void;
  on_position: (index: number, position: StopPosition) => void;
}

export interface StopListOptions {
  positions: readonly StopPosition[];
  /** Keep my order locks every stop, so the pickers are disabled. */
  keep_order: boolean;
}

/** Any / First / Last for one stop. Hidden with a single stop, where it means nothing. */
function position_picker(index: number, stop_count: number, options: StopListOptions, handlers: StopHandlers): HTMLSelectElement {
  const select = create_element("select", "position_select");
  select.id = `stop_position_${index}`;
  select.setAttribute("aria-label", `Position of stop ${index + 1}`);
  for (const position of ["any", "first", "last"] as const) {
    const option = create_element("option", undefined, STOP_POSITION_LABELS[position]);
    option.value = position;
    select.append(option);
  }
  select.value = options.positions[index] ?? "any";
  select.hidden = stop_count < 2;
  select.disabled = options.keep_order;
  select.title = options.keep_order ? "Keep my order is on: every stop stays where it is" : "Where this stop goes in the route";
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

export function render_stops(
  list: HTMLOListElement,
  stops: string[],
  handlers: StopHandlers,
  options: StopListOptions,
): void {
  list.replaceChildren(
    ...stops.map((value, index) => {
      const item = create_element("li", "stop_row");
      const number = create_element("span", "stop_number", String(index + 1));
      number.setAttribute("aria-hidden", "true");

      const input = create_element("input", "text_input stop_input");
      input.type = "text";
      input.value = value;
      input.maxLength = MAX_STOP_LENGTH;
      input.id = `stop_input_${index}`;
      input.placeholder = index === 0 ? "Target" : index === 1 ? "Whole Foods" : "Another store";
      input.setAttribute("aria-label", `Stop ${index + 1}`);
      input.autocomplete = "off";
      input.enterKeyHint = "next";
      input.addEventListener("input", () => handlers.on_input(index, input.value));

      const controls = create_element("div", "stop_controls");
      controls.append(
        icon_button(`Move stop ${index + 1} up`, "↑", index === 0, () => handlers.on_move(index, -1)),
        icon_button(`Move stop ${index + 1} down`, "↓", index === stops.length - 1, () => handlers.on_move(index, 1)),
        icon_button(`Remove stop ${index + 1}`, "✕", stops.length === 1, () => handlers.on_remove(index)),
      );

      controls.prepend(position_picker(index, stops.length, options, handlers));
      item.append(number, input, controls);
      return item;
    }),
  );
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

export function render_result(card: HTMLElement, result: RouteResult): void {
  const heading = create_element("h2", "card_title", "Fastest route");

  const totals = create_element("p", "result_totals");
  totals.append(
    create_element("span", "result_minutes", format_drive_time(result.total_minutes, result.timing_source)),
    create_element("span", "result_miles", format_miles(result.total_miles)),
  );

  const stops_list = create_element("ol", "result_stops");
  result.stops_in_order.forEach((stop) => {
    const item = create_element("li", "result_stop");
    const query = create_element("span", "result_stop_query", stop.query);
    if (stop.locked) {
      const lock_label =
        stop.position === "first" ? "Locked first" : stop.position === "last" ? "Locked last" : "Locked in your order";
      const lock = create_element("span", "result_stop_lock", "🔒");
      lock.setAttribute("role", "img");
      lock.setAttribute("aria-label", lock_label);
      lock.title = lock_label;
      query.append(" ", lock);
    }
    item.append(
      query,
      create_element("span", "result_stop_name", stop.name),
      create_element("span", "result_stop_address", stop.address),
    );
    stops_list.append(item);
  });

  const legs_heading = create_element("h3", "result_subtitle", "Each leg");
  const legs_list = create_element("ul", "result_legs");
  result.legs.forEach((leg) => {
    const item = create_element("li", "result_leg");
    const route = create_element("span", "result_leg_route");
    route.append(
      create_element("span", "result_leg_place", leg.from_label),
      document.createTextNode(" → "),
      create_element("span", "result_leg_place", leg.to_label),
    );
    item.append(
      route,
      create_element(
        "span",
        "result_leg_time",
        `${format_drive_time(leg.minutes, result.timing_source)} · ${format_miles(leg.miles)}`,
      ),
    );
    legs_list.append(item);
  });

  const actions = create_element("div", "result_actions");
  const maps_link = create_element("a", "primary_button maps_button", "Open in Google Maps");
  maps_link.href = result.maps_url;
  maps_link.target = "_blank";
  maps_link.rel = "noopener noreferrer";
  actions.append(maps_link);
  if (result.apple_maps_url) {
    const apple_link = create_element("a", "secondary_button result_action_button", "Open in Apple Maps");
    apple_link.href = result.apple_maps_url;
    apple_link.target = "_blank";
    apple_link.rel = "noopener noreferrer";
    actions.append(apple_link);
  }
  const share_button = create_element("button", "secondary_button result_action_button", "Share trip");
  share_button.type = "button";
  const share_status = create_element("p", "share_status");
  share_status.setAttribute("role", "status");
  share_status.hidden = true;
  share_button.addEventListener("click", () => share_trip(result, share_status));
  actions.append(share_button, share_status);

  card.replaceChildren(heading, totals, stops_list, legs_heading, legs_list, actions, ...render_attribution(result));
  card.hidden = false;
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

export function usage_line(usage: UsageSummary | null): string {
  if (!usage) {
    return "";
  }
  if (usage.plan === "premium" || usage.searches_left === null) {
    return "Premium: unlimited searches";
  }
  return `${usage.searches_left} of ${usage.free_searches_per_month} free searches left this month`;
}

export function render_account(view: AccountView): void {
  get_element("auth_loading").hidden = view.state !== "loading";
  get_element("sign_in_button").hidden = view.state !== "signed_out";
  get_element("signed_in_box").hidden = view.state !== "signed_in";
  const uid_text = get_element("uid_text");
  if (view.state === "signed_in") {
    get_element("account_email").textContent = view.email;
    get_element("usage_text").textContent = usage_line(view.usage);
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
