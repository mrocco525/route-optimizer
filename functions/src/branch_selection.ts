// Geometry and branch filtering. Pure.

import {
  BRANCHES_PER_STOP,
  CLOSED_BUSINESS_STATUSES,
  MAX_SEARCH_RADIUS_METERS,
  MIN_SEARCH_RADIUS_METERS,
  SEARCH_RADIUS_PADDING_METERS,
} from "./config";
import type { LatLng, Place } from "./types";

const EARTH_RADIUS_METERS = 6371008.8;

function to_radians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/** Great-circle distance in meters. */
export function haversine_meters(a: LatLng, b: LatLng): number {
  const d_lat = to_radians(b.lat - a.lat);
  const d_lng = to_radians(b.lng - a.lng);
  const h =
    Math.sin(d_lat / 2) ** 2 + Math.cos(to_radians(a.lat)) * Math.cos(to_radians(b.lat)) * Math.sin(d_lng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Geographic midpoint of two points on the sphere. */
export function midpoint(a: LatLng, b: LatLng): LatLng {
  const lat_1 = to_radians(a.lat);
  const lat_2 = to_radians(b.lat);
  const lng_1 = to_radians(a.lng);
  const d_lng = to_radians(b.lng - a.lng);
  const bx = Math.cos(lat_2) * Math.cos(d_lng);
  const by = Math.cos(lat_2) * Math.sin(d_lng);
  const lat = Math.atan2(Math.sin(lat_1) + Math.sin(lat_2), Math.sqrt((Math.cos(lat_1) + bx) ** 2 + by ** 2));
  const lng = lng_1 + Math.atan2(by, Math.cos(lat_1) + bx);
  const lng_degrees = ((((lng * 180) / Math.PI + 540) % 360) + 360) % 360 - 180;
  return { lat: (lat * 180) / Math.PI, lng: lng_degrees };
}

/** Center of the stop search circle: the start-end midpoint, or the start when the end has no location. */
export function search_center(start: LatLng, end: LatLng | null): LatLng {
  return end ? midpoint(start, end) : start;
}

/** clamp(half the start-to-end distance + padding, MIN, MAX). With no end location the distance is 0. */
export function search_radius_meters(start: LatLng, end: LatLng | null): number {
  const half_distance = end ? haversine_meters(start, end) / 2 : 0;
  return clamp(half_distance + SEARCH_RADIUS_PADDING_METERS, MIN_SEARCH_RADIUS_METERS, MAX_SEARCH_RADIUS_METERS);
}

/** Straight-line detour: start->branch + branch->end, or start->branch + branch->start with no end location. */
export function detour_meters(start: LatLng, branch: LatLng, end: LatLng | null): number {
  return haversine_meters(start, branch) + haversine_meters(branch, end ?? start);
}

export function is_open_place(place: Place): boolean {
  return place.business_status === null || !CLOSED_BUSINESS_STATUSES.includes(place.business_status);
}

export type PlaceWithLocation = Place & { location: LatLng };

/**
 * Drops closed places and places without a location, then keeps the `count` places with the
 * smallest straight-line detour. Duplicate place IDs are kept once.
 */
export function select_branches(
  places: Place[],
  start: LatLng,
  end: LatLng | null,
  count: number = BRANCHES_PER_STOP,
): PlaceWithLocation[] {
  const seen_ids = new Set<string>();
  const candidates: { place: PlaceWithLocation; detour: number }[] = [];
  for (const place of places) {
    if (!is_open_place(place) || place.location === null || seen_ids.has(place.id)) {
      continue;
    }
    seen_ids.add(place.id);
    const with_location = place as PlaceWithLocation;
    candidates.push({ place: with_location, detour: detour_meters(start, with_location.location, end) });
  }
  candidates.sort((a, b) => a.detour - b.detour);
  return candidates.slice(0, count).map((candidate) => candidate.place);
}
