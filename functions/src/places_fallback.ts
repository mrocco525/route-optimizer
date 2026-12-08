// Google Places fallback for named stops that Geoapify (OpenStreetMap) covers thinly.
//
// When Geoapify finds fewer than FALLBACK_MIN_BRANCHES matching branches inside the search circle,
// or the nearest one is more than FAR_BRANCH_NOTE_MILES from the search center, one Places Text
// Search for the stop name near the search center fills in the rest. Results are
// name-filtered like Geoapify's, merged with them (one branch per FALLBACK_SAME_BRANCH_METERS,
// Geoapify's copy kept), sorted by distance from the search center and capped to the search
// limit; select_branches then keeps the usual BRANCHES_PER_STOP by detour. Calls are capped per
// UTC day for the whole app; past the cap the fallback is skipped without an error.
// See docs/diagnosis_7brew.md.

import { haversine_meters } from "./branch_selection";
import {
  FALLBACK_MIN_BRANCHES,
  FALLBACK_PAGE_SIZE,
  FALLBACK_SAME_BRANCH_METERS,
  FAR_BRANCH_NOTE_MILES,
  METERS_PER_MILE,
} from "./config";
import { search_stop_branches, type LocationBias } from "./google_places";
import { filter_by_name } from "./providers/name_matching";
import { store_matcher } from "./store_aliases";
import type { LatLng, Place } from "./types";

/** What happened to the fallback for one stop, for the "Search timing" log. */
export type FallbackOutcome = "not_needed" | "used" | "daily_cap" | "disabled" | "error";

export interface FallbackResult {
  outcome: FallbackOutcome;
  /** Text Search requests sent to Google: 1 or 0. */
  google_calls: number;
  /** Google's matching branches inside the circle, marked source "google". Empty unless "used". */
  places: Place[];
}

/** Searches Google for a stop name near the search center. Never throws. */
export type PlacesFallback = (query: string, center: LatLng, radius_m: number) => Promise<FallbackResult>;

/** Counts fallback calls toward the daily cap. reserve() is false once the cap is reached. */
export interface FallbackCounter {
  reserve(): Promise<boolean>;
}

export type TextSearch = (api_key: string, text_query: string, page_size: number, bias: LocationBias) => Promise<Place[]>;

function inside(place: Place, center: LatLng, radius_m: number): place is Place & { location: LatLng } {
  return place.location !== null && haversine_meters(center, place.location) <= radius_m;
}

/** Branches with a location inside the circle. */
export function count_in_circle(places: Place[], center: LatLng, radius_m: number): number {
  return places.filter((place) => inside(place, center, radius_m)).length;
}

/**
 * True when Geoapify found too few branches inside the circle for the matrix to have a choice, or
 * its nearest one is far enough from the search center that a closer branch is likely missing
 * from OpenStreetMap.
 */
export function needs_fallback(places: Place[], center: LatLng, radius_m: number): boolean {
  const inside_circle = places.filter((place) => inside(place, center, radius_m));
  if (inside_circle.length < FALLBACK_MIN_BRANCHES) {
    return true;
  }
  const nearest = Math.min(...inside_circle.map((place) => haversine_meters(center, place.location)));
  return nearest > FAR_BRANCH_NOTE_MILES * METERS_PER_MILE;
}

/**
 * Geoapify's branches plus Google's: a Google branch within same_branch_meters of one already kept
 * is the same branch and is dropped, so the Geoapify copy (with opening hours) wins. Branches
 * outside the circle are dropped. Sorted nearest to the center first and capped to `limit`.
 */
export function merge_branch_lists(
  primary: Place[],
  extra: Place[],
  center: LatLng,
  radius_m: number,
  limit: number,
  same_branch_meters: number = FALLBACK_SAME_BRANCH_METERS,
): Place[] {
  const kept: (Place & { location: LatLng })[] = [];
  const seen_ids = new Set<string>();
  for (const place of [...primary, ...extra]) {
    if (!inside(place, center, radius_m) || seen_ids.has(place.id)) {
      continue;
    }
    const duplicate = kept.some((other) => haversine_meters(other.location, place.location) < same_branch_meters);
    if (!duplicate) {
      kept.push(place);
      seen_ids.add(place.id);
    }
  }
  return kept
    .map((place) => ({ place, meters: haversine_meters(center, place.location) }))
    .sort((a, b) => a.meters - b.meters)
    .slice(0, limit)
    .map(({ place }) => place);
}

export interface FallbackSettings {
  api_key: string;
}

/**
 * One Text Search per call, counted against the daily cap first. Results are name-filtered with
 * the same rules as Geoapify's (store_aliases.ts spellings count as exact) and limited to the
 * circle; Google's locationBias is only a preference.
 */
export function create_google_places_fallback(
  settings: FallbackSettings,
  counter: FallbackCounter,
  search: TextSearch = search_stop_branches,
): PlacesFallback {
  return async (query, center, radius_m) => {
    if (!settings.api_key) {
      return { outcome: "disabled", google_calls: 0, places: [] };
    }
    let google_calls = 0;
    try {
      if (!(await counter.reserve())) {
        return { outcome: "daily_cap", google_calls, places: [] };
      }
      google_calls = 1;
      const found = await search(settings.api_key, query, FALLBACK_PAGE_SIZE, { center, radius_meters: radius_m });
      const matcher = store_matcher(query);
      const matching = filter_by_name(found, matcher.query, matcher.wikidata, matcher.exact_names);
      const places = matching
        .filter((place) => inside(place, center, radius_m))
        .map((place): Place => ({ ...place, source: "google" }));
      return { outcome: "used", google_calls, places };
    } catch {
      // post_google_json already logged the failure without the key.
      return { outcome: "error", google_calls, places: [] };
    }
  };
}
