// Parsing for Compute Route Matrix responses. Pure.

import type { LegCost } from "./types";

/** One element of the computeRouteMatrix JSON response. Zero values may be omitted by proto3 JSON. */
export interface RouteMatrixElement {
  originIndex?: number;
  destinationIndex?: number;
  duration?: string;
  distanceMeters?: number;
  status?: { code?: number; message?: string } | null;
  condition?: string;
}

/** Parses a protobuf Duration string like "754s" or "12.5s" into seconds. Returns null if malformed. */
export function parse_duration_seconds(duration: string | undefined): number | null {
  if (typeof duration !== "string") {
    return null;
  }
  const match = /^(\d+(?:\.\d+)?)s$/.exec(duration.trim());
  return match ? Number(match[1]) : null;
}

function has_error_status(status: RouteMatrixElement["status"]): boolean {
  if (status === undefined || status === null) {
    return false;
  }
  return (status.code !== undefined && status.code !== 0) || Boolean(status.message);
}

export function matrix_key(origin_index: number, destination_index: number): string {
  return `${origin_index}:${destination_index}`;
}

/**
 * Indexes matrix elements by origin and destination index. Elements arrive in any order.
 * An element whose condition is not ROUTE_EXISTS, or whose status is non-empty, maps to null.
 */
export function index_matrix_elements(elements: RouteMatrixElement[]): Map<string, LegCost | null> {
  const indexed = new Map<string, LegCost | null>();
  for (const element of elements) {
    const key = matrix_key(element.originIndex ?? 0, element.destinationIndex ?? 0);
    const seconds = parse_duration_seconds(element.duration);
    if (element.condition !== "ROUTE_EXISTS" || has_error_status(element.status) || seconds === null) {
      indexed.set(key, null);
      continue;
    }
    indexed.set(key, { seconds, meters: element.distanceMeters ?? 0 });
  }
  return indexed;
}
