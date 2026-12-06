// Callable Cloud Functions (2nd gen) for Route Optimizer.

import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { defineSecret } from "firebase-functions/params";
import { HttpsError, onCall, type CallableRequest } from "firebase-functions/v2/https";
import { search_center, search_radius_meters, select_branches, type PlaceWithLocation } from "./branch_selection";
import { GOOGLE_SIGN_IN_PROVIDER, METERS_PER_MILE, PLACES_PAGE_SIZE, REGION } from "./config";
import { GoogleApiError } from "./google_http";
import { resolve_place, search_stop_branches } from "./google_places";
import { compute_route_matrix, type MatrixWaypoint } from "./google_routes";
import { build_maps_url, type MapsDestination, type MapsOrigin } from "./maps_link";
import { matrix_key } from "./matrix_parsing";
import { find_best_plan } from "./optimizer";
import type { LatLng, Place, RouteRequest, RouteResult, UsageSummary } from "./types";
import { get_usage_summary, refund_search, reserve_search } from "./usage_limits";
import { validate_route_request, ValidationError } from "./validation";

initializeApp();

const GOOGLE_MAPS_API_KEY = defineSecret("GOOGLE_MAPS_API_KEY");

const START_NODE_ID = "start";
const END_NODE_ID = "end";

function require_google_user(request: CallableRequest<unknown>): string {
  const auth = request.auth;
  if (!auth || auth.token.firebase?.sign_in_provider !== GOOGLE_SIGN_IN_PROVIDER) {
    throw new HttpsError("unauthenticated", "Sign in with Google to search");
  }
  return auth.uid;
}

function round_minutes(seconds: number): number {
  return Math.round(seconds / 60);
}

function round_miles(meters: number): number {
  return Math.round((meters / METERS_PER_MILE) * 10) / 10;
}

interface BranchNode {
  id: string;
  stop_index: number;
  place: PlaceWithLocation;
}

type RouteWithoutUsage = Omit<RouteResult, "searches_left" | "resets_on">;

async function plan_route(api_key: string, route_request: RouteRequest): Promise<RouteWithoutUsage> {
  const { start, end, stops, keep_order } = route_request;

  // Step 4: resolve a typed start and end (in parallel).
  const [start_place, end_place] = await Promise.all([
    start.kind === "text" ? resolve_place(api_key, start.text) : Promise.resolve(null),
    end.kind === "text" ? resolve_place(api_key, end.text) : Promise.resolve(null),
  ]);

  let start_location: LatLng;
  if (start.kind === "coords") {
    start_location = { lat: start.lat, lng: start.lng };
  } else if (start_place?.location) {
    start_location = start_place.location;
  } else {
    throw new HttpsError("not-found", "Couldn't find your start address. Check it and try again.");
  }
  if (end.kind === "text" && !end_place) {
    throw new HttpsError("not-found", "Couldn't find your end address. Check it and try again.");
  }
  const resolved_end = end_place as Place | null;
  // A saved home (place_id) has no coordinates; the search then centers on the start.
  const end_location = resolved_end?.location ?? null;

  // Step 5: find branches for every stop (in parallel), then keep the smallest detours.
  const bias = {
    center: search_center(start_location, end_location),
    radius_meters: search_radius_meters(start_location, end_location),
  };
  const stop_results = await Promise.all(
    stops.map((stop) => search_stop_branches(api_key, stop, PLACES_PAGE_SIZE, bias)),
  );
  const branch_nodes_per_stop: BranchNode[][] = stop_results.map((places, stop_index) => {
    const branches = select_branches(places, start_location, end_location);
    if (branches.length === 0) {
      throw new HttpsError("not-found", `Couldn't find ${stops[stop_index]} near your route`);
    }
    return branches.map((place, branch_index) => ({
      id: `stop_${stop_index}_branch_${branch_index}`,
      stop_index,
      place,
    }));
  });
  const all_branches = branch_nodes_per_stop.flat();

  // Step 6: one route matrix. Origins: [start, ...branches]. Destinations: [...branches, end].
  const start_waypoint: MatrixWaypoint =
    start.kind === "coords"
      ? { kind: "lat_lng", lat: start.lat, lng: start.lng }
      : { kind: "place_id", place_id: (start_place as Place).id };
  const end_place_id = end.kind === "place_id" ? end.place_id : (resolved_end as Place).id;
  const end_waypoint: MatrixWaypoint = { kind: "place_id", place_id: end_place_id };
  const branch_waypoints: MatrixWaypoint[] = all_branches.map((branch) => ({
    kind: "place_id",
    place_id: branch.place.id,
  }));
  const matrix = await compute_route_matrix(
    api_key,
    [start_waypoint, ...branch_waypoints],
    [...branch_waypoints, end_waypoint],
  );

  const branch_position = new Map(all_branches.map((branch, index) => [branch.id, index]));
  const leg_cost = (from_id: string, to_id: string) => {
    const origin_index = from_id === START_NODE_ID ? 0 : (branch_position.get(from_id) ?? -2) + 1;
    const destination_index = to_id === END_NODE_ID ? all_branches.length : (branch_position.get(to_id) ?? -1);
    if (origin_index < 0 || destination_index < 0) {
      return null;
    }
    return matrix.get(matrix_key(origin_index, destination_index)) ?? null;
  };

  // Step 7: optimize.
  const plan = find_best_plan({
    start_id: START_NODE_ID,
    end_id: END_NODE_ID,
    stops: stops.map((query, stop_index) => ({ query, branches: branch_nodes_per_stop[stop_index] })),
    leg_cost,
    keep_order,
  });
  if (!plan) {
    throw new HttpsError("not-found", "Couldn't find a drivable route between your start, stops and end.");
  }
  logger.info("Route planned", {
    stops: stops.length,
    branches: all_branches.length,
    plans_tried: plan.plans_tried,
    keep_order,
  });

  // Step 8 and 10: shape the response.
  const start_label = start.kind === "coords" ? "Your location" : (start_place as Place).name;
  const end_label = end.kind === "place_id" ? end.label : (resolved_end as Place).name;
  const label_of = (node_id: string): string => {
    if (node_id === START_NODE_ID) {
      return start_label;
    }
    if (node_id === END_NODE_ID) {
      return end_label;
    }
    return all_branches[branch_position.get(node_id) ?? 0].place.name;
  };

  const origin: MapsOrigin =
    start.kind === "coords"
      ? { kind: "coords", lat: start.lat, lng: start.lng }
      : { kind: "place", address: (start_place as Place).address, place_id: (start_place as Place).id };
  const destination: MapsDestination =
    end.kind === "place_id"
      ? { address: end.label, place_id: end.place_id }
      : { address: (resolved_end as Place).address, place_id: end_place_id };
  const maps_url = build_maps_url({
    origin,
    destination,
    waypoints: plan.branches.map((branch) => ({
      name: branch.place.name,
      address: branch.place.address,
      place_id: branch.place.id,
    })),
  });

  return {
    total_minutes: round_minutes(plan.total_seconds),
    total_miles: round_miles(plan.total_meters),
    stops_in_order: plan.branches.map((branch) => ({
      query: stops[branch.stop_index],
      name: branch.place.name,
      address: branch.place.address,
      place_id: branch.place.id,
    })),
    legs: plan.legs.map((leg) => ({
      from_label: label_of(leg.from_id),
      to_label: label_of(leg.to_id),
      minutes: round_minutes(leg.seconds),
      miles: round_miles(leg.meters),
    })),
    maps_url,
    end_place_id,
    end_label,
  };
}

function to_https_error(error: unknown): HttpsError {
  if (error instanceof HttpsError) {
    return error;
  }
  if (error instanceof GoogleApiError) {
    return new HttpsError("unavailable", "The maps service had a problem, try again");
  }
  logger.error("Unexpected error in find_best_route", { error: error instanceof Error ? error.stack : String(error) });
  return new HttpsError("internal", "Something went wrong. Please try again.");
}

export const find_best_route = onCall(
  {
    region: REGION,
    secrets: [GOOGLE_MAPS_API_KEY],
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

    const db = getFirestore();
    // Step 3: reserve a search before any Google call.
    const reservation = await reserve_search(db, uid);

    try {
      const route = await plan_route(GOOGLE_MAPS_API_KEY.value(), route_request);
      return { ...route, searches_left: reservation.searches_left, resets_on: reservation.resets_on };
    } catch (error) {
      // Step 9: refund the monthly count; the daily app count stays because Google was called.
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
    return get_usage_summary(getFirestore(), uid);
  },
);
