// Firestore rules, checked against the Firestore emulator. Run with: npm run test:rules:emulator
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs } from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

const PROJECT_ID = "demo-route-optimizer-rules";
let env: RulesTestEnvironment;

beforeAll(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":");
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(join(__dirname, "..", "..", "firestore.rules"), "utf8"), host, port: Number(port) },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "usage/alice"), { month_key: "2026-12", search_count: 3 });
    await setDoc(doc(db, "usage/bob"), { month_key: "2026-12", search_count: 1 });
    await setDoc(doc(db, "users/alice"), { plan: "premium" });
    await setDoc(doc(db, "users/bob"), { plan: "free" });
    await setDoc(doc(db, "app_usage/2026-12-06"), { search_count: 10 });
    await setDoc(doc(db, "usage_daily/2026-12-06"), { google_timing_calls: 4, reverse_geocode_calls: 2 });
    await setDoc(doc(db, "branch_cache/v2__geoapify__target__40.06_-83.11__15000"), { branches: [] });
  });
});

const alice = () => env.authenticatedContext("alice", { firebase: { sign_in_provider: "google.com" } }).firestore();
const signed_out = () => env.unauthenticatedContext().firestore();

describe("a signed-in user", () => {
  it("can read their own usage and user documents", async () => {
    await assertSucceeds(getDoc(doc(alice(), "usage/alice")));
    await assertSucceeds(getDoc(doc(alice(), "users/alice")));
  });

  it("can't read anyone else's", async () => {
    await assertFails(getDoc(doc(alice(), "usage/bob")));
    await assertFails(getDoc(doc(alice(), "users/bob")));
    await assertFails(getDocs(collection(alice(), "usage")));
  });

  it("can't write anywhere, including their own documents", async () => {
    const db = alice();
    await assertFails(setDoc(doc(db, "usage/alice"), { search_count: 0 }));
    await assertFails(setDoc(doc(db, "users/alice"), { plan: "premium" }));
    await assertFails(deleteDoc(doc(db, "usage/alice")));
    await assertFails(setDoc(doc(db, "app_usage/2026-12-06"), { search_count: 0 }));
    await assertFails(setDoc(doc(db, "anything/else"), { x: 1 }));
  });

  it("can't read app_usage, usage_daily or branch_cache", async () => {
    const db = alice();
    await assertFails(getDoc(doc(db, "app_usage/2026-12-06")));
    await assertFails(getDoc(doc(db, "usage_daily/2026-12-06")));
    await assertFails(getDoc(doc(db, "branch_cache/v2__geoapify__target__40.06_-83.11__15000")));
  });
});

describe("a signed-out visitor", () => {
  it("can't read or write anything", async () => {
    const db = signed_out();
    await assertFails(getDoc(doc(db, "usage/alice")));
    await assertFails(getDoc(doc(db, "users/alice")));
    await assertFails(getDoc(doc(db, "app_usage/2026-12-06")));
    await assertFails(setDoc(doc(db, "usage/alice"), { search_count: 0 }));
  });
});
