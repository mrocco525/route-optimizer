// The interface every map provider implements. No runtime code.

import type { ProviderName } from "../config";
import type { MatrixBillingRule } from "../matrix_plan";
import type { StopCategory } from "../stop_categories";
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

/** How a provider found a stop's branches. "cache" is added by route_planner.ts. */
export type BranchSearchPath = "text_search" | "category" | "address" | "broad";

/** How long one step of a provider's store search took, for the "Search timing" log. */
export interface BranchSearchStep {
  step: BranchSearchPath;
  ms: number;
}

export interface BranchSearchResult {
  places: Place[];
  path: BranchSearchPath;
  /** Time per step, in the order the steps finished. Absent for single-request providers. */
  steps?: BranchSearchStep[];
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
  /**
   * True when the provider's terms allow keeping found branches in branch_cache for 30 days.
   * Google only allows caching place IDs and coordinates, not names and addresses.
   */
  readonly can_cache_branches: boolean;

  /** Resolves a typed address to one place, or null when nothing matches. */
  geocode(text: string, bias: LatLng | null): Promise<Place | null>;

  /** Candidate branches for a store name inside a circle. Ranking by detour happens in branch_selection.ts. */
  find_branches(query: string, center: LatLng, radius_m: number, limit: number): Promise<BranchSearchResult>;

  /** Places of a kind ("Any gas station") inside a circle, whatever their name. */
  find_category(category: StopCategory, center: LatLng, radius_m: number, limit: number): Promise<BranchSearchResult>;

  /**
   * Runs the requests and returns drive costs keyed by pair_key(from_id, to_id).
   * A missing key or a null value means no route.
   */
  route_matrix(requests: ProviderMatrixRequest[]): Promise<Map<string, LegCost | null>>;

  usage(): ProviderUsage;
}
