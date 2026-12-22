// Spots a Store stop whose text is really a street address, so it can switch to Address. Pure.

const STREET_WORDS = [
  "st", "street", "ave", "av", "avenue", "rd", "road", "dr", "drive", "ln", "lane", "ct", "court",
  "blvd", "boulevard", "way", "pl", "place", "pkwy", "parkway", "cir", "circle", "trl", "trail",
  "hwy", "highway", "ter", "terrace", "sq", "square", "pike", "run", "loop", "row", "xing",
];

const STATE_CODES = [
  "al", "ak", "az", "ar", "ca", "co", "ct", "de", "fl", "ga", "hi", "id", "il", "in", "ia", "ks",
  "ky", "la", "me", "md", "ma", "mi", "mn", "ms", "mo", "mt", "ne", "nv", "nh", "nj", "nm", "ny",
  "nc", "nd", "oh", "ok", "or", "pa", "ri", "sc", "sd", "tn", "tx", "ut", "vt", "va", "wa", "wv",
  "wi", "wy", "dc",
];

const STREET_WORD = String.raw`(?:${STREET_WORDS.join("|")})\.?`;
/** "5123 Main St", "12B N High Street": a house number, up to 3 words, then a street word. */
const NUMBER_THEN_STREET = new RegExp(String.raw`^\d{1,6}[a-z]?\s+(?:[\w'.-]+\s+){0,3}${STREET_WORD}(?:\s|,|$)`, "i");
/** "4500 Hickory Chase": a house number of 3+ digits followed by two words. */
const LONG_NUMBER_THEN_WORDS = /^\d{3,6}[a-z]?\s+[a-z][\w'.-]*\s+[a-z][\w'.-]*/i;
const ZIP_CODE = /\b\d{5}(?:-\d{4})?\b/;
const STREET_WORD_ANYWHERE = new RegExp(String.raw`\b${STREET_WORD}(?:\s|,|$)`, "i");
const STATE_AFTER_COMMA = new RegExp(String.raw`,\s*(?:${STATE_CODES.join("|")}|ohio)\b`, "i");

/**
 * True when a stop's text looks like a street address rather than a store: it starts with a
 * house number and a street ("5123 Main St"), has a ZIP code, or has a comma with a street word
 * or a state ("Main St, Hilliard", "Hilliard, OH"). A known store name ("7 Brew") never counts;
 * `is_known_store` comes from the autofill list.
 */
export function looks_like_address(text: string, is_known_store: (text: string) => boolean = () => false): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 4 || is_known_store(trimmed)) {
    return false;
  }
  if (ZIP_CODE.test(trimmed)) {
    return true;
  }
  if (NUMBER_THEN_STREET.test(trimmed) || LONG_NUMBER_THEN_WORDS.test(trimmed)) {
    return true;
  }
  return trimmed.includes(",") && (STREET_WORD_ANYWHERE.test(trimmed) || STATE_AFTER_COMMA.test(trimmed));
}
