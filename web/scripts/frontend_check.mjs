// Frontend check in Chromium against the local emulators.
//
//   1. firebase emulators:start --only auth,functions,firestore    (project root, Java 21+)
//   2. VITE_USE_EMULATORS=true npm run dev                          (in /web, port 5173)
//   3. node scripts/frontend_check.mjs                              (in /web)
//
// Uses 3 real searches (the example route at 390x844 and 320x640, and one store that doesn't
// exist). The other error checks never reach a map provider. Screenshots go to ../test-results.
// With --errors-only it signs in from the header and runs only the error messages (1 real search).

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices } from "playwright";
import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";

const APP_URL = "http://localhost:5173";
const PROJECT_ID = "route-optimizer-32d15";
const FIRESTORE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const SHOTS = join(import.meta.dirname, "..", "..", "test-results");
const MIN_TAP_PX = 44;
const ERRORS_ONLY = process.argv.includes("--errors-only");
// Fresh test accounts each run: the checks use up one account's monthly searches on purpose.
const RUN_ID = Date.now();
mkdirSync(SHOTS, { recursive: true });

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
}

async function fill_example(page, stops) {
  await page.fill("#start_input", "2060 Crown Plaza Dr, Columbus, OH 43235");
  // Back to one stop, then add the rest.
  while ((await page.locator(".stop_row").count()) > 1) {
    await page.click('button[aria-label^="Remove stop"]:not([disabled]) >> nth=-1');
  }
  for (let index = 0; index < stops.length; index += 1) {
    if (index > 0) {
      await page.click("#add_stop_button");
    }
    await page.fill(`#stop_input_${index}`, stops[index]);
    // Close the autofill list, as a tap elsewhere would, so it doesn't cover the next control.
    await page.press(`#stop_input_${index}`, "Escape");
  }
  // A round trip from an earlier run would hide the end field.
  if ((await page.getAttribute("#round_trip_button", "aria-pressed")) === "true") {
    await page.click("#round_trip_button");
  }
  await page.fill("#end_input", "Thims Ct, Hilliard, OH");
}

/**
 * Signs in through the Auth emulator's fake Google screen, opened by `trigger`. Reuses an
 * existing test account when there is one; the emulator's form sometimes ignores a click, so a
 * stalled popup is closed and opened again.
 */
async function sign_in_through_popup(page, email, trigger = "#find_button") {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.click(trigger)]);
    await popup.waitForLoadState("networkidle");
    const existing = popup.locator("li.js-reuse-account", { hasText: email });
    if ((await existing.count()) > 0) {
      await existing.first().click();
    } else {
      await popup.click("li.js-new-account");
      await popup.waitForSelector("#email-input", { state: "visible" });
      await popup.fill("#email-input", email);
      await popup.fill("#display-name-input", "Frontend Check");
      await popup.click("#sign-in");
    }
    await popup.waitForEvent("close", { timeout: 6000 }).catch(() => undefined);
    if (popup.isClosed()) {
      return;
    }
    await popup.close();
  }
  throw new Error("Couldn't sign in through the Auth emulator");
}

async function message_text(page) {
  await page.waitForSelector("#message_box:not([hidden])", { timeout: 70000 });
  return (await page.textContent("#message_text"))?.trim() ?? "";
}

async function layout_checks(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  record(`${label}: nothing overflows sideways`, overflow <= 0, overflow > 0 ? `${overflow}px too wide` : "");
  const small = await page.evaluate((min) => {
    const selector = "button, input, select, a.primary_button, a.secondary_button, .toggle_row, .checkbox_row";
    return [...document.querySelectorAll(selector)]
      .filter((element) => element.offsetParent !== null && !element.closest("[hidden]"))
      .filter((element) => !(element instanceof HTMLInputElement && element.type === "checkbox" && element.closest(".checkbox_row")))
      .filter((element) => !element.classList.contains("toggle_input"))
      .map((element) => {
        const box = element.getBoundingClientRect();
        return { what: element.id || element.textContent?.trim().slice(0, 30) || element.className, h: Math.round(box.height), w: Math.round(box.width) };
      })
      .filter((box) => box.h < min || box.w < min);
  }, MIN_TAP_PX);
  record(`${label}: tap targets at least ${MIN_TAP_PX}px`, small.length === 0, small.map((s) => `${s.what} ${s.w}x${s.h}`).join(", "));
}

async function result_checks(page, label) {
  await page.waitForSelector("#result_card:not([hidden])", { timeout: 70000 });
  const card = await page.evaluate(() => {
    const card = document.querySelector("#result_card");
    const maps = [...card.querySelectorAll("a")].find((a) => a.textContent.includes("Open in Google Maps"));
    return {
      totals: card.querySelector(".result_totals")?.textContent ?? "",
      stops: card.querySelectorAll(".result_stop").length,
      maps_href: maps?.href ?? "",
      attribution: [...card.querySelectorAll(".google_attribution, .map_attribution, .timing_attribution")].map((p) => p.textContent.trim()),
      usage: document.querySelector("#usage_text")?.textContent ?? "",
    };
  });
  record(`${label}: result card shows totals and 2 stops`, /\d+ min/.test(card.totals) && card.stops === 2, card.totals);
  record(`${label}: Open in Google Maps link`, card.maps_href.startsWith("https://www.google.com/maps/dir/?api=1"));
  const attribution_ok =
    card.attribution.includes("Google Maps") ||
    (card.attribution.some((line) => line.includes("Powered by Geoapify") && line.includes("OpenStreetMap contributors")));
  record(`${label}: attribution line`, attribution_ok, card.attribution.join(" / "));
  record(`${label}: searches-left counter`, /\d+ of \d+ (searches )?left|Premium/.test(card.usage), card.usage);
}

async function seed_usage(uid, count) {
  const month = new Date().toISOString().slice(0, 7);
  const response = await fetch(`${FIRESTORE}/usage/${uid}`, {
    method: "PATCH",
    headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { month_key: { stringValue: month }, search_count: { integerValue: String(count) } } }),
  });
  if (!response.ok) {
    throw new Error(`Seeding usage failed: ${response.status}`);
  }
}

const browser = await chromium.launch();
try {
  // ---- 390 x 844: sign-in gate, example search, error messages ----
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await phone.newPage();
  await page.goto(APP_URL);
  await page.waitForSelector("#sign_in_button:not([hidden])");
  await layout_checks(page, "390x844 form");
  await page.screenshot({ path: join(SHOTS, "390_form.png"), fullPage: true });

  // Autofill: a popular chain, and a lesser-known one that only the full list has.
  await page.locator("#stop_input_0").pressSequentially("tar");
  const first_suggestion = await page.locator("#stop_input_0_suggestions .suggestion_label").first().textContent({ timeout: 5000 });
  record("autofill: tar suggests Target", first_suggestion === "Target", first_suggestion ?? "");
  await page.fill("#stop_input_0", "");
  await page.locator("#stop_input_0").pressSequentially("naf naf");
  const lesser_known = await page
    .locator("#stop_input_0_suggestions .suggestion_label", { hasText: "Naf Naf Grill" })
    .first()
    .waitFor({ timeout: 10000 })
    .then(() => true, () => false);
  record("autofill: the full store list loads (naf naf suggests Naf Naf Grill)", lesser_known);
  await page.screenshot({ path: join(SHOTS, "390_autofill.png") });
  await page.fill("#stop_input_0", "");
  await page.press("#stop_input_0", "Escape");

  if (ERRORS_ONLY) {
    await sign_in_through_popup(page, `errors.check.${Date.now()}@example.com`, "#sign_in_button");
    await page.waitForSelector("#uid_text:not([hidden])");
  } else {
    await fill_example(page, ["Target", "Whole Foods"]);
    await sign_in_through_popup(page, `frontend.check.${RUN_ID}@example.com`);
    record("Find while signed out starts sign-in", true);
    await result_checks(page, "390x844");
    await layout_checks(page, "390x844 result");
    await page.screenshot({ path: join(SHOTS, "390_result.png"), fullPage: true });
  }
  const uid = (await page.textContent("#uid_text"))?.replace("User ID:", "").trim();

  // not-found (a real search)
  await fill_example(page, ["zzzz no such store"]);
  await page.click("#find_button");
  const not_found = await message_text(page);
  record(
    "not-found message names the store, no status code",
    /zzzz no such store/.test(not_found) && /spelling/i.test(not_found) && !/\[\d+\]/.test(not_found),
    not_found,
  );
  await page.screenshot({ path: join(SHOTS, "390_not_found.png"), fullPage: true });

  // resource-exhausted (no map call: refused before the provider)
  await seed_usage(uid, 20);
  await fill_example(page, ["Target"]);
  await page.click("#find_button");
  const exhausted = await message_text(page);
  record("resource-exhausted message shows the reset date", /used all 20 free searches/.test(exhausted) && /reset on \w+ 1, \d{4}/.test(exhausted), exhausted);

  // network error: requests to the functions emulator fail
  await page.route("**/127.0.0.1:5001/**", (route) => route.abort("internetdisconnected"));
  await page.click("#find_button");
  const network = await message_text(page);
  record("network error message", /^(Couldn't reach Route Optimizer|You seem to be offline)/.test(network), network);
  await page.unroute("**/127.0.0.1:5001/**");
  await phone.close();

  // invalid-argument: 4 stops sent straight to the function (the form allows only 3)
  const app = initializeApp({ apiKey: "emulator-only", projectId: PROJECT_ID }, "invalid_argument_check");
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  const functions = getFunctions(app, "us-central1");
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
  await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: "four-stops", email: "four.stops@example.com", email_verified: true })));
  try {
    await httpsCallable(functions, "find_best_route")({
      start: { kind: "text", text: "2060 Crown Plaza Dr" },
      end: { kind: "text", text: "Thims Ct" },
      stops: ["A", "B", "C", "D"],
      keep_order: false,
    });
    record("invalid-argument for 4 stops", false, "the call succeeded");
  } catch (error) {
    record("invalid-argument for 4 stops", error.code === "functions/invalid-argument", `${error.code}: ${error.message}`);
  }

  // ---- iPhone: tapping a suggestion, and Use my location (no searches) ----
  const iphone = await browser.newContext({
    ...devices["iPhone 13"],
    geolocation: { latitude: 40.0952, longitude: -83.0612, accuracy: 18 },
    permissions: ["geolocation"],
  });
  // Like iOS Safari: the field loses focus as the finger lifts, before the tap's click arrives.
  // Tapping a suggestion used to do nothing on iPhone because of this.
  await iphone.addInitScript(() => {
    document.addEventListener("touchend", () => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null), true);
  });
  const phone_page = await iphone.newPage();
  await phone_page.goto(APP_URL);
  await phone_page.waitForSelector("#stop_input_0");
  await phone_page.tap("#stop_input_0");
  await phone_page.keyboard.type("tar");
  await phone_page.waitForSelector("#stop_input_0_suggestions:not([hidden])");
  await phone_page.tap("#stop_input_0_suggestions .suggestion >> nth=0");
  await phone_page.waitForTimeout(400);
  const tapped = await phone_page.inputValue("#stop_input_0");
  record("iPhone: tapping a suggestion fills the stop", tapped === "Target", tapped);

  await phone_page.tap("#use_location_button");
  await phone_page.waitForSelector("#location_status:not([hidden])");
  await phone_page.waitForFunction(() => !document.querySelector("#location_text")?.textContent?.includes("Finding"));
  const location_line = (await phone_page.textContent("#location_text"))?.trim() ?? "";
  record("Use my location shows no accuracy message", location_line.length > 0 && !/accura|rough|\bm\b/i.test(location_line), location_line);
  await phone_page.screenshot({ path: join(SHOTS, "iphone_location.png") });

  // Reorder with Keep my order on: drag stop 3 to the top with a real touch, then use the keyboard.
  await phone_page.fill("#stop_input_0", "Kohl's");
  await phone_page.press("#stop_input_0", "Escape");
  for (const [index, name] of [[1, "Target"], [2, "Chick-fil-A"]]) {
    await phone_page.tap("#add_stop_button");
    await phone_page.fill(`#stop_input_${index}`, name);
    await phone_page.press(`#stop_input_${index}`, "Escape");
  }
  await phone_page.tap(".toggle_row");
  await phone_page.waitForSelector("#stop_handle_2");
  const stop_values = () => phone_page.$$eval(".stop_input", (inputs) => inputs.map((input) => input.value));
  const from = await phone_page.locator("#stop_handle_2").boundingBox();
  const to = await phone_page.locator("#stop_handle_0").boundingBox();
  const cdp = await iphone.newCDPSession(phone_page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const x = from.x + from.width / 2;
  await touch("touchStart", x, from.y + from.height / 2);
  for (let step = 1; step <= 10; step += 1) {
    await touch("touchMove", x, from.y + from.height / 2 + ((to.y - from.y - 10) * step) / 10);
  }
  await phone_page.screenshot({ path: join(SHOTS, "iphone_dragging.png") });
  await touch("touchEnd", x, to.y);
  await phone_page.waitForTimeout(300);
  const dragged = (await stop_values()).join(", ");
  record("iPhone: dragging stop 3 to the top reorders the stops", dragged === "Chick-fil-A, Kohl's, Target", dragged);
  await phone_page.locator("#stop_handle_2").focus();
  await phone_page.keyboard.press("ArrowUp");
  const keyed = (await stop_values()).join(", ");
  const focused = await phone_page.evaluate(() => document.activeElement?.id);
  record("arrow keys on the handle move a stop and keep focus", keyed === "Chick-fil-A, Target, Kohl's" && focused === "stop_handle_1", `${keyed} (focus ${focused})`);
  await phone_page.screenshot({ path: join(SHOTS, "iphone_reordered.png") });
  await iphone.close();

  // ---- 320 x 640: smallest phone ----
  if (ERRORS_ONLY) {
    throw Object.assign(new Error("done"), { done: true });
  }
  const small = await browser.newContext({ viewport: { width: 320, height: 640 } });
  const small_page = await small.newPage();
  await small_page.goto(APP_URL);
  await small_page.waitForSelector("#sign_in_button:not([hidden])");
  await layout_checks(small_page, "320x640 form");
  await fill_example(small_page, ["Target", "Whole Foods"]);
  await small_page.screenshot({ path: join(SHOTS, "320_form.png"), fullPage: true });
  await sign_in_through_popup(small_page, `small.screen.${RUN_ID}@example.com`);
  await result_checks(small_page, "320x640");
  await layout_checks(small_page, "320x640 result");
  await small_page.screenshot({ path: join(SHOTS, "320_result.png"), fullPage: true });
  await small.close();
} catch (error) {
  if (!error.done) {
    record("frontend check ran to the end", false, error.message);
  }
} finally {
  await browser.close();
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Screenshots in test-results/.`);
process.exit(failed.length === 0 ? 0 : 1);
