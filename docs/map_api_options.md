# Map API options for Route Optimizer

Research date: **2026-12-06**. Every price and terms claim below has a source link, and all sources were read on 2026-12-06 unless noted otherwise. Anything marked **UNCONFIRMED** could not be checked against a primary source today, because the page would not load for automated reading, the figures conflicted, or no source was found. Check those items by hand before relying on them.

This is research only. No code was changed.

---

## 0. TL;DR

| Scale | Searches / month | Top pick | Monthly cost |
|---|---|---|---|
| (a) Just you | ≤ ~200 | Keep Google as is and shrink the matrix to 36 elements | **$0** |
| (b) 100 users × 20 | ≤ 2,000 | **Geoapify** (OpenStreetMap data) for store search, geocoding and the matrix | **$0–59** |
| (c) 5,000 users × 20 | ≤ 100,000 | **Geoapify** for store search and geocoding, plus **self-hosted OSRM** for drive times | **~$170–380** (UNCONFIRMED VM cost) |

- **Close alternative:** Stadia Maps. One vendor, commercial use allowed from $20 a month, and about $565–760 a month at scale (c).
- **Why these picks:** OpenStreetMap-based providers are the only ones where I found **no clause tying results to the provider's own map**. Only attribution is required, so passing results to a Google Maps or Apple Maps link is clean.
- **Coverage check:** A live OpenStreetMap query around Columbus found the chains you care about in sensible numbers (§6).
- **Google is still the quality fallback:** Its data is the best, and with the cost cuts in §2.1 it drops from ~$0.35 to ~$0.205 per search. That is still far too expensive at scale (c), and its terms block the Apple Maps link.

---

## 1. Your search pattern and what it costs

The current code (`functions/src/index.ts`) does the following per search:

- **Endpoints:** resolves a typed start and end with **Places Text Search**. The code has no separate Geocoding call, so endpoints are billed as Text Search Pro.
- **Stops:** runs one Text Search per stop (up to 3), using the field mask `places.id, displayName, formattedAddress, location, businessStatus`. That mask is the **Text Search Pro** SKU.
- **Matrix:** makes one Route Matrix call with origins `[start, 6 branches]` and destinations `[6 branches, end]`, which is **7 × 7 = 49 elements**, billed as Essentials (`TRAFFIC_UNAWARE`).

The brief's pattern is "3 POI searches + 2 geocodes + 49 elements", and this document prices that pattern for every provider. As built, the code actually makes 5 Text Search Pro calls when both endpoints are typed, which costs a bit more (§2.1).

### 1.1 Shrinking the matrix (applies to every provider that bills per element)

Most of the 49 elements are never used by the optimizer:

| Pair | Count in 7×7 | Ever used? |
|---|---|---|
| start → each branch | 6 | yes |
| branch → end | 6 | yes |
| branch → branch of a **different** stop | 24 | yes |
| branch → itself | 6 | **no** |
| branch → the other branch of the **same** stop | 6 | **no** |
| start → end | 1 | **no** (only matters with 0 stops) |

**Split requests:** A single rectangular request bills for every cell, so you have to split it into rectangles that only contain useful cells:

- 1 request: `[start] × [6 branches]` = 6 elements
- 3 requests, one per stop *i*: `[stop i's 2 branches] × [4 branches of other stops + end]` = 2 × 5 = 10 each

**Total: 36 elements in 4 requests (−27%).** This works with Google, Mapbox, TomTom, Radar, Stadia and Geoapify. Geoapify's formula `max(s,t) × min(s,t,10)` gives the same 36 credits.

**Other cuts:**

- **`keep_order` searches** only need consecutive legs: 2 + 4 + 4 + 2 = **12 elements**.
- **Fewer stops:** in general, k stops need `2k + 2k·(2(k−1)+1)` elements, so 1 stop needs **4** and 2 stops need **16**. Every figure below assumes the worst case of 3 stops, so real averages will be lower.
- **Self-hosted routing** (OSRM or Valhalla) makes the matrix free, so shrinking it only matters for latency there.

---

## 2. Provider by provider

The "Cost/search" column uses the brief's pattern (3 POI + 2 geocode + 49 elements, or 36 after the shrink) at the first paid tier. "Free searches" means the free tier divided by per-search usage, limited by whichever part of the search runs out first.

### 2.1 Google Maps Platform (current)

**Pricing** ([pricing list](https://developers.google.com/maps/billing-and-pricing/pricing), read 2026-12-06). Prices are USD per 1,000. The tiers after the free cap are: cap–100k / 100k–500k / 500k–1M / 1M–5M / 5M+.

| SKU | Free / month | Paid tiers per 1,000 |
|---|---|---|
| Text Search Essentials (**IDs Only**) | **Unlimited** | – |
| Text Search Pro | 5,000 | $32 / 25.60 / 19.20 / 9.60 / 2.40 |
| Text Search Enterprise | 1,000 | $35 / 28 / 21 / 10.50 / 2.63 |
| Place Details Essentials (IDs Only) | Unlimited | – |
| Place Details Essentials | 10,000 | $5 / 4 / 3 / 1.50 / 0.38 |
| Geocoding | 10,000 | $5 / 4 / 3 / 1.50 / 0.38 |
| Compute Route Matrix Essentials | 10,000 elements | $5 / 4 / 3 / 1.50 / 0.38 |
| Compute Route Matrix Pro | 5,000 elements | $10 / 8 / 6 / 3 / 0.75 |

**Field tiers** ([Text Search docs](https://developers.google.com/maps/documentation/places/web-service/text-search), [data fields](https://developers.google.com/maps/documentation/places/web-service/data-fields), read 2026-12-06):

- **IDs Only fields:** `places.id`, `places.name` (the resource name only), `places.attributions`, `nextPageToken`, `places.movedPlace(Id)`, `places.consumerAlert`.
- **Pro fields:** `displayName`, `formattedAddress`, `location` and `businessStatus` are all Text Search **Pro**. **There is no non-IDs Essentials tier for Text Search.**
- **Place Details:** `formattedAddress` and `location` are **Place Details Essentials**, but `displayName` is **Place Details Pro**.
- **Billing rule:** "You are then billed at the highest SKU applicable to your request" ([usage and billing](https://developers.google.com/maps/documentation/places/web-service/usage-and-billing)).

**Cost per search:**

| Variant | Cost after free tier | Free searches / month (binding limit) |
|---|---|---|
| Brief's pattern: 3 TS Pro + 2 Geocoding + 49 elements | 3×$0.032 + 2×$0.005 + 49×$0.005 = **$0.351** | **204** (matrix) |
| As built: 5 TS Pro + 49 elements | 5×$0.032 + 49×$0.005 = **$0.405** | 204 (matrix), 1,000 (TS) |
| **Cost-cut Google** (below): 5 TS IDs-only + ≤5 Place Details Essentials + 36 elements | 0 + 5×$0.005 + 36×$0.005 = **$0.205** | **277** (matrix) |
| Google search + self-hosted OSRM matrix: 5 TS IDs-only + ≤8 Place Details Essentials (locations) | 8×$0.005 = **$0.04** (less with caching) | **1,250** |

**How the cost-cut Google variant works:**

1. **Store search:** Text Search with the field mask `places.id` only (free, unlimited), keeping the existing `locationBias`. `rankPreference: DISTANCE` would rank results by distance from the bias centre. That option exists in Text Search (New), but whether it behaves the same with an IDs-only mask is **UNCONFIRMED**.
2. **Matrix:** pass branch **place IDs** straight into Route Matrix (`waypoint.placeId` is already supported in `google_routes.ts`), using the 36-element split.
3. **Locations and addresses:** call Place Details **Essentials** (`location, formattedAddress`) only for typed endpoints (to centre the search) and for the 3 chosen branches (for the address shown in the UI). The display name can be the store name the user typed. **Caching:** lat/lng may be cached for 30 days and place IDs indefinitely ([Places policies](https://developers.google.com/maps/documentation/places/web-service/policies): "You can therefore store place ID values indefinitely"; coordinates "for up to 30 consecutive calendar days"). A Firestore cache keyed by place ID would remove most repeat Place Details calls, because the same chain branches come up again and again.
4. **Costs of this approach:**
   - `businessStatus` is Pro, so you can no longer filter out closed branches yourself. Whether Text Search already leaves out permanently closed places by default is **UNCONFIRMED**.
   - The current detour filter in `branch_selection.ts` needs locations for all 5 candidates. You would either trust Google's ranking and keep the top 2, or pay for Place Details on all candidates.

**Terms: may results go into a Google Maps link?** Yes. Maps URLs need no API key and cost nothing ("You don't need a Google API key to use Maps URLs"; "Opening a link doesn't incur Google Maps Platform usage charges"). The Maps URLs docs also say a URL built from Places data is subject to the normal caching rules, which assumes this use is allowed ([Maps URLs](https://developers.google.com/maps/documentation/urls/get-started), read 2026-12-06). This is Google's intended pattern.

**Terms: may results go into an Apple Maps link?** No. From the Service Specific Terms ([archived copy, last modified 2023-08-28](https://cloud.google.com/maps-platform/terms/maps-service-terms/index-20230828), read 2026-12-06):

> **5.3 No use with a non-Google map.** "Customer must not use Google Maps Content from the Places API in conjunction with a non-Google map."
> **12.3** (Routes API) "Customer must not use Google Maps Content from the Routes API in conjunction with a non-Google map."
> **5.1** "Customer may use Google Maps Content from the Places API in Customer Applications without a corresponding Google Map."

**Caveats on these quotes:**

- **Which version:** they come from the 2023 archived copy. The [current page](https://cloud.google.com/maps-platform/terms/maps-service-terms) would not render for automated reading. A search summary of the current version said Places content still "cannot be used alongside a non-Google map" and that Places UI Kit is the only exception. The current verbatim wording is **UNCONFIRMED**, but nothing suggests it got looser.
- **Section 3.2.3(e) of the main [Terms of Service](https://cloud.google.com/maps-platform/terms):** its "No Use With Non-Google Maps" clause was not readable verbatim (**UNCONFIRMED** text). According to a search summary, it gives "displaying or using Places content on a non-Google Map" as an example.

**Commercial use on the free tier:** Yes. Free caps are per SKU on a normal billing account.

**Data and US chain coverage:** Google's own data. The best available, including suburbs.

**Rate limits:** per API method per project, per minute ([usage and billing](https://developers.google.com/maps/documentation/places/web-service/usage-and-billing)). Not a constraint at these volumes.

### 2.2 Apple Maps Server API

- **Free tier:** "up to 25,000 service calls per day per team between Apple Maps Server API and MapKit JS"; above that you get HTTP 429, and increases are by request and "not guaranteed" ([Apple Maps Server API docs](https://developer.apple.com/documentation/applemapsserverapi), [forum thread](https://developer.apple.com/forums/thread/834089), via search, read 2026-12-06). There is no paid tier.
- **Requires the $99/yr Apple Developer Program.** This is **UNCONFIRMED** from the docs, which did not render, but the terms live in the Developer Program License Agreement, so a membership is effectively needed.
- **Endpoints:** geocoding, search and ETA ([developer.apple.com/maps](https://developer.apple.com/maps/)). There is no true matrix endpoint. A 7×7 matrix would take about 7 ETA calls if each allows ~10 destinations (**UNCONFIRMED** limit).
- **Cost per search:** about 3 search + 2 geocode + 7 ETA = 12 calls, so **~2,083 searches a day (~62,000 a month) free**, plus $8.25 a month for the membership.

**Terms** ([Developer Program License Agreement, Attachment 6](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/), read 2026-12-06; the agreement date was not visible):

> **§2.4** "…when displaying it on a map, You agree that it will be displayed only on an Apple map provided through the Apple Maps Service." … "You may not surface Map Data within Your Application, website, or web application without displaying the corresponding Apple map."
> **§2.5** "Map Data may not be cached, pre-fetched, or stored … other than on a temporary and limited basis solely as necessary."
> **§1.2** names "fleet management (including dispatch), asset tracking, enterprise route optimization" among restricted uses (read the full clause in context; it is worded around MapKit JS on non-Apple hardware).
> **§2.6** No fees may be charged to end users "solely for access to or use of the Apple Maps Service."

**What this means for you:**

- **Apple Maps link:** fine, since you would also have to show an Apple map.
- **Google Maps link:** a clear breach of §2.4.
- **Fit:** it fails two of your constraints, the $99 fee and Android. Apple Maps on the web supports desktop Safari, Edge, Chrome and Firefox, and iPhone since 2025, but **Android is not listed** ([Apple support 120585](https://support.apple.com/120585), [MacRumors 2025-04](https://www.macrumors.com/2025/04/09/maps-on-web-iphone)).
- **Not recommended.**

**Data:** Apple's own, with good US coverage.

### 2.3 Mapbox

**Pricing** ([mapbox.com/pricing](https://www.mapbox.com/pricing), page dated 2026-11-10, read 2026-12-06):

| Product | Free / month | Paid per 1,000 |
|---|---|---|
| Search Box, per request (introductory rate that pay-as-you-go accounts are "billed at … today") | 50,000 | $1.00 → $0.85 → $0.70 |
| Search Box, sessions | 500 | $3.00 → … |
| Temporary Geocoding | 100,000 | $0.75 → $0.60 → $0.45 |
| Permanent Geocoding | none | $5.00 → $4.00 |
| Matrix (per element) | 100,000 | $2.00 → $1.60 → $1.20 |

- **Cost per search:** 49×$0.002 + 3×$0.001 + 2×$0.00075 = **$0.10**, or **$0.077** at 36 elements.
- **Free searches:** **~2,040 a month**, or 2,777 at 36 elements (the matrix runs out first).
- **Rate limits:** Matrix allows 25 coordinates per request and 60 requests a minute ([Matrix docs](https://docs.mapbox.com/api/navigation/matrix/)). Search Box is 10 requests a second (from a search summary, **UNCONFIRMED** verbatim).

**Terms:**

- **Geocoding:** the docs say "You may only use responses from the Geocoding API in conjunction with a Mapbox map." This line came from a page summary, not verbatim text, so it is **UNCONFIRMED** ([Geocoding docs](https://docs.mapbox.com/api/search/geocoding/)). Also, verbatim: "Temporary results are not allowed to be cached".
- **Search Box:** data is "only available for temporary use" (summary, **UNCONFIRMED**).
- **Matrix:** the Matrix docs have **no** map restriction.
- **Product Terms:** the [Product Terms PDF (2026-10-20)](https://www.mapbox.com/legal/product-terms) could not be read, so the binding wording is **UNCONFIRMED**.
- **Bottom line:** POI and geocoding results going into a Google or Apple link is very likely a breach. Mapbox **Matrix only**, with another provider for POI, may be clean (**UNCONFIRMED**).

**Commercial use on the free tier:** yes (pay-as-you-go). **Data:** Mapbox's own POI data plus partners; US coverage is good but likely behind Google.

### 2.4 HERE

- **Geocode and reverse geocode:** 30,000 transactions a month free, then **$0.83 per 1,000** ([HERE Base Plan](https://developers.here.com/plans), via search, read 2026-12-06).
- **Free developer plan:** a "Limited" plan with 1,000 free requests a day and no credit card ([developer.here.com/pricing](https://developer.here.com/pricing), via search).
- **Discover (POI) price, Matrix free tier and Matrix billing unit:** **UNCONFIRMED**. A third-party aggregator claims 2,500 free matrix transactions a month, and HERE documents its matrix transaction formula separately ([HERE KB](https://docs.here.com/here-kb/docs/billing-understand-transaction-calculation-for-matrix-routing)). here.com returned 403 to automated reads.
- **Terms on non-HERE maps and caching:** **UNCONFIRMED** (legal.here.com returned 403).
- **Data:** HERE's own, with strong US POI coverage.
- **Verdict:** can't be scored without the terms. Worth a manual look only if OpenStreetMap coverage disappoints.

### 2.5 TomTom

Free monthly allowances from the [TomTom pricing overview](https://docs.tomtom.com/pricing), read 2026-12-06 ("no credit card needed"):

- Search API (legacy): 2,500
- Places Search Details / Discover: 5,000
- Geocoding: 20,000
- Matrix Routing: 2,500

**Matrix:** billing is "based on the number of matrix origins and destinations" ([Discounted Transaction Billing](https://docs.tomtom.com/matrix-routing-v2-api/documentation/discounted-transaction-billing)). The search snippet showed "$2.50* per 1,000" for submissions, with an unexplained asterisk (**UNCONFIRMED**). If billing is per element, the free tier covers only **~51 searches a month**, and paid searches cost ~$0.12 each in matrix alone.

**Terms:** [TomTom terms](https://docs.tomtom.com/legal/terms-and-conditions) returned navigation only, so any non-TomTom map clause is **UNCONFIRMED**.

**Verdict:** a small free tier and an expensive matrix. Not competitive.

### 2.6 Geoapify (OpenStreetMap)

**Pricing** ([geoapify.com/pricing](https://www.geoapify.com/pricing), read 2026-12-06). All plans are billed monthly.

| Plan | Credits / day | $/month | Rate limit |
|---|---|---|---|
| Free | 3,000 | 0 | 5 req/s |
| API 10 | 10,000 | 59 | 12 req/s |
| API 25 | 25,000 | 109 | 15 req/s |
| API 50 | 50,000 | 179 | 20 req/s |
| API 100 | 100,000 | 299 | 25 req/s |
| API 250 | 250,000 | 609 | 30 req/s |

- **Limits are soft:** "In general, we do not throttle when you go over the limits."
- **Credits** ([Places](https://apidocs.geoapify.com/docs/places/), [Geocoding](https://apidocs.geoapify.com/docs/geocoding/), [Route Matrix](https://apidocs.geoapify.com/docs/route-matrix/)):
  - Places: "every 20 places costing 1 credit".
  - Geocoding: 1 credit per request.
  - Matrix: `max(sources, targets) × min(sources, targets, 10)`, up to 1,000 pairs per request.
- **Cost per search:** 3 + 2 + 49 = **54 credits**, or **41** at 36 elements. That gives **55–73 free searches a day (~1,670–2,190 a month)**.
  - API 10 covers ~240 searches a day (~7,300 a month).
  - With self-hosted routing, a search costs **5 credits**, so the free plan alone covers ~600 searches a day.
- **Commercial use on the free plan:** the pricing FAQ says "Yes. You can use the Free plan for commercial websites, apps, and business projects, including in production … provide the required Geoapify and data-source attribution." The older [Terms (v5, 2024-02-02)](https://www.geoapify.com/term-and-conditions) say production use comes "with some limitations. Please contact us for details". The FAQ is more recent and more explicit, but confirm with Geoapify.
- **Map restriction:** **none found.** The terms only require attribution: "you must always provide OpenStreetMap attribution" and "Geoapify attribution is mandatory when using Free subscription plan." The docs sidebar says "Cache/store results with no limits." Splitting usage across accounts is banned. **Clean for both Google and Apple links.**
- **Data:** OpenStreetMap. Places supports a `name` filter (example `name=Starbucks`) plus categories such as `commercial.supermarket` and `commercial.department_store`.
  - Whether "Target" matches by exact or partial name is **UNCONFIRMED**, so test it.
  - Whether `categories` is required is **UNCONFIRMED**.
  - The Geocoding API with a bias point is an alternative way to search by store name.

### 2.7 Foursquare Places API

- **Pro endpoints (Place Search):** **$15 per 1,000** for 501–100k calls, then $12 and $9 ([foursquare.com/pricing](https://foursquare.com/pricing/), read 2026-12-06).
- **Free allowance: conflicting.** The tier table says 0–500 calls are free, while marketing copy on the same page says "up to 10,000 free calls on Pro endpoints" (**UNCONFIRMED**).
- **Cost per search:** POI only, 3 × $0.015 = **$0.045**. Geocoding and the matrix need another provider. That is 166 or 3,333 free searches a month, depending on which free figure is right.
- **Terms:** no third-party-map restriction found.
  - **Caching:** pay-as-you-go accounts get **no caching** of anything except IDs ([Usage Guidelines](https://developer.foursquare.com/docs/usage-guidelines), via search).
  - **Attribution:** "Powered by Foursquare" on screens showing Places data ([Data Authorization Agreement](https://foursquare.com/legal/terms/eula/), via search).
  - The API terms URL returned 404, so the full text is **UNCONFIRMED**.
- **Data:** Foursquare's own, with good US chain coverage.
- **Verdict:** at scale (c), POI alone would cost ~$3,900 a month. Not competitive.

### 2.8 OpenRouteService (HeiGIT, hosted)

- **Quotas:**
  - Directions: "default limit of 2000 requests per day" and 40 a minute ([ORS FAQ](https://giscience.github.io/openrouteservice/frequently-asked-questions), read 2026-12-06).
  - Matrix: an older plans snapshot shows **500 a day / 40 a minute** ([openrouteservice.org/plans](https://openrouteservice.org/plans/), via search). The current [plans page](https://account.heigit.org/info/plans) did not render (**UNCONFIRMED**).
- **Request limits:** a matrix request can hold up to "3.500 (e.g. 50 x 50)" locations, and **POI search radius is at most 2 km** ([hosted restrictions](https://giscience.github.io/openrouteservice/hosted-api-restrictions)). That radius makes ORS POI search useless for finding branches.
- **Cost per search:** 1 matrix request, so **~500 searches a day (~15,000 a month) free**, if the old quota still holds.
- **Commercial use, attribution and terms:** **UNCONFIRMED** ([ToS](https://account.heigit.org/info/tos) did not render). Each key belongs to one person and must not be used client-side.
- **Data:** OpenStreetMap, no traffic. Your current Google setup is also traffic-unaware, so results are comparable.
- **Verdict:** a good free matrix for (a) and (b) if commercial use is allowed. Not something to depend on at (c).

### 2.9 Stadia Maps

**Pricing** ([stadiamaps.com/pricing](https://stadiamaps.com/pricing/), [limits](https://docs.stadiamaps.com/limits/), read 2026-12-06):

| Plan | $/month | Credits / month | Extra | Commercial |
|---|---|---|---|---|
| Free | 0 | 200,000 | none (429) | **not allowed** |
| Starter | 20 | 1,000,000 | $0.03 / 1k credits | allowed |
| Standard | 80 | 7,500,000 | $0.02 / 1k | allowed |
| Professional | 250 | 25,000,000 | $0.015 / 1k | allowed |

- **Credits:** geocoding and search cost 20 per request. The Time/Distance Matrix costs **10 per element**, with up to 625 elements (Standard) or 10,000 (Professional).
- **Cost per search:** 5×20 + 49×10 = **590 credits**, or **460** at 36 elements.
  - Starter covers ~1,700–2,170 searches a month.
  - Each extra search costs ~$0.014–0.018.
- **Terms** ([ToS, effective 2026-11-09](https://stadiamaps.com/terms-of-service/)):
  - **No clause found about non-Stadia maps.** §8 bans "using any of our data to improve competing map, routing, or traffic services" and bans server-side caching.
  - Persistent storage of geocoding results "requires a Standard plan or higher."
  - §13: "You may use our Services as part of your own commercial products with some limitations."
  - **Clean for links**, as far as I could find.
- **Data:** the geocoder draws on several sources, including **Foursquare OS Places** ([sources](https://docs.stadiamaps.com/geocoding-search-autocomplete/sources/)), plus OpenStreetMap and others. Chain-search quality is **UNCONFIRMED**, so test it.

### 2.10 LocationIQ

- **Free plan:** 5,000 requests a day, 2 per second and 60 per minute. Commercial use is "limited" and needs a backlink ([pricing](https://locationiq.com/pricing), read 2026-12-06).
- **Paid plans:** Developer is $100 a month for 25,000 a day. Startup is $200 a month for 60,000 a day.
- **Caching:** "You can store response data forever. If you have a free account, you can cache … for upto 48 hours" ([ToS, updated 2026-03-31](https://locationiq.com/tos)).
- **Terms:** no map-display restriction.
- **Data:** OpenStreetMap.
- **Gaps:** whether there is a Matrix or Nearby-POI endpoint is **UNCONFIRMED** (neither is on the pricing page). Good as a free **geocoder**, unproven for the rest.

### 2.11 Radar

- **No free tier:** "No, Radar doesn't offer a free tier." Plans are quoted annual contracts ([radar.com/pricing](https://radar.com/pricing), read 2026-12-06).
- **List prices:** Core Maps (geocoding and matrix) from **$0.50 per 1,000**, with the matrix billed per element. Places search from **$2.00 per 1,000**.
- **Cost per search:** 3×$0.002 + 2×$0.0005 + 49×$0.0005 = **$0.032**, or **$0.025** at 36 elements. The minimum contract size is **UNCONFIRMED**.
- **Request limits:** the matrix allows up to 625 routes per request at 10 req/s ([routing docs](https://docs.radar.com/api/routing.md)).
- **Chain filter:** `chains=starbucks` style filtering, which is an excellent fit ([search docs](https://docs.radar.com/api/search.md)).
- **Terms** ([radar.com/terms, updated 2023-05-24](https://radar.com/terms)):
  - §2(f): "Maps that use Radar map designs, data or software must display the Radar logo and text attribution."
  - §2(d)(iii): no storing place or geocode data "for more than thirty (30) days."
  - No explicit ban on other maps, but the attribution rule is awkward when the output is a Google or Apple link.
- **Data:** source not stated.

### 2.12 Open POI datasets: Overture Maps and Foursquare OS Places

- **Overture Maps places:** "published under the CDLA Permissive 2.0 and Apache 2.0 licenses. It contains no OpenStreetMap data", so there is no share-alike obligation ([Places guide](https://docs.overturemaps.org/guides/places), read 2026-12-06).
  - About 61 million records come from Meta and 3.6 million from Foursquare (November 2026 release).
  - The schema changed in September 2026 (`categories` was replaced by `basic_category` / `taxonomy`).
  - A brand field exists in the schema, but that was **not re-verified today**.
- **Foursquare OS Places:** Apache 2.0, updated monthly, 100M+ POIs ([announcement](https://foursquare.com/resources/blog/products/foursquare-open-source-places-a-new-foundational-dataset-for-the-geospatial-community/), [Hugging Face](https://huggingface.co/datasets/foursquare/fsq-os-places), latest path dated 2026-01-12). Access is now gated, and the Hugging Face page lists a "Non-Commercial Categories Table" that I did not check (**UNCONFIRMED** effect).
- **Cost per search:** $0. You build a branch table for the chains you support (for example every US Target, Kroger and Meijer) and keep it in Firestore or Postgres. That is likely tens of thousands of rows for the top chains, so reads cost pennies.
- **Map restriction:** none (open licences, attribution only). **Clean.**
- **Downsides:**
  - Monthly freshness, so new stores and closures lag.
  - Only stores you index are covered, so you need a fallback for non-chain names.
  - You need a build pipeline, for example DuckDB over Parquet.

### 2.13 Self-hosted OSRM or Valhalla (OpenStreetMap routing)

- **Cost per search:** $0. Matrix size is irrelevant, so the 7×7 can stay.
- **OSRM:**
  - The full-planet car profile needs about **123 GiB RAM** to preprocess ([OSRM wiki](https://github.com/Project-OSRM/osrm-backend/wiki/Disk-and-Memory-Requirements), read 2026-12-06).
  - A community report says serving North America takes about **24 GB** RAM and preprocessing needs **64 GB+** ([gist, undated](https://gist.github.com/akiatoji/42c04598535e823637ba18a54747fca5)).
  - An Ohio-only or Midwest extract fits on a small VM of 2–8 GB. That figure is my estimate and **UNCONFIRMED**.
- **Valhalla:** uses disk tiles with bounded memory, so it is cheaper to host for the whole US. No firm RAM figure was found ([Valhalla](https://github.com/valhalla/valhalla)).
- **Hosting cost:**
  - Ohio-only: **~$10–30 a month**.
  - US-wide: **~$60–200 a month** for a 32 GB+ VM, plus a one-off larger machine for each monthly rebuild.
  - These are **UNCONFIRMED** estimates, since I did not price VMs today.
- **No traffic data**, which is the same as your current `TRAFFIC_UNAWARE` setting.
- **Licence:** ODbL attribution ("© OpenStreetMap contributors"). No map restriction. **Clean.**
- **Public demo servers** (router.project-osrm.org, public Overpass and Nominatim) are not for production use. The public Overpass server was at capacity during this research.

---

## 3. Summary comparison

All costs are at the brief's pattern. "Link-clean" means no clause found that blocks passing results to a Google Maps or Apple Maps link.

| Provider | Cost / search (49 → 36 el.) | Free searches / mo | Google link | Apple link | Commercial on free | US chain data | Key unconfirmed |
|---|---|---|---|---|---|---|---|
| Google (as built) | $0.35–0.41 | 204 | ✅ | ❌ §5.3/12.3 | ✅ | Best | current ToS wording |
| Google (cost-cut) | $0.205 | 277 | ✅ | ❌ | ✅ | Best (no closed filter) | `rankPreference` with IDs-only |
| Apple Server API | $99/yr flat | ~62,000 | ❌ §2.4 | ✅ | needs $99 | Very good | quota, ETA size |
| Mapbox | $0.10 → $0.077 | 2,040 → 2,777 | ❌ likely | ❌ likely | ✅ | Good | Product Terms PDF |
| HERE | ? | ? | ? | ? | ? | Very good | almost everything |
| TomTom | ≥$0.12 | ~51 | ? | ? | ✅ | Good | billing unit, terms |
| **Geoapify** | ~$0.006 at scale | 1,670 → 2,190 | ✅ | ✅ | ✅ (FAQ) | OSM (good, §6) | `name` matching |
| Foursquare | $0.045 (POI only) | 166 or 3,333 | ✅ | ✅ | ✅ | Very good | free allowance, terms |
| ORS hosted | $0 | ~15,000 (matrix) | ✅ | ✅ | ? | OSM | quota, commercial |
| **Stadia** | ~$0.014–0.018 | 339 (non-commercial) | ✅ | ✅ | ❌ (Starter $20 ✅) | OSM + FSQ OS | chain quality |
| LocationIQ | ? | 5,000 req/day | ✅ | ✅ | limited | OSM | matrix, POI |
| Radar | $0.032 → $0.025 | none | ⚠️ attribution | ⚠️ | no free tier | Good (chain filter) | minimum contract |
| Overture / FSQ OS | $0 | unlimited | ✅ | ✅ | ✅ | Good, monthly | brand field quality |
| Self-host OSRM/Valhalla | $0 + VM | unlimited | ✅ | ✅ | ✅ | n/a (routing) | VM sizing |

### 3.1 Terms risk and how likely enforcement is

This section is my judgment. None of it is confirmed by a source.

- **Google data → Google Maps link:** no realistic risk. It is the intended use.
- **Google data → Apple Maps link:** a clear breach of §5.3/12.3. Google's enforcement in practice is mostly automated (quotas and billing). Terms violations at small apps are usually handled by notice or API key suspension, not legal action, and I found no public case about link-outs.
  - **Downside if it happens:** suspension could stop the whole app, because Places and Routes power every search. If you go this way, keep the Maps Platform billing project separate from the Firebase project, so a suspension cannot touch Auth or Firestore. Whether Google ever suspends across projects is **UNCONFIRMED**.
  - **Likelihood:** low, and higher once you are visible or growing.
- **Mapbox POI → links:** similar. Mapbox enforces by token revocation, and the likelihood is low to medium.
- **Apple data → Google link:** a breach, and moot for you anyway.
- **OpenStreetMap-based data (Geoapify, Stadia, ORS, OSRM, Overture) → either link:** clean. Show the attribution ("© OpenStreetMap contributors", plus "Powered by Geoapify" on Geoapify's free plan) on the results screen.
- **Mixing:** if you use Google only to *search* (IDs-only) and OpenStreetMap routing to compute drive times, the final link should go to **Google Maps only**. Feeding Google coordinates into a non-Google router is not the "non-Google map" case, but it is a grey area, and I did not find a clause on it (**UNCONFIRMED**).

---

## 4. Mixes worth considering

1. **Geoapify everything, with the 36-element matrix.** Lowest effort, clean terms, $0 up to ~2,000 searches a month.
2. **Geoapify search and geocoding + self-hosted OSRM.** 5 credits per search, so the free plan covers ~18,000 searches a month and API 25 ($109) covers ~150,000. Add the VM cost.
3. **Self-built chain index (Overture + OSM) + self-hosted OSRM + Geoapify fallback.** Cheapest at (c) but the most work: monthly rebuilds of both the index and the graph.
4. **Google IDs-only search + Place Details Essentials (cached 30 days) + ORS or self-hosted OSRM matrix.** Keeps Google's store quality at about $0.04 per search before caching. Google Maps link only.
5. **Stadia for everything.** One vendor and one bill, no ops, clean terms. $20–760 a month across the three scales.
6. **Geocoding alone** can come from a cheap source in any mix: LocationIQ free (5,000 a day), Geoapify (1 credit) or Google Place Details Essentials. The start point is often GPS coordinates, and the end is often the saved home, so geocoding volume is usually below 2 per search.

---

## 5. Recommendations with monthly costs

Assumptions: every user uses all 20 searches with 3 stops, which is the worst case, so real costs will be lower. "Max" volume is (a) ≤ 200, (b) 2,000 and (c) 100,000 searches a month (about 3,300 a day on average).

### (a) Just you (≤ ~200 searches/month)

| # | Setup | Monthly cost |
|---|---|---|
| 1 | **Keep Google**, add the 36-element split (free up to 277 searches) | **$0** |
| 2 | Geoapify free plan (Google and Apple links both clean) | $0 |
| 3 | Google search + ORS hosted matrix | $0 |

### (b) 100 users × 20 = 2,000 searches/month

| # | Setup | Monthly cost |
|---|---|---|
| 1 | **Geoapify** for search, geocoding and the 36-element matrix. That is 41 credits per search, ~67 searches a day on average against 73 free; limits are soft, and you can step up to API 10 if peaks run over | **$0–59** |
| 2 | **Stadia Starter** for everything (920k credits a month, inside the 1M included) | **~$20–25** |
| 3 | Google cost-cut search + self-hosted OSRM (Ohio/Midwest VM). Place Details: 2,000 × ≤8 = 16k, of which 6k are billable (≈ $30), and caching cuts that further | **~$15–60** (VM UNCONFIRMED) |

For comparison, cost-cut Google alone (no self-hosting) is 62,000 billable elements ≈ **$310**. Google as built is ≈ **$470–600**: $440 of matrix, plus $32–160 of Text Search depending on whether endpoints go through Geocoding or Text Search Pro.

### (c) 5,000 users × 20 = 100,000 searches/month

| # | Setup | Monthly cost |
|---|---|---|
| 1 | **Geoapify for search and geocoding** (5 credits per search ≈ 16.7k credits a day, so API 25 at $109, or API 50 at $179 for peaks) **+ self-hosted OSRM or Valhalla** for the US (~$60–200 VM) | **~$170–380** |
| 2 | **Stadia Professional** for everything (46–59M credits) | **~$565–760** |
| 3 | Self-built Overture/OSM chain index + self-hosted routing + Geoapify free or API 10 as fallback for non-chain names | **~$80–260** (most build work) |

For comparison at (c):

- **Geoapify everything:** 41 credits per search ≈ 137k credits a day, so API 250 at **$609**.
- **Mapbox:** ≈ **$5,000**, and its terms block the links.
- **Cost-cut Google:** ≈ **$9,500**.
- **Google as built:** ≈ **$22,000**. That is about $9,400 of matrix plus about $13,300 for 500k Text Search Pro calls.

### Top pick

**Geoapify now, and self-hosted OSRM once you pass ~2,000 searches a month.** It is the cheapest clean option at every stage, its free plan explicitly allows commercial use, the data is OpenStreetMap (strong for big US chains, see §6), and both the Google Maps and Apple Maps links are allowed. Stadia is the backup if Geoapify's name matching turns out weak.

**Before switching, run the comparison test in §7.4.** Do it on the Hilliard/Columbus list, and especially check how Geoapify matches names like "Target" and "Whole Foods".

---

## 6. Store coverage check (OpenStreetMap, live query)

I ran an Overpass query on 2026-12-06 for objects tagged `brand` in the set {Target, Whole Foods Market, Kroger, Costco, Walmart, Meijer, ALDI, Giant Eagle}, within **30 km of downtown Columbus** (39.9934, −83.0730). Counts, keeping only shop-tagged objects:

| Brand | OSM `shop` type | Count |
|---|---|---|
| Kroger | supermarket | 42 |
| Giant Eagle | supermarket | 17 |
| Target | department_store | 14 |
| ALDI | supermarket | 14 |
| Walmart | supermarket / department_store (+4 garden centres) | 13 |
| Meijer | supermarket (+7 "convenience" = Meijer Express fuel) | 8 |
| Costco | wholesale (+1 tyres) | 3 |
| Whole Foods Market | supermarket | 3 |

**How to read it:**

- These numbers fit what I would expect for the Columbus metro, but I did **not** check them against each chain's store locator (**UNCONFIRMED** completeness).
- **Brand tags matter:** big chains carry consistent `brand` and `brand:wikidata` tags in OSM (from the name-suggestion-index), which suits a "store name → brand" lookup.
- **Filter by shop type:** fuel stations, tire centres and garden centres share the brand, so filter by `shop` type (for example, drop Meijer `convenience` and Costco `tyres` entries).
- **Hilliard not checked separately:** a second query limited to Hilliard (12 km) failed because the public Overpass server was overloaded.

---

## 7. What would change in this repo (outline only, nothing changed)

### 7.1 One interface per job

Add a `functions/src/providers/` folder:

```ts
// providers/types.ts
export interface ProviderPlace {
  provider: "google" | "geoapify" | "stadia" | "overture";
  id: string;                 // provider-scoped ID
  google_place_id?: string;   // only when the provider is Google
  name: string;
  address: string;
  location: LatLng | null;    // null only for Google IDs-only results
  business_status: string | null;
}

export interface PlaceSearchProvider {
  resolve_place(text: string): Promise<ProviderPlace | null>;
  search_branches(query: string, page_size: number, bias: LocationBias): Promise<ProviderPlace[]>;
}

export type MatrixPoint = { lat: number; lng: number; google_place_id?: string };

export interface MatrixProvider {
  /** Returns costs for exactly the requested pairs; one provider may split into several HTTP calls. */
  compute(blocks: MatrixBlock[]): Promise<Map<string, LegCost | null>>;
}
```

- **Adapters:** `google_places.ts` and `google_routes.ts` become `providers/google_*.ts`. Add `providers/geoapify.ts`, `providers/stadia.ts` and `providers/osrm.ts` (OSRM `/table/v1/driving/...?sources=&destinations=`).
- **Factory:** `providers/index.ts` exports `make_place_provider(config, secrets)` and `make_matrix_provider(...)`, chosen by constants in `config.ts` (`PLACE_PROVIDER`, `MATRIX_PROVIDER`, `GEOCODE_PROVIDER`). This lets you mix providers, for example Geoapify search with OSRM matrix.
- **HTTP layer:** `google_http.ts` becomes a generic `http_json.ts` with a `ProviderApiError`, which `to_https_error` in `index.ts` maps the way it maps `GoogleApiError` today.

### 7.2 File-by-file changes

| File | Change |
|---|---|
| `functions/src/config.ts` | Provider choice constants, per-provider URLs, timeouts and attribution strings. Update the cost notes. Raise `FREE_SEARCHES_PER_MONTH` from 5 to 20. Revisit `GLOBAL_DAILY_SEARCH_CAP` (150) per provider. |
| `functions/src/index.ts` | Use the factories instead of direct Google imports. Build matrix blocks with a new `matrix_plan.ts`. Declare new secrets. |
| **new** `functions/src/matrix_plan.ts` | Pure function: (stops, branches, keep_order) → list of `{origins, destinations}` blocks covering only useful pairs (36 / 16 / 4 / 12 elements), plus a key-mapping helper. |
| `functions/src/matrix_parsing.ts` | Key by node ID instead of (origin index, destination index), so results from several blocks merge cleanly. |
| `functions/src/branch_selection.ts` | Handle `location: null` (Google IDs-only) by keeping provider order. |
| `functions/src/types.ts` | `Place` becomes `ProviderPlace`. `StopInOrder.place_id` becomes optional or provider-scoped. `RouteResult` gains `attribution: string[]`. |
| `functions/src/maps_link.ts` | Make `place_id` optional and send `*_place_id` only for Google IDs. Otherwise use name + address text. |
| **new** `functions/src/apple_maps_link.ts` | `https://maps.apple.com/directions?source=…&destination=…&waypoint=…&waypoint=…&mode=driving` ([Apple unified Maps URLs](https://developer.apple.com/documentation/mapkit/unified-map-urls.md), read 2026-12-06: repeated `waypoint` parameter, iOS 18.4+; the waypoint limit is **UNCONFIRMED**). |
| `web/src/main.ts` (lines ~117, ~286) | The saved home stores a **Google `place_id`** in localStorage. Change it to `{label, lat, lng, provider, id}`, and migrate or drop old entries. |
| `web/src/firebase_client.ts` | Mirror the type changes (`EndInput`, `stops_in_order`, `attribution`, optional `apple_maps_url`). |
| `web/src/ui.ts` | Show attribution text on the results screen ("© OpenStreetMap contributors", "Powered by Geoapify"). Add an "Open in Apple Maps" button. |
| `firestore.rules` / new collection | Optional `place_cache/{provider_id}` with a TTL field (30 days for Google lat/lng). Server-only, so clients are denied. Add a Firestore TTL policy. |
| `README.md` | Provider setup, secrets and attribution duties. |
| **new** `infra/osrm/` | Dockerfile plus a build script (download the Geofabrik extract → `osrm-extract` / `osrm-partition` / `osrm-customize`), and deploy notes for a VM or Cloud Run. Cold starts loading a large graph make scale-to-zero a poor fit (**UNCONFIRMED**). |

### 7.3 New secrets and params

- `GEOAPIFY_API_KEY` (secret), or `STADIA_API_KEY`.
- `OSRM_BASE_URL` (param). If the router is on Cloud Run with IAM, the function calls it with a Google-signed ID token, so it needs no extra secret. On a plain VM, add an `OSRM_AUTH_TOKEN` secret and check it in a reverse proxy.
- Keep `GOOGLE_MAPS_API_KEY` for the fallback.

### 7.4 New tests

- **`matrix_plan.test.ts`:** block shapes and element counts for 0–3 stops, with and without `keep_order`. Check that every pair the optimizer asks for is covered, and that merged results equal a full 7×7 on a fixture.
- **Provider contract suite** (`test/providers/contract.ts`): one shared set of expectations run against each adapter with `fetch` mocked and recorded fixtures (`test/fixtures/geoapify/*.json`, `osrm/*.json`, `google/*.json`). Cover the empty result, closed business, missing location, HTTP 429/5xx mapped to `ProviderApiError`, and timeout.
- **`apple_maps_link.test.ts`:** encoding, waypoint order, and coordinates vs addresses.
- **`maps_link.test.ts`:** extend it for links without place IDs.
- **Manual comparison script** (`functions/scripts/compare_providers.ts`, not in CI): runs a fixed Hilliard/Columbus test set through each provider and prints the chosen branches, total minutes and miles, and the difference from Google. This is the go/no-go check for switching. Suggested trips:
  1. Hilliard → Target + Kroger + Costco → Dublin
  2. Downtown Columbus → Whole Foods + Meijer → Hilliard
  3. Grove City → Walmart + Target + Kroger → Westerville

---

## 8. Sources (all read 2026-12-06)

- Google:
  - [pricing list](https://developers.google.com/maps/billing-and-pricing/pricing)
  - [Text Search](https://developers.google.com/maps/documentation/places/web-service/text-search)
  - [data fields](https://developers.google.com/maps/documentation/places/web-service/data-fields)
  - [Places usage and billing](https://developers.google.com/maps/documentation/places/web-service/usage-and-billing)
  - [Places SKU details](https://developers.google.com/maps/billing-and-pricing/sku-details/places)
  - [Places policies](https://developers.google.com/maps/documentation/places/web-service/policies)
  - [Routes policies](https://developers.google.com/maps/documentation/routes/policies)
  - [Routes usage and billing](https://developers.google.com/maps/documentation/routes/usage-and-billing)
  - [Maps URLs](https://developers.google.com/maps/documentation/urls/get-started)
  - [Service Specific Terms (archive 2023-08-28)](https://cloud.google.com/maps-platform/terms/maps-service-terms/index-20230828)
  - [current Service Specific Terms (not machine-readable)](https://cloud.google.com/maps-platform/terms/maps-service-terms)
  - [Terms of Service (not machine-readable)](https://cloud.google.com/maps-platform/terms)
- Apple:
  - [Maps Server API](https://developer.apple.com/documentation/applemapsserverapi)
  - [developer.apple.com/maps](https://developer.apple.com/maps/)
  - [Developer Program License Agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/)
  - [quota forum thread](https://developer.apple.com/forums/thread/834089)
  - [unified Maps URLs](https://developer.apple.com/documentation/mapkit/unified-map-urls.md)
  - [Maps on the web browsers](https://support.apple.com/120585)
  - [MacRumors iPhone web support](https://www.macrumors.com/2025/04/09/maps-on-web-iphone)
- Mapbox:
  - [pricing](https://www.mapbox.com/pricing)
  - [Product Terms (PDF, unreadable)](https://www.mapbox.com/legal/product-terms)
  - [ToS](https://www.mapbox.com/legal/tos)
  - [Geocoding docs](https://docs.mapbox.com/api/search/geocoding/)
  - [Search Box docs](https://docs.mapbox.com/api/search/search-box/)
  - [Matrix docs](https://docs.mapbox.com/api/navigation/matrix/)
- HERE:
  - [Base Plan](https://developers.here.com/plans)
  - [developer pricing](https://developer.here.com/pricing)
  - [matrix transactions KB](https://docs.here.com/here-kb/docs/billing-understand-transaction-calculation-for-matrix-routing)
- TomTom:
  - [pricing](https://docs.tomtom.com/pricing)
  - [Matrix v2 intro](https://docs.tomtom.com/matrix-routing-v2-api/documentation/product-information/introduction)
  - [discounted billing](https://docs.tomtom.com/matrix-routing-v2-api/documentation/discounted-transaction-billing)
  - [terms](https://docs.tomtom.com/legal/terms-and-conditions)
- Geoapify:
  - [pricing](https://www.geoapify.com/pricing)
  - [terms](https://www.geoapify.com/term-and-conditions)
  - [Places](https://apidocs.geoapify.com/docs/places/)
  - [Geocoding](https://apidocs.geoapify.com/docs/geocoding/)
  - [Route Matrix](https://apidocs.geoapify.com/docs/route-matrix/)
- Foursquare:
  - [pricing](https://foursquare.com/pricing/)
  - [usage guidelines](https://developer.foursquare.com/docs/usage-guidelines)
  - [Data Authorization Agreement](https://foursquare.com/legal/terms/eula/)
  - [OS Places announcement](https://foursquare.com/resources/blog/products/foursquare-open-source-places-a-new-foundational-dataset-for-the-geospatial-community/)
  - [OS Places on Hugging Face](https://huggingface.co/datasets/foursquare/fsq-os-places)
- OpenRouteService:
  - [FAQ](https://giscience.github.io/openrouteservice/frequently-asked-questions)
  - [hosted restrictions](https://giscience.github.io/openrouteservice/hosted-api-restrictions)
  - [plans](https://openrouteservice.org/plans/)
  - [ToS](https://account.heigit.org/info/tos)
- Stadia:
  - [pricing](https://stadiamaps.com/pricing/)
  - [limits](https://docs.stadiamaps.com/limits/)
  - [ToS](https://stadiamaps.com/terms-of-service/)
  - [geocoder sources](https://docs.stadiamaps.com/geocoding-search-autocomplete/sources/)
- LocationIQ:
  - [pricing](https://locationiq.com/pricing)
  - [ToS](https://locationiq.com/tos)
- Radar:
  - [pricing](https://radar.com/pricing)
  - [routing](https://docs.radar.com/api/routing.md)
  - [search](https://docs.radar.com/api/search.md)
  - [terms](https://radar.com/terms)
- Overture:
  - [Places guide](https://docs.overturemaps.org/guides/places)
  - [Sept 2025 release notes](https://docs.overturemaps.org/blog/2025/09/24/release-notes/)
- OSRM and Valhalla:
  - [OSRM disk and memory](https://github.com/Project-OSRM/osrm-backend/wiki/Disk-and-Memory-Requirements)
  - [NA serving report](https://gist.github.com/akiatoji/42c04598535e823637ba18a54747fca5)
  - [Valhalla](https://github.com/valhalla/valhalla)
- OpenStreetMap coverage test: Overpass API query run 2026-12-06 (§6).
