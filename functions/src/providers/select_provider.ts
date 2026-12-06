// Picks the map provider from the MAP_PROVIDER param.

import { DEFAULT_MAP_PROVIDER, FREE_SEARCHES_PER_MONTH, MAP_PROVIDER_NAMES, type ProviderName } from "../config";
import { create_geoapify_provider } from "./geoapify_provider";
import { create_google_provider } from "./google_provider";
import type { MapProvider } from "./types";

export interface ProviderKeys {
  google_maps_api_key: string;
  geoapify_api_key: string;
}

/** Thrown when MAP_PROVIDER names a provider that doesn't exist. */
export class UnknownProviderError extends Error {
  constructor(value: string) {
    super(`MAP_PROVIDER must be one of ${MAP_PROVIDER_NAMES.join(", ")}; got "${value}"`);
    this.name = "UnknownProviderError";
  }
}

/** Trims and lowercases MAP_PROVIDER. Blank means DEFAULT_MAP_PROVIDER. */
export function parse_provider_name(value: string | undefined): ProviderName {
  const cleaned = (value ?? "").trim().toLowerCase();
  if (cleaned.length === 0) {
    return DEFAULT_MAP_PROVIDER;
  }
  const match = MAP_PROVIDER_NAMES.find((name) => name === cleaned);
  if (!match) {
    throw new UnknownProviderError(cleaned);
  }
  return match;
}

export function free_searches_for(provider_name: ProviderName): number {
  return FREE_SEARCHES_PER_MONTH[provider_name];
}

/** Builds the provider. Only the active provider's key has to be set. */
export function create_provider(provider_name: ProviderName, keys: ProviderKeys): MapProvider {
  if (provider_name === "geoapify") {
    if (!keys.geoapify_api_key) {
      throw new Error("GEOAPIFY_API_KEY is not set");
    }
    return create_geoapify_provider(keys.geoapify_api_key);
  }
  if (!keys.google_maps_api_key) {
    throw new Error("GOOGLE_MAPS_API_KEY is not set");
  }
  return create_google_provider(keys.google_maps_api_key);
}
