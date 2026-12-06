// Places API (New) Text Search.
// https://developers.google.com/maps/documentation/places/web-service/text-search

import { ENDPOINT_FIELD_MASK, PLACES_TEXT_SEARCH_URL, STOP_FIELD_MASK } from "./config";
import { post_google_json } from "./google_http";
import type { LatLng, Place } from "./types";

interface RawPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  businessStatus?: string;
}

export interface LocationBias {
  center: LatLng;
  radius_meters: number;
}

function to_place(raw: RawPlace): Place | null {
  if (typeof raw.id !== "string" || raw.id.length === 0) {
    return null;
  }
  const lat = raw.location?.latitude;
  const lng = raw.location?.longitude;
  const address = raw.formattedAddress ?? "";
  return {
    id: raw.id,
    name: raw.displayName?.text ?? address,
    address,
    location: typeof lat === "number" && typeof lng === "number" ? { lat, lng } : null,
    business_status: raw.businessStatus ?? null,
  };
}

async function search_text(
  api_key: string,
  body: Record<string, unknown>,
  field_mask: string,
): Promise<Place[]> {
  const response = (await post_google_json(PLACES_TEXT_SEARCH_URL, api_key, field_mask, body, "Places Text Search")) as {
    places?: RawPlace[];
  };
  const raw_places = Array.isArray(response.places) ? response.places : [];
  return raw_places.map(to_place).filter((place): place is Place => place !== null);
}

/** Resolves a typed start or end to a single place, or null when nothing matches. */
export async function resolve_place(api_key: string, text_query: string): Promise<Place | null> {
  const places = await search_text(api_key, { textQuery: text_query, pageSize: 1 }, ENDPOINT_FIELD_MASK);
  return places[0] ?? null;
}

/** Finds candidate branches for a stop, biased to a circle around the route. */
export async function search_stop_branches(
  api_key: string,
  text_query: string,
  page_size: number,
  bias: LocationBias,
): Promise<Place[]> {
  return search_text(
    api_key,
    {
      textQuery: text_query,
      pageSize: page_size,
      locationBias: {
        circle: {
          center: { latitude: bias.center.lat, longitude: bias.center.lng },
          radius: bias.radius_meters,
        },
      },
    },
    STOP_FIELD_MASK,
  );
}
