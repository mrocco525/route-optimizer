// Autofill for the stop fields: every US chain and brand we know of, "Any ..." kinds of place,
// and your recent stops. It runs on the phone, so typing never calls a map service.
//
// The full list (src/data/us_stores.json, about 3,300 names from OpenStreetMap's Name
// Suggestion Index, rebuilt with `npm run stores`) loads in the background after the page
// opens. Until it arrives, POPULAR_CHAINS answers on its own. Popular chains also rank first
// among equal matches and keep their familiar spelling ("T.J. Maxx", "Home Depot").
//
// Matching ignores case, punctuation and spacing: "tar" finds Target, "tj" finds T.J. Maxx,
// "chick" finds Chick-fil-A, "kohls" finds Kohl's, "bodyworks" finds Bath & Body Works. The
// "Any ..." labels are the ones the server recognises (functions/src/stop_categories.ts).

export interface Suggestion {
  label: string;
  kind: "recent" | "category" | "chain";
}

export const CATEGORY_SUGGESTIONS: readonly { label: string; also: string[] }[] = [
  { label: "Any gas station", also: ["gas", "fuel"] },
  { label: "Any coffee shop", also: ["coffee", "cafe"] },
  { label: "Any pharmacy", also: ["pharmacy", "drugstore"] },
  { label: "Any grocery store", also: ["grocery", "groceries", "supermarket"] },
  { label: "Any ATM", also: ["atm", "cash"] },
  { label: "Any bank", also: ["bank"] },
  { label: "Any post office", also: ["post office", "usps", "mail"] },
  { label: "Any car wash", also: ["car wash", "carwash"] },
  { label: "Any fast food", also: ["fast food", "drive thru"] },
  { label: "Any convenience store", also: ["convenience"] },
];

/** Chains most people mean first. They rank ahead of lesser-known names that match as well. */
export const POPULAR_CHAINS: readonly string[] = [
  "Target", "Walmart", "Costco", "Sam's Club", "BJ's Wholesale Club", "Kroger", "Meijer", "Whole Foods Market",
  "Trader Joe's", "Aldi", "Giant Eagle", "Lidl", "Publix", "Safeway", "Albertsons", "H-E-B", "Wegmans", "Sprouts Farmers Market",
  "Fresh Thyme Market", "Food Lion", "Hy-Vee", "Fresh Market", "Marc's", "Save A Lot",
  "Home Depot", "Lowe's", "Menards", "Ace Hardware", "Harbor Freight", "Tractor Supply",
  "Best Buy", "Apple Store", "GameStop", "Micro Center",
  "Kohl's", "Macy's", "JCPenney", "Nordstrom", "Nordstrom Rack", "Dillard's", "T.J. Maxx", "Marshalls", "HomeGoods",
  "Ross Dress for Less", "Burlington", "Old Navy", "Gap", "H&M", "Five Below", "Dollar Tree", "Dollar General", "Family Dollar",
  "Big Lots", "Ollie's Bargain Outlet", "At Home", "Hobby Lobby", "Michaels", "Jo-Ann", "IKEA",
  "Bath & Body Works", "Victoria's Secret", "Ulta Beauty", "Sephora", "DSW", "Famous Footwear", "Foot Locker",
  "Dick's Sporting Goods", "Academy Sports", "REI", "Petco", "PetSmart", "Barnes & Noble", "Staples", "Office Depot",
  "CVS", "Walgreens", "Rite Aid",
  "Starbucks", "Dunkin'", "Tim Hortons", "Panera Bread", "McDonald's", "Wendy's", "Burger King", "Chick-fil-A", "Taco Bell",
  "Chipotle", "Subway", "Arby's", "Popeyes", "KFC", "Raising Cane's", "Five Guys", "Culver's", "Sonic", "Jimmy John's",
  "Qdoba", "Panda Express", "Domino's", "Pizza Hut", "Donatos", "Skyline Chili", "Graeter's", "Jeni's Splendid Ice Creams",
  "Speedway", "Shell", "BP", "Marathon", "Sunoco", "Circle K", "Sheetz", "Wawa", "GetGo", "Casey's",
  "UPS Store", "FedEx Office", "Verizon", "AT&T Store", "T-Mobile", "Planet Fitness", "Great Clips", "Jiffy Lube",
  "Discount Tire", "AutoZone", "Advance Auto Parts", "O'Reilly Auto Parts", "Goodwill",
];

/** A name ready to match: its words, and the words of each other spelling. */
export interface PreparedStore {
  label: string;
  /** candidates[0] is the label's words; the rest are other spellings. */
  candidates: string[][];
  popular: boolean;
}

/** Lowercase letters and digits only, split into words: "Chick-fil-A" -> ["chick", "fil", "a"]. */
function words_of(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’.]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function compact(text: string): string {
  return words_of(text).join("");
}

/**
 * Merges the popular chains with the full list. A list entry that is a popular chain under
 * another spelling ("TJ Maxx", "The Home Depot") folds into it, adding its spellings.
 */
export function prepare_stores(full_list: readonly (readonly string[])[], popular: readonly string[] = POPULAR_CHAINS): PreparedStore[] {
  const stores = new Map<string, PreparedStore>();
  for (const label of popular) {
    stores.set(compact(label), { label, candidates: [words_of(label)], popular: true });
  }
  for (const [label, ...aliases] of full_list) {
    if (!label) {
      continue;
    }
    const keys = [label, ...aliases].map(compact);
    const existing = keys.map((key) => stores.get(key)).find((store) => store !== undefined);
    if (existing) {
      const known = new Set(existing.candidates.map((words) => words.join("")));
      for (const spelling of [label, ...aliases]) {
        const words = words_of(spelling);
        if (words.length > 0 && !known.has(words.join(""))) {
          existing.candidates.push(words);
          known.add(words.join(""));
        }
      }
      continue;
    }
    stores.set(keys[0], { label, candidates: [label, ...aliases].map(words_of).filter((words) => words.length > 0), popular: false });
  }
  return [...stores.values()];
}

const POPULAR_PREPARED = prepare_stores([]);
let all_stores: PreparedStore[] | null = null;
let loading: Promise<void> | null = null;

/** Loads the full list once, in the background. Safe to call many times. */
export function load_all_stores(): Promise<void> {
  loading ??= import("./data/us_stores.json")
    .then((module) => {
      all_stores = prepare_stores(module.default as string[][]);
    })
    .catch(() => {
      // Offline or blocked: the popular chains still work.
      loading = null;
    });
  return loading;
}

/** The stores autofill searches right now: the full list once loaded, else the popular chains. */
export function current_stores(): PreparedStore[] {
  return all_stores ?? POPULAR_PREPARED;
}

/** How well one set of words matches the typed text: 0 exact, 1 starts with, 2 a later word, null none. */
function rank_words(words: readonly string[], query: string): number | null {
  const whole = words.join("");
  if (whole === query) {
    return 0;
  }
  if (whole.startsWith(query)) {
    return 1;
  }
  // A later word, or a run of words: "maxx" or "bodyworks" in "Bath & Body Works".
  for (let first = 1; first < words.length; first += 1) {
    if (words.slice(first).join("").startsWith(query)) {
      return 2;
    }
  }
  return null;
}

/** Best rank over a store's spellings; other spellings count half a step worse than the label. */
function rank_store(candidates: readonly string[][], query: string): number | null {
  let best: number | null = null;
  candidates.forEach((words, index) => {
    const rank = rank_words(words, query);
    if (rank !== null) {
      const penalised = index === 0 ? rank : rank + 0.5;
      best = best === null ? penalised : Math.min(best, penalised);
    }
  });
  return best;
}

/** How well `label` (or one of `also`) matches what was typed: 0 is best, null is no match. */
export function match_rank(label: string, typed: string, also: readonly string[] = []): number | null {
  const query = compact(typed);
  return query ? rank_store([label, ...also].map(words_of), query) : null;
}

/**
 * Up to `limit` suggestions for what's typed: recent stops first, then kinds of place and
 * stores, best match first, popular chains before lesser-known ones, shorter names before
 * longer. With nothing typed, the recent stops alone.
 */
export function suggest_stops(
  typed: string,
  recent: readonly string[],
  limit = 6,
  stores: readonly PreparedStore[] = current_stores(),
): Suggestion[] {
  const query = compact(typed);
  if (!query) {
    return recent.slice(0, limit).map((label) => ({ label, kind: "recent" }));
  }
  const scored: { suggestion: Suggestion; rank: number }[] = [];
  const seen = new Set<string>();
  const add = (label: string, kind: Suggestion["kind"], rank: number | null) => {
    const key = compact(label);
    if (rank === null || seen.has(key)) {
      return;
    }
    seen.add(key);
    scored.push({ suggestion: { label, kind }, rank });
  };
  recent.forEach((label) => {
    const rank = match_rank(label, typed);
    if (compact(label) !== query) {
      add(label, "recent", rank === null ? null : rank - 1);
    }
  });
  CATEGORY_SUGGESTIONS.forEach((category) => add(category.label, "category", match_rank(category.label.replace(/^Any /, ""), typed, category.also)));
  for (const store of stores) {
    const rank = rank_store(store.candidates, query);
    add(store.label, "chain", rank === null ? null : rank - (store.popular ? 0.3 : 0));
  }
  return scored
    .sort((a, b) => a.rank - b.rank || a.suggestion.label.length - b.suggestion.label.length || a.suggestion.label.localeCompare(b.suggestion.label))
    .slice(0, limit)
    .map(({ suggestion }) => suggestion);
}

/** True when the text is a known store or chain under any spelling ("7 Brew", "7-Eleven"). */
export function is_known_store(text: string): boolean {
  const typed = compact(text);
  if (!typed) {
    return false;
  }
  return current_stores().some((store) => store.candidates.some((words) => words.join("") === typed));
}
