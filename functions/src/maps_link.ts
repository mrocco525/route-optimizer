// Builds the "Open in Google Maps" link. Pure.
// https://developers.google.com/maps/documentation/urls/get-started#directions-action

import { MAX_MAPS_URL_LENGTH } from "./config";

const MAPS_DIRECTIONS_BASE = "https://www.google.com/maps/dir/";

export type MapsOrigin = { kind: "coords"; lat: number; lng: number } | { kind: "place"; address: string; place_id: string };

export interface MapsDestination {
  address: string;
  place_id: string;
}

export interface MapsWaypoint {
  name: string;
  address: string;
  place_id: string;
}

export interface MapsLinkInput {
  origin: MapsOrigin;
  destination: MapsDestination;
  waypoints: MapsWaypoint[];
}

type WaypointStyle = "name_and_address" | "address_only";

interface LinkStyle {
  waypoint_style: WaypointStyle;
  /** Truncate every text field to this many characters, or null to keep full text. */
  max_text_length: number | null;
}

/** Tried in order until the URL fits: full text first, then shorter and shorter text. */
const LINK_STYLES: LinkStyle[] = [
  { waypoint_style: "name_and_address", max_text_length: null },
  { waypoint_style: "address_only", max_text_length: null },
  { waypoint_style: "address_only", max_text_length: 80 },
  { waypoint_style: "address_only", max_text_length: 40 },
  { waypoint_style: "address_only", max_text_length: 20 },
  { waypoint_style: "address_only", max_text_length: 10 },
];

function shorten(text: string, style: LinkStyle): string {
  return style.max_text_length !== null && text.length > style.max_text_length
    ? text.slice(0, style.max_text_length).trim()
    : text;
}

function waypoint_text(waypoint: MapsWaypoint, style: LinkStyle): string {
  if (style.waypoint_style === "name_and_address") {
    return waypoint.address ? `${waypoint.name}, ${waypoint.address}` : waypoint.name;
  }
  return shorten(waypoint.address || waypoint.name, style);
}

function build_with_style(input: MapsLinkInput, style: LinkStyle): string {
  const params = new URLSearchParams();
  params.set("api", "1");
  if (input.origin.kind === "coords") {
    params.set("origin", `${input.origin.lat},${input.origin.lng}`);
  } else {
    params.set("origin", shorten(input.origin.address, style));
    params.set("origin_place_id", input.origin.place_id);
  }
  params.set("destination", shorten(input.destination.address, style));
  params.set("destination_place_id", input.destination.place_id);
  if (input.waypoints.length > 0) {
    params.set("waypoints", input.waypoints.map((waypoint) => waypoint_text(waypoint, style)).join("|"));
    params.set("waypoint_place_ids", input.waypoints.map((waypoint) => waypoint.place_id).join("|"));
  }
  params.set("travelmode", "driving");
  return `${MAPS_DIRECTIONS_BASE}?${params.toString()}`;
}

/**
 * Builds a Google Maps directions URL. URLSearchParams encodes "|" as %7C.
 * Falls back to shorter text until the URL is under MAX_MAPS_URL_LENGTH.
 * The place IDs are what Google Maps actually routes to; the text is a readable fallback.
 */
export function build_maps_url(input: MapsLinkInput): string {
  let url = "";
  for (const style of LINK_STYLES) {
    url = build_with_style(input, style);
    if (url.length < MAX_MAPS_URL_LENGTH) {
      return url;
    }
  }
  return url;
}
