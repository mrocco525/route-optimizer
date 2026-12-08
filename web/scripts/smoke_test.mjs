// Live smoke test: real Geoapify and Google calls through the local emulators.
//
//   1. firebase emulators:start --only auth,functions,firestore   (project root, Java 21+)
//   2. node web/scripts/smoke_test.mjs                             (second terminal)
//
// Signs in to the Auth emulator as a fake Google user (an unsigned token only the emulator
// accepts) and runs three searches. Each one is a real search: about 2 geocodes, 1-2 place
// searches and 1 matrix on Geoapify, plus 1 Google route timing. Keys stay in
// functions/.secret.local, read by the emulator; this script never sees them.

import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";

const PROJECT_ID = "route-optimizer-32d15";
const MAX_MAPS_URL_LENGTH = 2048;

const app = initializeApp({ apiKey: "emulator-only", projectId: PROJECT_ID, authDomain: `${PROJECT_ID}.firebaseapp.com` });
const auth = getAuth(app);
connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
const functions = getFunctions(app, "us-central1");
connectFunctionsEmulator(functions, "127.0.0.1", 5001);
const find_best_route = httpsCallable(functions, "find_best_route", { timeout: 70_000 });
const route_map = httpsCallable(functions, "route_map", { timeout: 30_000 });

const START = { kind: "text", text: "2060 Crown Plaza Dr, Columbus, OH 43235" };
const END = { kind: "text", text: "Thims Ct, Hilliard, OH" };
const RUNS = [
  { name: "a) Target + Whole Foods, any order", request: { start: START, end: END, stops: ["Target", "Whole Foods"], keep_order: false } },
  { name: "b) Whole Foods + Target, keep order", request: { start: START, end: END, stops: ["Whole Foods", "Target"], keep_order: true } },
  { name: "c) Kroger only", request: { start: START, end: END, stops: ["Kroger"], keep_order: false } },
  {
    name: "d) Round trip: kohls, then any gas station last, leaving now",
    request: {
      start: START,
      end: { kind: "start" },
      stops: ["kohls", "gas"],
      stop_positions: ["any", "last"],
      keep_order: false,
      departure: { epoch_ms: Date.now(), time_zone: "America/New_York", dwell_minutes: 15 },
    },
    map: true,
  },
];

function check(condition, message, problems) {
  if (!condition) {
    problems.push(message);
  }
}

function check_result(run, result) {
  const problems = [];
  const stop_count = run.request.stops.length;
  check(result.total_minutes > 0 && result.total_minutes < 120, `total_minutes ${result.total_minutes} not in 1-119`, problems);
  check(result.total_miles > 0, `total_miles ${result.total_miles} not above 0`, problems);
  check(result.stops_in_order.length === stop_count, `expected ${stop_count} stops, got ${result.stops_in_order.length}`, problems);
  check(result.legs.length === stop_count + 1, `expected ${stop_count + 1} legs, got ${result.legs.length}`, problems);
  check(result.stops_in_order.every((stop) => stop.name && stop.address), "a stop is missing its name or address", problems);
  if (result.provider === "google") {
    check(result.stops_in_order.every((stop) => /^[A-Za-z0-9_-]{10,}$/.test(stop.place_id ?? "")), "a stop has no real Google place ID", problems);
    check(result.maps_url.includes("waypoint_place_ids="), "maps_url has no waypoint_place_ids", problems);
  } else {
    // Geoapify IDs are never put in links; waypoints are "Name, address" text. Only a branch from
    // the Google Places fallback carries a (Google) place ID, and then Google is attributed.
    const google_attributed = result.attribution.some((item) => item.label === "Google Maps");
    check(
      result.stops_in_order.every((stop) => stop.place_id === null || (google_attributed && /^[A-Za-z0-9_-]{10,}$/.test(stop.place_id))),
      "a Geoapify stop leaked a place ID",
      problems,
    );
    check(result.maps_url.includes("waypoints="), "maps_url has no waypoints", problems);
  }
  check(result.maps_url.startsWith("https://www.google.com/maps/dir/?api=1"), "maps_url has the wrong prefix", problems);
  check(result.maps_url.length < MAX_MAPS_URL_LENGTH, `maps_url is ${result.maps_url.length} characters`, problems);
  if (result.apple_maps_url) {
    check(result.apple_maps_url.startsWith("https://maps.apple.com/directions?"), "apple_maps_url has the wrong prefix", problems);
    check(result.apple_maps_url.length < MAX_MAPS_URL_LENGTH, "apple_maps_url is too long", problems);
  }
  if (run.request.end.kind === "start") {
    check(JSON.stringify(result.end_location) === JSON.stringify(result.start_location), "a round trip should end at the start", problems);
    check(result.legs[result.legs.length - 1].to_label === result.legs[0].from_label, "the last leg should return to the start", problems);
  }
  if (run.request.stops.includes("gas")) {
    const gas = result.stops_in_order.find((stop) => stop.query === "gas");
    check(gas?.category_label === "Any gas station", "the gas stop should be labelled Any gas station", problems);
    check(result.stops_in_order[result.stops_in_order.length - 1]?.query === "gas", "the gas stop should be last", problems);
  }
  check(Array.isArray(result.alternatives), "alternatives should be a list", problems);
  for (const alternative of result.alternatives ?? []) {
    check(alternative.route.stops_in_order.length === stop_count, "an alternative has the wrong number of stops", problems);
  }
  if (run.request.keep_order) {
    check(
      result.stops_in_order.map((stop) => stop.query).join("|") === run.request.stops.join("|"),
      "keep_order changed the stop order",
      problems,
    );
  }
  return problems;
}

const fake_google_token = JSON.stringify({ sub: "smoke-test-user", email: "smoke.test@example.com", email_verified: true, name: "Smoke Test" });
const { user } = await signInWithCredential(auth, GoogleAuthProvider.credential(fake_google_token));
console.log(`Signed in to the Auth emulator as ${user.email} (${user.uid})\n`);

let failures = 0;
for (const run of RUNS) {
  try {
    const { data: result } = await find_best_route(run.request);
    const problems = check_result(run, result);
    failures += problems.length > 0 ? 1 : 0;
    const about = result.timing_source === "padded" ? "about " : "";
    console.log(`${problems.length === 0 ? "PASS" : "FAIL"}  ${run.name}`);
    console.log(`      ${about}${result.total_minutes} min, ${result.total_miles} mi (times from ${result.timing_source}, provider ${result.provider})`);
    result.stops_in_order.forEach((stop, index) => console.log(`      ${index + 1}. ${stop.name}, ${stop.address}`));
    console.log(`      searches left: ${result.searches_left}`);
    console.log(`      maps_url (${result.maps_url.length} chars): ${result.maps_url}`);
    result.stops_in_order.forEach((stop) => {
      const extras = [stop.hours?.note].filter(Boolean);
      if (extras.length > 0) {
        console.log(`      ${stop.name}: ${extras.join(" | ")}`);
      }
    });
    (result.alternatives ?? []).forEach((alt) => console.log(`      alternative: ${alt.name}, ${alt.address} (${alt.delta_minutes >= 0 ? "+" : ""}${alt.delta_minutes} min)`));
    if (run.map) {
      const points = [
        { ...result.start_location, label: "S" },
        ...result.stops_in_order.map((stop, index) => ({ ...stop.location, label: String(index + 1) })),
        { ...result.end_location, label: "E" },
      ];
      const { data } = await route_map({ points });
      const ok = typeof data.image === "string" && data.image.startsWith("data:image/");
      if (!ok) {
        problems.push("route_map returned no image");
      }
      console.log(`      map: ${ok ? `${Math.round(data.image.length / 1024)} KB image` : "none"}`);
    }
    problems.forEach((problem) => console.log(`      ! ${problem}`));
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${run.name}\n      ${error.code ?? "error"}: ${error.message}`);
  }
  console.log("");
}

console.log(failures === 0 ? "All smoke runs passed." : `${failures} smoke run(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
