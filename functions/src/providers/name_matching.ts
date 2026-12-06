// Matches place names to the store name the user typed. Pure.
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

/** Keeps exact matches if there are any, otherwise whole-word matches. Order is preserved. */
export function filter_by_name<T extends { name: string }>(places: T[], query: string): T[] {
  const exact = places.filter((place) => match_name(place.name, query) === "exact");
  if (exact.length > 0) {
    return exact;
  }
  return places.filter((place) => match_name(place.name, query) === "whole_word");
}
