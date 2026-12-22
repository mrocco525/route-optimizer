// Firebase setup: app, Google sign-in and the callable functions.

import { initializeApp } from "firebase/app";
import {
  GoogleAuthProvider,
  connectAuthEmulator,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import type { AddressMatch, AddressSuggestion, PickedPlace } from "./address_lookup";
import type { StopPosition } from "./stop_positions";

export const FUNCTIONS_REGION = "us-central1";
const EMULATOR_HOST = "127.0.0.1";

const firebase_config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const app = initializeApp(firebase_config);
const auth = getAuth(app);
const functions = getFunctions(app, FUNCTIONS_REGION);

export const USING_EMULATORS = import.meta.env.DEV && import.meta.env.VITE_USE_EMULATORS === "true";

if (USING_EMULATORS) {
  connectAuthEmulator(auth, `http://${EMULATOR_HOST}:9099`, { disableWarnings: true });
  connectFunctionsEmulator(functions, EMULATOR_HOST, 5001);
  // The app reads Firestore only through the functions today; this keeps any direct
  // reads pointed at the emulator too. Loaded lazily so production never ships it.
  void import("firebase/firestore").then(({ connectFirestoreEmulator, getFirestore }) => {
    connectFirestoreEmulator(getFirestore(app), EMULATOR_HOST, 8080);
  });
}

// ---- Types shared with the functions ----

/** "place": an address picked from the suggestions, sent with its coordinates. */
export type StartInput =
  | { kind: "coords"; lat: number; lng: number }
  | { kind: "text"; text: string }
  | ({ kind: "place" } & PickedPlace);
/** "start": a round trip that ends where it began. */
export type EndInput =
  | { kind: "text"; text: string }
  | { kind: "place_id"; place_id: string; label: string }
  | ({ kind: "place" } & PickedPlace)
  | { kind: "start" };

/** When the trip starts and how long each stop takes, for opening hours. */
export interface Departure {
  epoch_ms: number;
  time_zone: string;
  dwell_minutes: number;
}

export interface RouteRequest {
  start: StartInput;
  end: EndInput;
  stops: string[];
  /** Aligned with stops: Any, First or Last. At most one First and one Last. */
  stop_positions: StopPosition[];
  keep_order: boolean;
  departure: Departure;
  /** Aligned with stops: the picked address of an Address stop, null for a Store stop. */
  stop_places: (PickedPlace | null)[];
}

export type ProviderName = "google" | "geoapify";

/** One piece of attribution text; url makes it a link. */
export interface AttributionItem {
  label: string;
  url: string | null;
}

/** "google": Google's drive times. "padded": estimated from Geoapify, shown as "about". */
export type TimingSource = "google" | "padded";

export interface LatLng {
  lat: number;
  lng: number;
}

export interface StopHours {
  status: "open" | "closes_soon" | "closed";
  note: string;
}

export interface StopInOrder {
  query: string;
  name: string;
  address: string;
  place_id: string | null;
  position: StopPosition;
  /** A First/Last lock, or keep_order. */
  locked: boolean;
  location: LatLng | null;
  /** "Any gas station" for a kind-of-place stop. */
  category_label: string | null;
  /** True for an Address stop. Absent in older saved results. */
  fixed?: boolean;
  hours: StopHours | null;
  /** Miles to the nearest branch found when it is more than 5 mi from the search center. Absent in older saved results. */
  far_nearest_miles?: number | null;
}

/** One way of running the trip: the fastest, or one with another branch swapped in. */
export interface RouteView {
  total_minutes: number;
  total_miles: number;
  timing_source: TimingSource;
  stops_in_order: StopInOrder[];
  legs: { from_label: string; to_label: string; minutes: number; miles: number }[];
  maps_url: string;
  apple_maps_url: string | null;
}

export interface AlternativeRoute {
  stop_query: string;
  replaces_name: string;
  name: string;
  address: string;
  delta_minutes: number;
  route: RouteView;
}

export interface RouteResult extends RouteView {
  provider: ProviderName;
  attribution: AttributionItem[];
  end_place_id: string;
  end_label: string;
  start_location: LatLng;
  end_location: LatLng | null;
  alternatives: AlternativeRoute[];
  searches_left: number | null;
  resets_on: string;
  free_searches_per_month: number;
}

export interface UsageSummary {
  searches_left: number | null;
  resets_on: string;
  plan: string;
  free_searches_per_month: number;
}

// ---- Auth ----

/** Phones, tablets and the home-screen app use redirect; desktop browsers use a popup. */
export function should_use_redirect(): boolean {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const user_agent = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(user_agent);
  const ipad_os = /Macintosh/.test(user_agent) && navigator.maxTouchPoints > 1;
  return standalone || mobile || ipad_os;
}

function google_provider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return provider;
}

/**
 * Starts Google sign-in. Resolves to the user after a popup, or never resolves after a
 * redirect because the page navigates away.
 */
export async function sign_in_with_google(): Promise<User | null> {
  if (should_use_redirect()) {
    await signInWithRedirect(auth, google_provider());
    return null;
  }
  const credential = await signInWithPopup(auth, google_provider());
  return credential.user;
}

/** Finishes a redirect sign-in, if one is in progress. Errors are returned, not thrown. */
export async function finish_redirect_sign_in(): Promise<unknown | null> {
  try {
    await getRedirectResult(auth);
    return null;
  } catch (error) {
    return error;
  }
}

/** Resolves with the first auth state, then keeps calling `listener` on changes. */
export function watch_auth_state(listener: (user: User | null) => void): Promise<User | null> {
  return new Promise((resolve) => {
    let first = true;
    onAuthStateChanged(auth, (user) => {
      if (first) {
        first = false;
        resolve(user);
      }
      listener(user);
    });
  });
}

export function sign_out_user(): Promise<void> {
  return signOut(auth);
}

// ---- Callables ----

const find_best_route_callable = httpsCallable<RouteRequest, RouteResult>(functions, "find_best_route", {
  timeout: 70_000,
});
const get_usage_callable = httpsCallable<void, UsageSummary>(functions, "get_usage", { timeout: 20_000 });
const reverse_geocode_callable = httpsCallable<{ lat: number; lng: number }, { address: string | null }>(
  functions,
  "reverse_geocode_location",
  { timeout: 15_000 },
);

export async function find_best_route(request: RouteRequest): Promise<RouteResult> {
  const result = await find_best_route_callable(request);
  return result.data;
}

export async function get_usage(): Promise<UsageSummary> {
  const result = await get_usage_callable();
  return result.data;
}

/** The street address for a GPS fix, looked up server-side. Not counted as a search. */
export async function reverse_geocode_location(lat: number, lng: number): Promise<string | null> {
  const result = await reverse_geocode_callable({ lat, lng });
  return result.data.address;
}

const route_map_callable = httpsCallable<{ points: { lat: number; lng: number; label: string }[] }, { image: string | null }>(
  functions,
  "route_map",
  { timeout: 30_000 },
);

/** A map image of the route as a data URL, or null when today's map allowance is used up. */
export async function fetch_route_map(points: { lat: number; lng: number; label: string }[]): Promise<string | null> {
  const result = await route_map_callable({ points });
  return result.data.image;
}

const autocomplete_callable = httpsCallable<
  { text: string; bias: { lat: number; lng: number } | null; mode: "suggest" | "match" },
  | { mode: "suggest"; suggestions: AddressSuggestion[]; limited: boolean }
  | { mode: "match"; match: AddressMatch | null; limited: boolean }
>(functions, "autocomplete_address", { timeout: 10_000 });

/** Up to 5 address suggestions near `bias`. Not counted as a search; capped per day. */
export async function autocomplete_address(
  text: string,
  bias: { lat: number; lng: number } | null,
): Promise<{ suggestions: AddressSuggestion[]; limited: boolean }> {
  const result = await autocomplete_callable({ text, bias, mode: "suggest" });
  return result.data.mode === "suggest" ? { suggestions: result.data.suggestions, limited: result.data.limited } : { suggestions: [], limited: false };
}

/** Looks up a typed address the user never picked, once, at search time. Null match means capped. */
export async function match_address(text: string, bias: { lat: number; lng: number } | null): Promise<AddressMatch | null> {
  const result = await autocomplete_callable({ text, bias, mode: "match" });
  return result.data.mode === "match" ? result.data.match : null;
}
