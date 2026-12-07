// Autofill for the stop fields: common chains, "Any ..." kinds of place, and your recent stops.
// Pure, and it runs on the phone, so typing never calls a map service.
//
// Matching ignores case, punctuation and spacing: "tar" finds Target, "tj" finds T.J. Maxx,
// "chick" finds Chick-fil-A, "kohls" finds Kohl's. The "Any ..." labels are the ones the
// server recognises (functions/src/stop_categories.ts).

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

export const CHAIN_SUGGESTIONS: readonly string[] = [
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

/** Lowercase letters and digits only, spaces between words: "Chick-fil-A" -> "chick fil a". */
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

/** How well `label` matches what was typed: 0 is best, null is no match. */
export function match_rank(label: string, typed: string, also: readonly string[] = []): number | null {
  const query = compact(typed);
  if (!query) {
    return null;
  }
  let best: number | null = null;
  for (const [index, candidate] of [label, ...also].entries()) {
    const words = words_of(candidate);
    const whole = words.join("");
    let rank: number | null = null;
    if (whole === query) {
      rank = 0;
    } else if (whole.startsWith(query)) {
      rank = 1;
    } else {
      // A later word, or a run of words: "maxx" or "bodyworks" in "Bath & Body Works".
      for (let first = 1; first < words.length && rank === null; first += 1) {
        if (words.slice(first).join("").startsWith(query)) {
          rank = 2;
        }
      }
    }
    if (rank !== null) {
      const penalised = index === 0 ? rank : rank + 0.5;
      best = best === null ? penalised : Math.min(best, penalised);
    }
  }
  return best;
}

/**
 * Up to `limit` suggestions for what's typed: recent stops first, then kinds of place and
 * chains, best match first and shorter names before longer ones. With nothing typed, the
 * recent stops alone.
 */
export function suggest_stops(typed: string, recent: readonly string[], limit = 6): Suggestion[] {
  if (!compact(typed)) {
    return recent.slice(0, limit).map((label) => ({ label, kind: "recent" }));
  }
  const scored: { suggestion: Suggestion; rank: number }[] = [];
  const seen = new Set<string>();
  const add = (label: string, kind: Suggestion["kind"], rank: number | null, bonus: number) => {
    const key = compact(label);
    if (rank === null || seen.has(key)) {
      return;
    }
    seen.add(key);
    scored.push({ suggestion: { label, kind }, rank: rank + bonus });
  };
  recent.forEach((label) => add(label, "recent", match_rank(label, typed), -1));
  CATEGORY_SUGGESTIONS.forEach((category) => add(category.label, "category", match_rank(category.label.replace(/^Any /, ""), typed, category.also), 0));
  CHAIN_SUGGESTIONS.forEach((chain) => add(chain, "chain", match_rank(chain, typed), 0));
  // An exact entry for what's typed is pointless.
  const typed_key = compact(typed);
  return scored
    .filter(({ suggestion }) => compact(suggestion.label) !== typed_key || suggestion.kind !== "recent")
    .sort((a, b) => a.rank - b.rank || a.suggestion.label.length - b.suggestion.label.length || a.suggestion.label.localeCompare(b.suggestion.label))
    .slice(0, limit)
    .map(({ suggestion }) => suggestion);
}
