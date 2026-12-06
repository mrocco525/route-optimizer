// Routes API Compute Route Matrix.
// https://developers.google.com/maps/documentation/routes/compute_route_matrix

import { ROUTE_MATRIX_FIELD_MASK, ROUTE_MATRIX_URL, ROUTING_PREFERENCE } from "./config";
import { post_google_json } from "./google_http";
import { MapApiError } from "./map_api_error";
import { index_matrix_elements, type RouteMatrixElement } from "./matrix_parsing";
import type { LegCost } from "./types";

export type MatrixWaypoint = { kind: "lat_lng"; lat: number; lng: number } | { kind: "place_id"; place_id: string };

function to_route_matrix_waypoint(waypoint: MatrixWaypoint): Record<string, unknown> {
  if (waypoint.kind === "lat_lng") {
    return { waypoint: { location: { latLng: { latitude: waypoint.lat, longitude: waypoint.lng } } } };
  }
  return { waypoint: { placeId: waypoint.place_id } };
}

/**
 * One computeRouteMatrix call. Returns leg costs keyed by matrix_key(origin_index, destination_index);
 * a missing key or a null value means no route.
 */
export async function compute_route_matrix(
  api_key: string,
  origins: MatrixWaypoint[],
  destinations: MatrixWaypoint[],
): Promise<Map<string, LegCost | null>> {
  const response = await post_google_json(
    ROUTE_MATRIX_URL,
    api_key,
    ROUTE_MATRIX_FIELD_MASK,
    {
      origins: origins.map(to_route_matrix_waypoint),
      destinations: destinations.map(to_route_matrix_waypoint),
      travelMode: "DRIVE",
      routingPreference: ROUTING_PREFERENCE,
    },
    "Route Matrix",
  );
  if (!Array.isArray(response)) {
    throw new MapApiError("Route Matrix returned an unexpected response", 200);
  }
  return index_matrix_elements(response as RouteMatrixElement[]);
}
