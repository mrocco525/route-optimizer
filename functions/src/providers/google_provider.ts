// Google Maps Platform provider: wraps google_places.ts and google_routes.ts without changing them.

import { resolve_place, search_stop_branches } from "../google_places";
import { compute_route_matrix, type MatrixWaypoint } from "../google_routes";
import { GOOGLE_MATRIX_BILLING, pair_key } from "../matrix_plan";
import { matrix_key } from "../matrix_parsing";
import type { StopCategory } from "../stop_categories";
import type { LatLng, LegCost, Place } from "../types";
import type { BranchSearchResult, MapProvider, MatrixPoint, ProviderMatrixRequest, ProviderUsage } from "./types";

export function to_google_waypoint(point: MatrixPoint): MatrixWaypoint {
  if (point.google_place_id) {
    return { kind: "place_id", place_id: point.google_place_id };
  }
  if (point.location) {
    return { kind: "lat_lng", lat: point.location.lat, lng: point.location.lng };
  }
  throw new Error(`Matrix point ${point.id} has no place ID or location`);
}

export function create_google_provider(api_key: string): MapProvider {
  const counts: ProviderUsage = {
    geocode_requests: 0,
    place_search_requests: 0,
    matrix_requests: 0,
    matrix_elements: 0,
    credits: null,
  };

  async function run_request(request: ProviderMatrixRequest): Promise<Map<string, LegCost | null>> {
    counts.matrix_requests += 1;
    counts.matrix_elements += request.origins.length * request.destinations.length;
    const by_index = await compute_route_matrix(
      api_key,
      request.origins.map(to_google_waypoint),
      request.destinations.map(to_google_waypoint),
    );
    const legs = new Map<string, LegCost | null>();
    request.origins.forEach((origin, origin_index) => {
      request.destinations.forEach((destination, destination_index) => {
        legs.set(pair_key(origin.id, destination.id), by_index.get(matrix_key(origin_index, destination_index)) ?? null);
      });
    });
    return legs;
  }

  return {
    provider_name: "google",
    // Required attribution when Places and Routes results are shown without a Google map.
    attribution: [{ label: "Google Maps", url: null }],
    matrix_billing: GOOGLE_MATRIX_BILLING,
    has_google_place_ids: true,
    can_cache_branches: false,

    async geocode(text: string, _bias: LatLng | null): Promise<Place | null> {
      counts.geocode_requests += 1;
      return resolve_place(api_key, text);
    },

    async find_branches(query: string, center: LatLng, radius_m: number, limit: number): Promise<BranchSearchResult> {
      counts.place_search_requests += 1;
      const places = await search_stop_branches(api_key, query, limit, { center, radius_meters: radius_m });
      return { places, path: "text_search" };
    },

    async find_category(category: StopCategory, center: LatLng, radius_m: number, limit: number): Promise<BranchSearchResult> {
      counts.place_search_requests += 1;
      const places = await search_stop_branches(api_key, category.google_query, limit, { center, radius_meters: radius_m });
      return { places, path: "text_search" };
    },

    async route_matrix(requests: ProviderMatrixRequest[]): Promise<Map<string, LegCost | null>> {
      const results = await Promise.all(requests.map(run_request));
      const legs = new Map<string, LegCost | null>();
      for (const result of results) {
        for (const [key, cost] of result) {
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
