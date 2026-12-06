// Shared types. No runtime code.

import type { ProviderName } from "./config";

export interface LatLng {
  lat: number;
  lng: number;
}

export type StartInput = { kind: "coords"; lat: number; lng: number } | { kind: "text"; text: string };

export type EndInput = { kind: "text"; text: string } | { kind: "place_id"; place_id: string; label: string };

/** Where a stop must fall in the route: anywhere, first or last. */
export type StopPosition = "any" | "first" | "last";

export interface RouteRequest {
  start: StartInput;
  end: EndInput;
  stops: string[];
  /** Aligned with stops; missing means all "any". At most one "first" and one "last". keep_order overrides it. */
  stop_positions?: StopPosition[];
  keep_order: boolean;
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
}

/** One piece of attribution text; url makes it a link. */
export interface AttributionItem {
  label: string;
  url: string | null;
}

/** "google": Google's drive times. "padded": Geoapify's times x GEOAPIFY_TIME_FACTOR, shown as "about". */
export type TimingSource = "google" | "padded";

export interface RouteResult {
  total_minutes: number;
  total_miles: number;
  timing_source: TimingSource;
  stops_in_order: StopInOrder[];
  legs: RouteLeg[];
  maps_url: string;
  /** null when SHOW_APPLE_MAPS_LINK is off. */
  apple_maps_url: string | null;
  provider: ProviderName;
  attribution: AttributionItem[];
  end_place_id: string;
  end_label: string;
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
