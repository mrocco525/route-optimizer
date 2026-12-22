// Per-user monthly limits and the whole-app daily cap, enforced in Firestore transactions.
//
// Documents:
//   usage/{uid}            { month_key: "YYYY-MM", search_count, updated_at }
//   users/{uid}            { plan: "premium" }  (set by hand in the console)
//   app_usage/{YYYY-MM-DD} { search_count }
//   usage_daily/{YYYY-MM-DD} { google_timing_calls, reverse_geocode_calls, autocomplete_calls }  (per UTC day)
//   autocomplete_usage/{uid} { day_key: "YYYY-MM-DD", count, updated_at }  (address lookups, per UTC day)

import { FieldValue, type DocumentData, type Firestore } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { FREE_PLAN, GLOBAL_DAILY_SEARCH_CAP, PREMIUM_PLAN } from "./config";
import type { UsageSummary } from "./types";
import { day_key, month_key, resets_on } from "./usage_dates";

export interface Reservation extends UsageSummary {
  month_key: string;
}

function plan_of(user_data: DocumentData | undefined): string {
  return user_data?.plan === PREMIUM_PLAN ? PREMIUM_PLAN : FREE_PLAN;
}

function count_this_month(usage_data: DocumentData | undefined, current_month: string): number {
  if (!usage_data || usage_data.month_key !== current_month) {
    return 0;
  }
  const count = usage_data.search_count;
  return typeof count === "number" && Number.isFinite(count) && count > 0 ? count : 0;
}

/** Searches left for a plan, or null for premium (unlimited). */
export function searches_left_for(plan: string, used: number, free_searches_per_month: number): number | null {
  return plan === PREMIUM_PLAN ? null : Math.max(0, free_searches_per_month - used);
}

/**
 * Reserves one search before any map provider call. Throws "resource-exhausted" when the whole
 * app hit GLOBAL_DAILY_SEARCH_CAP today, or when a free user used all `free_searches_per_month`
 * (the active provider's limit). Premium users skip the monthly limit but still count toward
 * the daily cap.
 */
export async function reserve_search(
  db: Firestore,
  uid: string,
  free_searches_per_month: number,
  now: Date = new Date(),
): Promise<Reservation> {
  const current_month = month_key(now);
  const reset_date = resets_on(now);
  const usage_ref = db.collection("usage").doc(uid);
  const user_ref = db.collection("users").doc(uid);
  const app_usage_ref = db.collection("app_usage").doc(day_key(now));

  return db.runTransaction(async (transaction) => {
    const [usage_snapshot, user_snapshot, app_usage_snapshot] = await transaction.getAll(
      usage_ref,
      user_ref,
      app_usage_ref,
    );

    const app_count_raw = app_usage_snapshot.get("search_count");
    const app_count = typeof app_count_raw === "number" ? app_count_raw : 0;
    if (app_count >= GLOBAL_DAILY_SEARCH_CAP) {
      throw new HttpsError(
        "resource-exhausted",
        "Route Optimizer is busy today and has paused new searches. Please try again tomorrow.",
        { reason: "daily_cap" },
      );
    }

    const plan = plan_of(user_snapshot.data());
    const used = count_this_month(usage_snapshot.data(), current_month);
    if (plan !== PREMIUM_PLAN && used >= free_searches_per_month) {
      throw new HttpsError(
        "resource-exhausted",
        `You've used all ${free_searches_per_month} free searches this month.`,
        { reason: "monthly_limit", searches_left: 0, resets_on: reset_date, free_searches_per_month },
      );
    }

    const new_count = used + 1;
    transaction.set(usage_ref, {
      month_key: current_month,
      search_count: new_count,
      updated_at: FieldValue.serverTimestamp(),
    });
    transaction.set(app_usage_ref, { search_count: app_count + 1 }, { merge: true });

    return {
      month_key: current_month,
      plan,
      resets_on: reset_date,
      searches_left: searches_left_for(plan, new_count, free_searches_per_month),
      free_searches_per_month,
    };
  });
}

/**
 * Gives back a reserved search after a failure. Never goes below 0 and only touches the month the
 * search was reserved in. The daily app count is left alone because the map provider may have been called.
 */
export async function refund_search(db: Firestore, uid: string, reserved_month_key: string): Promise<void> {
  const usage_ref = db.collection("usage").doc(uid);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(usage_ref);
    const used = count_this_month(snapshot.data(), reserved_month_key);
    if (used <= 0) {
      return;
    }
    transaction.update(usage_ref, {
      search_count: used - 1,
      updated_at: FieldValue.serverTimestamp(),
    });
  });
}

/** Reads the user's remaining searches without using one, against the active provider's limit. */
export async function get_usage_summary(
  db: Firestore,
  uid: string,
  free_searches_per_month: number,
  now: Date = new Date(),
): Promise<UsageSummary> {
  const current_month = month_key(now);
  const [usage_snapshot, user_snapshot] = await db.getAll(
    db.collection("usage").doc(uid),
    db.collection("users").doc(uid),
  );
  const plan = plan_of(user_snapshot.data());
  const used = count_this_month(usage_snapshot.data(), current_month);
  return {
    plan,
    resets_on: resets_on(now),
    searches_left: searches_left_for(plan, used, free_searches_per_month),
    free_searches_per_month,
  };
}

/** The new google_timing_calls count, or null when `current` already reached `daily_cap`. */
export function next_timing_count(current: unknown, daily_cap: number): number | null {
  const count = typeof current === "number" && Number.isFinite(current) && current > 0 ? current : 0;
  return count >= daily_cap ? null : count + 1;
}

/**
 * Counts calls in one field of usage_daily/{YYYY-MM-DD} (UTC day). reserve() adds one and
 * returns true, or returns false once the day's count reached daily_cap.
 */
export function create_firestore_daily_counter(
  db: Firestore,
  field: string,
  daily_cap: number,
  now: () => Date = () => new Date(),
): { reserve(): Promise<boolean> } {
  return {
    reserve: () => {
      const ref = db.collection("usage_daily").doc(day_key(now()));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const next = next_timing_count(snapshot.get(field), daily_cap);
        if (next === null) {
          return false;
        }
        transaction.set(ref, { [field]: next, updated_at: FieldValue.serverTimestamp() }, { merge: true });
        return true;
      });
    },
  };
}

/** Google timing calls, in usage_daily/{YYYY-MM-DD}.google_timing_calls. */
export function create_firestore_timing_counter(
  db: Firestore,
  daily_cap: number,
  now: () => Date = () => new Date(),
): { reserve(): Promise<boolean> } {
  return create_firestore_daily_counter(db, "google_timing_calls", daily_cap, now);
}

/** Why an address lookup was refused, or "ok" when it was counted. */
export type AutocompleteReservation = "ok" | "user_cap" | "app_cap";

/**
 * The user's new autocomplete count for `today`, or null when they already reached
 * `per_user_cap` today. A count from an earlier day starts again at 0.
 */
export function next_user_day_count(data: DocumentData | undefined, today: string, per_user_cap: number): number | null {
  const raw = data?.day_key === today ? data?.count : 0;
  const count = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
  return count >= per_user_cap ? null : count + 1;
}

/**
 * Counts one address lookup (autocomplete or a search-time geocode) for a user and for the app,
 * in one transaction. Refused past `per_user_cap` for the user or `app_cap` for the whole app
 * (per UTC day). Never touches the monthly search count.
 */
export async function reserve_autocomplete_call(
  db: Firestore,
  uid: string,
  per_user_cap: number,
  app_cap: number,
  now: Date = new Date(),
): Promise<AutocompleteReservation> {
  const today = day_key(now);
  const user_ref = db.collection("autocomplete_usage").doc(uid);
  const app_ref = db.collection("usage_daily").doc(today);
  return db.runTransaction(async (transaction) => {
    const [user_snapshot, app_snapshot] = await transaction.getAll(user_ref, app_ref);
    const user_next = next_user_day_count(user_snapshot.data(), today, per_user_cap);
    if (user_next === null) {
      return "user_cap";
    }
    const app_next = next_timing_count(app_snapshot.get("autocomplete_calls"), app_cap);
    if (app_next === null) {
      return "app_cap";
    }
    transaction.set(user_ref, { day_key: today, count: user_next, updated_at: FieldValue.serverTimestamp() });
    transaction.set(app_ref, { autocomplete_calls: app_next, updated_at: FieldValue.serverTimestamp() }, { merge: true });
    return "ok";
  });
}
