// A small map of the route for the result card: Geoapify Routing for the road shape, then one
// Geoapify Static Maps image with the route line and a pin per place. The image comes back as
// a data URL so the browser never needs the Geoapify key.
// https://apidocs.geoapify.com/docs/routing/  https://apidocs.geoapify.com/docs/maps/static/
//
// Cost (read 2026-12-07): routing 1 credit; a static map 1 credit + map tiles / 4 + 1 per pin,
// about 10 credits for a 3-stop route. MAP_DAILY_CAP limits it per UTC day.

import {
  GEOAPIFY_ROUTING_URL,
  GEOAPIFY_STATIC_MAP_URL,
  MAP_IMAGE_HEIGHT,
  MAP_IMAGE_WIDTH,
  MAP_TIMEOUT_MS,
  MAX_MAP_LINE_POINTS,
} from "./config";
import { MapApiError } from "./map_api_error";
import { geoapify_json, redact_api_key } from "./providers/geoapify_provider";
import type { LatLng } from "./types";

export interface MapPoint extends LatLng {
  /** "S" for the start, "1"-"3" for stops, "E" for the end. */
  label: string;
}

const ROUTE_COLOR = "#0e7c6f";
const END_COLOR = "#16201f";

/** Flattens a GeoJSON LineString or MultiLineString into [lon, lat] pairs. */
export function route_line(response: unknown): [number, number][] {
  const geometry = (response as { features?: { geometry?: { type?: string; coordinates?: unknown } }[] } | null)
    ?.features?.[0]?.geometry;
  if (!geometry || !Array.isArray(geometry.coordinates)) {
    return [];
  }
  const parts = geometry.type === "MultiLineString" ? (geometry.coordinates as unknown[][]) : [geometry.coordinates as unknown[]];
  return parts.flat().filter((pair): pair is [number, number] => Array.isArray(pair) && pair.length >= 2 && pair.every(Number.isFinite));
}

/** Keeps at most `max_points`, always including the first and last. */
export function thin_line<T>(points: T[], max_points: number): T[] {
  if (points.length <= max_points) {
    return points;
  }
  const step = (points.length - 1) / (max_points - 1);
  return Array.from({ length: max_points }, (_, index) => points[Math.round(index * step)]);
}

/** The Static Maps POST body: the route line (or straight lines when routing failed) and the pins. */
export function static_map_body(points: MapPoint[], line: [number, number][]): Record<string, unknown> {
  const path = line.length >= 2 ? line : points.map((point): [number, number] => [point.lng, point.lat]);
  return {
    style: "osm-bright",
    width: MAP_IMAGE_WIDTH,
    height: MAP_IMAGE_HEIGHT,
    scaleFactor: 2,
    format: "jpeg",
    geometries: [
      {
        type: "polyline",
        value: thin_line(path, MAX_MAP_LINE_POINTS).map(([lon, lat]) => ({ lon, lat })),
        linecolor: ROUTE_COLOR,
        linewidth: 5,
        lineopacity: 0.9,
      },
    ],
    markers: points.map((point) => ({
      lat: point.lat,
      lon: point.lng,
      type: "awesome",
      size: "medium",
      color: point.label === "E" ? END_COLOR : ROUTE_COLOR,
      text: point.label,
    })),
  };
}

function routing_url(points: MapPoint[], api_key: string): URL {
  const url = new URL(GEOAPIFY_ROUTING_URL);
  url.searchParams.set("waypoints", points.map((point) => `${point.lat},${point.lng}`).join("|"));
  url.searchParams.set("mode", "drive");
  url.searchParams.set("format", "geojson");
  url.searchParams.set("apiKey", api_key);
  return url;
}

/** Returns "data:image/jpeg;base64,...". Throws MapApiError when the image can't be made. */
export async function render_route_map(api_key: string, points: MapPoint[]): Promise<string> {
  // A routing failure only costs the road shape: the map falls back to straight lines.
  const line = await geoapify_json(routing_url(points, api_key), "Geoapify Routing").then(route_line, () => []);

  const url = new URL(GEOAPIFY_STATIC_MAP_URL);
  url.searchParams.set("apiKey", api_key);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(static_map_body(points, line)),
      signal: AbortSignal.timeout(MAP_TIMEOUT_MS),
    });
  } catch (error) {
    throw new MapApiError(`Geoapify Static Maps request failed: ${redact_api_key(String(error))}`, null);
  }
  const content_type = response.headers.get("content-type") ?? "";
  if (!response.ok || !content_type.startsWith("image/")) {
    throw new MapApiError(`Geoapify Static Maps returned HTTP ${response.status}`, response.status);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  return `data:${content_type.split(";")[0]};base64,${bytes.toString("base64")}`;
}
