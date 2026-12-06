// Runs the same trips through every map provider and compares the results.
//
//   cd functions && npm run compare
//
// Reads GOOGLE_MAPS_API_KEY and GEOAPIFY_API_KEY from functions/.secret.local, calls the real
// provider APIs (billed like production) with no Firestore, prints one table per trip and writes
// the same tables to docs/provider_comparison.md. Keys are never printed.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MAP_PROVIDER_NAMES, type ProviderName } from "../src/config";
import { create_provider, type ProviderKeys } from "../src/providers/select_provider";
import type { ProviderUsage } from "../src/providers/types";
import { plan_route, type PlannedRoute } from "../src/route_planner";
import type { RouteRequest } from "../src/types";

// Compiled to lib/compare/scripts/, three levels below functions/.
const FUNCTIONS_DIR = resolve(__dirname, "..", "..", "..");
const SECRET_FILE = join(FUNCTIONS_DIR, ".secret.local");
const REPORT_FILE = resolve(FUNCTIONS_DIR, "..", "docs", "provider_comparison.md");

/** Paid list prices read 2026-12-06 (see docs/map_api_options.md). */
const GOOGLE_TEXT_SEARCH_PRO_PER_REQUEST = 32 / 1000;
const GOOGLE_ROUTE_MATRIX_PER_ELEMENT = 5 / 1000;
/** Geoapify API 10 plan: $59 a month for 10,000 credits a day (about 300,000 a month). */
const GEOAPIFY_PER_CREDIT = 59 / 300_000;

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
  route: PlannedRoute | null;
  error: string | null;
  usage: ProviderUsage;
}

function estimated_cost(provider: ProviderName, usage: ProviderUsage): number {
  if (provider === "google") {
    // Typed starts and ends use Text Search Pro too.
    const text_searches = usage.geocode_requests + usage.place_search_requests;
    return text_searches * GOOGLE_TEXT_SEARCH_PRO_PER_REQUEST + usage.matrix_elements * GOOGLE_ROUTE_MATRIX_PER_ELEMENT;
  }
  return (usage.credits ?? 0) * GEOAPIFY_PER_CREDIT;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function format_row(result: RunResult): string {
  const { provider, route, error, usage } = result;
  const branches = route
    ? route.stops_in_order.map((stop) => `${stop.query}: ${stop.name}, ${stop.address}`).join("<br>")
    : `Error: ${error}`;
  const totals = route ? `${route.total_minutes} min, ${route.total_miles} mi` : "-";
  const requests = `${usage.geocode_requests} geocode, ${usage.place_search_requests} place search, ${usage.matrix_requests} matrix`;
  const matrix =
    usage.credits === null
      ? `${usage.matrix_elements} elements`
      : `${usage.matrix_elements} elements, ${usage.credits} credits in all`;
  const cost = `$${estimated_cost(provider, usage).toFixed(4)}`;
  return `| ${[provider, branches, totals, requests, matrix, cost].map(cell).join(" | ")} |`;
}

function trip_table(trip: Trip, results: RunResult[]): string {
  return [
    `### ${trip.label}`,
    "",
    "| Provider | Branches chosen (in visiting order) | Total | Requests | Matrix use | Est. cost at paid rates |",
    "|---|---|---|---|---|---|",
    ...results.map(format_row),
    "",
  ].join("\n");
}

async function run_trip(trip: Trip, keys: ProviderKeys): Promise<RunResult[]> {
  const results: RunResult[] = [];
  for (const provider_name of MAP_PROVIDER_NAMES) {
    const provider = create_provider(provider_name, keys);
    try {
      const { route } = await plan_route(provider, trip.request);
      results.push({ provider: provider_name, route, error: null, usage: provider.usage() });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({ provider: provider_name, route: null, error: message, usage: provider.usage() });
    }
  }
  return results;
}

async function main(): Promise<void> {
  const keys = load_keys();
  const sections: string[] = [];
  for (const trip of TRIPS) {
    const table = trip_table(trip, await run_trip(trip, keys));
    console.log(table);
    sections.push(table);
  }
  const report = [
    "# Provider comparison",
    "",
    `Generated by \`npm run compare\` in /functions on ${new Date().toISOString()}.`,
    "",
    "Costs use paid list prices: Google Text Search Pro $32 per 1,000 requests (typed start and end addresses",
    "included) and Route Matrix Essentials $5 per 1,000 elements; Geoapify at the API 10 plan rate",
    "($59 a month for 10,000 credits a day, about $0.0002 per credit). Free tiers are ignored.",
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
