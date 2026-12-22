# Route Optimizer

Plan the fastest way to run your errands. Enter where you start, where you end and up to three stops, by store name ("Target", "Whole Foods") or by street address. The app picks the nearest branch of each store and the stop order that gives the shortest total drive, then hands the whole trip to Google Maps.

**Live app:** https://route-optimizer-32d15.web.app

<table>
  <tr>
    <td valign="top" align="center">
      <img src="docs/form.png" alt="Planner with a start, three stops (two stores and an address) and the search running" width="420"><br>
      Enter stores or addresses
    </td>
    <td valign="top" align="center">
      <img src="docs/route.png" alt="Result: 47 minute route on a map, arrival time at each stop, and the Open in Google Maps button" width="260"><br>
      Get the fastest branches and order
    </td>
  </tr>
</table>

## What it does

- **Stops by store name or address.** Type a store and autocomplete suggests US chains as you go; type an address and it suggests real addresses.
- **Fastest branch and order.** For each store it finds nearby branches, then tries the combinations and picks the branch for every stop and the stop order with the lowest total drive time.
- **Lock a stop first or last.** Pin one stop to the start or end of the trip and the app orders the rest around it.
- **Clear all** empties the planner in one tap.
- **Google Maps share link.** The result opens in Google Maps with every stop filled in, ready to drive or send to someone.

## Stack

- **Frontend:** Vite + TypeScript, mobile-first, installable as a PWA, served by **Firebase Hosting**.
- **Backend:** **Firebase Cloud Functions** (TypeScript, Node 24) and Firestore for caches and usage counters.
- **Sign-in:** **Google sign-in** through Firebase Authentication.
- **Maps:** **Geoapify** (OpenStreetMap data) for store search, geocoding, address autocomplete and the route matrix; **Google Routes API** for the drive time of the winning route; **Google Places API** as a fallback when OpenStreetMap coverage is thin.
- API keys stay on the server in Firebase Secret Manager. The browser never sees them.

## How it keeps costs down

- **Provider chosen by test, not by guess.** A side-by-side run of Geoapify and Google on the same trips found the same stores at about 1-2% of Google's cost, so Geoapify does the heavy lifting (results in `docs/provider_comparison.md`).
- **30-day store cache.** Branches found for a store near a place are kept in Firestore for 30 days, so repeat searches skip the store lookup.
- **300/day Google timing cap.** Only the winning route is timed with Google, and at most 300 times a day across the app.
- **100/day Google Places fallback cap.** Google Places is only asked when Geoapify finds too few branches, at most 100 times a day.
- **Padded estimate fallback.** Past the timing cap, Geoapify's own drive time is padded (x1.35 by default) and shown as "about", so the app keeps working at no Google cost.
- **Autocomplete limits.** Address autocomplete is capped per user and per day app-wide, waits for 3 typed characters, and never counts against a user's searches. Store-name suggestions come from a list bundled in the app, so they cost nothing.
- **Free tier of 20 searches a month** per user, plus a whole-app daily search cap.
- **Budget alert** on the Google Cloud billing account emails before spend gets out of hand.

The caps live in `functions/src/config.ts` and `functions/.env` (non-secret params).

## Run locally

You need Node.js 24+, the Firebase CLI (`npm install -g firebase-tools`) and Java 21+ for the Firestore emulator.

1. Install dependencies:
   ```sh
   npm --prefix functions install
   npm --prefix web install
   ```
2. Add your own keys. Copy `functions/.secret.local.example` to `functions/.secret.local` and fill in `GOOGLE_MAPS_API_KEY` and `GEOAPIFY_API_KEY`. Copy `web/.env.example` to `web/.env.local`, fill in your Firebase web config, and set `VITE_USE_EMULATORS=true`. Both copies are gitignored. Point `.firebaserc` at your own Firebase project.
3. Build the functions and start the emulators:
   ```sh
   npm --prefix functions run build
   firebase emulators:start
   ```
4. In a second terminal, start the web app and open http://localhost:5173:
   ```sh
   npm --prefix web run dev
   ```

Local runs call the real Geoapify and Google APIs with your keys and are billed like production; only Auth, Functions, Firestore and Hosting are emulated.

Tests: `npm --prefix functions test` and `npm --prefix web test`.

For production deploys, set the keys with `firebase functions:secrets:set GOOGLE_MAPS_API_KEY` and `firebase functions:secrets:set GEOAPIFY_API_KEY`. The full developer guide (every param, cache, limit and check) is in [`docs/development.md`](docs/development.md).
