// Geoapify provider (OpenStreetMap data). Geocoding, Places and Route Matrix.
// https://apidocs.geoapify.com/docs/geocoding/
// https://apidocs.geoapify.com/docs/places/
// https://apidocs.geoapify.com/docs/route-matrix/
//
// The API key travels in the apiKey query parameter, so request URLs are never logged.

import { logger } from "firebase-functions";
import { haversine_meters } from "../branch_selection";
import {
  GEOAPIFY_BRANCH_CATEGORIES,
  GEOAPIFY_BROAD_CATEGORIES,
  GEOAPIFY_CATERING_CATEGORIES,
  GEOAPIFY_BROAD_TIMEOUT_MS,
  GEOAPIFY_COUNTRY_FILTER,
  GEOAPIFY_GEOCODE_URL,
  GEOAPIFY_PLACES_URL,
  GEOAPIFY_RETRY_LIMIT,
  GEOAPIFY_ROUTE_MATRIX_URL,
  MAP_TIMEOUT_MS,
  SAME_STORE_METERS,
} from "../config";
import { MapApiError } from "../map_api_error";
import { GEOAPIFY_MATRIX_BILLING, pair_key } from "../matrix_plan";
import type { LatLng, LegCost, Place } from "../types";
import type { StopCategory } from "../stop_categories";
import { search_store_names, store_matcher } from "../store_aliases";
import { filter_by_name, merge_same_store } from "./name_matching";
import type {
  BranchSearchResult,
  BranchSearchStep,
  MapProvider,
  MatrixPoint,
  ProviderMatrixRequest,
  ProviderUsage,
} from "./types";

const MAX_LOGGED_BODY_LENGTH = 4000;
const PLACES_PER_CREDIT = 20;

/** Properties shared by Places features and Geocoding results. */
export interface GeoapifyPlaceProperties {
  place_id?: string;
  name?: string;
  formatted?: string;
  address_line1?: string;
  address_line2?: string;
  lat?: number;
  lon?: number;
  opening_hours?: string;
  /** The raw OpenStreetMap tags, e.g. raw.brand and raw["brand:wikidata"]. */
  datasource?: { raw?: Record<string, unknown> };
}

/** opening_hours from the top-level property or the raw tags, or undefined. */
function opening_hours_of(properties: GeoapifyPlaceProperties): string | undefined {
  const top = typeof properties.opening_hours === "string" ? properties.opening_hours.trim() : "";
  return top || raw_tag(properties, "opening_hours");
}

/** A raw OpenStreetMap tag, or undefined when it's missing or blank. */
function raw_tag(properties: GeoapifyPlaceProperties, tag: string): string | undefined {
  const value = properties.datasource?.raw?.[tag];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

interface GeoapifyMatrixCell {
  distance?: number | null;
  time?: number | null;
  source_index?: number;
  target_index?: number;
}

/** Removes keys from any text before it is logged. */
export function redact_api_key(text: string): string {
  return text.replace(/apiKey=[^&\s"']+/gi, "apiKey=REDACTED");
}

export function strip_country(text: string): string {
  return text.replace(/,\s*United States(?: of America)?$/i, "").trim();
}

/**
 * Turns Geoapify properties into a Place. Named places (stores) use address_line2, which is the
 * street address without the name; plain addresses use the whole formatted address.
 */
export function to_geoapify_place(properties: GeoapifyPlaceProperties): Place | null {
  const { place_id, lat, lon } = properties;
  if (typeof place_id !== "string" || place_id.length === 0) {
    return null;
  }
  const formatted = strip_country(properties.formatted ?? "");
  const line_1 = properties.address_line1?.trim() ?? "";
  const line_2 = strip_country(properties.address_line2 ?? "");
  const own_name = properties.name?.trim() ?? "";
  const name = own_name || line_1 || formatted;
  const address = own_name && line_1 === own_name && line_2 ? line_2 : formatted || line_2;
  return {
    id: place_id,
    name,
    address,
    location: typeof lat === "number" && typeof lon === "number" ? { lat, lng: lon } : null,
    // OpenStreetMap has no open/closed status.
    business_status: null,
    brand: raw_tag(properties, "brand"),
    brand_wikidata: raw_tag(properties, "brand:wikidata"),
    opening_hours: opening_hours_of(properties),
  };
}

/** Parses a /v2/places GeoJSON response. */
export function parse_places_response(response: unknown): Place[] {
  const features = (response as { features?: { properties?: GeoapifyPlaceProperties }[] } | null)?.features;
  if (!Array.isArray(features)) {
    return [];
  }
  return features
    .map((feature) => to_geoapify_place(feature?.properties ?? {}))
    .filter((place): place is Place => place !== null);
}

/** Parses a /v1/geocode/search response requested with format=json. */
export function parse_geocode_response(response: unknown): Place[] {
  const results = (response as { results?: GeoapifyPlaceProperties[] } | null)?.results;
  if (!Array.isArray(results)) {
    return [];
  }
  return results.map((result) => to_geoapify_place(result ?? {})).filter((place): place is Place => place !== null);
}

/**
 * Parses a /v1/routematrix response into costs keyed by pair_key. Null cells, cells without a
 * time and cells missing from the grid map to null (no route).
 */
export function parse_matrix_response(response: unknown, request: ProviderMatrixRequest): Map<string, LegCost | null> {
  const grid = (response as { sources_to_targets?: (GeoapifyMatrixCell | null)[][] } | null)?.sources_to_targets;
  if (!Array.isArray(grid)) {
    throw new MapApiError("Route Matrix returned an unexpected response", 200);
  }
  const legs = new Map<string, LegCost | null>();
  request.origins.forEach((origin) => {
    request.destinations.forEach((destination) => {
      legs.set(pair_key(origin.id, destination.id), null);
    });
  });
  grid.forEach((row, row_index) => {
    if (!Array.isArray(row)) {
      return;
    }
    row.forEach((cell, column_index) => {
      const source_index = cell?.source_index ?? row_index;
      const target_index = cell?.target_index ?? column_index;
      const origin = request.origins[source_index];
      const destination = request.destinations[target_index];
      if (!origin || !destination) {
        return;
      }
      const time = cell?.time;
      if (typeof time !== "number" || !Number.isFinite(time)) {
        return;
      }
      const distance = cell?.distance;
      legs.set(pair_key(origin.id, destination.id), {
        seconds: time,
        meters: typeof distance === "number" && Number.isFinite(distance) ? distance : 0,
      });
    });
  });
  return legs;
}

/** "lon,lat", the order Geoapify uses. */
function lon_lat(point: LatLng): string {
  return `${point.lng},${point.lat}`;
}

function to_location(point: MatrixPoint): { location: [number, number] } {
  if (!point.location) {
    throw new Error(`Matrix point ${point.id} has no location`);
  }
  return { location: [point.location.lng, point.location.lat] };
}

interface GeoapifyRequestOptions {
  body?: unknown;
  timeout_ms?: number;
  /** Aborts the request early (the parallel fallback cancels the search that lost). */
  signal?: AbortSignal;
}

/** Thrown when our own AbortController cancelled the request. Not logged: it isn't a failure. */
export class GeoapifyCancelledError extends Error {
  constructor(api_name: string) {
    super(`${api_name} request cancelled`);
    this.name = "GeoapifyCancelledError";
  }
}

export async function geoapify_json(url: URL, api_name: string, options: GeoapifyRequestOptions = {}): Promise<unknown> {
  const { body, timeout_ms = MAP_TIMEOUT_MS, signal } = options;
  const timeout = AbortSignal.timeout(timeout_ms);
  let response: Response;
  try {
    response = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
  } catch (error) {
    if (signal?.aborted) {
      throw new GeoapifyCancelledError(api_name);
    }
    const timed_out = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    logger.error(`${api_name} request failed`, {
      reason: timed_out ? `timed out after ${timeout_ms} ms` : redact_api_key(String(error)),
    });
    throw new MapApiError(`${api_name} request failed`, null);
  }

  const text = await response.text();
  if (!response.ok) {
    logger.error(`${api_name} returned HTTP ${response.status}`, {
      status: response.status,
      body: redact_api_key(text.slice(0, MAX_LOGGED_BODY_LENGTH)),
    });
    throw new MapApiError(`${api_name} returned HTTP ${response.status}`, response.status);
  }
  try {
    return text.length === 0 ? {} : JSON.parse(text);
  } catch {
    logger.error(`${api_name} returned invalid JSON`, { body: redact_api_key(text.slice(0, MAX_LOGGED_BODY_LENGTH)) });
    throw new MapApiError(`${api_name} returned invalid JSON`, response.status);
  }
}

export function create_geoapify_provider(api_key: string): MapProvider {
  const counts: ProviderUsage = {
    geocode_requests: 0,
    place_search_requests: 0,
    matrix_requests: 0,
    matrix_elements: 0,
    credits: 0,
  };

  function add_credits(credits: number): void {
    counts.credits = (counts.credits ?? 0) + credits;
  }

  function url_with_key(base: string, params: Record<string, string>): URL {
    const url = new URL(base);
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, value);
    }
    url.searchParams.set("apiKey", api_key);
    return url;
  }

  async function geocode_search(
    text: string,
    bias: LatLng | null,
    limit: number,
    signal?: AbortSignal,
  ): Promise<Place[]> {
    const params: Record<string, string> = {
      text,
      filter: GEOAPIFY_COUNTRY_FILTER,
      format: "json",
      limit: String(limit),
    };
    if (bias) {
      params.bias = `proximity:${lon_lat(bias)}`;
    }
    counts.geocode_requests += 1;
    add_credits(1);
    return parse_geocode_response(
      await geoapify_json(url_with_key(GEOAPIFY_GEOCODE_URL, params), "Geoapify Geocoding", { signal }),
    );
  }

  return {
    provider_name: "geoapify",
    attribution: [
      { label: "Powered by Geoapify", url: "https://www.geoapify.com/" },
      { label: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" },
    ],
    matrix_billing: GEOAPIFY_MATRIX_BILLING,
    has_google_place_ids: false,
    can_cache_branches: true,

    async geocode(text: string, bias: LatLng | null): Promise<Place | null> {
      const places = await geocode_search(text, bias, 1);
      return places[0] ?? null;
    },

    async find_branches(query: string, center: LatLng, radius_m: number, limit: number): Promise<BranchSearchResult> {
      // A known chain also matches on its brand:wikidata tag and on every alias spelling.
      const { wikidata, exact_names } = store_matcher(query);
      const keep_matches = (places: Place[]) =>
        merge_same_store(filter_by_name(places, query, wikidata, exact_names), SAME_STORE_METERS);
      const steps: BranchSearchStep[] = [];
      const timed = async <T>(step: BranchSearchStep["step"], work: Promise<T>): Promise<T> => {
        const started = performance.now();
        try {
          return await work;
        } finally {
          steps.push({ step, ms: Math.round(performance.now() - started) });
        }
      };

      async function fetch_places(name: string, categories: string, timeout_ms: number, signal?: AbortSignal): Promise<Place[]> {
        const url = url_with_key(GEOAPIFY_PLACES_URL, {
          name,
          categories,
          filter: `circle:${lon_lat(center)},${Math.round(radius_m)}`,
          bias: `proximity:${lon_lat(center)}`,
          limit: String(limit),
        });
        counts.place_search_requests += 1;
        const places = parse_places_response(await geoapify_json(url, "Geoapify Places", { timeout_ms, signal }));
        add_credits(Math.max(1, Math.ceil(places.length / PLACES_PER_CREDIT)));
        return places;
      }

      // One request per spelling and category group, in parallel: the name filter is a literal
      // substring match, so a chain's other spellings ("7-Brew" next to "7 Brew") are sent too.
      // Results are merged by place ID. One slow or failed request doesn't sink the others; the
      // search fails only when every request failed.
      async function search_places(category_groups: string[], timeout_ms: number, signal?: AbortSignal): Promise<Place[]> {
        const settled = await Promise.allSettled(
          search_store_names(query).flatMap((name) =>
            category_groups.map((categories) => fetch_places(name, categories, timeout_ms, signal)),
          ),
        );
        const found = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
        if (found.length === 0) {
          throw (settled[0] as PromiseRejectedResult).reason;
        }
        const seen = new Set<string>();
        return keep_matches(found.flat().filter((place) => !seen.has(place.id) && seen.add(place.id)));
      }

      async function search_by_address(signal: AbortSignal): Promise<Place[]> {
        const results = await geocode_search(query, center, GEOAPIFY_RETRY_LIMIT, signal);
        const in_circle = results.filter(
          (place) => place.location !== null && haversine_meters(center, place.location) <= radius_m,
        );
        return keep_matches(in_circle);
      }

      // 1. Specific store categories and, in a parallel request, cafes and fast food: fast, and
      //    covers most chains.
      const by_category = await timed(
        "category",
        search_places([GEOAPIFY_BRANCH_CATEGORIES, GEOAPIFY_CATERING_CATEGORIES], MAP_TIMEOUT_MS),
      );
      if (by_category.length > 0) {
        return { places: by_category, path: "category", steps };
      }

      // 2. The address lookup (about 1 s) and the broad category (9-20 s, it finds stores missing
      //    from the specific categories) start together. The address result wins if it matches;
      //    otherwise the broad search is awaited. The loser is cancelled.
      const address_control = new AbortController();
      const broad_control = new AbortController();
      const settle = <T>(promise: Promise<T>) =>
        promise.then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      const address = settle(timed("address", search_by_address(address_control.signal)));
      const broad = settle(
        timed("broad", search_places([GEOAPIFY_BROAD_CATEGORIES], GEOAPIFY_BROAD_TIMEOUT_MS, broad_control.signal)),
      );

      const address_result = await address;
      if (address_result.ok && address_result.value.length > 0) {
        broad_control.abort();
        return { places: address_result.value, path: "address", steps };
      }
      const broad_result = await broad;
      address_control.abort();
      if (broad_result.ok) {
        return { places: broad_result.value, path: "broad", steps };
      }
      throw broad_result.error;
    },

    async find_category(category: StopCategory, center: LatLng, radius_m: number, limit: number): Promise<BranchSearchResult> {
      const url = url_with_key(GEOAPIFY_PLACES_URL, {
        categories: category.geoapify_categories,
        filter: `circle:${lon_lat(center)},${Math.round(radius_m)}`,
        bias: `proximity:${lon_lat(center)}`,
        limit: String(limit),
      });
      counts.place_search_requests += 1;
      const places = parse_places_response(await geoapify_json(url, "Geoapify Places"));
      add_credits(Math.max(1, Math.ceil(places.length / PLACES_PER_CREDIT)));
      return { places: merge_same_store(places, SAME_STORE_METERS), path: "category" };
    },

    async route_matrix(requests: ProviderMatrixRequest[]): Promise<Map<string, LegCost | null>> {
      const legs = new Map<string, LegCost | null>();
      // One at a time: the free plan allows 5 requests per second.
      for (const request of requests) {
        counts.matrix_requests += 1;
        counts.matrix_elements += request.origins.length * request.destinations.length;
        add_credits(GEOAPIFY_MATRIX_BILLING.request_cost(request.origins.length, request.destinations.length));
        const response = await geoapify_json(url_with_key(GEOAPIFY_ROUTE_MATRIX_URL, {}), "Geoapify Route Matrix", {
          body: {
            mode: "drive",
            traffic: "free_flow",
            sources: request.origins.map(to_location),
            targets: request.destinations.map(to_location),
          },
        });
        for (const [key, cost] of parse_matrix_response(response, request)) {
          legs.set(key, cost);
        }
      }
      return legs;
    },

    usage(): ProviderUsage {
      return { ...counts };
    },
  };
}
