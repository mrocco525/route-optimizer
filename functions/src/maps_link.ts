// Builds the "Open in Google Maps" and "Open in Apple Maps" links. Pure.
// https://developers.google.com/maps/documentation/urls/get-started#directions-action
// https://developer.apple.com/documentation/mapkit/unified-map-urls

import { MAX_MAPS_URL_LENGTH } from "./config";

const MAPS_DIRECTIONS_BASE = "https://www.google.com/maps/dir/";
const APPLE_MAPS_DIRECTIONS_BASE = "https://maps.apple.com/directions";

/** place_id is a Google place ID, or null for providers without one (the text is then used). */
export type MapsOrigin =
  | { kind: "coords"; lat: number; lng: number }
  | { kind: "place"; name?: string; address: string; place_id: string | null };

export interface MapsDestination {
  name?: string;
  address: string;
  place_id: string | null;
}

export interface MapsWaypoint {
  name: string;
  address: string;
  place_id: string | null;
}

export interface MapsLinkInput {
  origin: MapsOrigin;
  destination: MapsDestination;
  waypoints: MapsWaypoint[];
}

type TextStyle = "name_and_address" | "address_only";

interface LinkStyle {
  text_style: TextStyle;
  /** Truncate every text field to this many characters, or null to keep full text. */
  max_text_length: number | null;
}

/** Tried in order until the URL fits: full text first, then shorter and shorter text. */
const LINK_STYLES: LinkStyle[] = [
  { text_style: "name_and_address", max_text_length: null },
  { text_style: "address_only", max_text_length: null },
  { text_style: "address_only", max_text_length: 80 },
  { text_style: "address_only", max_text_length: 40 },
  { text_style: "address_only", max_text_length: 20 },
  { text_style: "address_only", max_text_length: 10 },
];

function shorten(text: string, style: LinkStyle): string {
  return style.max_text_length !== null && text.length > style.max_text_length
    ? text.slice(0, style.max_text_length).trim()
    : text;
}

/** "Name, address", or just one of them when the other is blank or the address already starts with the name. */
export function place_text(name: string | undefined, address: string): string {
  const clean_name = (name ?? "").trim();
  const clean_address = address.trim();
  if (!clean_name) {
    return clean_address;
  }
  if (!clean_address || clean_address.toLowerCase().startsWith(clean_name.toLowerCase())) {
    return clean_address || clean_name;
  }
  return `${clean_name}, ${clean_address}`;
}

function styled_text(name: string | undefined, address: string, style: LinkStyle): string {
  if (style.text_style === "name_and_address") {
    return shorten(place_text(name, address), style);
  }
  return shorten(address || (name ?? ""), style);
}

function build_google_with_style(input: MapsLinkInput, style: LinkStyle): string {
  const params = new URLSearchParams();
  params.set("api", "1");
  const { origin, destination, waypoints } = input;
  if (origin.kind === "coords") {
    params.set("origin", `${origin.lat},${origin.lng}`);
  } else if (origin.place_id) {
    params.set("origin", shorten(origin.address, style));
    params.set("origin_place_id", origin.place_id);
  } else {
    params.set("origin", styled_text(origin.name, origin.address, style));
  }
  if (destination.place_id) {
    params.set("destination", shorten(destination.address, style));
    params.set("destination_place_id", destination.place_id);
  } else {
    params.set("destination", styled_text(destination.name, destination.address, style));
  }
  if (waypoints.length > 0) {
    params.set("waypoints", waypoints.map((waypoint) => styled_text(waypoint.name, waypoint.address, style)).join("|"));
    if (waypoints.every((waypoint) => waypoint.place_id)) {
      params.set("waypoint_place_ids", waypoints.map((waypoint) => waypoint.place_id).join("|"));
    }
  }
  params.set("travelmode", "driving");
  return `${MAPS_DIRECTIONS_BASE}?${params.toString()}`;
}

function build_apple_with_style(input: MapsLinkInput, style: LinkStyle): string {
  const params = new URLSearchParams();
  const { origin, destination, waypoints } = input;
  params.set(
    "source",
    origin.kind === "coords" ? `${origin.lat},${origin.lng}` : styled_text(origin.name, origin.address, style),
  );
  params.set("destination", styled_text(destination.name, destination.address, style));
  for (const waypoint of waypoints) {
    params.append("waypoint", styled_text(waypoint.name, waypoint.address, style));
  }
  params.set("mode", "driving");
  return `${APPLE_MAPS_DIRECTIONS_BASE}?${params.toString()}`;
}

function first_that_fits(build: (style: LinkStyle) => string): string {
  let url = "";
  for (const style of LINK_STYLES) {
    url = build(style);
    if (url.length < MAX_MAPS_URL_LENGTH) {
      return url;
    }
  }
  return url;
}

/**
 * Builds a Google Maps directions URL. URLSearchParams encodes "|" as %7C.
 * With Google place IDs, the IDs are what Google Maps routes to and the text is a readable
 * fallback; without them, "Name, address" text is used. Falls back to shorter text until the
 * URL is under MAX_MAPS_URL_LENGTH.
 */
export function build_maps_url(input: MapsLinkInput): string {
  return first_that_fits((style) => build_google_with_style(input, style));
}

/**
 * Builds an Apple Maps directions URL: source, destination, one waypoint parameter per stop in
 * order, mode=driving. Never sends place IDs. Drops names, then shortens text, until it fits.
 */
export function build_apple_maps_url(input: MapsLinkInput): string {
  return first_that_fits((style) => build_apple_with_style(input, style));
}
