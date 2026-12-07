// Home-screen app check: manifest, icons and service worker.
//
//   npm run build && npm run preview      (in /web, port 4173: the production build)
//   VITE_USE_EMULATORS=true npm run dev   (in /web, port 5173: to prove dev has no service worker)
//   node scripts/pwa_check.mjs
//
// Makes no searches.

import sharp from "sharp";
import { chromium } from "playwright";

const PREVIEW_URL = "http://localhost:4173";
const DEV_URL = "http://localhost:5173";
const NEVER_CACHED = ["cloudfunctions.net", "run.app", "googleapis.com", ":5001", ":9099", ":8080"];

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
}

async function image_size(url) {
  const response = await fetch(url);
  if (!response.ok) {
    return { status: response.status };
  }
  const { width, height } = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
  return { status: response.status, width, height };
}

// ---- Manifest and icons ----
const manifest_response = await fetch(`${PREVIEW_URL}/manifest.webmanifest`);
const manifest = await manifest_response.json();
record("manifest.webmanifest loads", manifest_response.ok, `${manifest.name} / ${manifest.short_name}, display ${manifest.display}`);
for (const [label, test] of [
  ["192 icon", (icon) => icon.sizes === "192x192" && icon.purpose !== "maskable"],
  ["512 icon", (icon) => icon.sizes === "512x512" && (icon.purpose ?? "any").includes("any")],
  ["maskable icon", (icon) => (icon.purpose ?? "").includes("maskable")],
]) {
  const icon = manifest.icons?.find(test);
  if (!icon) {
    record(`manifest ${label}`, false, "not listed");
    continue;
  }
  const size = await image_size(new URL(icon.src, PREVIEW_URL).href);
  const [width, height] = icon.sizes.split("x").map(Number);
  record(`manifest ${label}`, size.status === 200 && size.width === width && size.height === height, `${icon.src} ${size.width}x${size.height}`);
}

const html = await (await fetch(PREVIEW_URL)).text();
const touch_href = html.match(/<link rel="apple-touch-icon"[^>]*href="([^"]+)"/)?.[1];
const touch = touch_href ? await image_size(new URL(touch_href, PREVIEW_URL).href) : { status: 0 };
record("apple-touch-icon is 180x180", touch.width === 180 && touch.height === 180, `${touch_href} ${touch.width}x${touch.height}`);

// ---- Service worker: production only, never caches the backend ----
const sw_source = await (await fetch(`${PREVIEW_URL}/sw.js`)).text();
record("sw.js only handles same-origin GET requests", /url\.origin === self\.location\.origin/.test(sw_source) && /request\.method !== "GET"/.test(sw_source));

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(PREVIEW_URL);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null || navigator.serviceWorker.ready, null, { timeout: 15000 });
  const registrations = await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    return (await navigator.serviceWorker.getRegistrations()).map((registration) => registration.active?.scriptURL ?? "");
  });
  record("service worker registers in the production build", registrations.length === 1, registrations.join(", "));

  // Reload so the worker controls the page, then see what it cached.
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 });
  const cached = await page.evaluate(async () => {
    const urls = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      urls.push(...(await cache.keys()).map((request) => request.url));
    }
    return urls;
  });
  const backend = cached.filter((url) => NEVER_CACHED.some((part) => url.includes(part)));
  const foreign = cached.filter((url) => !url.startsWith(PREVIEW_URL));
  record("cache holds the app shell", cached.some((url) => url.endsWith("/index.html")) && cached.some((url) => url.includes("/assets/")), `${cached.length} entries`);
  record("cache never holds backend or cross-origin requests", backend.length === 0 && foreign.length === 0, [...backend, ...foreign].join(", "));

  // A cross-origin request made through the controlled page must not be answered by the worker.
  const handled = await page.evaluate(async () => {
    try {
      await fetch("http://127.0.0.1:5001/route-optimizer-32d15/us-central1/find_best_route", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
    } catch {
      // The emulator may not be running; only the cache matters.
    }
    const urls = [];
    for (const name of await caches.keys()) {
      urls.push(...(await (await caches.open(name)).keys()).map((request) => request.url));
    }
    return urls.filter((url) => url.includes(":5001"));
  });
  record("a functions call is not cached", handled.length === 0);
  await context.close();

  const dev = await browser.newContext();
  const dev_page = await dev.newPage();
  const dev_up = await dev_page.goto(DEV_URL).then(() => true, () => false);
  if (dev_up) {
    await dev_page.waitForTimeout(2000);
    const dev_registrations = await dev_page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
    record("no service worker in the dev server", dev_registrations === 0, `${dev_registrations} registered`);
  } else {
    console.log("SKIP  no service worker in the dev server: dev server not running on 5173");
  }
  await dev.close();
} finally {
  await browser.close();
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed.`);
process.exit(failed.length === 0 ? 0 : 1);
