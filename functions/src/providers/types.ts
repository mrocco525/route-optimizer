// The interface every map provider implements. No runtime code.

import type { ProviderName } from "../config";
import type { MatrixBillingRule } from "../matrix_plan";
import type { AttributionItem, LatLng, LegCost, Place } from "../types";

/** A matrix origin or destination. Google routes to google_place_id when set, else to location. */
export interface MatrixPoint {
  id: string;
  location: LatLng | null;
  google_place_id: string | null;
}

/** One provider request: every origin to every destination. */
export interface ProviderMatrixRequest {
  origins: MatrixPoint[];
  destinations: MatrixPoint[];
}

/** What a provider instance has used so far, for logging and the comparison script. */
export interface ProviderUsage {
  geocode_requests: number;
  place_search_requests: number;
  matrix_requests: number;
  matrix_elements: number;
  /** Geoapify credits; null for providers billed per request and element. */
  credits: number | null;
}

export interface MapProvider {
  readonly provider_name: ProviderName;
  /** Shown under the result card. */
  readonly attribution: AttributionItem[];
  readonly matrix_billing: MatrixBillingRule;
  /** True when Place.id values are Google place IDs (usable in Maps URLs and saved homes). */
  readonly has_google_place_ids: boolean;

  /** Resolves a typed address to one place, or null when nothing matches. */
  geocode(text: string, bias: LatLng | null): Promise<Place | null>;

  /** Candidate branches for a store name inside a circle. Ranking by detour happens in branch_selection.ts. */
  find_branches(query: string, center: LatLng, radius_m: number, limit: number): Promise<Place[]>;

  /**
   * Runs the requests and returns drive costs keyed by pair_key(from_id, to_id).
   * A missing key or a null value means no route.
   */
  route_matrix(requests: ProviderMatrixRequest[]): Promise<Map<string, LegCost | null>>;

  usage(): ProviderUsage;
}
