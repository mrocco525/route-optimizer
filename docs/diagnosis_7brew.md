# Diagnosis: why the 7 Brew stop picked Polaris (Dillmont Drive)

Search: Dec 8 2026, about 9:22 AM EST (14:22 UTC). Start was the current location in Hilliard, OH.
Stops were "7 Brew", "ALDI" and "Giant Eagle", round trip. Provider: `MAP_PROVIDER=geoapify`.

## Verdict

There are two causes, and they stack:

1. **Missing from Geoapify data (main cause).** OpenStreetMap, which Geoapify uses, has only 2
   of the 7 branches that Google lists within the 15 km search circle. The nearest one
   (4266 Cemetery Rd, Hilliard, 1.54 mi) and the next nearest (6252 Sawmill Rd, Dublin, 3.18 mi)
   don't exist in Geoapify under any name or category.
2. **Dropped by the search path (secondary cause).** Even of the 2 branches Geoapify has, the
   app found only the farther one. 7 Brew is tagged as a café (`catering.cafe`). That category
   is not in `GEOAPIFY_BRANCH_CATEGORIES`, so step 1 returns nothing. The geocoding fallback then
   matches the text "7 Brew" literally, so it finds "7-Brew" (Polaris) but not "7 Brew Coffee"
   (N High St, about 1 mi closer in straight-line distance).

These did **not** cause it:

- **Stale cache.** The cache entry was written by this same search, 14:22:57 UTC today.
- **Wrong sort, or too few branches kept.** Only one branch reached `select_branches`, so the
  sort and the limit of 2 never mattered.

ALDI and Giant Eagle worked correctly.

## 1. Start coordinates

The function logs don't record coordinates (by design, see the `reverse_geocode_location` comment
in `index.ts`). The Cloud Logging read through the Firebase CLI also failed repeatedly, and the
gcloud login has expired. The coordinates came from the branch cache instead. On a round trip the
search center is the start (`search_center(start, end)` with `end = start`). The cache stores
that center unrounded:

- **Start: 40.05462005683614, -83.12404220838317** (Hilliard, near Britton Pkwy / I-270)
- Radius: 15,000 m (`MIN_SEARCH_RADIUS_METERS`, because a round trip has no half distance)

All three cache docs for this search carry the same center and were created between 14:22:56 and
14:22:57 UTC, which matches the 9:22 AM search.

## 2. The store-search path for one stop

`route_planner.ts` `find_stop` → `provider.find_branches` (`providers/geoapify_provider.ts`):

1. **Normalize.** `canonical_store_name("7 Brew")` looks the name up in `STORE_ALIASES`
   (`store_aliases.ts`) by `store_key`, which is lowercase with punctuation and spaces removed
   ("7brew"). 7 Brew has no alias, so the name is sent as typed ("7 Brew") and
   `brand_wikidata_for` returns `null`, so there is no brand:wikidata match.
2. **Cache lookup.** The key is `v3__geoapify__7_brew__40.05_-83.12__15000`: the center is rounded
   to 2 decimals and the radius to 1 km. A hit skips everything below.
3. **Step 1, category search.** `GET https://api.geoapify.com/v2/places` with:
   - `name=7 Brew`
   - `categories=` the 16 `commercial.*` categories in `GEOAPIFY_BRANCH_CATEGORIES` (none of them
     `catering`)
   - `filter=circle:-83.12404,40.05462,15000`
   - `bias=proximity:-83.12404,40.05462`
   - `limit=20`

   The results go through `filter_by_name` and then `merge_same_store` (200 m). If anything
   survives, the search returns here.
4. **Step 2, run only if step 1 is empty.** Two requests run in parallel:
   - (a) Geocoding: `GET /v1/geocode/search?text=7 Brew&filter=countrycode:us&bias=proximity:...&limit=5`.
     Results outside 15 km are dropped, then the same name filter and merge run. If this finds
     anything, it wins.
   - (b) Otherwise: the same Places request as step 1, with `categories=commercial` (25 s timeout).
5. **Name filter rule** (`name_matching.ts`). If any place matches **exactly** (by store_key,
   brand or wikidata), only the exact matches are kept, and **whole-word** matches such as
   "7 Brew Coffee" are dropped. Whole-word matches are kept only when there are no exact matches.
6. **Sort and keep.** `select_branches` sorts by straight-line detour (start→branch→start) and keeps
   `BRANCHES_PER_STOP = 2` per stop for the route matrix.

## 3. The same path for "7 Brew", "7-Brew" and "7 Brew Coffee"

These runs used the compiled production modules against the live Geoapify API from the start
point. Distances are straight-line from the start.

| Query → sent as | Step 1 (categories) | Step 2a (geocode, what production uses) | Step 2b (commercial) |
|---|---|---|---|
| "7 Brew" → `7 Brew` | 0 results | **7-Brew, Dillmont Dr 43240, 7.92 mi: exact, SURVIVES, KEPT**; 7 Brew Collier Twp PA 160.85 mi, 7 Brew Bethel Park PA 163.51 mi, 7 Brew Lewiston Downs GA 456.69 mi: all dropped (outside 15 km) | 1487 Brewery 5.92 mi: no match (not run in production because 2a won) |
| "7-Brew" → `7-Brew` | 0 results | the same 4 results, the same outcome (Dillmont kept) | 0 results |
| "7 Brew Coffee" → `7 Brew Coffee` | 0 results | **7 Brew Coffee, N High St 43235, 6.97 mi: exact, SURVIVES, KEPT**; Fishers IN 153.30 mi, Hazlet NJ 472.73 mi, Melbourne FL 839.66 mi, Beverly Hills TX 979.99 mi: dropped | 0 results |

No result in any run had `brand` or `brand:wikidata` set through the geocode path. The cache
holds exactly what the "7 Brew" row produced: one branch, `7-Brew`, Dillmont Drive.

An extra test searched the same name in `categories=catering`, which production doesn't search:

- "7 Brew" → 7 Brew Coffee, N High St, 6.97 mi (whole_word match; it survives because it's the only result)
- "7-Brew" → 7-Brew, Dillmont, 7.92 mi, `brand=7 Brew`, `brand:wikidata=Q131838275` (exact)

So Geoapify's `name` filter is literal about punctuation and extra words: "7 Brew" doesn't return
"7-Brew", and "7-Brew" doesn't return "7 Brew Coffee".

The 14.8 mi in the app is presumably driving distance; the straight-line distance to Dillmont is
7.92 mi.

## 4. Raw Geoapify search, no name filter

These searches used the same circle and bias with `limit=500`.

| Categories | Places in 15 km | 7 Brew entries |
|---|---|---|
| `catering.cafe` | 197 (complete, under the limit) | **2**: "7 Brew Coffee" N High St 6.97 mi (amenity=cafe, no brand tag); "7-Brew" Dillmont 7.92 mi (amenity=cafe, brand 7 Brew, Q131838275) |
| `commercial.food_and_drink` | 101 | 0 |
| `catering.fast_food` | 435 (complete) | 0 |
| `catering` | 500 (hit the limit) | no others |

A further search listed every Geoapify place within 120 m of the two nearest Google branches, in
the catering, commercial, service, building, amenity, parking and office categories:

- **4266 Cemetery Rd, Hilliard:** Wendy's, McDonald's, Sheetz, Speedway, and unnamed buildings
  and parking. No 7 Brew.
- **6252 Sawmill Rd, Dublin:** Five Guys, Qamaria Yemeni Coffee, Paris Banh Mi and others. No 7 Brew.

**Conclusion:** The nearby branches are not in OpenStreetMap at all, not even under another
name.

## 5. The 30-day branch cache

`branch_cache/v3__geoapify__7_brew__40.05_-83.12__15000`:

- created_at: **2026-12-08 14:22:57.529 UTC** (written by this search)
- expires_at: 2027-01-07 14:22:57 UTC (30 days)
- center: 40.05462005683614, -83.12404220838317; radius_m 15000
- branches: one entry, `7-Brew`, Dillmont Drive, Columbus, OH 43240, at 40.1342038, -83.0161536

This was the only `7*` entry in `branch_cache`. Nothing stale was served. However, **this entry
will now return Polaris for 30 days** to any round trip that starts in the same ~1 km cell,
whatever the code does in the meantime.

## 6. Google Places Text Search reference

One call: `places:searchText`, textQuery "7 Brew", locationBias circle at the start with a
15 km radius, pageSize 20. Every result was OPERATIONAL. These are the results within about 12 mi:

| Distance | Name | Address | In Geoapify? |
|---|---|---|---|
| **1.54 mi** | 7 Brew Coffee | 4266 Cemetery Rd, Hilliard 43026 | **No** |
| 3.18 mi | 7 Brew Coffee | 6252 Sawmill Rd, Dublin 43017 | No |
| 6.97 mi | 7 Brew Coffee | 2118 N High St, Columbus 43201 | Yes ("North High Street 43235": wrong ZIP in OSM, same spot); missed by the app |
| 7.30 mi | 7 Brew Coffee | 4087 W Powell Rd, Powell 43065 | No |
| 7.92 mi | 7 Brew Coffee | 8380 N High St, Columbus 43235 | Yes: the "Dillmont Drive" branch the app picked |
| 8.82 mi | 7 Brew Coffee | 1288 Georgesville Rd, Columbus 43228 | No |
| 11.51 mi | 7 Brew Coffee | 6270 Pullman Dr, Lewis Center 43035 | No (outside 15 km anyway) |

The next results were Delaware (17.13 mi), then Lancaster, Springfield and other towns
35–72 mi away.

Google places its branches inside the 15 km circle at 6 locations; Geoapify has 2. Google calls
the chain "7 Brew Coffee", OSM uses both "7-Brew" and "7 Brew Coffee", and users type "7 Brew".

## 7. ALDI and Giant Eagle

Both took the step 1 category path, found 4 branches, and kept the 2 nearest. The results match
the cache entries written at 14:22:56–57 exactly. A wider cross-check (`categories=commercial`,
limit 100) found no closer branch.

- **ALDI:** kept 4489 Cemetery Rd, Hilliard (1.75 mi) and 4664 Sawmill Rd (1.78 mi). Also found:
  Tremont Rd (4.10 mi) and Hilliard-Rome Rd (4.75 mi).
- **Giant Eagle:** kept 4001 Britton Pkwy, Hilliard (1.48 mi) and 4747 Sawmill Rd (1.63 mi). Also
  found: Hayden Run Rd (2.99 mi) and Perimeter Loop Rd, Dublin (3.73 mi).

## Recommended fix (not implemented)

1. **Fall back to Google for named stops that Geoapify covers poorly.** The main cause is missing
   data, so no Geoapify query change can find the Hilliard branch. When Geoapify returns fewer
   than `BRANCHES_PER_STOP` branches for a named stop, or none within a few miles, run one Google
   Places Text Search for that stop (`google_places.ts` already exists). Merge the results, then
   let `select_branches` choose. This costs one billed Text Search only on weak stops, and it
   would have found Cemetery Rd at 1.54 mi.
2. **Search cafés and fast food in step 1.** Add `catering.cafe` and `catering.fast_food` (or
   `catering`) to `GEOAPIFY_BRANCH_CATEGORIES`, and check latency the way the 2026-12-06 test did.
   Coffee chains, and fast food generally, are tagged `amenity=cafe` / `amenity=fast_food`, which
   map to `catering.*` and never `commercial.*`.
3. **Add a 7 Brew alias that covers every spelling.** Add `{ canonical: "7 Brew", wikidata:
   "Q131838275", typed: ["7-brew", "7brew", "7 brew coffee", "seven brew"] }`. The Q-ID is the one
   OSM uses on the Polaris branch; check it on wikidata.org. Because Geoapify's `name` filter is
   literal, the provider should also search the alias spellings ("7 Brew", "7-Brew",
   "7 Brew Coffee"), not only the canonical one. `filter_by_name` should treat any alias spelling
   as an exact match; otherwise an exact "7-Brew" causes "7 Brew Coffee" to be dropped as only a
   whole-word match.
4. **Clear the bad cache entry.** After the fix, delete
   `branch_cache/v3__geoapify__7_brew__40.05_-83.12__15000`, or bump `BRANCH_CACHE_KEY_VERSION`.
   Otherwise this start point gets Polaris until 2027-01-07.
5. (Optional) **Log the chosen branch IDs and the path** for each stop in "Search timing"
   (no coordinates), so the next diagnosis doesn't depend on the cache.

## What was done (2026-12-08)

- **Google fallback** (`places_fallback.ts`). It runs one Text Search when Geoapify finds fewer
  than 2 branches in the circle. It also runs when the nearest branch Geoapify finds is more than
  5 mi from the center; that second trigger was added because, with cafes searched, Geoapify finds
  2 far 7 Brews and the first trigger alone never fires. Results are merged and deduped (100 m)
  with Geoapify's. The fallback is capped by `GOOGLE_PLACES_FALLBACK_PER_DAY` (100), and its
  branches are cached as place ID + coordinates only.
- **Step 1 searches `catering.cafe,catering.fast_food`** as its own parallel request. When they were
  added to the 16 store categories in one request, Geoapify returned no cafes at all.
- **7 Brew alias** with Q131838275 (checked on wikidata.org) and the spellings 7-Brew, 7Brew and
  7 Brew Coffee. Every alias spelling is now an exact match, and the extra literal spellings are
  sent to Geoapify too. The same check across all aliases found T.J. Maxx's problem:
  OpenStreetMap's "TJ Maxx" is not found by "T.J. Maxx", so "TJ Maxx" is now searched too.
- **Cache `v4`**, so this morning's v3 entry is ignored.
- **"Closest we found is X mi away"** note under a stop whose nearest branch is more than 5 mi
  from the center.

Rerun from 40.05462, -83.12404 (round trip, 7 Brew, ALDI, Giant Eagle):

- Route: Giant Eagle (4001 Britton Pkwy) → ALDI (4489 Cemetery Rd) → **7 Brew (4266 Cemetery Rd)**
  → home.
- Time: 20 min, 5.3 mi (Google timing).
- The 7 Brew stop used the fallback: 1 Places Text Search.

