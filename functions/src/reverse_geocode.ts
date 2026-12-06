// Turns a GPS fix into a street address for the start field. Geoapify /v1/geocode/reverse,
// whatever MAP_PROVIDER is, so the key stays server-side. Not a search: it isn't counted
// against the user's monthly searches.
// https://apidocs.geoapify.com/docs/geocoding/reverse-geocoding/

import { GEOAPIFY_REVERSE_GEOCODE_URL } from "./config";
import { geoapify_json, strip_country, type GeoapifyPlaceProperties } from "./providers/geoapify_provider";
import type { LatLng } from "./types";

export interface ReverseGeocodeResult {
  /** "2060 Crown Plaza Dr, Columbus, OH 43235", or null when nothing was found. */
  address: string | null;
}

/** Parses a /v1/geocode/reverse response requested with format=json. */
export function parse_reverse_geocode_response(response: unknown): string | null {
  const results = (response as { results?: GeoapifyPlaceProperties[] } | null)?.results;
  const first = Array.isArray(results) ? results[0] : undefined;
  if (!first) {
    return null;
  }
  // A named place ("Starbucks") puts its name in address_line1 and the street in address_line2.
  const name = first.name?.trim() ?? "";
  const line_1 = first.address_line1?.trim() ?? "";
  const line_2 = strip_country(first.address_line2 ?? "");
  if (name && line_1 === name && line_2) {
    return line_2;
  }
  const formatted = strip_country(first.formatted ?? "");
  return formatted || null;
}

export async function reverse_geocode(api_key: string, location: LatLng): Promise<ReverseGeocodeResult> {
  const url = new URL(GEOAPIFY_REVERSE_GEOCODE_URL);
  url.searchParams.set("lat", String(location.lat));
  url.searchParams.set("lon", String(location.lng));
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("apiKey", api_key);
  const response = await geoapify_json(url, "Geoapify Reverse Geocoding");
  return { address: parse_reverse_geocode_response(response) };
}
