// Times the winning route with one Google computeRoutes call, with a padded Geoapify fallback.
// https://developers.google.com/maps/documentation/routes/compute_route_directions

import {
  COMPUTE_ROUTES_FIELD_MASK,
  COMPUTE_ROUTES_URL,
  DEFAULT_GEOAPIFY_TIME_FACTOR,
  GOOGLE_TIMING_TIMEOUT_MS,
  MAX_TIME_FACTOR,
  MIN_TIME_FACTOR,
} from "./config";
import { post_google_json } from "./google_http";
import { MapApiError } from "./map_api_error";
import { parse_duration_seconds } from "./matrix_parsing";
import type { LatLng, LegCost } from "./types";

/** A stop on the route. Google routes to google_place_id when set, else to location. */
export interface TimingPoint {
  location: LatLng | null;
  google_place_id: string | null;
}

export interface RouteTiming {
  total_seconds: number;
  total_meters: number;
  /** One per consecutive pair of points. */
  legs: LegCost[];
}

export type TimingFallbackReason = "disabled" | "daily_cap" | "error";

/** What the timer decided: Google's times, or why the padded fallback is used. */
export type TimingOutcome =
  | { source: "google"; timing: RouteTiming }
  | { source: "padded"; reason: TimingFallbackReason };

export type RouteTimer = (points: TimingPoint[]) => Promise<TimingOutcome>;

/** Counts timing calls toward the daily cap. reserve() is false once the cap is reached. */
export interface TimingCounter {
  reserve(): Promise<boolean>;
}

function to_waypoint(point: TimingPoint): Record<string, unknown> {
  if (point.google_place_id) {
    return { placeId: point.google_place_id };
  }
  if (point.location) {
    return { location: { latLng: { latitude: point.location.lat, longitude: point.location.lng } } };
  }
  throw new Error("Timing point has no place ID or location");
}

/** The computeRoutes request body for start, stops in order, end. */
export function compute_routes_body(points: TimingPoint[]): Record<string, unknown> {
  if (points.length < 2) {
    throw new Error("A route needs at least a start and an end");
  }
  const body: Record<string, unknown> = {
    origin: to_waypoint(points[0]),
    destination: to_waypoint(points[points.length - 1]),
    travelMode: "DRIVE",
    routingPreference: "TRAFFIC_UNAWARE",
  };
  if (points.length > 2) {
    body.intermediates = points.slice(1, -1).map(to_waypoint);
  }
  return body;
}

interface RawLeg {
  duration?: string;
  distanceMeters?: number;
}

/** Parses routes[0]. Throws a MapApiError when there is no route or the legs don't line up. */
export function parse_compute_routes_response(response: unknown, expected_legs: number): RouteTiming {
  const route = (response as { routes?: { duration?: string; distanceMeters?: number; legs?: RawLeg[] }[] } | null)
    ?.routes?.[0];
  const total_seconds = parse_duration_seconds(route?.duration);
  if (!route || total_seconds === null || !Array.isArray(route.legs) || route.legs.length !== expected_legs) {
    throw new MapApiError("Compute Routes returned no usable route", 200);
  }
  const legs = route.legs.map((leg) => {
    const seconds = parse_duration_seconds(leg.duration);
    if (seconds === null) {
      throw new MapApiError("Compute Routes returned a leg without a duration", 200);
    }
    return { seconds, meters: leg.distanceMeters ?? 0 };
  });
  return { total_seconds, total_meters: route.distanceMeters ?? 0, legs };
}

/**
 * One computeRoutes call for start, the chosen stops in order, then end. Bills as Compute Routes
 * Essentials (TRAFFIC_UNAWARE and Essentials-only fields). Aborted after `timeout_ms`.
 */
export async function time_route_with_google(
  points: TimingPoint[],
  api_key: string,
  timeout_ms: number = GOOGLE_TIMING_TIMEOUT_MS,
): Promise<RouteTiming> {
  const response = await post_google_json(
    COMPUTE_ROUTES_URL,
    api_key,
    COMPUTE_ROUTES_FIELD_MASK,
    compute_routes_body(points),
    "Compute Routes",
    timeout_ms,
  );
  return parse_compute_routes_response(response, points.length - 1);
}

/** Parses the GEOAPIFY_TIME_FACTOR param. Blank, non-numeric or out-of-range values give the default. */
export function parse_time_factor(value: string | undefined): number {
  const factor = Number((value ?? "").trim());
  if ((value ?? "").trim() === "" || !Number.isFinite(factor) || factor < MIN_TIME_FACTOR || factor > MAX_TIME_FACTOR) {
    return DEFAULT_GEOAPIFY_TIME_FACTOR;
  }
  return factor;
}

/** Geoapify's free-flow seconds padded toward real driving times. */
export function pad_seconds(seconds: number, factor: number): number {
  return seconds * factor;
}

export interface GoogleTimerSettings {
  enabled: boolean;
  api_key: string;
}

/**
 * Builds the timer used after Geoapify picks the route. Never throws: when timing is off, the
 * daily cap is reached or Google fails, it returns the padded fallback instead.
 */
export function create_google_route_timer(
  settings: GoogleTimerSettings,
  counter: TimingCounter,
  time_route: (points: TimingPoint[], api_key: string) => Promise<RouteTiming> = time_route_with_google,
): RouteTimer {
  return async (points) => {
    if (!settings.enabled || !settings.api_key) {
      return { source: "padded", reason: "disabled" };
    }
    try {
      if (!(await counter.reserve())) {
        return { source: "padded", reason: "daily_cap" };
      }
      return { source: "google", timing: await time_route(points, settings.api_key) };
    } catch {
      // post_google_json already logged the failure without the key.
      return { source: "padded", reason: "error" };
    }
  };
}
