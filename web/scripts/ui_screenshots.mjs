// Screenshots of the planner and a sample result at phone and desktop sizes. No real searches:
// the search call is answered with SAMPLE_RESULT.
//
//   firebase emulators:start --only auth            (project root)
//   VITE_USE_EMULATORS=true npm run dev             (in /web)
//   node scripts/ui_screenshots.mjs [--dark]         (in /web; images go to ../test-results/ui)

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const APP_URL = "http://localhost:5173";
const OUT = join(import.meta.dirname, "..", "..", "test-results", "ui");
const DARK = process.argv.includes("--dark");
mkdirSync(OUT, { recursive: true });

const SAMPLE_RESULT = {
  total_minutes: 31,
  total_miles: 11.4,
  timing_source: "google",
  stops_in_order: [
    { query: "kohls", name: "Kohl's", address: "3800 Park Mill Run Drive, Hilliard, OH 43026", place_id: null, position: "any", locked: false },
    { query: "Target", name: "Target", address: "6000 Sawmill Road, Dublin, OH 43017", place_id: null, position: "any", locked: false },
    { query: "chick fil a", name: "Chick-fil-A", address: "3800 West Dublin Granville Road, Columbus, OH 43235", place_id: null, position: "last", locked: true },
  ],
  legs: [
    { from_label: "2060 Crown Plaza Drive", to_label: "Kohl's", minutes: 9, miles: 3.6 },
    { from_label: "Kohl's", to_label: "Target", minutes: 8, miles: 3.1 },
    { from_label: "Target", to_label: "Chick-fil-A", minutes: 5, miles: 1.8 },
    { from_label: "Chick-fil-A", to_label: "Thims Court", minutes: 9, miles: 2.9 },
  ],
  maps_url: "https://www.google.com/maps/dir/?api=1&origin=x&destination=y&travelmode=driving",
  apple_maps_url: "https://maps.apple.com/directions?source=x&destination=y&mode=driving",
  provider: "geoapify",
  attribution: [
    { label: "Powered by Geoapify", url: "https://www.geoapify.com/" },
    { label: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" },
  ],
  end_place_id: "p_end",
  end_label: "Thims Court",
  searches_left: 18,
  resets_on: "2027-01-01",
  free_searches_per_month: 20,
};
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
      const body = url.includes("get_usage") ? USAGE : SAMPLE_RESULT;
      await new Promise((resolve) => setTimeout(resolve, url.includes("find_best_route") ? 600 : 0));
      await route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ result: body }) });
    },
  );
}

async function fill(page) {
  await page.fill("#start_input", "2060 Crown Plaza Dr, Columbus, OH 43235");
  await page.fill("#stop_input_0", "kohls");
  await page.click("#add_stop_button");
  await page.fill("#stop_input_1", "Target");
  await page.click("#add_stop_button");
  await page.fill("#stop_input_2", "chick fil a");
  await page.selectOption("#stop_position_2", "last");
  await page.fill("#end_input", "Thims Ct, Hilliard, OH");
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
  await fill(page);
  await page.screenshot({ path: join(OUT, `${name}_filled${suffix}.png`), fullPage: true });
  await page.click("#find_button");
  await page.waitForSelector("#result_card:not([hidden])");
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(OUT, `${name}_result${suffix}.png`), fullPage: true });
  problems.push(...(await layout_problems(page)).map((problem) => `${name}: ${problem}`));
  await page.check("#keep_order_toggle", { force: true });
  await page.screenshot({ path: join(OUT, `${name}_keep_order${suffix}.png`), fullPage: false });
}
await browser.close();
console.log(problems.length === 0 ? "Layout: no overflow, every control at least 44 px." : ["Layout problems:", ...problems].join("\n  "));
console.log(`Screenshots in ${OUT}`);
process.exit(problems.length === 0 ? 0 : 1);
