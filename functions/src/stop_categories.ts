// "Any" stops: a kind of place instead of a store name ("gas", "any coffee shop"). Pure.
//
// The route planner searches the category instead of a name, so the fastest gas station along
// the route wins whatever its brand. Geoapify category strings were checked against live
// results near Columbus on 2026-12-07 (commercial.gas returned nothing; service.vehicle.fuel
// is the one that works).

import { store_key } from "./providers/name_matching";

export interface StopCategory {
  id: string;
  /** What the app shows and what the autofill offers: "Any gas station". */
  label: string;
  /** Other ways people type it. The label itself always matches. */
  typed: string[];
  /** Geoapify Places categories, comma-separated. */
  geoapify_categories: string;
  /** Google Text Search query for the same kind of place. */
  google_query: string;
}

export const STOP_CATEGORIES: readonly StopCategory[] = [
  { id: "gas", label: "Any gas station", typed: ["gas", "gas station", "any gas", "fuel", "petrol"], geoapify_categories: "service.vehicle.fuel", google_query: "gas station" },
  { id: "coffee", label: "Any coffee shop", typed: ["coffee", "coffee shop", "cafe", "any coffee", "any cafe"], geoapify_categories: "catering.cafe", google_query: "coffee shop" },
  { id: "pharmacy", label: "Any pharmacy", typed: ["pharmacy", "drugstore", "drug store"], geoapify_categories: "healthcare.pharmacy", google_query: "pharmacy" },
  { id: "grocery", label: "Any grocery store", typed: ["grocery", "groceries", "grocery store", "supermarket", "any supermarket"], geoapify_categories: "commercial.supermarket", google_query: "grocery store" },
  { id: "atm", label: "Any ATM", typed: ["atm", "cash machine"], geoapify_categories: "service.financial.atm", google_query: "ATM" },
  { id: "bank", label: "Any bank", typed: ["bank"], geoapify_categories: "service.financial.bank", google_query: "bank" },
  { id: "post_office", label: "Any post office", typed: ["post office", "usps"], geoapify_categories: "service.post.office", google_query: "post office" },
  { id: "car_wash", label: "Any car wash", typed: ["car wash", "carwash"], geoapify_categories: "service.vehicle.car_wash", google_query: "car wash" },
  { id: "fast_food", label: "Any fast food", typed: ["fast food", "drive thru", "drive through"], geoapify_categories: "catering.fast_food", google_query: "fast food" },
  { id: "convenience", label: "Any convenience store", typed: ["convenience store", "convenience"], geoapify_categories: "commercial.convenience", google_query: "convenience store" },
];

const BY_KEY: ReadonlyMap<string, StopCategory> = new Map(
  STOP_CATEGORIES.flatMap((category) => [category.label, ...category.typed].map((typed) => [store_key(typed), category] as const)),
);

/** The category a typed stop asks for, or null when it names a store. */
export function find_stop_category(typed: string): StopCategory | null {
  return BY_KEY.get(store_key(typed)) ?? null;
}
