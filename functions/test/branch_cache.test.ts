import { describe, expect, it } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import {
  BRANCH_CACHE_KEY_VERSION,
  branch_cache_key,
  create_firestore_branch_cache,
  cache_expires_at,
  create_memory_branch_cache,
  from_cached_branches,
  is_fresh,
  normalize_store_name,
  to_cached_branches,
  type BranchCacheKeyParts,
} from "../src/branch_cache";
import type { Place } from "../src/types";

const DAY_MS = 24 * 60 * 60 * 1000;

const PARTS: BranchCacheKeyParts = {
  provider: "geoapify",
  store: "Whole Foods",
  center: { lat: 40.06432, lng: -83.11098 },
  radius_m: 15000,
};

const TARGET: Place = {
  id: "51target0001",
  name: "Target",
  address: "6000 Sawmill Road, Dublin, OH 43017",
  location: { lat: 40.0995, lng: -83.1156 },
  business_status: null,
};

describe("normalize_store_name", () => {
  it("lowercases and removes punctuation and extra spaces", () => {
    expect(normalize_store_name("  Trader   Joe's ")).toBe("trader joes");
    expect(normalize_store_name("WHOLE FOODS!")).toBe("whole foods");
    expect(normalize_store_name("Wal-Mart")).toBe("wal mart");
  });
});

describe("branch_cache_key version", () => {
  it("starts with v4 so entries saved under older rules are ignored", () => {
    expect(BRANCH_CACHE_KEY_VERSION).toBe("v4");
    expect(branch_cache_key({ ...PARTS, store: "Kohl's" })).toBe("v4__geoapify__kohls__40.06_-83.11__15000");
  });

  it("does not read an old unversioned entry, like the empty one cached for kohls", async () => {
    const old_key = "geoapify__kohls__40.06_-83.11__15000";
    const docs = new Map<string, Record<string, unknown>>([
      [old_key, { branches: [], expires_at: new Date(Date.now() + DAY_MS) }],
    ]);
    const fake_db = {
      collection: () => ({
        doc: (id: string) => ({
          get: async () => ({ exists: docs.has(id), get: (field: string) => docs.get(id)?.[field] }),
          set: async (data: Record<string, unknown>) => {
            docs.set(id, data);
          },
        }),
      }),
    } as unknown as Firestore;
    const cache = create_firestore_branch_cache(fake_db);
    expect(await cache.get({ ...PARTS, store: "kohls" })).toBeNull();
    await cache.set({ ...PARTS, store: "Kohl's" }, [TARGET]);
    expect([...docs.keys()]).toContain("v4__geoapify__kohls__40.06_-83.11__15000");
    expect(await cache.get({ ...PARTS, store: "kohls" })).toHaveLength(1);
  });

  it("ignores the v3 entry that held only the far 7-Brew (docs/diagnosis_7brew.md)", async () => {
    const parts = { provider: "geoapify" as const, store: "7 Brew", center: { lat: 40.05462, lng: -83.12404 }, radius_m: 15000 };
    const docs = new Map<string, Record<string, unknown>>([
      [
        "v3__geoapify__7_brew__40.05_-83.12__15000",
        { branches: [{ name: "7-Brew", address: "Dillmont Drive", lat: 40.134, lon: -83.016, provider_id: "x" }], expires_at: new Date(Date.now() + 30 * DAY_MS) },
      ],
    ]);
    const fake_db = {
      collection: () => ({ doc: (id: string) => ({ get: async () => ({ exists: docs.has(id), get: (field: string) => docs.get(id)?.[field] }) }) }),
    } as unknown as Firestore;
    expect(branch_cache_key(parts)).toBe("v4__geoapify__7_brew__40.05_-83.12__15000");
    expect(await create_firestore_branch_cache(fake_db).get(parts)).toBeNull();
  });
});

describe("Google fallback branches and short entries", () => {
  it("keeps the google source flag through a round trip", async () => {
    const cache = create_memory_branch_cache();
    const google: Place = { id: "ChIJ_cemetery", name: "7 Brew", address: "4266 Cemetery Rd, Hilliard, OH", location: { lat: 40.0328, lng: -83.1304 }, business_status: null, source: "google" };
    await cache.set(PARTS, [TARGET, google]);
    const back = await cache.get(PARTS);
    expect(back?.map((place) => place.source ?? null)).toEqual([null, "google"]);
  });

  it("keeps a short entry 1 day instead of 30", async () => {
    let now = new Date("2026-12-08T12:00:00Z");
    const cache = create_memory_branch_cache(() => now);
    await cache.set(PARTS, [TARGET], { short: true });
    now = new Date("2026-12-09T13:00:00Z");
    expect(await cache.get(PARTS)).toBeNull();
    expect(cache_expires_at([TARGET], new Date(0), true).getTime()).toBe(DAY_MS);
    expect(cache_expires_at([TARGET], new Date(0)).getTime()).toBe(30 * DAY_MS);
  });
});

describe("branch_cache_key", () => {
  it("combines provider, normalized store name, center to 2 decimals and radius", () => {
    expect(branch_cache_key(PARTS)).toBe("v4__geoapify__whole_foods__40.06_-83.11__15000");
  });

  it("gives the same key for the same store typed differently nearby", () => {
    const typed_differently = { ...PARTS, store: " whole   FOODS. ", center: { lat: 40.0611, lng: -83.1149 } };
    expect(branch_cache_key(typed_differently)).toBe(branch_cache_key(PARTS));
  });

  it("separates providers, radii and centers more than about 1 km apart", () => {
    const key = branch_cache_key(PARTS);
    expect(branch_cache_key({ ...PARTS, provider: "google" })).not.toBe(key);
    expect(branch_cache_key({ ...PARTS, radius_m: 16000 })).not.toBe(key);
    expect(branch_cache_key({ ...PARTS, center: { lat: 40.08, lng: -83.11 } })).not.toBe(key);
  });

  it("is safe as a Firestore document ID", () => {
    expect(branch_cache_key({ ...PARTS, store: "AT&T / Verizon" })).not.toContain("/");
  });
});

describe("expiry", () => {
  const now = new Date("2026-12-06T12:00:00Z");

  it("keeps found branches 30 days and empty results 1 day", () => {
    expect(cache_expires_at([TARGET], now).getTime() - now.getTime()).toBe(30 * DAY_MS);
    expect(cache_expires_at([], now).getTime() - now.getTime()).toBe(DAY_MS);
  });

  it("treats entries at or past expires_at as stale", () => {
    expect(is_fresh(new Date(now.getTime() + 1), now)).toBe(true);
    expect(is_fresh(now, now)).toBe(false);
    expect(is_fresh(null, now)).toBe(false);
  });
});

describe("stored branches", () => {
  it("stores name, address, lat, lon and provider id, and reads them back", () => {
    const stored = to_cached_branches([TARGET, { ...TARGET, id: "no_location", location: null }]);
    expect(stored).toEqual([
      { name: "Target", address: "6000 Sawmill Road, Dublin, OH 43017", lat: 40.0995, lon: -83.1156, provider_id: "51target0001" },
    ]);
    expect(from_cached_branches(stored)).toEqual([TARGET]);
  });

  it("skips malformed entries", () => {
    expect(from_cached_branches([{ name: "x" }, null])).toEqual([]);
    expect(from_cached_branches("nope")).toBeNull();
  });
});

describe("create_memory_branch_cache", () => {
  it("returns found branches until 30 days pass", async () => {
    let now = new Date("2026-12-06T12:00:00Z");
    const cache = create_memory_branch_cache(() => now);
    expect(await cache.get(PARTS)).toBeNull();
    await cache.set(PARTS, [TARGET]);
    now = new Date(now.getTime() + 29 * DAY_MS);
    expect(await cache.get(PARTS)).toEqual([TARGET]);
    now = new Date(now.getTime() + 2 * DAY_MS);
    expect(await cache.get(PARTS)).toBeNull();
  });

  it("caches an empty result for 1 day only", async () => {
    let now = new Date("2026-12-06T12:00:00Z");
    const cache = create_memory_branch_cache(() => now);
    await cache.set(PARTS, []);
    expect(await cache.get(PARTS)).toEqual([]);
    now = new Date(now.getTime() + DAY_MS + 1);
    expect(await cache.get(PARTS)).toBeNull();
  });
});
