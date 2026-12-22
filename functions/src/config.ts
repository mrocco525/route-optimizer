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

// ---- Drive times shown to the user ----
//
// Geoapify picks the branches and the stop order. The winning route is then timed with one
// Google computeRoutes call (Compute Routes Essentials: 10,000 free a month, then $5 per 1,000).
// When that call is off, fails, times out or the daily cap is reached, Geoapify's free-flow
// times are multiplied by GEOAPIFY_TIME_FACTOR and shown as "about N min". Geoapify ran 15-35%
// faster than Google on the 2026-12-06 comparison (docs/provider_comparison.md).

/** Defaults for the GOOGLE_TIMING, GEOAPIFY_TIME_FACTOR and GOOGLE_TIMING_DAILY_CAP params. */
export const DEFAULT_GOOGLE_TIMING = true;
export const DEFAULT_GEOAPIFY_TIME_FACTOR = 1.35;
/** 300 a day is at most about 9,300 a month, inside the 10,000 free Compute Routes Essentials. */
export const DEFAULT_GOOGLE_TIMING_DAILY_CAP = 300;
/** A GEOAPIFY_TIME_FACTOR outside this range is ignored in favour of the default. */
export const MIN_TIME_FACTOR = 1;
export const MAX_TIME_FACTOR = 3;
/** The timing call is aborted after this; the padded Geoapify times are used instead. */
export const GOOGLE_TIMING_TIMEOUT_MS = 5000;

export const COMPUTE_ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
/** Only Essentials fields, so the call bills as Compute Routes Essentials. */
export const COMPUTE_ROUTES_FIELD_MASK = "routes.duration,routes.distanceMeters,routes.legs.duration,routes.legs.distanceMeters";

// ---- Branch cache (Firestore branch_cache) ----

/** Found branches are reused for this long. A stop whose Google fallback was skipped uses EMPTY_BRANCH_CACHE_DAYS. */
export const BRANCH_CACHE_DAYS = 30;
/** "No branch nearby" is reused for only this long. */
export const EMPTY_BRANCH_CACHE_DAYS = 1;
/** The search center is rounded to this many decimal places (about 1 km) in the cache key. */
export const BRANCH_CACHE_CENTER_DECIMALS = 2;
/** The search radius is rounded to this many meters, for the search and the cache key. */
export const SEARCH_RADIUS_ROUNDING_METERS = 1000;

export const PLACES_TEXT_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
export const ROUTE_MATRIX_URL = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";

export const ENDPOINT_FIELD_MASK = "places.id,places.displayName,places.formattedAddress,places.location";
export const STOP_FIELD_MASK =
  "places.id,places.displayName,places.formattedAddress,places.location,places.businessStatus";
export const ROUTE_MATRIX_FIELD_MASK = "originIndex,destinationIndex,duration,distanceMeters,status,condition";

export const GEOAPIFY_GEOCODE_URL = "https://api.geoapify.com/v1/geocode/search";
export const GEOAPIFY_PLACES_URL = "https://api.geoapify.com/v2/places";
export const GEOAPIFY_ROUTE_MATRIX_URL = "https://api.geoapify.com/v1/routematrix";
export const GEOAPIFY_REVERSE_GEOCODE_URL = "https://api.geoapify.com/v1/geocode/reverse";

/**
 * "Use my location" street-address lookups (1 Geoapify credit each) per UTC day for the whole
 * app. They don't count as searches. Past the cap the start field stays blank and the GPS
 * position is still used.
 */
export const REVERSE_GEOCODE_DAILY_CAP = 500;

// ---- Address autocomplete (Address stops, start and end) ----
//
// Geoapify /v1/geocode/autocomplete and, for an address typed but never picked, one
// /v1/geocode/search at search time. 1 credit per request either way. They don't count as
// searches; each user and the whole app are capped per UTC day instead.

export const GEOAPIFY_AUTOCOMPLETE_URL = "https://api.geoapify.com/v1/geocode/autocomplete";
/** Suggestions shown under an address field. */
export const AUTOCOMPLETE_LIMIT = 5;
/** Matches offered when a typed, unpicked address has more than one. */
export const ADDRESS_CHOICES_LIMIT = 3;
/** Autocomplete starts after this many characters (the app waits for them too). */
export const AUTOCOMPLETE_MIN_CHARS = 3;
/** A geocode result at or above this Geoapify rank.confidence counts as a good match. */
export const GOOD_MATCH_CONFIDENCE = 0.8;
/** Address lookups per user per UTC day. Past it the dropdown stays empty. */
export const AUTOCOMPLETE_PER_USER_DAILY_CAP = 300;
/**
 * Address lookups per UTC day for the whole app. The Geoapify free plan has 3,000 credits a day
 * shared with searches (about 41 each), so lookups get at most half of it.
 */
export const AUTOCOMPLETE_DAILY_CAP = 1500;

// ---- Route map and arrival times ----

export const GEOAPIFY_ROUTING_URL = "https://api.geoapify.com/v1/routing";
export const GEOAPIFY_STATIC_MAP_URL = "https://maps.geoapify.com/v1/staticmap";
/** Map image size in CSS pixels; it is drawn at 2x for sharp phone screens. */
export const MAP_IMAGE_WIDTH = 600;
export const MAP_IMAGE_HEIGHT = 300;
/** The route line is thinned to this many points before it goes into the map request. */
export const MAX_MAP_LINE_POINTS = 150;
/** Route maps per UTC day for the whole app (about 11 Geoapify credits each). */
export const MAP_DAILY_CAP = 300;

/** Minutes spent at each stop when the app doesn't say, for arrival times and opening hours. */
export const DEFAULT_DWELL_MINUTES = 15;
export const MAX_DWELL_MINUTES = 180;

/**
 * Geoapify place categories searched for stops. Broad parents ("commercial,service") with a name
 * filter took Geoapify 12-20 s around Columbus on 2026-12-06, past MAP_TIMEOUT_MS; these specific
 * store categories answer in under 1 s. Chains outside them (Costco, CVS, Lowe's, Trader Joe's in
 * that test) are found by the geocoding retry. Add a category here if a chain is still missed.
 */
export const GEOAPIFY_BRANCH_CATEGORIES = [
  "commercial.supermarket",
  "commercial.department_store",
  "commercial.discount_store",
  "commercial.shopping_mall",
  "commercial.food_and_drink",
  "commercial.houseware_and_hardware",
  "commercial.elektronics",
  "commercial.health_and_beauty",
  "commercial.clothing",
  "commercial.books",
  "commercial.hobby",
  "commercial.pet",
  "commercial.garden",
  "commercial.gift_and_souvenir",
  "commercial.convenience",
  "commercial.marketplace",
].join(",");

/**
 * Searched in step 1 next to GEOAPIFY_BRANCH_CATEGORIES, as its own request in parallel. Coffee and
 * fast-food chains (7 Brew, Chick-fil-A, McDonald's) are cafes and fast food in OpenStreetMap,
 * never commercial.*. A separate request because on 2026-12-08 Geoapify returned no cafes at all
 * once they were added to the 16 store categories (8 store categories plus catering.cafe already
 * found nothing; 4 still worked). See docs/diagnosis_7brew.md.
 */
export const GEOAPIFY_CATERING_CATEGORIES = ["catering.cafe", "catering.fast_food"].join(",");

/**
 * Last-resort place search when the specific categories and the geocoding retry both find
 * nothing. Some stores (the Plain City Costco on 2026-12-06) only match the parent category.
 * It took Geoapify 9-20 s, so it gets its own timeout, well inside the 60 s function timeout.
 */
export const GEOAPIFY_BROAD_CATEGORIES = "commercial";
export const GEOAPIFY_BROAD_TIMEOUT_MS = 25000;

/** Matching places closer than this are one store (a Walmart Supercenter and its Garden Center). */
export const SAME_STORE_METERS = 200;

/** Results asked for when the name-filtered place search finds nothing and we retry with geocoding. */
export const GEOAPIFY_RETRY_LIMIT = 5;

export const GEOAPIFY_COUNTRY_FILTER = "countrycode:us";

export const CLOSED_BUSINESS_STATUSES: readonly string[] = ["CLOSED_PERMANENTLY", "CLOSED_TEMPORARILY"];

export const PREMIUM_PLAN = "premium";
export const FREE_PLAN = "free";

export const GOOGLE_SIGN_IN_PROVIDER = "google.com";

// ---- Google Places fallback for thin Geoapify coverage ----
//
// OpenStreetMap misses many branches of newer chains (2 of 7 nearby 7 Brews on 2026-12-08, see
// docs/diagnosis_7brew.md). When Geoapify finds fewer than FALLBACK_MIN_BRANCHES matching branches
// inside the search circle for a named stop, or its nearest one is more than FAR_BRANCH_NOTE_MILES
// from the search center, one Places Text Search fills in the rest.

/** A named stop with fewer matching branches than this inside the search circle gets one Google search. */
export const FALLBACK_MIN_BRANCHES = 2;
/** Results asked for in the fallback Text Search (billed per request, not per result). */
export const FALLBACK_PAGE_SIZE = PLACES_PAGE_SIZE;
/** Branches from the two providers closer than this are one branch; the Geoapify copy is kept. */
export const FALLBACK_SAME_BRANCH_METERS = 100;
/** Default for the GOOGLE_PLACES_FALLBACK_PER_DAY param: fallback searches per UTC day for the whole app. */
export const DEFAULT_GOOGLE_PLACES_FALLBACK_PER_DAY = 100;

/**
 * A named stop whose nearest Geoapify branch is farther than this from the search center gets the
 * Google fallback; if the nearest branch is still this far after it, the stop gets a note. On
 * 2026-12-08 Geoapify had two 7 Brews (7.0 and 7.9 mi) while Google had one 1.5 mi away.
 */
export const FAR_BRANCH_NOTE_MILES = 5;
