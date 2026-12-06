# Route Optimizer

A mobile-first web app that plans the fastest way to run your errands. Enter a start, an end and 1 to 3 stops by name ("Target", "Whole Foods"). For each stop it finds nearby branches, then picks the branch for each stop and the stop order with the shortest total drive time. Turn on **Keep my order** to lock the order so it only picks branches. You get total minutes and miles, each leg, **Open in Google Maps** and **Open in Apple Maps** buttons with every stop filled in, and **Share trip**.

Store search, geocoding and drive times come from the provider named by `MAP_PROVIDER`: Google Maps Platform (`google`, the default) or Geoapify on OpenStreetMap data (`geoapify`). See `docs/map_api_options.md` for prices and terms.

**Example / manual test:** start `2060 Crown Plaza Dr, Columbus, OH 43235`, stops `Target` and `Whole Foods` (any order), end `Thims Ct, Hilliard, OH`.

## Layout

```
firebase.json, .firebaserc, firestore.rules, firestore.indexes.json
functions/            Cloud Functions (2nd gen, Node.js 24, TypeScript)
  src/config.ts         all constants and cost notes
  src/index.ts          callables: find_best_route, get_usage; MAP_PROVIDER param and secrets
  src/route_planner.ts  one route with any provider (no Firestore)
  src/validation.ts     input checks                         (pure)
  src/optimizer.ts      tries every order x branch combo      (pure)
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

Pick the provider in `functions/.env` (committed; it holds no secrets):

```
MAP_PROVIDER=google      # or geoapify
```

`MAP_PROVIDER` is a Firebase string param (`defineString`, default `google`). Change it and redeploy the functions to switch. Both callables read it: `find_best_route` uses that provider, and `get_usage` reports that provider's free limit (`FREE_SEARCHES_PER_MONTH` in `config.ts`: google 5, geoapify 20). The web app shows whatever number the server returns.

Never paste keys into code, logs or commits. `functions/.secret.local` is gitignored. Geoapify sends its key as a URL parameter, so the functions never log request URLs and redact `apiKey=` from any logged text.

Saved homes: with Google the browser keeps the Google place ID; with Geoapify it keeps a Geoapify ID and the server finds the home again by its label. A home saved under one provider won't work after switching to the other: tap **Forget home** and save it again.

## Test and build

```sh
cd functions && npm test && npm run build
cd ../web && npm run build
```

The web app has no unit tests; `npm run build` type-checks it.

## Compare providers (`npm run compare`)

```sh
cd functions && npm run compare
```

This reads `GOOGLE_MAPS_API_KEY` and `GEOAPIFY_API_KEY` from `functions/.secret.local` and refuses to run if either is missing (it never prints a key). It runs three Hilliard and Columbus trips through each provider's real pipeline without Firestore, prints a table per trip (branches chosen with addresses, total minutes and miles, requests, matrix elements or credits, estimated cost at paid rates) and writes the same tables to `docs/provider_comparison.md`. **It calls the real APIs and is billed** (about $0.70 on Google and about 1.5 cents on Geoapify per run at paid rates; both fit in the free tiers). The compiled script goes to `functions/lib/compare/`; delete that folder before `firebase deploy` if you want to keep it out of the upload.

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

## Add to the iPhone home screen

Open https://route-optimizer-32d15.web.app in **Safari** > tap **Share** > **Add to Home Screen**. It opens full screen as "Routes". Sign-in in the home-screen app uses a redirect.

## Give yourself premium (unlimited searches)

1. Sign in to the app. Your user ID is shown in small text at the bottom of the page.
2. In the Firebase console > Firestore Database, create the document `users/<your uid>` with a string field `plan` = `premium`.

Premium skips the monthly limit but still counts toward the app-wide daily cap.

## Limits and data

- `usage/{uid}`: `{ month_key: "YYYY-MM" (UTC), search_count, updated_at }`. A new month resets the count.
- `app_usage/{YYYY-MM-DD}`: `{ search_count }` for the whole app per UTC day.
- A search is reserved in a transaction before Google is called. If anything fails afterwards, the user's monthly search is refunded; the daily app count is not, because Google was still called.
- Firestore rules let a signed-in user read only `usage/{uid}` and `users/{uid}`. Clients can't write anywhere or read `app_usage`; the functions write with the Admin SDK.
- The browser stores only your saved home's typed label and the provider's place ID (Google allows storing place IDs), in localStorage.

## Links, sharing and attribution

- **Open in Google Maps:** with Google, the link carries place IDs. With Geoapify it uses "Name, address" text for stops and the end, and "lat,lng" for a GPS start. Geoapify IDs are never put in links.
- **Open in Apple Maps:** `https://maps.apple.com/directions` with `source`, `destination`, one `waypoint` per stop in order and `mode=driving`, never place IDs, under 2,048 characters (names are dropped first if it's too long). Turn it off with `SHOW_APPLE_MAPS_LINK = false` in `config.ts`. Google's terms bar using Places and Routes results with a non-Google map, so with `MAP_PROVIDER=google` the Apple link is a terms risk (see `docs/map_api_options.md`); with Geoapify it is fine.
- **Share trip:** opens the phone's share sheet with "<minutes> min, <miles> mi: start > stops > end", the Apple Maps link and the Google Maps link. Browsers without a share sheet copy the text and the Google Maps link to the clipboard and show "Trip link copied".
- **Attribution rules:** Google results show the plain "Google Maps" line under the result card (required when results appear without a Google map). Geoapify results show a visible "Powered by Geoapify" link to https://www.geoapify.com/ (required on Geoapify's free plan) and "© OpenStreetMap contributors" linking to https://www.openstreetmap.org/copyright (required by the ODbL). Don't hide or restyle these away.

## Cost notes (from functions/src/config.ts)

- `FREE_SEARCHES_PER_MONTH` per user and per provider (google 5, geoapify 20); `GLOBAL_DAILY_SEARCH_CAP = 150` searches per UTC day for the whole app, which protects the bill.
- **Places Text Search is billed per request, not per result**, so stops ask for `PLACES_PAGE_SIZE = 5` results and keep the best `BRANCHES_PER_STOP = 2`. Each search makes at most 5 Text Search requests: one per typed start or end, plus one per stop (`MAX_STOPS_PER_SEARCH = 3`). A saved home sends no lookup.
- **Route Matrix is billed per element.** `matrix_plan.ts` asks only for pairs the optimizer can use (start to every branch, branch to branch across different stops, every branch to the end) and groups them into the cheapest requests for the provider's billing rule. With 3 stops x 2 branches that's 36 elements in 4 requests instead of 49; with Keep my order it's 12.
- Typed start and end addresses still use **Text Search Pro** (the Geocoding API wasn't confirmed enabled in the project).
- **Geoapify** bills credits per day: 1 per geocode, 1 per 20 places, and max(sources, targets) x min(sources, targets, 10) per matrix request. A 3-stop search is about 41 credits; the free plan has 3,000 a day.
- `ROUTING_PREFERENCE = "TRAFFIC_UNAWARE"` keeps Route Matrix on the **Essentials** tier. `"TRAFFIC_AWARE"` is the pricier **Pro** tier; it's a one-line switch in config.ts.
- `MAX_STOPS_PER_SEARCH = 3` because Google Maps links on mobile browsers allow at most 3 waypoints.
- Stop search circle: centered on the start-end midpoint, radius = clamp(half the start-to-end distance + 10 km, 15 km, 50 km).
- Every map provider call is aborted after `MAP_TIMEOUT_MS = 10000`.
- Worst case per day on Google: 150 searches x (5 Text Search requests + 36 matrix elements).
