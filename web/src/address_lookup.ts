// Picked addresses and how address suggestions are biased. Pure.

/** One suggestion from autocomplete_address, as the server sends it. */
export interface AddressSuggestion {
  place_id: string;
  /** A place name, or null for a plain street address. */
  name: string | null;
  address: string;
  lat: number;
  lng: number;
  confidence: number | null;
}

/** An address the user picked: what goes into the request for an Address stop, start or end. */
export interface PickedPlace {
  lat: number;
  lng: number;
  /** The place name, or the address for a plain street address. Shown in the field. */
  label: string;
  address: string;
}

/** What a search-time lookup of a typed, unpicked address found. */
export type AddressMatch =
  | { status: "one"; place: AddressSuggestion }
  | { status: "choose"; choices: AddressSuggestion[] }
  | { status: "none" };

export const ADDRESS_MIN_CHARS = 3;
export const ADDRESS_DEBOUNCE_MS = 300;
export const ADDRESS_SUGGESTION_LIMIT = 5;

/** The text a suggestion puts in the field: its name, or its address when it has none. */
export function suggestion_label(suggestion: AddressSuggestion): string {
  return suggestion.name ?? suggestion.address;
}

export function to_picked(suggestion: AddressSuggestion): PickedPlace {
  return { lat: suggestion.lat, lng: suggestion.lng, label: suggestion_label(suggestion), address: suggestion.address };
}

/** A pick from saved data, or null when it isn't one. */
export function clean_picked(value: unknown): PickedPlace | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const { lat, lng, label, address } = value as Record<string, unknown>;
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180 ||
    typeof label !== "string" ||
    !label.trim() ||
    typeof address !== "string"
  ) {
    return null;
  }
  return { lat, lng, label, address: address || label };
}

/** True while a pick still describes the field: the user hasn't typed over it. */
export function pick_still_matches(pick: PickedPlace | null, field_text: string): pick is PickedPlace {
  return pick !== null && pick.label.trim() === field_text.trim();
}

/**
 * Where suggestions are centered: the start (picked or GPS) first, then the device's last known
 * position, else nowhere (the whole US).
 */
export function choose_bias(
  start_pick: PickedPlace | null,
  start_coords: { lat: number; lng: number } | null,
  device: { lat: number; lng: number } | null,
): { lat: number; lng: number } | null {
  if (start_pick) {
    return { lat: start_pick.lat, lng: start_pick.lng };
  }
  if (start_coords) {
    return { lat: start_coords.lat, lng: start_coords.lng };
  }
  return device ? { lat: device.lat, lng: device.lng } : null;
}

/** How long to wait before retrying a failed or timed-out address lookup, once. */
export const ADDRESS_RETRY_DELAY_MS = 1000;

export interface RetryOptions {
  delay_ms?: number;
  /** Waits `ms`; replaceable in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** False once the answer is no longer wanted (the text changed); then no retry is made. */
  still_wanted?: () => boolean;
}

/**
 * Runs `lookup`; if it fails or times out, waits about a second and tries exactly once more
 * (a new function's first start can fail). Rejects with the second error, or the first when the
 * answer stopped being wanted during the wait.
 */
export async function with_one_retry<T>(lookup: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const { delay_ms = ADDRESS_RETRY_DELAY_MS, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), still_wanted = () => true } = options;
  try {
    return await lookup();
  } catch (first_error) {
    await sleep(delay_ms);
    if (!still_wanted()) {
      throw first_error;
    }
    return lookup();
  }
}
