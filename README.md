# Route Optimizer

A mobile-first web app that plans the fastest way to run your errands. Enter a start, an end and 1 to 3 stops by name ("Target", "Whole Foods"). For each stop it finds nearby branches, then picks the branch for each stop and the stop order with the shortest total drive time. Turn on **Keep my order** to lock the order so it only picks branches. You get total minutes and miles, each leg, and an **Open in Google Maps** button with every stop filled in.

**Example / manual test:** start `2060 Crown Plaza Dr, Columbus, OH 43235`, stops `Target` and `Whole Foods` (any order), end `Thims Ct, Hilliard, OH`.

## Layout

```
firebase.json, .firebaserc, firestore.rules, firestore.indexes.json
functions/            Cloud Functions (2nd gen, Node.js 24, TypeScript)
  src/config.ts         all constants and cost notes
  src/index.ts          callables: find_best_route, get_usage
  src/validation.ts     input checks                         (pure)
  src/optimizer.ts      tries every order x branch combo      (pure)
  src/branch_selection.ts  closed-place filter, detour ranking, search radius (pure)
  src/maps_link.ts      Google Maps directions URL            (pure)
  src/usage_dates.ts    UTC month/day keys, reset date        (pure)
  src/matrix_parsing.ts route matrix element parsing          (pure)
  src/google_places.ts, google_routes.ts, google_http.ts   Google API calls
  src/usage_limits.ts   Firestore transactions for limits
  test/*.test.ts        Vitest tests for every pure module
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

## Store the Google Maps key

Use the server key restricted to Places API (New) and Routes API:

```sh
firebase functions:secrets:set GOOGLE_MAPS_API_KEY
```

## Test and build

```sh
cd functions && npm test && npm run build
cd ../web && npm run build
```

## Run locally with the emulators

1. Put the key in `functions/.secret.local` (gitignored) so the Functions emulator can read it:
   ```
   GOOGLE_MAPS_API_KEY=your-server-key
   ```
   **Local runs call the real Google APIs and are billed like production.** Only Auth, Functions, Firestore and Hosting are emulated.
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
- The browser stores only your saved home's typed label and its Google place ID (allowed by Google's terms), in localStorage.

## Cost notes (from functions/src/config.ts)

- `FREE_SEARCHES_PER_MONTH = 5` per user; `GLOBAL_DAILY_SEARCH_CAP = 150` searches per UTC day for the whole app, which protects the bill.
- **Places Text Search is billed per request, not per result**, so stops ask for `PLACES_PAGE_SIZE = 5` results and keep the best `BRANCHES_PER_STOP = 2`. Each search makes at most 5 Text Search requests: one per typed start or end, plus one per stop (`MAX_STOPS_PER_SEARCH = 3`). A saved home sends no lookup.
- **Route Matrix is billed per element.** One call per search: (1 + branches) origins x (branches + 1) destinations, at most 7 x 7 = 49 elements.
- `ROUTING_PREFERENCE = "TRAFFIC_UNAWARE"` keeps Route Matrix on the **Essentials** tier. `"TRAFFIC_AWARE"` is the pricier **Pro** tier; it's a one-line switch in config.ts.
- `MAX_STOPS_PER_SEARCH = 3` because Google Maps links on mobile browsers allow at most 3 waypoints.
- Stop search circle: centered on the start-end midpoint, radius = clamp(half the start-to-end distance + 10 km, 15 km, 50 km).
- Every Google call is aborted after `GOOGLE_TIMEOUT_MS = 10000`.
- Worst case per day: 150 searches x (5 Text Search requests + 49 matrix elements).
