// Matches place names to the store name the user typed. Pure.

import { haversine_meters } from "../branch_selection";
import type { LatLng } from "../types";
//
// "Target" matches "Target" and "TARGET", and "Whole Foods" matches "Whole Foods Market".
// A name that only contains the store name as whole words ("Target Optical") is kept only when
// no place has exactly the store name, so "Target" never picks "Target Optical" over a Target.

/** Lowercase, "&" -> "and", apostrophes dropped, everything else non-alphanumeric -> one space. */
export function normalize_name(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type NameMatch = "exact" | "whole_word" | "none";

export function match_name(place_name: string, query: string): NameMatch {
  const name = normalize_name(place_name);
  const wanted = normalize_name(query);
  if (wanted.length === 0 || name.length === 0) {
    return "none";
  }
  if (name === wanted) {
    return "exact";
  }
  return ` ${name} `.includes(` ${wanted} `) ? "whole_word" : "none";
}

/**
 * Keeps one place per store: places within `same_store_meters` of a kept place are dropped,
 * preferring the shortest name ("Walmart Supercenter" over "Walmart Garden Center" at the same
 * address). Places without a location are kept. Otherwise the original order is preserved.
 */
export function merge_same_store<T extends { name: string; location: LatLng | null }>(
  places: T[],
  same_store_meters: number,
): T[] {
  const by_name_length = places
    .map((place, index) => ({ place, index }))
    .sort((a, b) => a.place.name.length - b.place.name.length || a.index - b.index);
  const kept: { place: T; index: number }[] = [];
  for (const candidate of by_name_length) {
    const location = candidate.place.location;
    const duplicate =
      location !== null &&
      kept.some(
        ({ place }) => place.location !== null && haversine_meters(place.location, location) < same_store_meters,
      );
    if (!duplicate) {
      kept.push(candidate);
    }
  }
  return kept.sort((a, b) => a.index - b.index).map(({ place }) => place);
}

/** Keeps exact matches if there are any, otherwise whole-word matches. Order is preserved. */
export function filter_by_name<T extends { name: string }>(places: T[], query: string): T[] {
  const exact = places.filter((place) => match_name(place.name, query) === "exact");
  if (exact.length > 0) {
    return exact;
  }
  return places.filter((place) => match_name(place.name, query) === "whole_word");
}
