// All tunable constants for the backend live here.
//
// MAP PROVIDERS: MAP_PROVIDER (a Firebase string param in functions/.env) picks "google" or
// "geoapify". See docs/map_api_options.md for prices and terms.
//
// COST NOTES (Google Maps Platform, billed per request):
// - Places Text Search is billed per request, not per result. Each search makes
//   up to 2 single-result lookups (a typed start and a typed end) plus one
//   lookup per stop (at most MAX_STOPS_PER_SEARCH), so at most 5 Text Search
//   requests per search.
// - Route Matrix is billed per element (origins x destinations). matrix_plan.ts asks only for
//   the pairs the optimizer can use: with 3 stops and 2 branches per stop that is 36 elements
//   in 4 requests (12 with keep_order), instead of one 7 x 7 = 49 element request.
// - ROUTING_PREFERENCE "TRAFFIC_UNAWARE" keeps Route Matrix on the Essentials
//   price tier. "TRAFFIC_AWARE" moves it to the pricier Pro tier.
// - FREE_SEARCHES_PER_MONTH caps each user and GLOBAL_DAILY_SEARCH_CAP caps the
//   whole app per UTC day, so a worst-case day costs at most
//   GLOBAL_DAILY_SEARCH_CAP x (5 Text Search requests + 36 matrix elements).
//
// COST NOTES (Geoapify, billed in credits per day):
// - Geocoding: 1 credit per request. Places: 1 credit per 20 results. Route Matrix:
//   max(sources, targets) x min(sources, targets, 10) credits per request.
// - A 3-stop search is about 2 geocodes + 3 place searches + 36 matrix credits = 41 credits.
//   The free plan has 3,000 credits per day and needs the "Powered by Geoapify" and
//   OpenStreetMap attribution the result card shows.

export const REGION = "us-central1";

export const MAP_PROVIDER_NAMES = ["google", "geoapify"] as const;
export type ProviderName = (typeof MAP_PROVIDER_NAMES)[number];

/** Used when MAP_PROVIDER is unset. */
export const DEFAULT_MAP_PROVIDER: ProviderName = "google";

/** Monthly searches for users without users/{uid}.plan == "premium", per provider. */
export const FREE_SEARCHES_PER_MONTH: Readonly<Record<ProviderName, number>> = {
  google: 5,
  geoapify: 20,
};

/** Show "Open in Apple Maps" on the result card. */
export const SHOW_APPLE_MAPS_LINK = true;

/** Google Maps links on mobile browsers allow at most 3 waypoints. */
export const MAX_STOPS_PER_SEARCH = 3;

/** Branches kept per stop after filtering, fed into the route matrix. */
export const BRANCHES_PER_STOP = 2;

/** Text Search is billed per request, not per result: ask for 5, keep the best 2. */
export const PLACES_PAGE_SIZE = 5;

/**
 * Candidate branches asked for per stop, per provider. Geoapify bills 1 credit per 20 places,
 * so 20 costs the same as 1 and leaves room for the name filter to drop look-alikes.
 */
export const BRANCH_SEARCH_LIMIT: Readonly<Record<ProviderName, number>> = {
  google: PLACES_PAGE_SIZE,
  geoapify: 20,
};

export const MIN_SEARCH_RADIUS_METERS = 15000;
export const MAX_SEARCH_RADIUS_METERS = 50000;

/** Added to half the start-to-end distance when sizing the stop search circle. */
export const SEARCH_RADIUS_PADDING_METERS = 10000;

/** Whole-app searches per UTC day. Protects the bill. */
export const GLOBAL_DAILY_SEARCH_CAP = 150;

/** "TRAFFIC_UNAWARE" = Route Matrix Essentials tier. Switch to "TRAFFIC_AWARE" for the Pro tier. */
export const ROUTING_PREFERENCE: "TRAFFIC_UNAWARE" | "TRAFFIC_AWARE" = "TRAFFIC_UNAWARE";

/** Every map provider call is aborted after this many milliseconds. */
export const MAP_TIMEOUT_MS = 10000;

export const MAX_STOP_LENGTH = 60;
export const MAX_TEXT_LENGTH = 200;
export const MAX_PLACE_ID_LENGTH = 300;

/** Google Maps and Apple Maps URLs must stay under this many characters. */
export const MAX_MAPS_URL_LENGTH = 2048;

export const METERS_PER_MILE = 1609.344;

export const PLACES_TEXT_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
export const ROUTE_MATRIX_URL = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";

export const ENDPOINT_FIELD_MASK = "places.id,places.displayName,places.formattedAddress,places.location";
export const STOP_FIELD_MASK =
  "places.id,places.displayName,places.formattedAddress,places.location,places.businessStatus";
export const ROUTE_MATRIX_FIELD_MASK = "originIndex,destinationIndex,duration,distanceMeters,status,condition";

export const GEOAPIFY_GEOCODE_URL = "https://api.geoapify.com/v1/geocode/search";
export const GEOAPIFY_PLACES_URL = "https://api.geoapify.com/v2/places";
export const GEOAPIFY_ROUTE_MATRIX_URL = "https://api.geoapify.com/v1/routematrix";

/** Geoapify place categories searched for stops. Widen this if a chain is missed. */
export const GEOAPIFY_BRANCH_CATEGORIES = "commercial,service";

/** Results asked for when the name-filtered place search finds nothing and we retry with geocoding. */
export const GEOAPIFY_RETRY_LIMIT = 5;

export const GEOAPIFY_COUNTRY_FILTER = "countrycode:us";

export const CLOSED_BUSINESS_STATUSES: readonly string[] = ["CLOSED_PERMANENTLY", "CLOSED_TEMPORARILY"];

export const PREMIUM_PLAN = "premium";
export const FREE_PLAN = "free";

export const GOOGLE_SIGN_IN_PROVIDER = "google.com";
