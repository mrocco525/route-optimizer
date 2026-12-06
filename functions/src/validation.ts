// Input validation for find_best_route. Pure: no network or Firestore.

import { MAX_PLACE_ID_LENGTH, MAX_STOPS_PER_SEARCH, MAX_STOP_LENGTH, MAX_TEXT_LENGTH } from "./config";
import type { EndInput, RouteRequest, StartInput } from "./types";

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
  throw new ValidationError("Choose a start: use your location or type an address.");
}

export function validate_end(value: unknown): EndInput {
  if (!is_record(value)) {
    throw new ValidationError("Enter where you want to end up.");
  }
  if (value.kind === "text") {
    return { kind: "text", text: validate_text(value.text, "an end address") };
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

export function validate_stops(value: unknown): string[] {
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
    if (trimmed.length > MAX_STOP_LENGTH) {
      throw new ValidationError(`Keep stop ${index + 1} under ${MAX_STOP_LENGTH} characters.`);
    }
    return trimmed;
  });
}

export function validate_route_request(data: unknown): RouteRequest {
  if (!is_record(data)) {
    throw new ValidationError("Fill in a start, at least one stop and an end.");
  }
  const start = validate_start(data.start);
  const stops = validate_stops(data.stops);
  const end = validate_end(data.end);
  if (data.keep_order !== undefined && typeof data.keep_order !== "boolean") {
    throw new ValidationError("Keep my order must be on or off.");
  }
  return { start, end, stops, keep_order: data.keep_order === true };
}
