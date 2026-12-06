// Plans one route with any map provider. No Firestore: index.ts and the comparison script share it.

import { HttpsError } from "firebase-functions/v2/https";
import { search_center, search_radius_meters, select_branches, type PlaceWithLocation } from "./branch_selection";
import { BRANCH_SEARCH_LIMIT, METERS_PER_MILE, SHOW_APPLE_MAPS_LINK } from "./config";
import { build_apple_maps_url, build_maps_url, type MapsDestination, type MapsLinkInput, type MapsOrigin } from "./maps_link";
import { needed_pairs, pair_key, plan_matrix_requests } from "./matrix_plan";
import { find_best_plan } from "./optimizer";
import type { MapProvider, MatrixPoint } from "./providers/types";
import type { LatLng, Place, RouteRequest, RouteResult } from "./types";

export const START_NODE_ID = "start";
export const END_NODE_ID = "end";

export type PlannedRoute = Omit<RouteResult, "searches_left" | "resets_on" | "free_searches_per_month">;

export interface RoutePlanStats {
  plans_tried: number;
  branches: number;
  matrix_requests: number;
}

interface BranchNode {
  id: string;
  stop_index: number;
  place: PlaceWithLocation;
}

function round_minutes(seconds: number): number {
  return Math.round(seconds / 60);
}

function round_miles(meters: number): number {
  return Math.round((meters / METERS_PER_MILE) * 10) / 10;
}

function google_id(provider: MapProvider, place: Place): string | null {
  return provider.has_google_place_ids ? place.id : null;
}

export async function plan_route(
  provider: MapProvider,
  route_request: RouteRequest,
): Promise<{ route: PlannedRoute; stats: RoutePlanStats }> {
  const { start, end, stops, keep_order } = route_request;

  // Step 4: resolve a typed start and end (in parallel). A typed end is biased to a GPS start.
  const gps_start: LatLng | null = start.kind === "coords" ? { lat: start.lat, lng: start.lng } : null;
  const [start_place, end_place] = await Promise.all([
    start.kind === "text" ? provider.geocode(start.text, null) : Promise.resolve(null),
    end.kind === "text"
      ? provider.geocode(end.text, gps_start)
      : provider.has_google_place_ids
        ? Promise.resolve(null)
        : // A saved home from a provider without Google place IDs is found again by its label.
          provider.geocode(end.label, gps_start),
  ]);

  let start_location: LatLng;
  if (gps_start) {
    start_location = gps_start;
  } else if (start_place?.location) {
    start_location = start_place.location;
  } else {
    throw new HttpsError("not-found", "Couldn't find your start address. Check it and try again.");
  }
  if (end.kind === "text" && !end_place) {
    throw new HttpsError("not-found", "Couldn't find your end address. Check it and try again.");
  }
  if (end.kind === "place_id" && !provider.has_google_place_ids && !end_place?.location) {
    throw new HttpsError("not-found", "Couldn't find your saved home. Type the end address instead.");
  }
  // A saved Google home (place_id) has no coordinates; the search then centers on the start.
  const end_location = end_place?.location ?? null;

  // Step 5: find branches for every stop (in parallel), then keep the smallest detours.
  const center = search_center(start_location, end_location);
  const radius_meters = search_radius_meters(start_location, end_location);
  const limit = BRANCH_SEARCH_LIMIT[provider.provider_name];
  const stop_results = await Promise.all(
    stops.map((stop) => provider.find_branches(stop, center, radius_meters, limit)),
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

  // Step 6: only the pairs the optimizer can use, grouped into the cheapest requests.
  const start_point: MatrixPoint = {
    id: START_NODE_ID,
    location: start_location,
    google_place_id: start.kind === "text" && start_place ? google_id(provider, start_place) : null,
  };
  const end_google_id =
    end.kind === "place_id" ? (provider.has_google_place_ids ? end.place_id : null) : google_id(provider, end_place as Place);
  const end_point: MatrixPoint = { id: END_NODE_ID, location: end_location, google_place_id: end_google_id };
  const points = new Map<string, MatrixPoint>([
    [START_NODE_ID, start_point],
    [END_NODE_ID, end_point],
    ...all_branches.map((branch): [string, MatrixPoint] => [
      branch.id,
      { id: branch.id, location: branch.place.location, google_place_id: google_id(provider, branch.place) },
    ]),
  ]);
  const pairs = needed_pairs(
    START_NODE_ID,
    END_NODE_ID,
    branch_nodes_per_stop.map((nodes) => ({ branch_ids: nodes.map((node) => node.id) })),
    keep_order,
  );
  const request_plans = plan_matrix_requests(pairs, provider.matrix_billing);
  const point_of = (id: string): MatrixPoint => points.get(id) as MatrixPoint;
  const legs = await provider.route_matrix(
    request_plans.map((plan) => ({
      origins: plan.origin_ids.map(point_of),
      destinations: plan.destination_ids.map(point_of),
    })),
  );

  // Step 7: optimize.
  const plan = find_best_plan({
    start_id: START_NODE_ID,
    end_id: END_NODE_ID,
    stops: stops.map((query, stop_index) => ({ query, branches: branch_nodes_per_stop[stop_index] })),
    leg_cost: (from_id, to_id) => legs.get(pair_key(from_id, to_id)) ?? null,
    keep_order,
  });
  if (!plan) {
    throw new HttpsError("not-found", "Couldn't find a drivable route between your start, stops and end.");
  }

  // Step 8 and 10: shape the response.
  const start_label = start.kind === "coords" ? "Your location" : (start_place as Place).name;
  const end_label = end.kind === "place_id" ? end.label : (end_place as Place).name;
  const branch_by_id = new Map(all_branches.map((branch) => [branch.id, branch]));
  const label_of = (node_id: string): string => {
    if (node_id === START_NODE_ID) {
      return start_label;
    }
    if (node_id === END_NODE_ID) {
      return end_label;
    }
    return branch_by_id.get(node_id)?.place.name ?? node_id;
  };

  const origin: MapsOrigin =
    start.kind === "coords"
      ? { kind: "coords", lat: start.lat, lng: start.lng }
      : {
          kind: "place",
          name: (start_place as Place).name,
          address: (start_place as Place).address,
          place_id: start_point.google_place_id,
        };
  const destination: MapsDestination =
    end.kind === "place_id" && provider.has_google_place_ids
      ? { address: end.label, place_id: end.place_id }
      : { name: (end_place as Place).name, address: (end_place as Place).address, place_id: end_google_id };
  const link_input: MapsLinkInput = {
    origin,
    destination,
    waypoints: plan.branches.map((branch) => ({
      name: branch.place.name,
      address: branch.place.address,
      place_id: google_id(provider, branch.place),
    })),
  };

  const route: PlannedRoute = {
    total_minutes: round_minutes(plan.total_seconds),
    total_miles: round_miles(plan.total_meters),
    stops_in_order: plan.branches.map((branch) => ({
      query: stops[branch.stop_index],
      name: branch.place.name,
      address: branch.place.address,
      place_id: google_id(provider, branch.place),
    })),
    legs: plan.legs.map((leg) => ({
      from_label: label_of(leg.from_id),
      to_label: label_of(leg.to_id),
      minutes: round_minutes(leg.seconds),
      miles: round_miles(leg.meters),
    })),
    maps_url: build_maps_url(link_input),
    apple_maps_url: SHOW_APPLE_MAPS_LINK ? build_apple_maps_url(link_input) : null,
    provider: provider.provider_name,
    attribution: provider.attribution,
    // Saved homes keep this ID; Geoapify IDs are only used to recognise the home, never in links.
    end_place_id: end.kind === "place_id" ? end.place_id : (end_place as Place).id,
    end_label,
  };
  return {
    route,
    stats: { plans_tried: plan.plans_tried, branches: all_branches.length, matrix_requests: request_plans.length },
  };
}
