// Maps how people type a chain's name to the name we send to the map provider. Pure.
//
// Geoapify's name filter is literal: "kohls" finds nothing while "Kohl's" finds every Kohl's.
// Typed names are normalized (store_key in providers/name_matching.ts) and looked up here; a
// known chain is sent as its canonical name, anything else is sent as typed.
//
// wikidata is the chain's OpenStreetMap brand:wikidata ID. A place whose brand:wikidata equals
// it is a match even when its name is spelled some other way. IDs checked against wikidata.org
// on 2026-12-06 (7 Brew on 2026-12-08).
//
// Every spelling (canonical and typed) counts as an exact match, so a branch named "7 Brew Coffee"
// is kept next to one named "7-Brew". Geoapify's name filter is a substring match that is literal
// about punctuation ("7 Brew" finds "7 Brew Coffee" but not "7-Brew"; "T.J. Maxx" misses
// OpenStreetMap's "TJ Maxx"), so `search` lists the extra spellings sent to it as well.

import { store_key } from "./providers/name_matching";

export interface StoreAlias {
  /** The name sent to the provider and used for matching. */
  canonical: string;
  wikidata: string | null;
  /** Other ways people type it, besides the canonical name itself. Each is also an exact match. */
  typed: string[];
  /** Extra spellings sent to Geoapify's literal name filter, besides the canonical name. */
  search?: string[];
}

export const STORE_ALIASES: readonly StoreAlias[] = [
  { canonical: "Kohl's", wikidata: "Q967265", typed: ["kohls"] },
  { canonical: "Trader Joe's", wikidata: "Q688825", typed: ["trader joes", "trader joe"] },
  { canonical: "Lowe's", wikidata: "Q1373493", typed: ["lowes", "lowes home improvement"] },
  { canonical: "Sam's Club", wikidata: "Q1972120", typed: ["sams club"] },
  { canonical: "BJ's Wholesale Club", wikidata: "Q4835754", typed: ["bjs", "bjs wholesale", "bjs club"] },
  { canonical: "Macy's", wikidata: "Q629269", typed: ["macys"] },
  { canonical: "Dick's Sporting Goods", wikidata: "Q5272601", typed: ["dicks", "dicks sporting goods"] },
  { canonical: "McDonald's", wikidata: "Q38076", typed: ["mcdonalds", "mc donalds"] },
  { canonical: "Wendy's", wikidata: "Q550258", typed: ["wendys"] },
  { canonical: "Chick-fil-A", wikidata: "Q491516", typed: ["chick fil a", "chik fil a"] },
  // OpenStreetMap spells most Columbus branches "TJ Maxx", which "T.J. Maxx" doesn't find.
  { canonical: "T.J. Maxx", wikidata: "Q10860683", typed: ["tj maxx", "tj max"], search: ["TJ Maxx"] },
  { canonical: "HomeGoods", wikidata: "Q5887941", typed: ["home goods"] },
  { canonical: "Bath & Body Works", wikidata: "Q810773", typed: ["bath and body works"] },
  { canonical: "Barnes & Noble", wikidata: "Q795454", typed: ["barnes and noble"] },
  { canonical: "CVS", wikidata: "Q2078880", typed: ["cvs pharmacy"] },
  { canonical: "Walgreens", wikidata: "Q1591889", typed: ["walgreen"] },
  { canonical: "Walmart", wikidata: "Q483551", typed: ["walmart supercenter", "wal mart supercenter"] },
  {
    canonical: "7 Brew",
    wikidata: "Q131838275",
    typed: ["7-Brew", "7Brew", "7 Brew Coffee", "seven brew"],
    search: ["7-Brew", "7Brew"],
  },
];

const BY_KEY: ReadonlyMap<string, StoreAlias> = new Map(
  STORE_ALIASES.flatMap((alias) => [alias.canonical, ...alias.typed].map((typed) => [store_key(typed), alias] as const)),
);

/** The known chain for a typed name, or null. */
export function find_store_alias(typed: string): StoreAlias | null {
  return BY_KEY.get(store_key(typed)) ?? null;
}

/** The name to send to the provider: the chain's canonical name, or the typed name trimmed. */
export function canonical_store_name(typed: string): string {
  return find_store_alias(typed)?.canonical ?? typed.trim();
}

/** The chain's brand:wikidata ID for a typed or canonical name, or null. */
export function brand_wikidata_for(name: string): string | null {
  return find_store_alias(name)?.wikidata ?? null;
}

/** Every spelling that counts as an exact match: the chain's canonical and typed names, or just the name. */
export function exact_store_names(name: string): string[] {
  const alias = find_store_alias(name);
  return alias ? [alias.canonical, ...alias.typed] : [name.trim()];
}

/** The names to send to a literal name filter: the canonical name first, then the extra spellings. */
export function search_store_names(name: string): string[] {
  const alias = find_store_alias(name);
  return alias ? [alias.canonical, ...(alias.search ?? [])] : [name.trim()];
}

/** What filter_by_name needs to match a stop: its name, chain wikidata and every exact spelling. */
export interface StoreMatcher {
  query: string;
  wikidata: string | null;
  exact_names: string[];
}

export function store_matcher(name: string): StoreMatcher {
  return { query: canonical_store_name(name), wikidata: brand_wikidata_for(name), exact_names: exact_store_names(name) };
}
