// Shared types. No runtime code.

import type { ProviderName } from "./config";
import type { StopHours } from "./opening_hours_check";

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * A place the user picked from the address autocomplete: one exact location, so it needs no
 * geocoding and has no branches to choose between. `label` is the place name or, for a plain
 * street address, the address itself.
 */
export interface FixedPlace {
  lat: number;
  lng: number;
  label: string;
  address: string;
}

export type StartInput =
  | { kind: "coords"; lat: number; lng: number }
  | { kind: "text"; text: string }
  | ({ kind: "place" } & FixedPlace);

/** "start": a round trip that ends where it began. */
export type EndInput =
  | { kind: "text"; text: string }
  | { kind: "place_id"; place_id: string; label: string }
  | ({ kind: "place" } & FixedPlace)
  | { kind: "start" };

/** When the trip starts and how long each stop takes, for opening hours. */
export interface Departure {
  epoch_ms: number;
  /** IANA time zone of the shopper, e.g. "America/New_York". */
  time_zone: string;
  dwell_minutes: number;
}

/** Where a stop must fall in the route: anywhere, first or last. */
export type StopPosition = "any" | "first" | "last";

export interface RouteRequest {
  start: StartInput;
  end: EndInput;
  stops: string[];
  /** Aligned with stops; missing means all "any". At most one "first" and one "last". keep_order overrides it. */
  stop_positions?: StopPosition[];
  keep_order: boolean;
  departure?: Departure;
  /**
   * Aligned with stops: a picked address for an Address stop, null for a Store stop. Missing
   * means every stop is a Store stop. An Address stop is never searched or cached.
   */
  stop_places?: (FixedPlace | null)[];
}

/** A place as returned by a map provider, reduced to what we use. `id` is provider-scoped. */
export interface Place {
  id: string;
  name: string;
  address: string;
  location: LatLng | null;
  business_status: string | null;
  /** OpenStreetMap brand and brand:wikidata, when the provider returns them. Used only for matching. */
  brand?: string | null;
  brand_wikidata?: string | null;
  /** OpenStreetMap opening_hours, when the provider returns it. */
  opening_hours?: string | null;
  /**
   * "google" when a Geoapify search's branch came from the Google Places fallback: `id` is then a
   * Google place ID. Absent for the active provider's own places.
   */
  source?: "google";
}

export interface LegCost {
  seconds: number;
  meters: number;
}

export interface RouteLeg {
  from_label: string;
  to_label: string;
  minutes: number;
  miles: number;
}

export interface StopInOrder {
  query: string;
  name: string;
  address: string;
  /** Google place ID, or null for providers without one. */
  place_id: string | null;
  /** The lock the user set on this stop. */
  position: StopPosition;
  /** True when this stop's place in the order was fixed: a first/last lock, or keep_order. */
  locked: boolean;
  location: LatLng | null;
  /** "Any gas station" when the stop asked for a kind of place, else null. */
  category_label: string | null;
  /** True for an Address stop: a picked location, not a store branch. */
  fixed: boolean;
  /** Open, closing soon or closed at the estimated arrival; null when hours are unknown. */
  hours: StopHours | null;
  /**
   * Miles from the search center to the nearest branch found for this stop, when that is more than
   * FAR_BRANCH_NOTE_MILES ("Closest we found is 7.9 mi away"); otherwise null.
   */
  far_nearest_miles: number | null;
}

/** One way of running the trip: the fastest, or one with another branch swapped in. */
export interface RouteView {
  total_minutes: number;
  total_miles: number;
  timing_source: TimingSource;
  stops_in_order: StopInOrder[];
  legs: RouteLeg[];
  maps_url: string;
  apple_maps_url: string | null;
}

/** The same trip with one stop's other branch, and how much longer it takes. */
export interface AlternativeRoute {
  /** The stop as typed. */
  stop_query: string;
  /** The branch it replaces in the fastest route. */
  replaces_name: string;
  name: string;
  address: string;
  /** Minutes more (or fewer) than the fastest route. */
  delta_minutes: number;
  route: RouteView;
}

/** One piece of attribution text; url makes it a link. */
export interface AttributionItem {
  label: string;
  url: string | null;
}

/** "google": Google's drive times. "padded": Geoapify's times x GEOAPIFY_TIME_FACTOR, shown as "about". */
export type TimingSource = "google" | "padded";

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
