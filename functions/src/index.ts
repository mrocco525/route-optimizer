// Callable Cloud Functions (2nd gen) for Route Optimizer.

import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { defineSecret, defineString } from "firebase-functions/params";
import { HttpsError, onCall, type CallableRequest } from "firebase-functions/v2/https";
import { DEFAULT_MAP_PROVIDER, GOOGLE_SIGN_IN_PROVIDER, REGION, type ProviderName } from "./config";
import { MapApiError } from "./map_api_error";
import { create_provider, free_searches_for, parse_provider_name } from "./providers/select_provider";
import { plan_route } from "./route_planner";
import type { RouteRequest, RouteResult, UsageSummary } from "./types";
import { get_usage_summary, refund_search, reserve_search } from "./usage_limits";
import { validate_route_request, ValidationError } from "./validation";

initializeApp();

const GOOGLE_MAPS_API_KEY = defineSecret("GOOGLE_MAPS_API_KEY");
const GEOAPIFY_API_KEY = defineSecret("GEOAPIFY_API_KEY");

/** "google" or "geoapify", set in functions/.env. */
const MAP_PROVIDER = defineString("MAP_PROVIDER", {
  default: DEFAULT_MAP_PROVIDER,
  description: 'Map provider for store search, geocoding and drive times: "google" or "geoapify".',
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

    try {
      const provider = create_provider(provider_name, {
        google_maps_api_key: GOOGLE_MAPS_API_KEY.value(),
        geoapify_api_key: GEOAPIFY_API_KEY.value(),
      });
      const { route, stats } = await plan_route(provider, route_request);
      logger.info("Route planned", {
        provider: provider_name,
        stops: route_request.stops.length,
        branches: stats.branches,
        plans_tried: stats.plans_tried,
        matrix_requests: stats.matrix_requests,
        keep_order: route_request.keep_order,
        usage: provider.usage(),
      });
      return {
        ...route,
        searches_left: reservation.searches_left,
        resets_on: reservation.resets_on,
        free_searches_per_month,
      };
    } catch (error) {
      // Step 9: refund the monthly count; the daily app count stays because the provider was called.
      try {
        await refund_search(db, uid, reservation.month_key);
      } catch (refund_error) {
        logger.error("Refund failed", { uid, error: String(refund_error) });
      }
      throw to_https_error(error);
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
