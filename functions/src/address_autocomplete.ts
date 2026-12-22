// Address suggestions for Address stops and the start and end fields. Geoapify
// /v1/geocode/autocomplete while the user types, and /v1/geocode/search once at search time for
// an address that was typed but never picked. Server-side so the key never reaches the browser.
// https://apidocs.geoapify.com/docs/geocoding/address-autocomplete/

import {
  ADDRESS_CHOICES_LIMIT,
  AUTOCOMPLETE_LIMIT,
  GEOAPIFY_AUTOCOMPLETE_URL,
  GEOAPIFY_COUNTRY_FILTER,
  GEOAPIFY_GEOCODE_URL,
  GOOD_MATCH_CONFIDENCE,
} from "./config";
import { geoapify_json, strip_country, type GeoapifyPlaceProperties } from "./providers/geoapify_provider";
import type { LatLng } from "./types";

/** One suggestion: a place name when it has one, and its street address. */
export interface AddressSuggestion {
  place_id: string;
  /** "Hilliard Branch Library", or null for a plain street address. */
  name: string | null;
  /** "4500 Hickory Chase Way, Hilliard, OH 43026". */
  address: string;
  lat: number;
  lng: number;
  /** Geoapify rank.confidence (0-1), or null when it didn't send one. */
  confidence: number | null;
}

/** What a search-time lookup of a typed, unpicked address found. */
export type AddressMatch =
  | { status: "one"; place: AddressSuggestion }
  | { status: "choose"; choices: AddressSuggestion[] }
  | { status: "none" };

interface GeoapifyAddressResult extends GeoapifyPlaceProperties {
  rank?: { confidence?: number };
}

function to_suggestion(result: GeoapifyAddressResult): AddressSuggestion | null {
  const { place_id, lat, lon } = result;
  if (typeof place_id !== "string" || !place_id || typeof lat !== "number" || typeof lon !== "number") {
    return null;
  }
  const formatted = strip_country(result.formatted ?? "");
  const line_1 = result.address_line1?.trim() ?? "";
  const line_2 = strip_country(result.address_line2 ?? "");
  const own_name = result.name?.trim() ?? "";
  // A named place puts its name in address_line1 and its street in address_line2. A plain
  // address has no name, or a name that is just its street line.
  const named = own_name.length > 0 && line_1 === own_name && line_2.length > 0 && !/^\d/.test(own_name);
  const address = named ? line_2 : formatted || [line_1, line_2].filter(Boolean).join(", ");
  if (!address) {
    return null;
  }
  const confidence = result.rank?.confidence;
  return {
    place_id,
    name: named ? own_name : null,
    address,
    lat,
    lng: lon,
    confidence: typeof confidence === "number" && Number.isFinite(confidence) ? confidence : null,
  };
}

/**
 * Parses a /v1/geocode/autocomplete or /v1/geocode/search response requested with format=json.
 * Drops results without coordinates and repeats of the same name and address.
 */
export function parse_address_suggestions(response: unknown, limit: number = AUTOCOMPLETE_LIMIT): AddressSuggestion[] {
  const results = (response as { results?: GeoapifyAddressResult[] } | null)?.results;
  if (!Array.isArray(results)) {
    return [];
  }
  const seen = new Set<string>();
  const suggestions: AddressSuggestion[] = [];
  for (const result of results) {
    const suggestion = to_suggestion(result ?? {});
    if (!suggestion) {
      continue;
    }
    const key = `${suggestion.name ?? ""}|${suggestion.address}`.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    suggestions.push(suggestion);
    if (suggestions.length >= limit) {
      break;
    }
  }
  return suggestions;
}

/**
 * Exactly one good match (rank.confidence at or above GOOD_MATCH_CONFIDENCE, or no confidence
 * sent) is used as is. Several good matches, or only weak ones, are offered to pick from: good
 * ones first, at most ADDRESS_CHOICES_LIMIT. Nothing found is "none".
 */
export function choose_address_match(results: readonly AddressSuggestion[]): AddressMatch {
  if (results.length === 0) {
    return { status: "none" };
  }
  const is_good = (result: AddressSuggestion) => result.confidence === null || result.confidence >= GOOD_MATCH_CONFIDENCE;
  const good = results.filter(is_good);
  if (good.length === 1) {
    return { status: "one", place: good[0] };
  }
  const ordered = [...good, ...results.filter((result) => !is_good(result))];
  return { status: "choose", choices: ordered.slice(0, ADDRESS_CHOICES_LIMIT) };
}

function address_url(base: string, api_key: string, text: string, bias: LatLng | null, limit: number): URL {
  const url = new URL(base);
  url.searchParams.set("text", text);
  url.searchParams.set("filter", GEOAPIFY_COUNTRY_FILTER);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", String(limit));
  if (bias) {
    url.searchParams.set("bias", `proximity:${bias.lng},${bias.lat}`);
  }
  url.searchParams.set("apiKey", api_key);
  return url;
}

/** Up to AUTOCOMPLETE_LIMIT suggestions for what's typed so far, nearest to `bias` first. 1 credit. */
export async function autocomplete_suggestions(api_key: string, text: string, bias: LatLng | null): Promise<AddressSuggestion[]> {
  const url = address_url(GEOAPIFY_AUTOCOMPLETE_URL, api_key, text, bias, AUTOCOMPLETE_LIMIT);
  return parse_address_suggestions(await geoapify_json(url, "Geoapify Autocomplete"), AUTOCOMPLETE_LIMIT);
}

/** The search-time lookup of a typed address the user never picked. 1 credit. */
export async function match_typed_address(api_key: string, text: string, bias: LatLng | null): Promise<AddressMatch> {
  const url = address_url(GEOAPIFY_GEOCODE_URL, api_key, text, bias, ADDRESS_CHOICES_LIMIT);
  return choose_address_match(parse_address_suggestions(await geoapify_json(url, "Geoapify Geocoding"), ADDRESS_CHOICES_LIMIT));
}
