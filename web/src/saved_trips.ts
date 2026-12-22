// Recent stops and saved trips, kept in localStorage by main.ts. Pure.

import { clean_picked, type PickedPlace } from "./address_lookup";
import { clean_stop_positions, type StopPosition } from "./stop_positions";

export const MAX_RECENT_STOPS = 8;
export const MAX_SAVED_TRIPS = 8;
export const MAX_TRIP_NAME_LENGTH = 40;

/** How a saved trip ends: a typed address, the saved home, or back where it started. */
export type SavedEnd = { kind: "text"; text: string } | { kind: "home" } | { kind: "start" };

export interface SavedTrip {
  name: string;
  stops: string[];
  stop_positions: StopPosition[];
  keep_order: boolean;
  end: SavedEnd;
  /** Aligned with stops: the picked address of an Address stop, null for a store. Absent in older trips. */
  stop_places?: (PickedPlace | null)[];
}

function key_of(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** The stops just searched go to the front; older duplicates and the overflow drop off. */
export function add_recent_stops(recent: readonly string[], searched: readonly string[]): string[] {
  const fresh = searched.map((stop) => stop.trim()).filter(Boolean);
  const keys = new Set(fresh.map(key_of));
  const unique_fresh = fresh.filter((stop, index) => fresh.findIndex((other) => key_of(other) === key_of(stop)) === index);
  return [...unique_fresh, ...recent.filter((stop) => !keys.has(key_of(stop)))].slice(0, MAX_RECENT_STOPS);
}

/** Recent stops from storage: strings only, trimmed, at most MAX_RECENT_STOPS. */
export function clean_recent_stops(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()).slice(0, MAX_RECENT_STOPS)
    : [];
}

function clean_end(value: unknown): SavedEnd | null {
  const end = value as { kind?: unknown; text?: unknown } | null;
  if (end?.kind === "home" || end?.kind === "start") {
    return { kind: end.kind };
  }
  if (end?.kind === "text" && typeof end.text === "string" && end.text.trim()) {
    return { kind: "text", text: end.text.trim() };
  }
  return null;
}

/** Saved trips from storage, dropping anything malformed. */
export function clean_saved_trips(value: unknown): SavedTrip[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .flatMap((item): SavedTrip[] => {
      const trip = item as Partial<SavedTrip> | null;
      const raw_stops = Array.isArray(trip?.stops) ? trip.stops : [];
      const stops = raw_stops.filter((stop): stop is string => typeof stop === "string" && stop.trim().length > 0).slice(0, 3);
      // Picks only line up with the stops when none were dropped.
      const places =
        Array.isArray(trip?.stop_places) && trip.stop_places.length === raw_stops.length && raw_stops.length === stops.length
          ? trip.stop_places.map((place) => clean_picked(place))
          : null;
      const end = clean_end(trip?.end);
      if (!trip || typeof trip.name !== "string" || !trip.name.trim() || stops.length === 0 || !end) {
        return [];
      }
      return [
        {
          name: trip.name.trim().slice(0, MAX_TRIP_NAME_LENGTH),
          stops,
          stop_positions: clean_stop_positions(trip.stop_positions, stops.length),
          keep_order: trip.keep_order === true,
          end,
          ...(places && places.some((place) => place !== null) ? { stop_places: places } : {}),
        },
      ];
    })
    .slice(0, MAX_SAVED_TRIPS);
}

/** Saves a trip, replacing one with the same name; newest first. */
export function save_trip(trips: readonly SavedTrip[], trip: SavedTrip): SavedTrip[] {
  const name = trip.name.trim().slice(0, MAX_TRIP_NAME_LENGTH);
  return [{ ...trip, name }, ...trips.filter((other) => key_of(other.name) !== key_of(name))].slice(0, MAX_SAVED_TRIPS);
}

export function remove_trip(trips: readonly SavedTrip[], name: string): SavedTrip[] {
  return trips.filter((trip) => trip.name !== name);
}

/** A name for a new trip: the stops joined, shortened to fit. */
export function default_trip_name(stops: readonly string[]): string {
  const joined = stops.map((stop) => stop.replace(/^Any /, "")).join(", ");
  return joined.length <= MAX_TRIP_NAME_LENGTH ? joined : `${joined.slice(0, MAX_TRIP_NAME_LENGTH - 1).trimEnd()}…`;
}
