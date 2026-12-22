// Plans one route with any map provider. index.ts and the comparison script share it; Firestore
// only comes in through the optional branch cache and the route timer they pass in.

import { HttpsError } from "firebase-functions/v2/https";
import type { BranchCache } from "./branch_cache";
import {
  haversine_meters,
  search_center,
  search_radius_meters,
  select_branches,
  type PlaceWithLocation,
} from "./branch_selection";
import {
  BRANCH_SEARCH_LIMIT,
  DEFAULT_DWELL_MINUTES,
  FAR_BRANCH_NOTE_MILES,
  METERS_PER_MILE,
  SEARCH_RADIUS_ROUNDING_METERS,
  SHOW_APPLE_MAPS_LINK,
  type ProviderName,
} from "./config";
import { build_apple_maps_url, build_maps_url, type MapsDestination, type MapsLinkInput, type MapsOrigin } from "./maps_link";
import { needed_pairs, pair_key, plan_matrix_requests } from "./matrix_plan";
import { check_hours, wall_clock } from "./opening_hours_check";
import { find_best_plan, type OptimizerResult, type PlannedLeg } from "./optimizer";
import { merge_branch_lists, needs_fallback, type FallbackOutcome, type PlacesFallback } from "./places_fallback";
import type { BranchSearchPath, BranchSearchStep, MapProvider, MatrixPoint } from "./providers/types";
import { find_stop_category } from "./stop_categories";
import { canonical_store_name } from "./store_aliases";
import { pad_seconds, type RouteTimer, type TimingFallbackReason, type TimingOutcome } from "./route_timing";
import type {
  AlternativeRoute,
  AttributionItem,
  Departure,
  FixedPlace,
  LatLng,
  LegCost,
  Place,
  RouteRequest,
  RouteResult,
  RouteView,
  StopInOrder,
  StopPosition,
  TimingSource,
} from "./types";

export const START_NODE_ID = "start";
export const END_NODE_ID = "end";

export type PlannedRoute = Omit<RouteResult, "searches_left" | "resets_on" | "free_searches_per_month">;

export interface StopSearchStats {
  stop: string;
  store_search_ms: number;
  /** "fixed": an Address stop, which is never searched. */
  path: BranchSearchPath | "cache" | "fixed";
  branches_found: number;
  /** The provider's time per step (Geoapify: category, address, broad). Absent on a cache hit. */
  steps?: BranchSearchStep[];
  /** What the Google Places fallback did; null on a cache hit or for a kind-of-place stop. */
  fallback: FallbackOutcome | null;
  fallback_ms: number | null;
}

/** Filled in while a search runs, so index.ts can log it even when the search fails. */
export interface SearchStats {
  provider: ProviderName;
  geocode_ms: number | null;
  stops: StopSearchStats[];
  matrix_ms: number | null;
  google_timing_ms: number | null;
  timing_source: TimingSource | null;
  timing_fallback_reason: TimingFallbackReason | null;
  total_ms: number | null;
  plans_tried: number | null;
  branches: number | null;
  matrix_requests: number | null;
  /** Google Places Text Search requests made by the fallback. */
  google_places_calls: number;
  /** Geoapify's free-flow totals for the chosen route, before padding or Google timing. */
  raw_total_seconds: number | null;
  raw_total_meters: number | null;
  /** The totals shown to the user. */
  shown_total_seconds: number | null;
  shown_total_meters: number | null;
}

export function new_search_stats(provider: ProviderName): SearchStats {
  return {
    provider,
    geocode_ms: null,
    stops: [],
    matrix_ms: null,
    google_timing_ms: null,
    timing_source: null,
    timing_fallback_reason: null,
    total_ms: null,
    plans_tried: null,
    branches: null,
    matrix_requests: null,
    google_places_calls: 0,
    raw_total_seconds: null,
    raw_total_meters: null,
    shown_total_seconds: null,
    shown_total_meters: null,
  };
}

export interface PlanOptions {
  /** Used only when the provider allows caching. Cache failures never fail a search. */
  branch_cache?: BranchCache | null;
  /** Times the winning route when the provider isn't Google. Absent means padded times. */
  route_timer?: RouteTimer | null;
  /** Fills in named stops with thin coverage when the provider isn't Google. Absent means no fallback. */
  places_fallback?: PlacesFallback | null;
  /**
   * A street address for a point, used to cache fallback branches without Google's address.
   * Without it, or when it returns null, a stop with fallback branches isn't cached.
   */
  describe_location?: ((location: LatLng) => Promise<string | null>) | null;
  /** Multiplies Geoapify's free-flow times when Google timing isn't used. */
  time_factor: number;
  stats?: SearchStats;
  /** Milliseconds; replaceable in tests. */
  clock?: () => number;
  /** Epoch milliseconds for "leave now" when the request has no departure; replaceable in tests. */
  now?: () => number;
}

/** Used for opening hours when the app doesn't send a departure. */
export const DEFAULT_TIME_ZONE = "America/New_York";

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
  return provider.has_google_place_ids || place.source === "google" ? place.id : null;
}

/** Shown with the result whenever a branch came from the Google Places fallback. */
export const GOOGLE_FALLBACK_ATTRIBUTION: AttributionItem = { label: "Google Maps", url: null };

/**
 * The copy of a stop's places that may go into branch_cache. Google fallback branches keep only
 * their place ID and coordinates; their name becomes the store name searched for and their
 * address comes from `describe_location`. Null when an address can't be found, so the stop
 * isn't cached rather than cached with Google's name and address.
 */
export async function cacheable_places(
  places: Place[],
  store_name: string,
  describe_location: PlanOptions["describe_location"],
): Promise<Place[] | null> {
  if (!places.some((place) => place.source === "google")) {
    return places;
  }
  if (!describe_location) {
    return null;
  }
  const described = await Promise.all(
    places.map(async (place): Promise<Place | null> => {
      if (place.source !== "google") {
        return place;
      }
      const address = place.location ? await describe_location(place.location).catch(() => null) : null;
      return address ? { id: place.id, name: store_name, address, location: place.location, business_status: null, source: "google" } : null;
    }),
  );
  return described.every((place): place is Place => place !== null) ? described : null;
}

/** The one place an Address stop can be. Its ID is only used inside this search. */
export function fixed_stop_place(place: FixedPlace, stop_index: number): Place {
  return {
    id: `fixed_${stop_index}`,
    name: place.label,
    address: place.address,
    location: { lat: place.lat, lng: place.lng },
    business_status: null,
  };
}

/** Miles from the center to the nearest place, rounded to 0.1, when it is past FAR_BRANCH_NOTE_MILES. */
export function far_nearest_miles(places: Place[], center: LatLng): number | null {
  const distances = places.flatMap((place) => (place.location ? [haversine_meters(center, place.location)] : []));
  if (distances.length === 0) {
    return null;
  }
  const nearest = Math.min(...distances);
  return nearest > FAR_BRANCH_NOTE_MILES * METERS_PER_MILE ? round_miles(nearest) : null;
}

function sum_legs(legs: LegCost[]): LegCost {
  return legs.reduce((total, leg) => ({ seconds: total.seconds + leg.seconds, meters: total.meters + leg.meters }), {
    seconds: 0,
    meters: 0,
  });
}

/** The legs and totals shown to the user, from Google's timing or padded Geoapify times. */
export function shown_times(
  raw_legs: PlannedLeg[],
  outcome: TimingOutcome | null,
  time_factor: number,
): { legs: LegCost[]; total: LegCost; source: TimingSource } {
  if (outcome === null) {
    // The provider's own times are already Google's.
    return { legs: raw_legs, total: sum_legs(raw_legs), source: "google" };
  }
  if (outcome.source === "google") {
    const { timing } = outcome;
    return { legs: timing.legs, total: { seconds: timing.total_seconds, meters: timing.total_meters }, source: "google" };
  }
  const legs = raw_legs.map((leg) => ({ seconds: pad_seconds(leg.seconds, time_factor), meters: leg.meters }));
  return { legs, total: sum_legs(legs), source: "padded" };
}

/**
 * Legs for another plan, on the same scale as the shown route: its raw matrix times times the
 * ratio between the shown and raw totals of the fastest route. Shown as "about".
 */
export function scaled_legs(raw_legs: PlannedLeg[], ratio: number): LegCost[] {
  return raw_legs.map((leg) => ({ seconds: leg.seconds * ratio, meters: leg.meters }));
}

/** Arrival and leave times at each stop: legs[i] ends at stop i; every stop takes dwell minutes. */
export function stop_times(departure: Departure, legs: LegCost[], stop_count: number): { arrive_ms: number; leave_ms: number }[] {
  const times: { arrive_ms: number; leave_ms: number }[] = [];
  let clock = departure.epoch_ms;
  for (let index = 0; index < stop_count; index += 1) {
    clock += (legs[index]?.seconds ?? 0) * 1000;
    const arrive_ms = clock;
    clock += departure.dwell_minutes * 60_000;
    times.push({ arrive_ms, leave_ms: clock });
  }
  return times;
}

export async function plan_route(
  provider: MapProvider,
  route_request: RouteRequest,
  options: PlanOptions,
): Promise<{ route: PlannedRoute; stats: SearchStats }> {
  const clock = options.clock ?? (() => performance.now());
  const stats = options.stats ?? new_search_stats(provider.provider_name);
  const started = clock();
  try {
    const route = await plan_route_inner(provider, route_request, options, stats, clock);
    return { route, stats };
  } finally {
    stats.total_ms = Math.round(clock() - started);
  }
}

async function plan_route_inner(
  provider: MapProvider,
  route_request: RouteRequest,
  options: PlanOptions,
  stats: SearchStats,
  clock: () => number,
): Promise<PlannedRoute> {
  const { start, end, stops, keep_order } = route_request;
  const positions: StopPosition[] = stops.map((_, index) => route_request.stop_positions?.[index] ?? "any");
  // An Address stop is one picked location: no store search, no category, no cache.
  const fixed_places: (FixedPlace | null)[] = stops.map((_, index) => route_request.stop_places?.[index] ?? null);
  const categories = stops.map((stop, index) => (fixed_places[index] ? null : find_stop_category(stop)));
  const departure: Departure = route_request.departure ?? {
    epoch_ms: (options.now ?? Date.now)(),
    time_zone: DEFAULT_TIME_ZONE,
    dwell_minutes: DEFAULT_DWELL_MINUTES,
  };
  const elapsed = (since: number) => Math.round(clock() - since);

  // Step 4: resolve a typed start and end at the same time. A typed end is biased to a GPS start.
  // A round trip ends at the start, so its end needs no lookup. The stop searches can't start yet:
  // their search circle comes from these two locations.
  const geocode_started = clock();
  // A picked start or end already has its coordinates and is treated like a GPS fix.
  const gps_start: LatLng | null = start.kind === "coords" || start.kind === "place" ? { lat: start.lat, lng: start.lng } : null;
  const [start_place, end_place] = await Promise.all([
    start.kind === "text" ? provider.geocode(start.text, null) : Promise.resolve(null),
    end.kind === "text"
      ? provider.geocode(end.text, gps_start)
      : end.kind === "start" || end.kind === "place" || provider.has_google_place_ids
        ? Promise.resolve(null)
        : // A saved home from a provider without Google place IDs is found again by its label.
          provider.geocode(end.label, gps_start),
  ]);
  stats.geocode_ms = elapsed(geocode_started);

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
  const end_location =
    end.kind === "start"
      ? start_location
      : end.kind === "place"
        ? { lat: end.lat, lng: end.lng }
        : (end_place?.location ?? null);

  // Step 5: find branches for every stop at the same time (cache first), then keep the smallest
  // detours. A kind of place ("Any gas station") is searched by category instead of by name.
  const center = search_center(start_location, end_location);
  const radius_meters =
    Math.round(search_radius_meters(start_location, end_location) / SEARCH_RADIUS_ROUNDING_METERS) *
    SEARCH_RADIUS_ROUNDING_METERS;
  const limit = BRANCH_SEARCH_LIMIT[provider.provider_name];
  const cache = provider.can_cache_branches ? (options.branch_cache ?? null) : null;

  const find_stop = async (stop: string, stop_index: number): Promise<Place[]> => {
    const fixed = fixed_places[stop_index];
    if (fixed) {
      stats.stops[stop_index] = { stop, store_search_ms: 0, path: "fixed", branches_found: 1, fallback: null, fallback_ms: null };
      return [fixed_stop_place(fixed, stop_index)];
    }
    const search_started = clock();
    const category = categories[stop_index];
    // "kohls" is searched as "Kohl's" (store_aliases.ts); unknown names go as typed.
    const search_name = category ? `category:${category.id}` : canonical_store_name(stop);
    const key = { provider: provider.provider_name, store: search_name, center, radius_m: radius_meters };
    let places: Place[] | null = null;
    let path: StopSearchStats["path"] = "cache";
    let steps: BranchSearchStep[] | undefined;
    let fallback: FallbackOutcome | null = null;
    let fallback_ms: number | null = null;
    if (cache) {
      places = await cache.get(key).catch(() => null);
    }
    if (places === null) {
      const found = category
        ? await provider.find_category(category, center, radius_meters, limit)
        : await provider.find_branches(search_name, center, radius_meters, limit);
      places = found.places;
      path = found.path;
      steps = found.steps;
      // A named stop with thin coverage gets one Google Text Search (Google is already the provider otherwise).
      const fallback_search = options.places_fallback;
      if (!category && fallback_search && provider.provider_name !== "google") {
        fallback = "not_needed";
        if (needs_fallback(places, center, radius_meters)) {
          const fallback_started = clock();
          const result = await fallback_search(search_name, center, radius_meters);
          fallback_ms = elapsed(fallback_started);
          fallback = result.outcome;
          stats.google_places_calls += result.google_calls;
          if (result.outcome === "used") {
            places = merge_branch_lists(places, result.places, center, radius_meters, limit);
          }
        }
      }
      if (cache) {
        const to_cache = await cacheable_places(places, search_name, options.describe_location);
        if (to_cache) {
          // A thin result whose fallback was skipped is retried tomorrow instead of in 30 days.
          const short = fallback === "daily_cap" || fallback === "error";
          await cache.set(key, to_cache, { short }).catch(() => undefined);
        }
      }
    }
    stats.stops[stop_index] = {
      stop,
      store_search_ms: elapsed(search_started),
      path,
      branches_found: places.length,
      ...(steps ? { steps } : {}),
      fallback,
      fallback_ms,
    };
    return places;
  };
  const stop_results = await Promise.all(stops.map(find_stop));

  const branch_nodes_per_stop: BranchNode[][] = stop_results.map((places, stop_index) => {
    // An Address stop has exactly one location, so there is no branch choice.
    const branches = fixed_places[stop_index]
      ? (places as PlaceWithLocation[])
      : select_branches(places, start_location, end_location);
    if (branches.length === 0) {
      const what = categories[stop_index] ? categories[stop_index]!.label.replace(/^Any /, "a ") : stops[stop_index];
      throw new HttpsError("not-found", `Couldn't find ${what} near your route. Check the spelling and try again.`);
    }
    return branches.map((place, branch_index) => ({
      id: `stop_${stop_index}_branch_${branch_index}`,
      stop_index,
      place,
    }));
  });
  const all_branches = branch_nodes_per_stop.flat();
  stats.branches = all_branches.length;
  const far_miles_per_stop = stop_results.map((places, stop_index) =>
    fixed_places[stop_index] ? null : far_nearest_miles(places, center),
  );

  // Step 6: only the pairs the optimizer can use, grouped into the cheapest requests.
  const start_point: MatrixPoint = {
    id: START_NODE_ID,
    location: start_location,
    google_place_id: start.kind === "text" && start_place ? google_id(provider, start_place) : null,
  };
  const end_google_id =
    end.kind === "place_id"
      ? provider.has_google_place_ids
        ? end.place_id
        : null
      : end.kind === "start"
        ? start_point.google_place_id
        : end.kind === "place"
          ? null
          : google_id(provider, end_place as Place);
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
    positions,
  );
  const request_plans = plan_matrix_requests(pairs, provider.matrix_billing);
  stats.matrix_requests = request_plans.length;
  const point_of = (id: string): MatrixPoint => points.get(id) as MatrixPoint;
  const matrix_started = clock();
  const legs = await provider.route_matrix(
    request_plans.map((plan) => ({
      origins: plan.origin_ids.map(point_of),
      destinations: plan.destination_ids.map(point_of),
    })),
  );
  stats.matrix_ms = elapsed(matrix_started);

  // Step 7: optimize. Branches and order come only from the provider's matrix.
  const leg_cost = (from_id: string, to_id: string) => legs.get(pair_key(from_id, to_id)) ?? null;
  const optimizer_stops = stops.map((query, stop_index) => ({ query, branches: branch_nodes_per_stop[stop_index] }));
  const plan = find_best_plan({ start_id: START_NODE_ID, end_id: END_NODE_ID, stops: optimizer_stops, leg_cost, keep_order, positions });
  if (!plan) {
    throw new HttpsError("not-found", "Couldn't find a drivable route between your start, stops and end.");
  }
  stats.plans_tried = plan.plans_tried;
  stats.raw_total_seconds = plan.total_seconds;
  stats.raw_total_meters = plan.total_meters;

  // Step 7b: time the winning route. Google's own matrix needs no second opinion, and a
  // timing failure never fails the search.
  let outcome: TimingOutcome | null = null;
  if (provider.provider_name !== "google") {
    if (options.route_timer) {
      const timing_started = clock();
      const route_points = [START_NODE_ID, ...plan.branches.map((branch) => branch.id), END_NODE_ID].map(point_of);
      outcome = await options.route_timer(route_points).catch(
        (): TimingOutcome => ({ source: "padded", reason: "error" }),
      );
      stats.google_timing_ms = elapsed(timing_started);
    } else {
      outcome = { source: "padded", reason: "disabled" };
    }
    if (outcome.source === "padded") {
      stats.timing_fallback_reason = outcome.reason;
    }
  }
  const shown = shown_times(plan.legs, outcome, options.time_factor);
  stats.timing_source = shown.source;
  stats.shown_total_seconds = shown.total.seconds;
  stats.shown_total_meters = shown.total.meters;

  // Step 8 and 10: shape the response.
  const start_label =
    start.kind === "coords" ? "Your location" : start.kind === "place" ? start.label : (start_place as Place).name;
  const end_label =
    end.kind === "start"
      ? start_label
      : end.kind === "place_id" || end.kind === "place"
        ? end.label
        : (end_place as Place).name;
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
      : start.kind === "place"
        ? { kind: "place", name: start.label, address: start.address, place_id: null }
        : {
            kind: "place",
            name: (start_place as Place).name,
            address: (start_place as Place).address,
            place_id: start_point.google_place_id,
          };
  let destination: MapsDestination;
  if (end.kind === "start") {
    destination =
      start.kind === "coords"
        ? { address: `${start.lat},${start.lng}`, place_id: null }
        : start.kind === "place"
          ? { name: start.label, address: start.address, place_id: null }
          : { name: (start_place as Place).name, address: (start_place as Place).address, place_id: start_point.google_place_id };
  } else if (end.kind === "place") {
    destination = { name: end.label, address: end.address, place_id: null };
  } else if (end.kind === "place_id" && provider.has_google_place_ids) {
    destination = { address: end.label, place_id: end.place_id };
  } else {
    destination = { name: (end_place as Place).name, address: (end_place as Place).address, place_id: end_google_id };
  }

  const build_view = (route_plan: OptimizerResult<BranchNode>, view_legs: LegCost[], source: TimingSource): RouteView => {
    const link_input: MapsLinkInput = {
      origin,
      destination,
      waypoints: route_plan.branches.map((branch) => ({
        name: branch.place.name,
        address: branch.place.address,
        place_id: google_id(provider, branch.place),
      })),
    };
    const times = stop_times(departure, view_legs, route_plan.branches.length);
    const stops_in_order: StopInOrder[] = route_plan.branches.map((branch, order_index) => {
      const time = times[order_index];
      const hours = check_hours(
        branch.place.opening_hours,
        wall_clock(time.arrive_ms, departure.time_zone),
        wall_clock(time.leave_ms, departure.time_zone),
      );
      return {
        query: stops[branch.stop_index],
        name: branch.place.name,
        address: branch.place.address,
        place_id: google_id(provider, branch.place),
        position: positions[branch.stop_index],
        locked: keep_order || positions[branch.stop_index] !== "any",
        location: branch.place.location,
        category_label: categories[branch.stop_index]?.label ?? null,
        fixed: fixed_places[branch.stop_index] !== null,
        hours: hours.status === "unknown" ? null : hours,
        far_nearest_miles: far_miles_per_stop[branch.stop_index],
      };
    });
    const total = sum_legs(view_legs);
    return {
      total_minutes: round_minutes(total.seconds),
      total_miles: round_miles(total.meters),
      timing_source: source,
      stops_in_order,
      legs: route_plan.legs.map((leg, index) => ({
        from_label: label_of(leg.from_id),
        to_label: label_of(leg.to_id),
        minutes: round_minutes(view_legs[index].seconds),
        miles: round_miles(view_legs[index].meters),
      })),
      maps_url: build_maps_url(link_input),
      apple_maps_url: SHOW_APPLE_MAPS_LINK ? build_apple_maps_url(link_input) : null,
    };
  };

  const fastest = build_view(plan, shown.legs, shown.source);

  // Step 8b: for every stop, the same trip with its other branch, timed on the same scale.
  const ratio = plan.total_seconds > 0 ? shown.total.seconds / plan.total_seconds : 1;
  const alternatives: AlternativeRoute[] = [];
  plan.branches.forEach((chosen) => {
    for (const other of branch_nodes_per_stop[chosen.stop_index]) {
      if (other.id === chosen.id) {
        continue;
      }
      const alt_plan = find_best_plan({
        start_id: START_NODE_ID,
        end_id: END_NODE_ID,
        stops: optimizer_stops.map((stop, index) => (index === chosen.stop_index ? { ...stop, branches: [other] } : stop)),
        leg_cost,
        keep_order,
        positions,
      });
      if (!alt_plan) {
        continue;
      }
      const route = build_view(alt_plan, scaled_legs(alt_plan.legs, ratio), "padded");
      alternatives.push({
        stop_query: stops[chosen.stop_index],
        replaces_name: chosen.place.name,
        name: other.place.name,
        address: other.place.address,
        delta_minutes: Math.round((sum_legs(scaled_legs(alt_plan.legs, ratio)).seconds - shown.total.seconds) / 60),
        route,
      });
    }
  });

  return {
    ...fastest,
    provider: provider.provider_name,
    attribution:
      provider.provider_name !== "google" && all_branches.some((branch) => branch.place.source === "google")
        ? [...provider.attribution, GOOGLE_FALLBACK_ATTRIBUTION]
        : provider.attribution,
    // Saved homes keep this ID; Geoapify IDs are only used to recognise the home, never in links.
    end_place_id:
      end.kind === "place_id"
        ? end.place_id
        : end.kind === "start"
          ? "start"
          : end.kind === "place"
            ? "picked"
            : (end_place as Place).id,
    end_label,
    start_location,
    end_location,
    alternatives,
  };
}
