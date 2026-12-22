// Callable Cloud Functions (2nd gen) for Route Optimizer.

import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { defineBoolean, defineInt, defineSecret, defineString } from "firebase-functions/params";
import { HttpsError, onCall, type CallableRequest } from "firebase-functions/v2/https";
import {
  autocomplete_suggestions,
  match_typed_address,
  type AddressMatch,
  type AddressSuggestion,
} from "./address_autocomplete";
import { create_firestore_branch_cache } from "./branch_cache";
import {
  AUTOCOMPLETE_DAILY_CAP,
  AUTOCOMPLETE_PER_USER_DAILY_CAP,
  DEFAULT_GEOAPIFY_TIME_FACTOR,
  DEFAULT_GOOGLE_PLACES_FALLBACK_PER_DAY,
  DEFAULT_GOOGLE_TIMING,
  DEFAULT_GOOGLE_TIMING_DAILY_CAP,
  DEFAULT_MAP_PROVIDER,
  GOOGLE_SIGN_IN_PROVIDER,
  MAP_DAILY_CAP,
  REGION,
  REVERSE_GEOCODE_DAILY_CAP,
  type ProviderName,
} from "./config";
import { MapApiError } from "./map_api_error";
import { create_google_places_fallback } from "./places_fallback";
import { render_route_map } from "./route_map";
import { create_provider, free_searches_for, parse_provider_name } from "./providers/select_provider";
import type { MapProvider } from "./providers/types";
import { reverse_geocode, type ReverseGeocodeResult } from "./reverse_geocode";
import { new_search_stats, plan_route } from "./route_planner";
import { create_google_route_timer, parse_time_factor } from "./route_timing";
import type { RouteRequest, RouteResult, UsageSummary } from "./types";
import {
  create_firestore_daily_counter,
  create_firestore_timing_counter,
  get_usage_summary,
  refund_search,
  reserve_autocomplete_call,
  reserve_search,
} from "./usage_limits";
import {
  validate_autocomplete_request,
  validate_lat_lng,
  validate_map_points,
  validate_route_request,
  ValidationError,
} from "./validation";

initializeApp();

const GOOGLE_MAPS_API_KEY = defineSecret("GOOGLE_MAPS_API_KEY");
const GEOAPIFY_API_KEY = defineSecret("GEOAPIFY_API_KEY");

/** "google" or "geoapify", set in functions/.env. */
const MAP_PROVIDER = defineString("MAP_PROVIDER", {
  default: DEFAULT_MAP_PROVIDER,
  description: 'Map provider for store search, geocoding and drive times: "google" or "geoapify".',
});

/** Time the winning Geoapify route with one Google computeRoutes call. */
const GOOGLE_TIMING = defineBoolean("GOOGLE_TIMING", {
  default: DEFAULT_GOOGLE_TIMING,
  description: "Time the winning Geoapify route with Google computeRoutes (Compute Routes Essentials).",
});

/** Multiplies Geoapify's free-flow times when Google timing isn't used. A string so it can hold "1.35". */
const GEOAPIFY_TIME_FACTOR = defineString("GEOAPIFY_TIME_FACTOR", {
  default: String(DEFAULT_GEOAPIFY_TIME_FACTOR),
  description: "Padding for Geoapify drive times when Google timing is off or unavailable, e.g. 1.35.",
});

/** Google timing calls per UTC day before falling back to padded times. */
const GOOGLE_TIMING_DAILY_CAP = defineInt("GOOGLE_TIMING_DAILY_CAP", {
  default: DEFAULT_GOOGLE_TIMING_DAILY_CAP,
  description: "Google route timings per UTC day; past this the padded Geoapify times are shown.",
});

/** Google Places fallback searches per UTC day for the whole app; past this the fallback is skipped. */
const GOOGLE_PLACES_FALLBACK_PER_DAY = defineInt("GOOGLE_PLACES_FALLBACK_PER_DAY", {
  default: DEFAULT_GOOGLE_PLACES_FALLBACK_PER_DAY,
  description: "Google Places Text Search fallbacks per UTC day for stops Geoapify covers thinly.",
});

function require_google_user(request: CallableRequest<unknown>): string {
  const auth = request.auth;
  if (!auth || auth.token.firebase?.sign_in_provider !== GOOGLE_SIGN_IN_PROVIDER) {
    throw new HttpsError("unauthenticated", "Sign in with Google to search");
  }
  return auth.uid;
}

function active_provider_name(): ProviderName {
  try {
    return parse_provider_name(MAP_PROVIDER.value());
  } catch (error) {
    logger.error("Invalid MAP_PROVIDER", { error: String(error) });
    throw new HttpsError("internal", "Something went wrong. Please try again.");
  }
}

function to_https_error(error: unknown): HttpsError {
  if (error instanceof HttpsError) {
    return error;
  }
  if (error instanceof MapApiError) {
    return new HttpsError("unavailable", "The maps service had a problem, try again");
  }
  logger.error("Unexpected error in find_best_route", { error: error instanceof Error ? error.stack : String(error) });
  return new HttpsError("internal", "Something went wrong. Please try again.");
}

export const find_best_route = onCall(
  {
    region: REGION,
    secrets: [GOOGLE_MAPS_API_KEY, GEOAPIFY_API_KEY],
    timeoutSeconds: 60,
    memory: "256MiB",
    maxInstances: 10,
  },
  async (request): Promise<RouteResult> => {
    const uid = require_google_user(request);

    let route_request: RouteRequest;
    try {
      route_request = validate_route_request(request.data);
    } catch (error) {
      if (error instanceof ValidationError) {
        throw new HttpsError("invalid-argument", error.message);
      }
      throw error;
    }

    const provider_name = active_provider_name();
    const free_searches_per_month = free_searches_for(provider_name);
    const db = getFirestore();
    // Step 3: reserve a search before any map provider call.
    const reservation = await reserve_search(db, uid, free_searches_per_month);

    const stats = new_search_stats(provider_name);
    let outcome = "ok";
    let provider: MapProvider | null = null;
    try {
      provider = create_provider(provider_name, {
        google_maps_api_key: GOOGLE_MAPS_API_KEY.value(),
        geoapify_api_key: GEOAPIFY_API_KEY.value(),
      });
      const route_timer = create_google_route_timer(
        { enabled: GOOGLE_TIMING.value(), api_key: GOOGLE_MAPS_API_KEY.value() },
        create_firestore_timing_counter(db, GOOGLE_TIMING_DAILY_CAP.value()),
      );
      const geoapify_key = GEOAPIFY_API_KEY.value();
      const { route } = await plan_route(provider, route_request, {
        branch_cache: create_firestore_branch_cache(db),
        route_timer,
        places_fallback: create_google_places_fallback(
          { api_key: GOOGLE_MAPS_API_KEY.value() },
          create_firestore_daily_counter(db, "google_places_fallback_calls", GOOGLE_PLACES_FALLBACK_PER_DAY.value()),
        ),
        // Fallback branches are cached with a Geoapify street address instead of Google's.
        describe_location: async (location) => (await reverse_geocode(geoapify_key, location)).address,
        time_factor: parse_time_factor(GEOAPIFY_TIME_FACTOR.value()),
        stats,
      });
      return {
        ...route,
        searches_left: reservation.searches_left,
        resets_on: reservation.resets_on,
        free_searches_per_month,
      };
    } catch (error) {
      outcome = error instanceof HttpsError ? error.code : "error";
      // Step 9: refund the monthly count; the daily app count stays because the provider was called.
      try {
        await refund_search(db, uid, reservation.month_key);
      } catch (refund_error) {
        logger.error("Refund failed", { uid, error: String(refund_error) });
      }
      throw to_https_error(error);
    } finally {
      // One structured line per search.
      logger.info("Search timing", {
        outcome,
        provider: provider_name,
        stops: route_request.stops.length,
        keep_order: route_request.keep_order,
        stop_positions: route_request.stop_positions,
        geocode_ms: stats.geocode_ms,
        stop_searches: stats.stops.map((stop) => ({
          store_search_ms: stop.store_search_ms,
          path: stop.path,
          steps: stop.steps ?? null,
          branches_found: stop.branches_found,
          fallback: stop.fallback,
          fallback_ms: stop.fallback_ms,
        })),
        google_places_calls: stats.google_places_calls,
        matrix_ms: stats.matrix_ms,
        google_timing_ms: stats.google_timing_ms,
        timing_source: stats.timing_source,
        timing_fallback_reason: stats.timing_fallback_reason,
        total_ms: stats.total_ms,
        branches: stats.branches,
        plans_tried: stats.plans_tried,
        matrix_requests: stats.matrix_requests,
        usage: provider?.usage() ?? null,
      });
    }
  },
);

export const get_usage = onCall(
  {
    region: REGION,
    timeoutSeconds: 20,
    memory: "256MiB",
    maxInstances: 10,
  },
  async (request): Promise<UsageSummary> => {
    const uid = require_google_user(request);
    return get_usage_summary(getFirestore(), uid, free_searches_for(active_provider_name()));
  },
);

/**
 * The street address for a "Use my location" fix, shown in the start field. Geoapify reverse
 * geocoding through the server so the key never reaches the browser. Not counted as a search;
 * capped per UTC day for the whole app (REVERSE_GEOCODE_DAILY_CAP). Coordinates aren't logged.
 */
export const reverse_geocode_location = onCall(
  {
    region: REGION,
    secrets: [GEOAPIFY_API_KEY],
    timeoutSeconds: 20,
    memory: "256MiB",
    maxInstances: 10,
  },
  async (request): Promise<ReverseGeocodeResult> => {
    require_google_user(request);
    let location;
    try {
      location = validate_lat_lng(request.data);
    } catch (error) {
      if (error instanceof ValidationError) {
        throw new HttpsError("invalid-argument", error.message);
      }
      throw error;
    }
    const db = getFirestore();
    const allowed = await create_firestore_daily_counter(db, "reverse_geocode_calls", REVERSE_GEOCODE_DAILY_CAP).reserve();
    if (!allowed) {
      return { address: null };
    }
    try {
      return await reverse_geocode(GEOAPIFY_API_KEY.value(), location);
    } catch (error) {
      if (error instanceof MapApiError) {
        throw new HttpsError("unavailable", "Couldn't look up your street address. Type it instead.");
      }
      logger.error("Unexpected error in reverse_geocode_location", {
        error: error instanceof Error ? error.stack : String(error),
      });
      throw new HttpsError("internal", "Something went wrong. Please try again.");
    }
  },
);

/**
 * A small map of the route for the result card, as a data URL. Geoapify Routing and Static Maps
 * through the server so the key never reaches the browser. Not counted as a search; capped per
 * UTC day for the whole app (MAP_DAILY_CAP). Past the cap it returns no image.
 */
export const route_map = onCall(
  {
    region: REGION,
    secrets: [GEOAPIFY_API_KEY],
    timeoutSeconds: 30,
    memory: "256MiB",
    maxInstances: 10,
  },
  async (request): Promise<{ image: string | null }> => {
    require_google_user(request);
    let points;
    try {
      points = validate_map_points(request.data);
    } catch (error) {
      if (error instanceof ValidationError) {
        throw new HttpsError("invalid-argument", error.message);
      }
      throw error;
    }
    const allowed = await create_firestore_daily_counter(getFirestore(), "map_calls", MAP_DAILY_CAP).reserve();
    if (!allowed) {
      return { image: null };
    }
    try {
      return { image: await render_route_map(GEOAPIFY_API_KEY.value(), points) };
    } catch (error) {
      if (error instanceof MapApiError) {
        logger.error("Route map failed", { error: error.message });
        throw new HttpsError("unavailable", "Couldn't draw the map.");
      }
      logger.error("Unexpected error in route_map", { error: error instanceof Error ? error.stack : String(error) });
      throw new HttpsError("internal", "Something went wrong. Please try again.");
    }
  },
);

/** What autocomplete_address returns. `limited` is set when today's lookups are used up. */
export type AutocompleteResponse =
  | { mode: "suggest"; suggestions: AddressSuggestion[]; limited: boolean }
  | { mode: "match"; match: AddressMatch | null; limited: boolean };

/**
 * Address suggestions for Address stops, the start and the end: Geoapify Autocomplete through the
 * server so the key never reaches the browser. mode "match" geocodes a typed address the user
 * never picked, once, at search time. Signed-in users only; capped per user and for the whole app
 * per UTC day (AUTOCOMPLETE_PER_USER_DAILY_CAP, AUTOCOMPLETE_DAILY_CAP). Not counted as a search.
 * Typed text isn't logged.
 */
export const autocomplete_address = onCall(
  {
    region: REGION,
    secrets: [GEOAPIFY_API_KEY],
    timeoutSeconds: 20,
    memory: "256MiB",
    maxInstances: 10,
  },
  async (request): Promise<AutocompleteResponse> => {
    const uid = require_google_user(request);
    let lookup;
    try {
      lookup = validate_autocomplete_request(request.data);
    } catch (error) {
      if (error instanceof ValidationError) {
        throw new HttpsError("invalid-argument", error.message);
      }
      throw error;
    }
    const reservation = await reserve_autocomplete_call(
      getFirestore(),
      uid,
      AUTOCOMPLETE_PER_USER_DAILY_CAP,
      AUTOCOMPLETE_DAILY_CAP,
    );
    if (reservation !== "ok") {
      logger.info("Address lookup capped", { reason: reservation });
      return lookup.mode === "match"
        ? { mode: "match", match: null, limited: true }
        : { mode: "suggest", suggestions: [], limited: true };
    }
    try {
      if (lookup.mode === "match") {
        return { mode: "match", match: await match_typed_address(GEOAPIFY_API_KEY.value(), lookup.text, lookup.bias), limited: false };
      }
      return {
        mode: "suggest",
        suggestions: await autocomplete_suggestions(GEOAPIFY_API_KEY.value(), lookup.text, lookup.bias),
        limited: false,
      };
    } catch (error) {
      if (error instanceof MapApiError) {
        throw new HttpsError("unavailable", "Couldn't look up addresses right now. Try again.");
      }
      logger.error("Unexpected error in autocomplete_address", {
        error: error instanceof Error ? error.stack : String(error),
      });
      throw new HttpsError("internal", "Something went wrong. Please try again.");
    }
  },
);
