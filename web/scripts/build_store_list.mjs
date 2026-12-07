// Builds web/src/data/us_stores.json, the autofill's full list of US chains and brands, from
// OpenStreetMap's Name Suggestion Index (https://github.com/osmlab/name-suggestion-index,
// BSD-3-Clause, license copied next to the data file).
//
//   npm run stores               (latest index)
//   npm run stores -- 9.0.20261121   (a specific version)
//
// Keeps brands in store-like categories (shops, restaurants, cafes, fast food, pharmacies,
// banks, gas stations, gyms, cinemas...) whose locations include the US, a US state, or the
// whole world. Each entry is [name, ...other spellings people type].

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSION = process.argv[2] ?? "latest";
const BASE = `https://cdn.jsdelivr.net/npm/name-suggestion-index@${VERSION}`;
const OUT_DIR = join(import.meta.dirname, "..", "src", "data");

const AMENITY = new Set([
  "fast_food", "cafe", "restaurant", "pharmacy", "bank", "fuel", "ice_cream", "car_wash", "car_rental",
  "cinema", "veterinary", "post_office", "bar", "pub", "money_transfer", "dentist", "clinic",
]);
const LEISURE = new Set(["fitness_centre", "sports_centre", "bowling_alley", "amusement_arcade"]);
const OFFICE = new Set(["estate_agent", "insurance", "telecommunication"]);
const MAX_ALIASES = 4;

function wanted(key) {
  const [kind, group, value] = key.split("/");
  if (kind !== "brands" || !value) {
    return false;
  }
  return group === "shop" || (group === "amenity" && AMENITY.has(value)) || (group === "leisure" && LEISURE.has(value)) || (group === "office" && OFFICE.has(value));
}

/** Locations that include the US: the country, a state ("us-oh.geojson"), or the world ("001"). */
function in_us(item) {
  const include = (item.locationSet?.include ?? []).map((code) => String(code).toLowerCase());
  const exclude = (item.locationSet?.exclude ?? []).map((code) => String(code).toLowerCase());
  if (exclude.includes("us")) {
    return false;
  }
  return include.some((code) => code === "us" || code === "001" || code.startsWith("us-") || code === "021" || code === "019");
}

function compact(text) {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
}

/** The store's own name: the name tag, else the brand, else the display name without "(USA)". */
function store_name(item) {
  const tags = item.tags ?? {};
  const name = (tags.name || tags.brand || item.displayName || "").trim();
  return name.replace(/\s*\((?:usa|us|united states)\)\s*$/i, "").trim();
}

const index_response = await fetch(`${BASE}/dist/json/nsi.min.json`);
if (!index_response.ok) {
  throw new Error(`Couldn't download the Name Suggestion Index: HTTP ${index_response.status}`);
}
const { nsi, _meta } = await index_response.json();

const entries = new Map();
for (const [key, group] of Object.entries(nsi)) {
  if (!wanted(key)) {
    continue;
  }
  for (const item of group.items ?? []) {
    if (!in_us(item)) {
      continue;
    }
    const name = store_name(item);
    const key_name = compact(name);
    // Skip names with no Latin letters or digits: nobody types them into a US search box.
    if (key_name.length < 2) {
      continue;
    }
    const entry = entries.get(key_name) ?? { name, aliases: new Map() };
    const candidates = [...(item.matchNames ?? []), ...(name.toLowerCase().startsWith("the ") ? [name.slice(4)] : [])];
    for (const alias of candidates) {
      const alias_key = compact(alias);
      if (alias_key.length >= 2 && alias_key !== key_name && !entry.aliases.has(alias_key)) {
        // Only used for matching, never shown.
        entry.aliases.set(alias_key, alias.trim().toLowerCase());
      }
    }
    entries.set(key_name, entry);
  }
}

const list = [...entries.values()]
  .sort((a, b) => a.name.localeCompare(b.name, "en"))
  .map(({ name, aliases }) => [name, ...[...aliases.values()].slice(0, MAX_ALIASES)]);

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "us_stores.json"), `${JSON.stringify(list)}\n`);

const license_response = await fetch(`${BASE}/LICENSE.md`);
const license = license_response.ok ? await license_response.text() : "";
writeFileSync(
  join(OUT_DIR, "NAME_SUGGESTION_INDEX_LICENSE.txt"),
  `us_stores.json is built from the Name Suggestion Index (https://github.com/osmlab/name-suggestion-index), ${
    _meta?.version ? `version ${_meta.version}` : `version ${VERSION}`
  }, under this license:\n\n${license}`,
);

console.log(`Wrote ${list.length} US stores to src/data/us_stores.json`);
