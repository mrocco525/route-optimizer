// Matches place names to the store name the user typed. Pure.

import { haversine_meters } from "../branch_selection";
import type { LatLng } from "../types";
//
// "Target" matches "Target" and "TARGET", and "Whole Foods" matches "Whole Foods Market".
// A name that only contains the store name as whole words ("Target Optical") is kept only when
// no place has exactly the store name, so "Target" never picks "Target Optical" over a Target.
//
// Case, accents, apostrophes, periods, hyphens, "&" and spacing are ignored on both sides, so
// "kohls" matches "Kohl's", "tj maxx" matches "T.J. Maxx" and "chick fil a" matches "Chick-fil-A".

/**
 * Lowercase words: accents removed, "&" -> "and", apostrophes and periods dropped (so "T.J."
 * becomes "tj"), everything else non-alphanumeric -> one space.
 */
export function normalize_name(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’‘`´.]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** normalize_name split into words, with "and" left out so "&", "and" and nothing compare equal. */
function name_words(text: string): string[] {
  return normalize_name(text)
    .split(" ")
    .filter((word) => word.length > 0 && word !== "and");
}

/** One comparable token: "Chick-fil-A", "chick fil a" and "chickfila" all give "chickfila". */
export function store_key(text: string): string {
  return name_words(text).join("");
}

export type NameMatch = "exact" | "whole_word" | "none";

/**
 * "exact" when the names are the same after store_key; "whole_word" when the place name has a
 * run of whole words that spells the store name ("Target Optical" for "Target", "T J Maxx
 * HomeGoods" for "tj maxx"); otherwise "none".
 */
export function match_name(place_name: string, query: string): NameMatch {
  const words = name_words(place_name);
  const wanted = store_key(query);
  if (wanted.length === 0 || words.length === 0) {
    return "none";
  }
  if (words.join("") === wanted) {
    return "exact";
  }
  for (let first = 0; first < words.length; first += 1) {
    let run = "";
    for (let last = first; last < words.length && run.length < wanted.length; last += 1) {
      run += words[last];
      if (run === wanted) {
        return "whole_word";
      }
    }
  }
  return "none";
}

/** What a place offers for matching: its name, plus OpenStreetMap brand fields when known. */
export interface MatchablePlace {
  name: string;
  brand?: string | null;
  brand_wikidata?: string | null;
}

/**
 * The best match of the place's name and brand against the query and any other exact spellings
 * of it (a chain's alias names from store_aliases.ts). A brand:wikidata equal to the chain's known
 * ID counts as exact.
 */
export function match_place(
  place: MatchablePlace,
  query: string,
  wikidata: string | null = null,
  other_exact_names: readonly string[] = [],
): NameMatch {
  if (wikidata && place.brand_wikidata && place.brand_wikidata.trim().toUpperCase() === wikidata.toUpperCase()) {
    return "exact";
  }
  let best: NameMatch = "none";
  for (const wanted of [query, ...other_exact_names]) {
    const by_name = match_name(place.name, wanted);
    const by_brand = place.brand ? match_name(place.brand, wanted) : "none";
    if (by_name === "exact" || by_brand === "exact") {
      return "exact";
    }
    if (by_name === "whole_word" || by_brand === "whole_word") {
      best = "whole_word";
    }
  }
  return best;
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

/**
 * Keeps exact matches (by name, brand, brand:wikidata or any of other_exact_names) if there are
 * any, otherwise whole-word matches. Order is preserved.
 */
export function filter_by_name<T extends MatchablePlace>(
  places: T[],
  query: string,
  wikidata: string | null = null,
  other_exact_names: readonly string[] = [],
): T[] {
  const matches = places.map((place) => match_place(place, query, wikidata, other_exact_names));
  const exact = places.filter((_, index) => matches[index] === "exact");
  if (exact.length > 0) {
    return exact;
  }
  return places.filter((_, index) => matches[index] === "whole_word");
}
