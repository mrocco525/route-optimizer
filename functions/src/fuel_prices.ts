// Gas prices for gas-station stops, from Google Places Text Search (New) fuelOptions.
// https://developers.google.com/maps/documentation/places/web-service/data-fields
//
// Requesting fuelOptions bills as Text Search Enterprise + Atmosphere (1,000 free a month, then
// $40 per 1,000, read 2026-12-07). GAS_PRICE_DAILY_CAP keeps it inside the free amount. GasBuddy
// was ruled out: no public API, and its terms forbid automated access to its prices.

import { GAS_PRICE_TIMEOUT_MS, PLACES_TEXT_SEARCH_URL } from "./config";
import { post_google_json } from "./google_http";
import type { LatLng } from "./types";

/** Only these fields, so the request stays on the fuelOptions SKU and no higher. */
export const FUEL_FIELD_MASK = "places.id,places.fuelOptions";

/** How close Google's match must be to the station we chose. */
const MATCH_RADIUS_METERS = 150;

export interface FuelPrice {
  /** "Regular", "Premium", "Diesel"... */
  label: string;
  /** Dollars per gallon. */
  price: number;
  /** ISO time Google last updated it, or null. */
  updated_at: string | null;
}

const FUEL_LABELS: Readonly<Record<string, string>> = {
  REGULAR_UNLEADED: "Regular",
  MIDGRADE: "Midgrade",
  PREMIUM: "Premium",
  DIESEL: "Diesel",
  E85: "E85",
  E80: "E80",
  E100: "E100",
};

/** Shown in this order; anything else is left out. */
const FUEL_ORDER = ["Regular", "Midgrade", "Premium", "Diesel", "E85"];

interface GoogleMoney {
  currencyCode?: string;
  units?: string | number;
  nanos?: number;
}

/** Parses a searchText response with fuelOptions. Only US dollar prices are kept. */
export function parse_fuel_prices(response: unknown): FuelPrice[] {
  const place = (response as { places?: { fuelOptions?: { fuelPrices?: unknown[] } }[] } | null)?.places?.[0];
  const raw = place?.fuelOptions?.fuelPrices;
  if (!Array.isArray(raw)) {
    return [];
  }
  const prices = raw.flatMap((item): FuelPrice[] => {
    const entry = item as { type?: string; price?: GoogleMoney; updateTime?: string } | null;
    const label = entry?.type ? FUEL_LABELS[entry.type] : undefined;
    const money = entry?.price;
    if (!label || !money || (money.currencyCode && money.currencyCode !== "USD")) {
      return [];
    }
    const dollars = Number(money.units ?? 0) + (money.nanos ?? 0) / 1e9;
    if (!Number.isFinite(dollars) || dollars <= 0) {
      return [];
    }
    return [{ label, price: Math.round(dollars * 1000) / 1000, updated_at: entry?.updateTime ?? null }];
  });
  return prices
    .filter((price) => FUEL_ORDER.includes(price.label))
    .sort((a, b) => FUEL_ORDER.indexOf(a.label) - FUEL_ORDER.indexOf(b.label));
}

export interface FuelStation {
  name: string;
  address: string;
  location: LatLng;
}

/** One Text Search for the station's name and address, biased to its exact spot. */
export function fuel_search_body(station: FuelStation): Record<string, unknown> {
  return {
    textQuery: [station.name, station.address].filter(Boolean).join(", "),
    pageSize: 1,
    locationBias: {
      circle: { center: { latitude: station.location.lat, longitude: station.location.lng }, radius: MATCH_RADIUS_METERS },
    },
  };
}

export async function fetch_fuel_prices(api_key: string, station: FuelStation): Promise<FuelPrice[]> {
  const response = await post_google_json(
    PLACES_TEXT_SEARCH_URL,
    api_key,
    FUEL_FIELD_MASK,
    fuel_search_body(station),
    "Places Text Search (fuel prices)",
    GAS_PRICE_TIMEOUT_MS,
  );
  return parse_fuel_prices(response);
}

/** Looks up prices for gas stations, at most `reserve()` allows; failures give no prices. */
export type FuelPriceLookup = (station: FuelStation) => Promise<FuelPrice[] | null>;

export function create_fuel_price_lookup(
  settings: { enabled: boolean; api_key: string },
  counter: { reserve(): Promise<boolean> },
): FuelPriceLookup {
  return async (station) => {
    if (!settings.enabled || !settings.api_key) {
      return null;
    }
    try {
      if (!(await counter.reserve())) {
        return null;
      }
      return await fetch_fuel_prices(settings.api_key, station);
    } catch {
      return null;
    }
  };
}
