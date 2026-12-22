// Input validation for find_best_route. Pure: no network or Firestore.

import { AUTOCOMPLETE_MIN_CHARS, MAX_DWELL_MINUTES, MAX_PLACE_ID_LENGTH, MAX_STOPS_PER_SEARCH, MAX_STOP_LENGTH, MAX_TEXT_LENGTH } from "./config";
import type { MapPoint } from "./route_map";
import type { Departure, EndInput, FixedPlace, LatLng, RouteRequest, StartInput, StopPosition } from "./types";

/** Thrown for bad input. index.ts turns it into an "invalid-argument" HttpsError. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

const PLACE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function is_record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validate_text(value: unknown, what: string): string {
  if (typeof value !== "string") {
    throw new ValidationError(`Enter ${what}.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(`Enter ${what}.`);
  }
  if (trimmed.length > MAX_TEXT_LENGTH) {
    throw new ValidationError(`Keep ${what} under ${MAX_TEXT_LENGTH} characters.`);
  }
  return trimmed;
}

function validate_number_in_range(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    return null;
  }
  return value;
}

/** A picked address: real coordinates, a label and an address, each within MAX_TEXT_LENGTH. */
export function validate_fixed_place(value: unknown, what: string): FixedPlace {
  const lat = is_record(value) ? validate_number_in_range(value.lat, -90, 90) : null;
  const lng = is_record(value) ? validate_number_in_range(value.lng, -180, 180) : null;
  if (!is_record(value) || lat === null || lng === null) {
    throw new ValidationError(`Pick ${what} again from the suggestions.`);
  }
  const label = validate_text(value.label, what);
  const address = typeof value.address === "string" && value.address.trim() ? validate_text(value.address, what) : label;
  return { lat, lng, label, address };
}

export function validate_start(value: unknown): StartInput {
  if (!is_record(value)) {
    throw new ValidationError("Choose a start: use your location or type an address.");
  }
  if (value.kind === "coords") {
    const lat = validate_number_in_range(value.lat, -90, 90);
    const lng = validate_number_in_range(value.lng, -180, 180);
    if (lat === null || lng === null) {
      throw new ValidationError("Your location looks invalid. Try again or type a start address.");
    }
    return { kind: "coords", lat, lng };
  }
  if (value.kind === "text") {
    return { kind: "text", text: validate_text(value.text, "a start address") };
  }
  if (value.kind === "place") {
    return { kind: "place", ...validate_fixed_place(value, "your start address") };
  }
  throw new ValidationError("Choose a start: use your location or type an address.");
}

/** { lat, lng } for reverse_geocode. */
export function validate_lat_lng(value: unknown): LatLng {
  const lat = is_record(value) ? validate_number_in_range(value.lat, -90, 90) : null;
  const lng = is_record(value) ? validate_number_in_range(value.lng, -180, 180) : null;
  if (lat === null || lng === null) {
    throw new ValidationError("Your location looks invalid. Try again or type a start address.");
  }
  return { lat, lng };
}

export function validate_end(value: unknown): EndInput {
  if (!is_record(value)) {
    throw new ValidationError("Enter where you want to end up.");
  }
  if (value.kind === "text") {
    return { kind: "text", text: validate_text(value.text, "an end address") };
  }
  if (value.kind === "start") {
    return { kind: "start" };
  }
  if (value.kind === "place") {
    return { kind: "place", ...validate_fixed_place(value, "your end address") };
  }
  if (value.kind === "place_id") {
    const place_id = typeof value.place_id === "string" ? value.place_id.trim() : "";
    if (place_id.length === 0 || place_id.length > MAX_PLACE_ID_LENGTH || !PLACE_ID_PATTERN.test(place_id)) {
      throw new ValidationError("Your saved home looks invalid. Type the end address instead.");
    }
    return { kind: "place_id", place_id, label: validate_text(value.label, "a name for your saved home") };
  }
  throw new ValidationError("Enter where you want to end up.");
}

/**
 * The stops as typed. An Address stop (`address_stops[i]` true) holds a whole street address, so
 * it may be up to MAX_TEXT_LENGTH long; a Store stop stays under MAX_STOP_LENGTH.
 */
export function validate_stops(value: unknown, address_stops: readonly boolean[] = []): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError("Add at least one stop.");
  }
  if (value.length > MAX_STOPS_PER_SEARCH) {
    throw new ValidationError(`You can add up to ${MAX_STOPS_PER_SEARCH} stops.`);
  }
  return value.map((stop, index) => {
    const trimmed = typeof stop === "string" ? stop.trim() : "";
    if (trimmed.length === 0) {
      throw new ValidationError(`Stop ${index + 1} is blank. Fill it in or remove it.`);
    }
    const max_length = address_stops[index] ? MAX_TEXT_LENGTH : MAX_STOP_LENGTH;
    if (trimmed.length > max_length) {
      throw new ValidationError(`Keep stop ${index + 1} under ${max_length} characters.`);
    }
    return trimmed;
  });
}

/** One picked address or null per stop; missing means every stop is a Store stop. */
export function validate_stop_places(value: unknown, stop_count: number): (FixedPlace | null)[] {
  if (value === undefined || value === null) {
    return Array.from({ length: stop_count }, () => null);
  }
  if (!Array.isArray(value) || value.length !== stop_count) {
    throw new ValidationError("Each stop needs to be a store or a picked address.");
  }
  return value.map((place, index) =>
    place === null || place === undefined ? null : validate_fixed_place(place, `the address for stop ${index + 1}`),
  );
}

const STOP_POSITIONS: readonly StopPosition[] = ["any", "first", "last"];

/**
 * One position per stop; missing means every stop is "any". At most one stop may be first and
 * one last, and one stop can't be both.
 */
export function validate_stop_positions(value: unknown, stop_count: number): StopPosition[] {
  if (value === undefined || value === null) {
    return Array.from({ length: stop_count }, () => "any");
  }
  if (!Array.isArray(value) || value.length !== stop_count) {
    throw new ValidationError("Each stop needs a position: Any, First or Last.");
  }
  const positions = value.map((position): StopPosition => {
    if (typeof position !== "string" || !STOP_POSITIONS.includes(position as StopPosition)) {
      throw new ValidationError("A stop position must be Any, First or Last.");
    }
    return position as StopPosition;
  });
  if (positions.filter((position) => position === "first").length > 1) {
    throw new ValidationError("Only one stop can be first.");
  }
  if (positions.filter((position) => position === "last").length > 1) {
    throw new ValidationError("Only one stop can be last.");
  }
  return positions;
}

/** A departure within two days either side of now, a real time zone and 0-180 minutes a stop. */
export function validate_departure(value: unknown, now_ms: number = Date.now()): Departure | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const two_days = 2 * 24 * 60 * 60 * 1000;
  if (
    !is_record(value) ||
    validate_number_in_range(value.epoch_ms, now_ms - two_days, now_ms + two_days) === null ||
    typeof value.time_zone !== "string" ||
    value.time_zone.length > 64 ||
    validate_number_in_range(value.dwell_minutes, 0, MAX_DWELL_MINUTES) === null
  ) {
    throw new ValidationError("Check the leave time and the time at each stop.");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value.time_zone });
  } catch {
    throw new ValidationError("Check the leave time and the time at each stop.");
  }
  return { epoch_ms: value.epoch_ms as number, time_zone: value.time_zone, dwell_minutes: Math.round(value.dwell_minutes as number) };
}

/** 2 to 5 points (start, up to 3 stops, end) for route_map, each labelled S, 1-3 or E. */
export function validate_map_points(value: unknown): MapPoint[] {
  const points = is_record(value) ? value.points : null;
  if (!Array.isArray(points) || points.length < 2 || points.length > MAX_STOPS_PER_SEARCH + 2) {
    throw new ValidationError("The map needs a start, an end and up to 3 stops.");
  }
  return points.map((point) => {
    const { lat, lng } = validate_lat_lng(point);
    const label = is_record(point) && typeof point.label === "string" ? point.label : "";
    if (!/^(S|E|[1-9])$/.test(label)) {
      throw new ValidationError("The map needs a start, an end and up to 3 stops.");
    }
    return { lat, lng, label };
  });
}

export function validate_route_request(data: unknown): RouteRequest {
  if (!is_record(data)) {
    throw new ValidationError("Fill in a start, at least one stop and an end.");
  }
  const start = validate_start(data.start);
  const raw_stop_count = Array.isArray(data.stops) ? data.stops.length : 0;
  const stop_places =
    raw_stop_count > 0 && raw_stop_count <= MAX_STOPS_PER_SEARCH ? validate_stop_places(data.stop_places, raw_stop_count) : [];
  const stops = validate_stops(
    data.stops,
    stop_places.map((place) => place !== null),
  );
  const end = validate_end(data.end);
  if (data.keep_order !== undefined && typeof data.keep_order !== "boolean") {
    throw new ValidationError("Keep my order must be on or off.");
  }
  const stop_positions = validate_stop_positions(data.stop_positions, stops.length);
  const departure = validate_departure(data.departure);
  return {
    start,
    end,
    stops,
    stop_positions,
    keep_order: data.keep_order === true,
    ...(departure ? { departure } : {}),
    ...(stop_places.some((place) => place !== null) ? { stop_places } : {}),
  };
}

export interface AutocompleteRequest {
  text: string;
  bias: LatLng | null;
  /** "suggest": the dropdown while typing. "match": once at search time, for a typed address never picked. */
  mode: "suggest" | "match";
}

/** { text, bias?, mode? } for autocomplete_address. Text is 3-200 characters after trimming. */
export function validate_autocomplete_request(data: unknown): AutocompleteRequest {
  if (!is_record(data) || typeof data.text !== "string") {
    throw new ValidationError("Type at least 3 characters of an address.");
  }
  const text = data.text.trim();
  if (text.length < AUTOCOMPLETE_MIN_CHARS) {
    throw new ValidationError("Type at least 3 characters of an address.");
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw new ValidationError(`Keep the address under ${MAX_TEXT_LENGTH} characters.`);
  }
  const bias = data.bias === undefined || data.bias === null ? null : validate_lat_lng(data.bias);
  if (data.mode !== undefined && data.mode !== "suggest" && data.mode !== "match") {
    throw new ValidationError("Unknown address lookup.");
  }
  return { text, bias, mode: data.mode === "match" ? "match" : "suggest" };
}
