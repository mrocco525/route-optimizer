# Route Optimizer

A mobile-first web app that plans the fastest way to run your errands. Enter a start, an end and 1 to 3 stops by name ("Target", "Whole Foods"). For each stop it finds nearby branches, then picks the branch for each stop and the stop order with the shortest total drive time. Turn on **Keep my order** to lock the whole order so it only picks branches, or set one stop to **First** or **Last** and let it order the rest. You get total minutes and miles, each leg, **Open in Google Maps** and **Open in Apple Maps** buttons with every stop filled in, and **Share trip**.

Store search, geocoding and branch and order choice come from the provider named by `MAP_PROVIDER`: Geoapify on OpenStreetMap data (`geoapify`, set in `functions/.env`) or Google Maps Platform (`google`, the code default). With Geoapify, the winning route is then timed with one Google computeRoutes call so the minutes shown are Google's. See `docs/map_api_options.md` for prices and terms and `docs/provider_comparison.md` for a side-by-side run.

**Example / manual test:** start `2060 Crown Plaza Dr, Columbus, OH 43235`, stops `Target` and `Whole Foods` (any order), end `Thims Ct, Hilliard, OH`.

## Features

- **Autofill:** typing in a stop suggests stores as you go ("tar" shows Target, "tj" T.J. Maxx, "kohls" Kohl's) plus "Any ..." kinds of place, with your recent stops first. The list is every US chain and brand in OpenStreetMap's Name Suggestion Index, about 3,300 names in `web/src/data/us_stores.json` (BSD-3-Clause, license in `web/src/data/NAME_SUGGESTION_INDEX_LICENSE.txt`). It loads in the background after the page opens and runs on the phone, so typing never calls a map service. About 120 well-known chains in `POPULAR_CHAINS` (`web/src/store_suggestions.ts`) rank first and keep their familiar spelling. Refresh the list with `npm run stores` in `web` (add a version, like `npm run stores -- 9.0.20261121`, to pin one).
- **Any-kind stops:** "gas", "coffee", "pharmacy", "grocery", "ATM", "bank", "post office", "car wash", "fast food" or "convenience store" (or "Any gas station" and so on) search that kind of place instead of a name, and the fastest one on the route wins. Categories live in `functions/src/stop_categories.ts`; gas stations are Geoapify `service.vehicle.fuel` (`commercial.gas` returned nothing in testing).
- **Round trip:** **Back to start** on the End field ends the trip where it began, with no extra lookup.
- **Leave time and time at each stop:** pick when you leave (now, in 15/30/60 minutes, or a time) and how long each stop takes. The result shows "Leave", "Arrive" at each stop and "Back by" / "Done by".
- **Opening hours:** OpenStreetMap `opening_hours` from Geoapify, checked against your arrival time in your time zone: "Open until 10 PM", "Closes 9 PM" (closing within 15 minutes of leaving) or "Closed when you arrive (opens 8 AM)". Hours are cached with the branches (since cache key `v3`).
- **Swap a branch:** each stop offers its other branch with the time difference ("+4 min"). One tap shows the whole trip with that branch, timed on the same scale as the fastest route (shown as "about"), with links, map and share following it; **Back to fastest route** returns.
- **Saved trips and recent stops:** **Save trip** on the result card names and keeps the stops, locks, keep-order and how the trip ends; saved trips appear as chips above the planner. Recent stops feed the autofill. Both stay in the phone's localStorage.
- **Route map:** the `route_map` callable draws a small map with the real road route (Geoapify Routing, 1 credit) and a pin per place (Geoapify Static Maps, about 1 credit + tiles / 4 + 1 per pin). It returns a data URL so the key stays on the server, is capped at `MAP_DAILY_CAP = 300` a day app-wide and never counts as a search.

## Layout

```
firebase.json, .firebaserc, firestore.rules, firestore.indexes.json
functions/            Cloud Functions (2nd gen, Node.js 24, TypeScript)
  src/config.ts         all constants and cost notes
  src/index.ts          callables: find_best_route, get_usage, reverse_geocode_location; params and secrets
  src/route_planner.ts  one route with any provider; cache, timing and per-step stats are passed in
  src/route_timing.ts   Google computeRoutes timing of the winning route, padded fallback
  src/places_fallback.ts  one Google Places Text Search for stops Geoapify covers thinly; merge and dedupe
  src/branch_cache.ts   branch_cache keys, expiry and the Firestore and in-memory caches
  src/validation.ts     input checks                         (pure)
  src/store_aliases.ts  typed chain names -> canonical name and brand:wikidata ID (pure)
  src/reverse_geocode.ts  GPS fix -> street address (Geoapify reverse geocoding)
  src/stop_categories.ts  "Any gas station" and the other kinds of place (pure)
  src/opening_hours_check.ts  open / closing soon / closed at the arrival time (pure)
  src/route_map.ts      road route + static map image for the result card
  src/optimizer.ts      tries every allowed order x branch combo (pure)
  src/matrix_plan.ts    which drive-time pairs to ask for, grouped into the cheapest requests (pure)
  src/branch_selection.ts  closed-place filter, detour ranking, search radius (pure)
  src/maps_link.ts      Google Maps and Apple Maps directions URLs (pure)
  src/usage_dates.ts    UTC month/day keys, reset date        (pure)
  src/matrix_parsing.ts Google route matrix element parsing   (pure)
  src/google_places.ts, google_routes.ts, google_http.ts   Google API calls
  src/providers/        MapProvider interface (types.ts), google_provider.ts, geoapify_provider.ts,
                        name_matching.ts (pure), select_provider.ts
  src/usage_limits.ts   Firestore transactions for limits
  scripts/compare_providers.ts   npm run compare: same trips through every provider
  test/*.test.ts        Vitest tests (no network); test/fixtures/ holds recorded Geoapify responses
web/                  Vite + TypeScript, no UI framework
  index.html, src/main.ts, src/firebase_client.ts, src/ui.ts, src/styles.css
  src/location.ts       precise GPS fix and the accuracy message   (no DOM)
  src/stop_positions.ts Any / First / Last picks                   (pure)
  src/store_suggestions.ts, autocomplete.ts   autofill matching and the combobox
  src/data/us_stores.json   US store names for the autofill (npm run stores rebuilds it)
  src/saved_trips.ts    recent stops and saved trips               (pure)
  src/trip_times.ts     leave, arrival and finish times             (pure)
  test/*.test.ts        Vitest tests (fake geolocation and timers)
  public/manifest.webmanifest, public/sw.js, public/icons/
  icons/*.svg + scripts/generate_icons.mjs   (npm run icons rebuilds the PNGs)
```

## Install

You need Node.js 24 or newer, the Firebase CLI (`npm install -g firebase-tools`) and, for the Firestore emulator, Java 21 or newer.

```sh
cd functions && npm install && cd ..
cd web && npm install && cd ..
```

`web/.env.local` holds the Firebase web config (gitignored); `web/.env.example` lists the same keys empty. `VITE_FIREBASE_AUTH_DOMAIN` is set to `route-optimizer-32d15.web.app` (the Hosting domain) so redirect sign-in works in Safari, which blocks third-party storage.

## Part F: Secrets and the map provider

Both keys live in Secret Manager. `find_best_route` declares both, so **both secrets must exist before you deploy**, even if only one provider is active.

```sh
firebase functions:secrets:set GOOGLE_MAPS_API_KEY   # server key restricted to Places API (New) and Routes API
firebase functions:secrets:set GEOAPIFY_API_KEY      # from myprojects.geoapify.com
```

Set the params in `functions/.env` (committed; it holds no secrets):

```
MAP_PROVIDER=geoapify          # or google
GOOGLE_TIMING=true             # time the winning Geoapify route with Google computeRoutes
GEOAPIFY_TIME_FACTOR=1.35      # padding for Geoapify times when Google timing isn't used
GOOGLE_TIMING_DAILY_CAP=300    # Google timings per UTC day before falling back to padding
GOOGLE_PLACES_FALLBACK_PER_DAY=100  # Google Places fallback searches per UTC day
```

| Param | Kind | Default | What it does |
|---|---|---|---|
| `MAP_PROVIDER` | `defineString` | `google` | `geoapify` or `google`: store search, geocoding, matrix |
| `GOOGLE_TIMING` | `defineBoolean` | `true` | With Geoapify, one Google computeRoutes call times the winning route |
| `GEOAPIFY_TIME_FACTOR` | `defineString` (parsed as a number) | `"1.35"` | Multiplies Geoapify's times when Google timing isn't used; values outside 1–3 fall back to 1.35 |
| `GOOGLE_TIMING_DAILY_CAP` | `defineInt` | `300` | Google timing calls per UTC day, counted in `usage_daily/{YYYY-MM-DD}.google_timing_calls` |
| `GOOGLE_PLACES_FALLBACK_PER_DAY` | `defineInt` | `100` | Google Places fallback searches per UTC day, counted in `usage_daily/{YYYY-MM-DD}.google_places_fallback_calls` |

Change a value and redeploy the functions. Both callables read it: `find_best_route` uses that provider, and `get_usage` reports that provider's free limit (`FREE_SEARCHES_PER_MONTH` in `config.ts`: google 5, geoapify 20). The web app shows whatever number the server returns.

Never paste keys into code, logs or commits. `functions/.secret.local` is gitignored. Geoapify sends its key as a URL parameter, so the functions never log request URLs and redact `apiKey=` from any logged text.

Saved homes: with Google the browser keeps the Google place ID; with Geoapify it keeps a Geoapify ID and the server finds the home again by its label. A home saved under one provider won't work after switching to the other: tap **Forget home** and save it again.

## Test and build

```sh
cd functions && npm test && npm run typecheck:test && npm run build
cd ../web && npm test && npm run build
```

All network calls are mocked. `web` `npm run build` type-checks `src` and `test`.

### Emulator tests (no real map calls)

These need Java 21+ (see the note under "Run locally"). Each command starts the Firestore emulator, runs the tests and stops it:

```sh
cd functions
npm run test:rules:emulator        # firestore.rules: own usage/users docs only, no client writes, no app_usage
npm run test:integration:emulator  # find_best_route, get_usage, reverse_geocode_location with Geoapify mocked
```

The integration tests call the real handlers (`find_best_route.run(...)`) against the Firestore emulator and prove: no auth or an anonymous token is refused; a free user gets 20 searches counting down to 0, then `resource-exhausted` with next month's reset date; premium is never limited (`searches_left` null); a new month resets the count; a provider failure refunds the monthly count but not the daily app count; the 150-a-day app cap refuses before any map call.

### Live checks against the emulators (real map calls)

Start the emulators from the project root, then run the checks from `web` in a second terminal:

```sh
firebase emulators:start --only auth,functions,firestore
cd web
npm run smoke            # 3 real searches: the README example, reversed with keep order, and Kroger alone
VITE_USE_EMULATORS=true npm run dev   # third terminal, for the two checks below
npm run check:frontend   # Chromium at 390x844 and 320x640: sign-in gate, example search, error messages (3 real searches)
npm run check:frontend -- --errors-only   # error messages only (1 real search)
```

`npm run smoke` signs in to the Auth emulator with a fake Google token (only the emulator accepts it). The functions emulator reads the keys from `functions/.secret.local`; the scripts never see them. `check:frontend` signs in through the Auth emulator's fake Google screen, checks for sideways overflow and 44 px tap targets, and saves screenshots to `test-results/` (gitignored). Playwright's Chromium is installed once with `npx playwright install chromium` in `web`.

UI screenshots (no searches): with `firebase emulators:start --only auth` and the dev server running, `npm run screenshots` (add `-- --dark` for dark mode) signs in through the Auth emulator, answers the search with a sample route and saves the planner and result at 390, 320 and 1280 px to `test-results/ui/`. It also fails if anything overflows sideways or a control is under 44 px.

Home-screen app check (no searches): `npm run build && npm run preview` in `web`, then `npm run check:pwa`. It checks the manifest icons, the 180x180 apple-touch-icon, that the service worker registers only in the production build, and that it never caches Cloud Functions, Google or emulator requests.

## Compare providers (`npm run compare`)

```sh
cd functions && npm run compare
```

This reads `GOOGLE_MAPS_API_KEY` and `GEOAPIFY_API_KEY` from `functions/.secret.local` and refuses to run if either is missing (it never prints a key). It runs three Hilliard and Columbus trips through each provider's real pipeline without Firestore, **twice each** (the second Geoapify run answers stores from an in-memory branch cache), prints a table per trip and writes the same tables to `docs/provider_comparison.md`. Each row shows the branches chosen and how each was found, Google time, padded Geoapify time and raw Geoapify time side by side, latency (total and slowest step), requests, matrix elements or credits, and estimated cost at paid rates. **It calls the real APIs** (about 6 Google searches, 6 route timings and a few hundred Geoapify credits per run, inside the free tiers). The compiled script goes to `functions/lib/compare/`; delete that folder before `firebase deploy` if you want to keep it out of the upload.

## Run locally with the emulators

1. Put the keys in `functions/.secret.local` (gitignored) so the Functions emulator and `npm run compare` can read them:
   ```
   GOOGLE_MAPS_API_KEY=your-server-key
   GEOAPIFY_API_KEY=your-geoapify-key
   ```
   **Local runs call the real map APIs and are billed like production.** Only Auth, Functions, Firestore and Hosting are emulated.
2. Build the functions and the web app, then start the emulators from the project root:
   ```sh
   npm --prefix functions run build
   npm --prefix web run build
   firebase emulators:start
   ```
   Emulator UI: http://127.0.0.1:4000. The Hosting emulator serves the built app at http://127.0.0.1:5000, but that build talks to the **real** project.
3. To use the app against the emulators, set `VITE_USE_EMULATORS=true` in `web/.env.local` and run the Vite dev server in a second terminal:
   ```sh
   cd web && npm run dev
   ```
   Open http://localhost:5173. Sign-in uses the Auth emulator's fake Google account screen. Emulator connections only happen in dev mode (`npm run dev`), never in a production build.

If `firebase emulators:start` says Java is too old, point `JAVA_HOME` at a Java 21+ JDK (for example `C:\Program Files\Eclipse Adoptium\jdk-21...`) and put its `bin` folder first on `PATH`.

## Deploy

```sh
firebase deploy
```

This builds `web` and `functions` (predeploy hooks), then deploys Hosting, both functions (us-central1) and the Firestore rules and indexes. The app is served at https://route-optimizer-32d15.web.app.

## Deployed

Live at **https://route-optimizer-32d15.web.app**, last deployed 2026-12-22 from `main` after merging `address-stops`: Hosting, the Firestore rules, and the five functions `find_best_route`, `get_usage`, `reverse_geocode_location`, `route_map` and `autocomplete_address` (us-central1, Node.js 24). The Firestore indexes were last deployed on 2026-12-06 (commit `8bc9464`).

New in this deploy:

- **Address stops.** Each stop is one field, like a maps app's search box. Its dropdown shows store matches from the bundled brand list first ("Store · nearest branch") and address and place matches below. Picking a store makes it a Store stop (find the fastest nearby branch); picking an address or place makes it an Address stop (one exact place, like a friend's house). Unpicked text is decided at search time: a known brand is a store, text that looks like an address is an Address stop, anything else is a store search. Each filled stop shows a small Store / Address label; tapping it switches the stop. Saved trips from the old Store / Address toggle load unchanged. Address stops go through the drive-time matrix and the Any / First / Last locks like a chosen branch, show the picked name or address in the result and the map links, and never go into `branch_cache`.
- **Address autocomplete** on every stop (below the store matches), the start and the end: up to 5 Geoapify suggestions after 3 characters, 300 ms after the last keystroke, centered on the start or the device. A failed lookup is retried once after about a second. An Address stop typed but never picked is looked up once at search time (one good match is used, several are offered, none stops the search). The new `autocomplete_address` callable keeps the Geoapify key on the server, needs Google sign-in, and is capped at 300 lookups per user and 1,500 for the app per UTC day (`autocomplete_usage/{uid}` and `usage_daily/{day}.autocomplete_calls`). Lookups don't count as searches; each is 1 Geoapify credit.
- **Clear all** resets the form, stop types, locks, suggestions, results and messages (after "Clear everything?" unless the form is empty) and drops a running search. Sign-in, usage, the saved home and saved trips stay. Every stop row has an ×.

Checked after the deploy: the page returns 200, `autocomplete_address` answers `UNAUTHENTICATED` without sign-in and returns suggestions when signed in.

Redeploy:

```sh
firebase deploy                                          # everything (builds web and functions first)
firebase deploy --only functions                         # functions only, e.g. after changing a secret or functions/.env
firebase deploy --only hosting                           # web app only
firebase deploy --only firestore:rules,firestore:indexes # rules and indexes only
```

## Add to the iPhone home screen

Open https://route-optimizer-32d15.web.app in **Safari** > tap **Share** > **Add to Home Screen**. It opens full screen as "Routes". Sign-in in the home-screen app uses a redirect.

## Give yourself premium (unlimited searches)

1. Sign in to the app. Your user ID is shown in small text at the bottom of the page.
2. In the Firebase console > Firestore Database, create the document `users/<your uid>` with a string field `plan` = `premium`.

Premium skips the monthly limit but still counts toward the app-wide daily cap.

## Drive times and the fallback

Geoapify's matrix alone picks the branches and the stop order. After that, `route_timing.ts` makes **one** Google Routes API computeRoutes call (start, the chosen stops in order, end; `DRIVE`, `TRAFFIC_UNAWARE`, field mask `routes.duration,routes.distanceMeters,routes.legs.duration,routes.legs.distanceMeters`), which bills as **Compute Routes Essentials** (10,000 free a month). It uses `GOOGLE_MAPS_API_KEY`, which must allow the Routes API, and gives up after 5 seconds. The result card then shows Google's total and per-leg minutes and miles, with a small "Drive times by Google" line under the Geoapify attribution.

The card falls back to Geoapify's times x `GEOAPIFY_TIME_FACTOR`, shown as "about 25 min", when:
- `GOOGLE_TIMING` is false,
- today's count in `usage_daily/{YYYY-MM-DD}.google_timing_calls` reached `GOOGLE_TIMING_DAILY_CAP` (300 a day keeps Google inside its free tier),
- or the Google call fails or times out.

A Google failure never fails the search. With `MAP_PROVIDER=google` no extra call is made: Google's own matrix times are shown.

## Store names

Typed names are matched with case, accents, apostrophes, periods, hyphens, `&` and spacing ignored on both sides, so `kohls` = `Kohl's`, `tj maxx` = `T.J. Maxx` and `chick fil a` = `Chick-fil-A`. A place matches on its name or on the OpenStreetMap `brand` tag Geoapify returns in `properties.datasource.raw`; for a known chain, a matching `brand:wikidata` ID also counts.

Geoapify's own name filter is a literal substring match (`kohls` finds nothing, `7 Brew` finds "7 Brew Coffee" but not "7-Brew"), so `functions/src/store_aliases.ts` maps common typed forms to the canonical chain name that is sent instead: Kohl's, Trader Joe's, Lowe's, Sam's Club, BJ's, Macy's, Dick's Sporting Goods, McDonald's, Wendy's, Chick-fil-A, T.J. Maxx, HomeGoods, Bath & Body Works, Barnes & Noble, CVS, Walgreens, Walmart (`walmart supercenter` goes as `Walmart`) and 7 Brew. Each entry also has the chain's Wikidata ID. Every spelling in an entry counts as an exact match, so "7 Brew Coffee" is kept next to "7-Brew" instead of being dropped as a longer name. An entry's `search` list holds extra spellings that are sent to Geoapify too, in parallel: `7-Brew` and `7Brew` for 7 Brew, `TJ Maxx` for T.J. Maxx (OpenStreetMap's spelling around Columbus). Unknown names are sent as typed. To add a chain, add a line there; the test checks that no typed form points at two chains.

## Thin coverage: the Google Places fallback

OpenStreetMap misses many branches of newer chains: on 2026-12-08 Geoapify had 2 of the 7 Columbus-area 7 Brews and none of the nearest 5 (`docs/diagnosis_7brew.md`). After the Geoapify search for a named stop (not an any-kind stop), `places_fallback.ts` makes **one** Google Places Text Search for the stop name near the search center when Geoapify found fewer than 2 matching branches inside the search circle, or its nearest one is more than 5 miles from the center (`FALLBACK_MIN_BRANCHES`, `FAR_BRANCH_NOTE_MILES`). Google's results go through the same name matching, are limited to the circle and merged with Geoapify's: branches within 100 m of each other are one branch (Geoapify's copy, with opening hours, is kept), sorted by distance from the center. The usual detour ranking then keeps 2 per stop for the matrix.

Calls are counted in `usage_daily/{YYYY-MM-DD}.google_places_fallback_calls`; past `GOOGLE_PLACES_FALLBACK_PER_DAY` (100) the fallback is skipped quietly and the thin result is cached for 1 day instead of 30. A Google failure never fails the search. When a shown branch came from Google, the card adds "Google Maps" to the attribution and the Maps links use its Google place ID.

Fallback branches are cached as Google's terms allow: the place ID and coordinates only (at most 30 days). The cached name is the store name searched for ("7 Brew") and the address comes from Geoapify reverse geocoding (1 credit per Google branch, on the first search only). If no address can be found, that stop isn't cached.

If a stop's nearest found branch is still more than 5 miles from the search center, the card says so under it: "Closest we found is 7.9 mi away".

If a store still isn't found, the error names it: "Couldn't find kohls near your route. Check the spelling and try again."

## Branch cache (Firestore `branch_cache`)

Before searching for a store, the function checks `branch_cache/{key}`. The key is a version (`v4`), the provider, the normalized canonical store name (lowercase, punctuation and extra spaces removed), the search center rounded to 2 decimal places (about 1 km) and the search radius (rounded to the nearest km). Each entry stores the branch list (name, address, lat, lon, provider id) and `expires_at`:
- 30 days out when branches were found,
- 1 day out when none were, so a store that isn't nearby doesn't run the slow search every time.

Entries past `expires_at` are ignored. Bump `BRANCH_CACHE_KEY_VERSION` in `branch_cache.ts` when matching changes: `v2` (2026-12-06) made every entry saved before the store-name fix unreachable, including the empty result cached for "kohls"; `v4` (2026-12-08) did the same for entries saved before the cafe and fast-food categories, alias spellings and the Google fallback, including the far-only "7 Brew" entry. With `MAP_PROVIDER=google` nothing is cached: Google's terms allow caching place IDs and coordinates, not names and addresses (fallback branches are cached without them, see above). Cache errors never fail a search.

**Optional cleanup:** old entries are ignored but not deleted. To delete them automatically, add a Firestore TTL policy on the `branch_cache` collection group, field `expires_at` (Firebase console > Firestore > TTL, or `gcloud firestore fields ttls update expires_at --collection-group=branch_cache --enable-ttl`).

## Use my location

**Use my location** asks the browser for one high-accuracy fix (`enableHighAccuracy: true`, `maximumAge: 0`, 10 s timeout). If it's worse than 100 m, it keeps listening with `watchPosition` for up to 8 seconds (stopping early at 100 m or better), uses the best fix and clears the watch. The search uses those coordinates.

The fix is then turned into a street address by the `reverse_geocode_location` callable (Geoapify `/v1/geocode/reverse`, server-side so the key never reaches the browser) and put in the start field, where you can check and edit it. Editing the field switches the start to the typed address. The lookup needs sign-in, doesn't count as a search, costs 1 Geoapify credit and is capped app-wide at `REVERSE_GEOCODE_DAILY_CAP = 500` a day (`usage_daily/{YYYY-MM-DD}.reverse_geocode_calls`); past the cap or when signed out the field stays empty and the GPS position is still used.

Under the field it says "Using your current location" with a **Clear** button. If permission is denied, the app says so and leaves the field for typing. For a sharp position on iPhone, turn on Settings > Privacy & Security > Location Services > Safari Websites > Precise Location.

## Stop positions

Each stop (when there are 2 or more) has a picker: **Any** (default), **First** or **Last**. Only one stop can be First and one Last; picking First on another stop moves the lock. **Keep my order** still locks everything: the pickers give way to a drag handle on each stop. Press and drag a stop to reorder (the others slide aside), or focus the handle and use the arrow keys. The optimizer only tries orders that respect the locks, and `matrix_plan.ts` skips drive-time pairs no allowed order needs (for 3 stops x 2 branches: 36 pairs unlocked, 22 with a First lock, 12 with First and Last). The result card shows 🔒 on locked stops, and the Google Maps, Apple Maps and shared links follow the locked order. The picks are kept with the stops in the sign-in snapshot (sessionStorage); stops aren't saved anywhere else.

## While a search runs

The web app shows a status line under the search button that changes on client-side timers: "Finding stores near you..." at once, "Picking the fastest order..." after 4 seconds, then "Still looking, one store is hard to find..." after 10 seconds. A typical search takes about 1–3 seconds. When a store isn't in Geoapify's specific store categories, the address lookup and the slow broad-category search (up to 25 seconds) run at the same time; the address result is used as soon as it matches and the broad search is cancelled. The callable's timeout is 60 seconds.

Each search writes one structured log line ("Search timing") with `geocode_ms`, per-stop `store_search_ms`, `path` (cache, category, address, broad, or text_search for Google), `steps` (milliseconds per Geoapify step), `fallback` (not_needed, used, daily_cap, disabled or error) and `fallback_ms`, `google_places_calls`, `matrix_ms`, `google_timing_ms`, `timing_source` (google or padded) and `total_ms`. Read them with `npm run logs` in `/functions` or in the Cloud Logging console.

## Limits and data

- `usage/{uid}`: `{ month_key: "YYYY-MM" (UTC), search_count, updated_at }`. A new month resets the count.
- `app_usage/{YYYY-MM-DD}`: `{ search_count }` for the whole app per UTC day.
- `usage_daily/{YYYY-MM-DD}`: `{ google_timing_calls, reverse_geocode_calls, map_calls, google_places_fallback_calls }`, per UTC day for the whole app.
- `branch_cache/{key}`: found branches, see above.
- A search is reserved in a transaction before Google is called. If anything fails afterwards, the user's monthly search is refunded; the daily app count is not, because Google was still called.
- Firestore rules let a signed-in user read only `usage/{uid}` and `users/{uid}`. Clients can't write anywhere or read `app_usage`, `usage_daily` or `branch_cache`; only the functions use them, through the Admin SDK.
- The browser stores only your saved home's typed label and the provider's place ID (Google allows storing place IDs), in localStorage.

## Links, sharing and attribution

- **Open in Google Maps:** with Google, the link carries place IDs. With Geoapify it uses "Name, address" text for stops and the end, and "lat,lng" for a GPS start. Geoapify IDs are never put in links.
- **Open in Apple Maps:** `https://maps.apple.com/directions` with `source`, `destination`, one `waypoint` per stop in order and `mode=driving`, never place IDs, under 2,048 characters (names are dropped first if it's too long). Turn it off with `SHOW_APPLE_MAPS_LINK = false` in `config.ts`. Google's terms bar using Places and Routes results with a non-Google map, so with `MAP_PROVIDER=google` the Apple link is a terms risk (see `docs/map_api_options.md`); with Geoapify it is fine.
- **Share trip:** opens the phone's share sheet with "<minutes> min, <miles> mi: start > stops > end" ("about" for padded times), the Apple Maps link and the Google Maps link. Browsers without a share sheet copy the text and the Google Maps link to the clipboard and show "Trip link copied".
- **Attribution rules:** Google results show the plain "Google Maps" line under the result card (required when results appear without a Google map). Geoapify results show a visible "Powered by Geoapify" link to https://www.geoapify.com/ (required on Geoapify's free plan) and "© OpenStreetMap contributors" linking to https://www.openstreetmap.org/copyright (required by the ODbL), plus "Drive times by Google" when Google timed the route. Don't hide or restyle these away.
- **Terms note:** Google's terms bar using Routes results with a non-Google map. With Google timing on, the minutes on the card come from Google while the card also offers an Apple Maps link; if that matters to you, set `GOOGLE_TIMING=false` (padded times) or `SHOW_APPLE_MAPS_LINK = false`.

## Cost notes (from functions/src/config.ts)

- `FREE_SEARCHES_PER_MONTH` per user and per provider (google 5, geoapify 20); `GLOBAL_DAILY_SEARCH_CAP = 150` searches per UTC day for the whole app, which protects the bill.
- **Places Text Search is billed per request, not per result**, so stops ask for `PLACES_PAGE_SIZE = 5` results and keep the best `BRANCHES_PER_STOP = 2`. Each search makes at most 5 Text Search requests: one per typed start or end, plus one per stop (`MAX_STOPS_PER_SEARCH = 3`). A saved home sends no lookup.
- **Route Matrix is billed per element.** `matrix_plan.ts` asks only for pairs the optimizer can use (start to every branch, branch to branch across different stops, every branch to the end) and groups them into the cheapest requests for the provider's billing rule. With 3 stops x 2 branches that's 36 elements in 4 requests instead of 49; with Keep my order it's 12.
- Typed start and end addresses still use **Text Search Pro** (the Geocoding API wasn't confirmed enabled in the project).
- **Geoapify** bills credits per day: 1 per geocode, 1 per 20 places, and max(sources, targets) x min(sources, targets, 10) per matrix request. A 3-stop search is about 41 credits (fewer when stores come from the branch cache); the free plan has 3,000 a day.
- **Google timing** adds one Compute Routes Essentials call per Geoapify search, capped at `GOOGLE_TIMING_DAILY_CAP = 300` a day (about 9,300 a month, inside the 10,000 free).
- Store searches try the specific store categories and, in a parallel request, cafes and fast food first (under 1 s; one request with all of them returned no cafes), then the address lookup and the broad category at the same time; the broad search has its own 25 s timeout (`GEOAPIFY_BROAD_TIMEOUT_MS`).
- `ROUTING_PREFERENCE = "TRAFFIC_UNAWARE"` keeps Route Matrix on the **Essentials** tier. `"TRAFFIC_AWARE"` is the pricier **Pro** tier; it's a one-line switch in config.ts.
- `MAX_STOPS_PER_SEARCH = 3` because Google Maps links on mobile browsers allow at most 3 waypoints.
- Stop search circle: centered on the start-end midpoint, radius = clamp(half the start-to-end distance + 10 km, 15 km, 50 km).
- Every map provider call is aborted after `MAP_TIMEOUT_MS = 10000`.
- Worst case per day on Google: 150 searches x (5 Text Search requests + 36 matrix elements).
