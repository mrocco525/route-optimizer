// All tunable constants for the backend live here.
//
// COST NOTES (Google Maps Platform, billed per request):
// - Places Text Search is billed per request, not per result. Each search makes
//   up to 2 single-result lookups (a typed start and a typed end) plus one
//   lookup per stop (at most MAX_STOPS_PER_SEARCH), so at most 5 Text Search
//   requests per search.
// - Route Matrix is billed per element (origins x destinations). With 3 stops
//   and 2 branches per stop that is 7 origins x 7 destinations = 49 elements,
//   in one request.
// - ROUTING_PREFERENCE "TRAFFIC_UNAWARE" keeps Route Matrix on the Essentials
//   price tier. "TRAFFIC_AWARE" moves it to the pricier Pro tier.
// - FREE_SEARCHES_PER_MONTH caps each user and GLOBAL_DAILY_SEARCH_CAP caps the
//   whole app per UTC day, so a worst-case day costs at most
//   GLOBAL_DAILY_SEARCH_CAP x (5 Text Search requests + 49 matrix elements).

export const REGION = "us-central1";

/** Monthly searches for users without users/{uid}.plan == "premium". */
export const FREE_SEARCHES_PER_MONTH = 5;

/** Google Maps links on mobile browsers allow at most 3 waypoints. */
export const MAX_STOPS_PER_SEARCH = 3;

/** Branches kept per stop after filtering, fed into the route matrix. */
export const BRANCHES_PER_STOP = 2;

/** Text Search is billed per request, not per result: ask for 5, keep the best 2. */
export const PLACES_PAGE_SIZE = 5;

export const MIN_SEARCH_RADIUS_METERS = 15000;
export const MAX_SEARCH_RADIUS_METERS = 50000;

/** Added to half the start-to-end distance when sizing the stop search circle. */
export const SEARCH_RADIUS_PADDING_METERS = 10000;

/** Whole-app searches per UTC day. Protects the bill. */
export const GLOBAL_DAILY_SEARCH_CAP = 150;

/** "TRAFFIC_UNAWARE" = Route Matrix Essentials tier. Switch to "TRAFFIC_AWARE" for the Pro tier. */
export const ROUTING_PREFERENCE: "TRAFFIC_UNAWARE" | "TRAFFIC_AWARE" = "TRAFFIC_UNAWARE";

/** Every Google call is aborted after this many milliseconds. */
export const GOOGLE_TIMEOUT_MS = 10000;

export const MAX_STOP_LENGTH = 60;
export const MAX_TEXT_LENGTH = 200;
export const MAX_PLACE_ID_LENGTH = 300;

/** Google Maps URLs must stay under this many characters. */
export const MAX_MAPS_URL_LENGTH = 2048;

export const METERS_PER_MILE = 1609.344;

export const PLACES_TEXT_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
export const ROUTE_MATRIX_URL = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";

export const ENDPOINT_FIELD_MASK = "places.id,places.displayName,places.formattedAddress,places.location";
export const STOP_FIELD_MASK =
  "places.id,places.displayName,places.formattedAddress,places.location,places.businessStatus";
export const ROUTE_MATRIX_FIELD_MASK = "originIndex,destinationIndex,duration,distanceMeters,status,condition";

export const CLOSED_BUSINESS_STATUSES: readonly string[] = ["CLOSED_PERMANENTLY", "CLOSED_TEMPORARILY"];

export const PREMIUM_PLAN = "premium";
export const FREE_PLAN = "free";

export const GOOGLE_SIGN_IN_PROVIDER = "google.com";
