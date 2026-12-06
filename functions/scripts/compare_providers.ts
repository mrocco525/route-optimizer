// Runs the same trips through every map provider and compares the results.
//
//   cd functions && npm run compare
//
// Reads GOOGLE_MAPS_API_KEY and GEOAPIFY_API_KEY from functions/.secret.local, calls the real
// provider APIs (billed like production) with no Firestore, prints one table per trip and writes
// the same tables to docs/provider_comparison.md. Each trip runs twice per provider so the second
// run shows the branch cache (an in-memory copy of branch_cache). Keys are never printed.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { create_memory_branch_cache, type BranchCache } from "../src/branch_cache";
import { DEFAULT_GEOAPIFY_TIME_FACTOR, MAP_PROVIDER_NAMES, METERS_PER_MILE, type ProviderName } from "../src/config";
import { create_provider, type ProviderKeys } from "../src/providers/select_provider";
import type { ProviderUsage } from "../src/providers/types";
import { new_search_stats, plan_route, type PlannedRoute, type SearchStats } from "../src/route_planner";
import { create_google_route_timer, time_route_with_google, type TimingPoint } from "../src/route_timing";
import type { RouteRequest } from "../src/types";

// Compiled to lib/compare/scripts/, three levels below functions/.
const FUNCTIONS_DIR = resolve(__dirname, "..", "..", "..");
const SECRET_FILE = join(FUNCTIONS_DIR, ".secret.local");
const REPORT_FILE = resolve(FUNCTIONS_DIR, "..", "docs", "provider_comparison.md");

/** Paid list prices read 2026-12-06 (see docs/map_api_options.md). */
const GOOGLE_TEXT_SEARCH_PRO_PER_REQUEST = 32 / 1000;
const GOOGLE_ROUTE_MATRIX_PER_ELEMENT = 5 / 1000;
const GOOGLE_COMPUTE_ROUTES_PER_CALL = 5 / 1000;
/** Geoapify API 10 plan: $59 a month for 10,000 credits a day (about 300,000 a month). */
const GEOAPIFY_PER_CREDIT = 59 / 300_000;
const RUNS_PER_TRIP = 2;

interface Trip {
  label: string;
  request: RouteRequest;
}

const CROWN_PLAZA = "2060 Crown Plaza Dr, Columbus, OH 43235";
const THIMS_CT = "Thims Ct, Hilliard, OH";

const TRIPS: Trip[] = [
  {
    label: "a) Crown Plaza > Target, Whole Foods > Thims Ct",
    request: {
      start: { kind: "text", text: CROWN_PLAZA },
      stops: ["Target", "Whole Foods"],
      end: { kind: "text", text: THIMS_CT },
      keep_order: false,
    },
  },
  {
    label: "b) Thims Ct > Kroger, Costco, Meijer > Thims Ct",
    request: {
      start: { kind: "text", text: THIMS_CT },
      stops: ["Kroger", "Costco", "Meijer"],
      end: { kind: "text", text: THIMS_CT },
      keep_order: false,
    },
  },
  {
    label: "c) Thims Ct > Walmart, Target (keep order) > Crown Plaza",
    request: {
      start: { kind: "text", text: THIMS_CT },
      stops: ["Walmart", "Target"],
      end: { kind: "text", text: CROWN_PLAZA },
      keep_order: true,
    },
  },
];

const KEY_NAMES = ["GOOGLE_MAPS_API_KEY", "GEOAPIFY_API_KEY"] as const;

/** Parses KEY=VALUE lines. Values are kept in memory only. */
function read_secret_file(path: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const raw_line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw_line.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    const equals = line.indexOf("=");
    if (equals <= 0) {
      continue;
    }
    const name = line.slice(0, equals).trim();
    const value = line
      .slice(equals + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, "$2");
    values.set(name, value);
  }
  return values;
}

function load_keys(): ProviderKeys {
  if (!existsSync(SECRET_FILE)) {
    console.error(`Refusing to run: ${SECRET_FILE} does not exist. Add ${KEY_NAMES.join(" and ")} to it.`);
    process.exit(1);
  }
  const values = read_secret_file(SECRET_FILE);
  const missing = KEY_NAMES.filter((name) => !values.get(name));
  if (missing.length > 0) {
    console.error(`Refusing to run: ${missing.join(" and ")} missing or empty in functions/.secret.local.`);
    process.exit(1);
  }
  return {
    google_maps_api_key: values.get("GOOGLE_MAPS_API_KEY") as string,
    geoapify_api_key: values.get("GEOAPIFY_API_KEY") as string,
  };
}

interface RunResult {
  provider: ProviderName;
  run: number;
  route: PlannedRoute | null;
  error: string | null;
  usage: ProviderUsage;
  stats: SearchStats;
  google_timing_calls: number;
}

function estimated_cost(result: RunResult): number {
  const { provider, usage, google_timing_calls } = result;
  if (provider === "google") {
    // Typed starts and ends use Text Search Pro too.
    const text_searches = usage.geocode_requests + usage.place_search_requests;
    return text_searches * GOOGLE_TEXT_SEARCH_PRO_PER_REQUEST + usage.matrix_elements * GOOGLE_ROUTE_MATRIX_PER_ELEMENT;
  }
  return (usage.credits ?? 0) * GEOAPIFY_PER_CREDIT + google_timing_calls * GOOGLE_COMPUTE_ROUTES_PER_CALL;
}

function drive(seconds: number | null, meters: number | null, about = false): string {
  if (seconds === null || meters === null) {
    return "-";
  }
  const minutes = Math.round(seconds / 60);
  const miles = Math.round((meters / METERS_PER_MILE) * 10) / 10;
  return `${about ? "about " : ""}${minutes} min, ${miles} mi`;
}

/** Total time and the slowest step, e.g. "1840 ms (Costco search 1210 ms)". */
function latency(stats: SearchStats): string {
  const steps: [string, number | null][] = [
    ["geocode", stats.geocode_ms],
    ...stats.stops.map((stop): [string, number | null] => [`${stop.stop} search (${stop.path})`, stop.store_search_ms]),
    ["matrix", stats.matrix_ms],
    ["Google timing", stats.google_timing_ms],
  ];
  const slowest = steps
    .filter((step): step is [string, number] => step[1] !== null)
    .reduce<[string, number] | null>((best, step) => (best === null || step[1] > best[1] ? step : best), null);
  const total = stats.total_ms === null ? "-" : `${stats.total_ms} ms`;
  return slowest ? `${total} (slowest: ${slowest[0]} ${slowest[1]} ms)` : total;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function format_row(result: RunResult): string {
  const { provider, run, route, error, usage, stats } = result;
  const path_of = new Map(stats.stops.map((stop) => [stop.stop, stop.path]));
  const branches = route
    ? route.stops_in_order
        .map((stop) => `${stop.query} (${path_of.get(stop.query) ?? "?"}): ${stop.name}, ${stop.address}`)
        .join("<br>")
    : `Error: ${error}`;

  let google_time = "-";
  let padded_time = "-";
  let raw_time = "-";
  if (provider === "google") {
    google_time = drive(stats.raw_total_seconds, stats.raw_total_meters);
  } else if (stats.raw_total_seconds !== null) {
    raw_time = drive(stats.raw_total_seconds, stats.raw_total_meters);
    padded_time = drive(stats.raw_total_seconds * DEFAULT_GEOAPIFY_TIME_FACTOR, stats.raw_total_meters, true);
    google_time =
      stats.timing_source === "google"
        ? drive(stats.shown_total_seconds, stats.shown_total_meters)
        : `failed (${stats.timing_fallback_reason})`;
  }

  const requests =
    `${usage.geocode_requests} geocode, ${usage.place_search_requests} place search, ${usage.matrix_requests} matrix` +
    (result.google_timing_calls > 0 ? `, ${result.google_timing_calls} Google timing` : "");
  const matrix =
    usage.credits === null
      ? `${usage.matrix_elements} elements`
      : `${usage.matrix_elements} elements, ${usage.credits} credits in all`;
  const cost = `$${estimated_cost(result).toFixed(4)}`;
  return `| ${[provider, String(run), branches, google_time, padded_time, raw_time, latency(stats), requests, matrix, cost]
    .map(cell)
    .join(" | ")} |`;
}

function trip_table(trip: Trip, results: RunResult[]): string {
  return [
    `### ${trip.label}`,
    "",
    "| Provider | Run | Branches chosen (how found) | Google time | Padded Geoapify | Raw Geoapify | Latency | Requests | Matrix use | Est. cost at paid rates |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...results.map(format_row),
    "",
  ].join("\n");
}

async function run_once(
  trip: Trip,
  run: number,
  provider_name: ProviderName,
  keys: ProviderKeys,
  cache: BranchCache,
): Promise<RunResult> {
  const provider = create_provider(provider_name, keys);
  let google_timing_calls = 0;
  const route_timer = create_google_route_timer(
    { enabled: true, api_key: keys.google_maps_api_key },
    // No daily cap here: the script makes 6 timing calls a run.
    { reserve: async () => true },
    (points: TimingPoint[], api_key: string) => {
      google_timing_calls += 1;
      return time_route_with_google(points, api_key);
    },
  );
  const stats = new_search_stats(provider_name);
  try {
    const { route } = await plan_route(provider, trip.request, {
      branch_cache: cache,
      route_timer,
      time_factor: DEFAULT_GEOAPIFY_TIME_FACTOR,
      stats,
    });
    return { provider: provider_name, run, route, error: null, usage: provider.usage(), stats, google_timing_calls };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { provider: provider_name, run, route: null, error: message, usage: provider.usage(), stats, google_timing_calls };
  }
}

async function main(): Promise<void> {
  const keys = load_keys();
  // One cache per provider, shared by every trip and run, like branch_cache in Firestore.
  const caches = new Map(MAP_PROVIDER_NAMES.map((name) => [name, create_memory_branch_cache()]));
  const sections: string[] = [];
  for (const trip of TRIPS) {
    const results: RunResult[] = [];
    for (const provider_name of MAP_PROVIDER_NAMES) {
      for (let run = 1; run <= RUNS_PER_TRIP; run += 1) {
        results.push(await run_once(trip, run, provider_name, keys, caches.get(provider_name) as BranchCache));
      }
    }
    const table = trip_table(trip, results);
    console.log(table);
    sections.push(table);
  }
  const report = [
    "# Provider comparison",
    "",
    `Generated by \`npm run compare\` in /functions on ${new Date().toISOString()}.`,
    "",
    "Each trip runs twice per provider. Geoapify's second run answers stores from the branch cache;",
    "Google never caches (its terms only allow caching place IDs and coordinates).",
    "",
    "- **Google time:** for Google, its own route matrix; for Geoapify, one Google computeRoutes call on the",
    "  route Geoapify picked (what the app shows when Google timing is on).",
    `- **Padded Geoapify:** Geoapify's free-flow time x ${DEFAULT_GEOAPIFY_TIME_FACTOR} (GEOAPIFY_TIME_FACTOR), shown as "about" when Google timing is unavailable.`,
    "- **Raw Geoapify:** Geoapify's free-flow time, which picks the branches and the order.",
    "- **Latency:** the whole search on this PC, and its slowest step. Paths: cache, category (specific store",
    "  categories), address (geocoding lookup), broad (the slow \"commercial\" category), text_search (Google).",
    "- **Cost:** paid list prices, free tiers ignored: Google Text Search Pro $32 per 1,000 requests (typed start",
    "  and end included), Route Matrix Essentials $5 per 1,000 elements, Compute Routes Essentials $5 per",
    "  1,000 calls; Geoapify at the API 10 plan rate ($59 a month for 10,000 credits a day, about $0.0002 a credit).",
    "",
    ...sections,
  ].join("\n");
  writeFileSync(REPORT_FILE, report, "utf8");
  console.log(`Wrote ${REPORT_FILE}`);
}

main().catch((error: unknown) => {
  console.error("Comparison failed:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
