// Screenshots of the planner and a sample result at phone and desktop sizes. No real searches:
// the search call is answered with SAMPLE_RESULT.
//
//   firebase emulators:start --only auth            (project root)
//   VITE_USE_EMULATORS=true npm run dev             (in /web)
//   node scripts/ui_screenshots.mjs [--dark]         (in /web; images go to ../test-results/ui)

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const APP_URL = "http://localhost:5173";
const OUT = join(import.meta.dirname, "..", "..", "test-results", "ui");
const DARK = process.argv.includes("--dark");
mkdirSync(OUT, { recursive: true });

const STOPS = [
  { query: "kohls", name: "Kohl's", address: "3800 Park Mill Run Drive, Hilliard, OH 43026", place_id: null, position: "any", locked: false, location: { lat: 40.03, lng: -83.14 }, category_label: null, hours: { status: "open", note: "Open until 10 PM" }, fuel_prices: null },
  { query: "Target", name: "Target", address: "6000 Sawmill Road, Dublin, OH 43017", place_id: null, position: "any", locked: false, location: { lat: 40.0995, lng: -83.1156 }, category_label: null, hours: { status: "closes_soon", note: "Closes 9 PM" }, fuel_prices: null },
  { query: "gas", name: "Speedway", address: "4200 Tuller Road, Dublin, OH 43017", place_id: null, position: "last", locked: true, location: { lat: 40.09, lng: -83.09 }, category_label: "Any gas station", hours: { status: "open", note: "Open 24 hours" }, fuel_prices: [{ label: "Regular", price: 2.899, updated_at: null }, { label: "Premium", price: 3.799, updated_at: null }] },
];
const LEGS = [
  { from_label: "2060 Crown Plaza Drive", to_label: "Kohl's", minutes: 9, miles: 3.6 },
  { from_label: "Kohl's", to_label: "Target", minutes: 8, miles: 3.1 },
  { from_label: "Target", to_label: "Speedway", minutes: 5, miles: 1.8 },
  { from_label: "Speedway", to_label: "2060 Crown Plaza Drive", minutes: 9, miles: 2.9 },
];
const SAMPLE_RESULT = {
  total_minutes: 31,
  total_miles: 11.4,
  timing_source: "google",
  stops_in_order: STOPS,
  legs: LEGS,
  maps_url: "https://www.google.com/maps/dir/?api=1&origin=x&destination=y&travelmode=driving",
  apple_maps_url: "https://maps.apple.com/directions?source=x&destination=y&mode=driving",
  provider: "geoapify",
  attribution: [
    { label: "Powered by Geoapify", url: "https://www.geoapify.com/" },
    { label: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" },
  ],
  end_place_id: "start",
  end_label: "2060 Crown Plaza Drive",
  start_location: { lat: 40.095, lng: -83.061 },
  end_location: { lat: 40.095, lng: -83.061 },
  alternatives: [
    {
      stop_query: "Target",
      replaces_name: "Target",
      name: "Target",
      address: "3955 Sawmill Road, Columbus, OH 43235",
      delta_minutes: 4,
      route: {
        total_minutes: 35,
        total_miles: 12.6,
        timing_source: "padded",
        stops_in_order: [STOPS[0], { ...STOPS[1], address: "3955 Sawmill Road, Columbus, OH 43235", location: { lat: 40.071, lng: -83.092 }, hours: { status: "open", note: "Open until 10 PM" } }, STOPS[2]],
        legs: LEGS.map((leg, index) => ({ ...leg, minutes: leg.minutes + (index === 1 ? 4 : 0) })),
        maps_url: "https://www.google.com/maps/dir/?api=1&alt=1",
        apple_maps_url: "https://maps.apple.com/directions?alt=1",
      },
    },
  ],
  searches_left: 18,
  resets_on: "2027-01-01",
  free_searches_per_month: 20,
};
// The probe map from the design pass, if it's there; otherwise no map.
const MAP_FILE = process.env.MAP_IMAGE;
const MAP_IMAGE = MAP_FILE && existsSync(MAP_FILE) ? `data:image/jpeg;base64,${readFileSync(MAP_FILE).toString("base64")}` : null;
const USAGE = { searches_left: 19, resets_on: "2027-01-01", plan: "free", free_searches_per_month: 20 };

async function fake_backend(page) {
  // Only the functions emulator (port 5001). A broader pattern also caught the Auth emulator's
  // sign-in traffic and the popup never finished.
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
  await page.route(
    (url) => url.port === "5001",
    async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.fulfill({ status: 204, headers: cors });
        return;
      }
      const url = route.request().url();
      const body = url.includes("get_usage") ? USAGE : url.includes("route_map") ? { image: MAP_IMAGE } : SAMPLE_RESULT;
      await new Promise((resolve) => setTimeout(resolve, url.includes("find_best_route") ? 600 : 0));
      await route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ result: body }) });
    },
  );
}

async function fill(page) {
  await page.fill("#start_input", "2060 Crown Plaza Dr, Columbus, OH 43235");
  await page.fill("#stop_input_0", "kohls");
  await page.press("#stop_input_0", "Escape");
  await page.click("#add_stop_button");
  await page.fill("#stop_input_1", "Target");
  await page.press("#stop_input_1", "Escape");
  await page.click("#add_stop_button");
  await page.fill("#stop_input_2", "gas");
  await page.press("#stop_input_2", "Escape");
  await page.selectOption("#stop_position_2", "last");
  if ((await page.getAttribute("#round_trip_button", "aria-pressed")) !== "true") {
    await page.click("#round_trip_button");
  }
  await page.locator("#start_input").focus();
}

/** Sideways overflow and visible controls smaller than 44 px. */
async function layout_problems(page) {
  return page.evaluate(() => {
    const found = [];
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (overflow > 0) {
      found.push(`page is ${overflow}px too wide`);
    }
    const selector = "button, input:not([type=checkbox]), select, a.primary_button, a.secondary_button, .toggle_row, .checkbox_row";
    for (const element of document.querySelectorAll(selector)) {
      if (element.offsetParent === null || element.classList.contains("toggle_input")) {
        continue;
      }
      const box = element.getBoundingClientRect();
      if (box.height < 44 || box.width < 44) {
        found.push(`${element.id || element.textContent.trim().slice(0, 24) || element.className} is ${Math.round(box.width)}x${Math.round(box.height)}`);
      }
    }
    return found;
  });
}

/** Signs in through the Auth emulator: an existing test account if there is one, else a new one. */
async function sign_in(page) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.click("#sign_in_button")]);
    await popup.waitForLoadState("networkidle");
    if ((await popup.locator("li.js-reuse-account").count()) > 0) {
      await popup.locator("li.js-reuse-account").first().click();
    } else {
      await popup.click("li.js-new-account");
      await popup.waitForSelector("#email-input", { state: "visible" });
      await popup.fill("#email-input", `ui.${Date.now()}@example.com`);
      await popup.fill("#display-name-input", "Mason");
      await popup.click("#sign-in");
    }
    await popup.waitForEvent("close", { timeout: 6000 }).catch(() => undefined);
    if (!popup.isClosed()) {
      await popup.close();
      continue;
    }
    if (await page.waitForSelector("#footer_account:not([hidden])", { timeout: 6000 }).then(() => true, () => false)) {
      return;
    }
  }
  throw new Error("Couldn't sign in through the Auth emulator");
}

const browser = await chromium.launch();
const suffix = DARK ? "_dark" : "";
const problems = [];
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: DARK ? "dark" : "light", deviceScaleFactor: 2 });
const page = await context.newPage();
await fake_backend(page);
await page.goto(APP_URL);
await page.waitForSelector("#sign_in_button:not([hidden])");
await page.screenshot({ path: join(OUT, `390_signed_out${suffix}.png`) });
// Sign in once; the session survives reloads, so every size reuses it.
await sign_in(page);
for (const [name, viewport] of [["390", { width: 390, height: 844 }], ["320", { width: 320, height: 640 }], ["1280", { width: 1280, height: 860 }]]) {
  await page.setViewportSize(viewport);
  await page.reload();
  await page.waitForSelector("#footer_account:not([hidden])");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(OUT, `${name}_empty${suffix}.png`) });
  // Autofill: type "tar" into the first stop.
  await page.locator("#stop_input_0").fill("");
  await page.locator("#stop_input_0").pressSequentially("tar");
  await page.waitForSelector("#stop_input_0_suggestions:not([hidden])");
  await page.screenshot({ path: join(OUT, `${name}_autofill${suffix}.png`) });
  await fill(page);
  await page.screenshot({ path: join(OUT, `${name}_filled${suffix}.png`), fullPage: true });
  await page.click("#find_button");
  await page.waitForSelector("#result_card:not([hidden])");
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(OUT, `${name}_result${suffix}.png`), fullPage: true });
  await page.click(".swap_button");
  await page.waitForSelector(".swap_banner");
  await page.screenshot({ path: join(OUT, `${name}_swapped${suffix}.png`), fullPage: true });
  await page.click(".swap_banner .link_button");
  problems.push(...(await layout_problems(page)).map((problem) => `${name}: ${problem}`));
  await page.check("#keep_order_toggle", { force: true });
  await page.screenshot({ path: join(OUT, `${name}_keep_order${suffix}.png`), fullPage: false });
}
await browser.close();
console.log(problems.length === 0 ? "Layout: no overflow, every control at least 44 px." : ["Layout problems:", ...problems].join("\n  "));
console.log(`Screenshots in ${OUT}`);
process.exit(problems.length === 0 ? 0 : 1);
