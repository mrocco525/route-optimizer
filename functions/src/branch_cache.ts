// Remembers the branches found for a store near a search circle.
//
// Firestore: branch_cache/{key} { provider, store, center_lat, center_lng, radius_m, branches,
// expires_at, created_at }. Found branches are kept BRANCH_CACHE_DAYS, "none nearby" only
// EMPTY_BRANCH_CACHE_DAYS. Entries past expires_at are ignored (an optional Firestore TTL policy
// on expires_at deletes them). Only the Cloud Function reads and writes this collection.
//
// Branches from the Google Places fallback (source "google") are stored only as Google allows:
// the place ID (no time limit) and coordinates (at most 30 days). Their name is the store name we
// searched for and their address comes from Geoapify reverse geocoding (route_planner.ts).

import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { BRANCH_CACHE_CENTER_DECIMALS, BRANCH_CACHE_DAYS, EMPTY_BRANCH_CACHE_DAYS, type ProviderName } from "./config";
import { normalize_name } from "./providers/name_matching";
import type { LatLng, Place } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CachedBranch {
  name: string;
  address: string;
  lat: number;
  lon: number;
  provider_id: string;
  /** OpenStreetMap opening_hours, when known (v3 and later). */
  opening_hours?: string | null;
  /** "google" when provider_id is a Google place ID from the Places fallback (v4 and later). */
  source?: "google";
}

export interface BranchCacheKeyParts {
  provider: ProviderName;
  store: string;
  center: LatLng;
  radius_m: number;
}

export interface BranchCache {
  /** The cached branches, or null when there is no fresh entry. An empty array is a cached "none nearby". */
  get(parts: BranchCacheKeyParts): Promise<Place[] | null>;
  /** `short` keeps the entry only EMPTY_BRANCH_CACHE_DAYS: a thin result the Google fallback skipped. */
  set(parts: BranchCacheKeyParts, places: Place[], options?: { short?: boolean }): Promise<void>;
}

/** Lowercase, punctuation and extra spaces removed: "Trader Joe's " and "trader joes" are the same store. */
export function normalize_store_name(store: string): string {
  return normalize_name(store);
}

/**
 * Bumped when what's cached changes, so older entries are never read again: v2 dropped results
 * saved before store_aliases.ts (like the empty one for "kohls"), v3 added opening hours, v4 added
 * cafe and fast-food categories, alias spellings and the Google fallback (and drops the far-only
 * "7 Brew" entry of 2026-12-08, docs/diagnosis_7brew.md).
 */
export const BRANCH_CACHE_KEY_VERSION = "v4";

/** A Firestore-safe document ID: version, provider, store name, center rounded to 2 decimals, radius. */
export function branch_cache_key(parts: BranchCacheKeyParts): string {
  const store = normalize_store_name(parts.store).replace(/ /g, "_");
  const lat = parts.center.lat.toFixed(BRANCH_CACHE_CENTER_DECIMALS);
  const lng = parts.center.lng.toFixed(BRANCH_CACHE_CENTER_DECIMALS);
  return `${BRANCH_CACHE_KEY_VERSION}__${parts.provider}__${store}__${lat}_${lng}__${Math.round(parts.radius_m)}`;
}

/** 30 days out for found branches, 1 day out for an empty or `short` result. */
export function cache_expires_at(places: Place[], now: Date, short: boolean = false): Date {
  const days = places.length > 0 && !short ? BRANCH_CACHE_DAYS : EMPTY_BRANCH_CACHE_DAYS;
  return new Date(now.getTime() + days * DAY_MS);
}

export function is_fresh(expires_at: Date | null, now: Date): boolean {
  return expires_at !== null && expires_at.getTime() > now.getTime();
}

/** Places without a location are not cached: they can't be routed anyway. */
export function to_cached_branches(places: Place[]): CachedBranch[] {
  return places.flatMap((place) =>
    place.location
      ? [
          {
            name: place.name,
            address: place.address,
            lat: place.location.lat,
            lon: place.location.lng,
            provider_id: place.id,
            ...(place.opening_hours ? { opening_hours: place.opening_hours } : {}),
            ...(place.source ? { source: place.source } : {}),
          },
        ]
      : [],
  );
}

/** Rebuilds places from stored data, skipping malformed entries. */
export function from_cached_branches(value: unknown): Place[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  return value.flatMap((item): Place[] => {
    const branch = item as Partial<CachedBranch> | null;
    if (
      !branch ||
      typeof branch.provider_id !== "string" ||
      typeof branch.name !== "string" ||
      typeof branch.lat !== "number" ||
      typeof branch.lon !== "number"
    ) {
      return [];
    }
    return [
      {
        id: branch.provider_id,
        name: branch.name,
        address: typeof branch.address === "string" ? branch.address : "",
        location: { lat: branch.lat, lng: branch.lon },
        business_status: null,
        ...(typeof branch.opening_hours === "string" && branch.opening_hours ? { opening_hours: branch.opening_hours } : {}),
        ...(branch.source === "google" ? { source: "google" as const } : {}),
      },
    ];
  });
}

function to_date(value: unknown): Date | null {
  if (value instanceof Date) {
    return value;
  }
  const maybe_timestamp = value as { toDate?: () => Date } | null;
  return typeof maybe_timestamp?.toDate === "function" ? maybe_timestamp.toDate() : null;
}

export function create_firestore_branch_cache(db: Firestore, now: () => Date = () => new Date()): BranchCache {
  const collection = db.collection("branch_cache");
  return {
    async get(parts) {
      const snapshot = await collection.doc(branch_cache_key(parts)).get();
      if (!snapshot.exists || !is_fresh(to_date(snapshot.get("expires_at")), now())) {
        return null;
      }
      return from_cached_branches(snapshot.get("branches"));
    },
    async set(parts, places, options) {
      await collection.doc(branch_cache_key(parts)).set({
        provider: parts.provider,
        store: normalize_store_name(parts.store),
        center_lat: parts.center.lat,
        center_lng: parts.center.lng,
        radius_m: Math.round(parts.radius_m),
        branches: to_cached_branches(places),
        expires_at: cache_expires_at(places, now(), options?.short),
        created_at: FieldValue.serverTimestamp(),
      });
    },
  };
}

/** In-memory cache with the same rules, for the comparison script and tests. */
export function create_memory_branch_cache(now: () => Date = () => new Date()): BranchCache {
  const entries = new Map<string, { branches: CachedBranch[]; expires_at: Date }>();
  return {
    async get(parts) {
      const entry = entries.get(branch_cache_key(parts));
      if (!entry || !is_fresh(entry.expires_at, now())) {
        return null;
      }
      return from_cached_branches(entry.branches);
    },
    async set(parts, places, options) {
      entries.set(branch_cache_key(parts), {
        branches: to_cached_branches(places),
        expires_at: cache_expires_at(places, now(), options?.short),
      });
    },
  };
}
