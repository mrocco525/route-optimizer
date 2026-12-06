// Service worker for Route Optimizer. Registered in production builds only.
//
// - Caches the built app shell: index.html, the hashed /assets/* files it references,
//   the manifest and the icons.
// - Only handles same-origin GET requests. Cloud Functions, Google APIs, Firebase Auth
//   and every other cross-origin request go straight to the network and are never cached.
// - Never touches Firebase Hosting's reserved /__/ URLs (auth handler, init.json).

const CACHE_VERSION = "v1";
const CACHE_NAME = `route_optimizer_shell_${CACHE_VERSION}`;
const SHELL_URLS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icons/icon_192.png",
  "/icons/icon_512.png",
  "/icons/icon_maskable_512.png",
  "/icons/apple_touch_icon.png",
  "/icons/favicon.svg",
];

/** Finds the hashed build files (/assets/...) that index.html loads. */
function find_asset_urls(html) {
  const asset_urls = new Set();
  const pattern = /(?:src|href)="(\/assets\/[^"]+)"/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    asset_urls.add(match[1]);
  }
  return [...asset_urls];
}

async function cache_app_shell() {
  const cache = await caches.open(CACHE_NAME);
  const response = await fetch("/index.html", { cache: "no-cache" });
  if (!response.ok) {
    throw new Error(`index.html returned ${response.status}`);
  }
  const html = await response.clone().text();
  await cache.put("/index.html", response);
  await cache.addAll([...SHELL_URLS.filter((url) => url !== "/index.html"), ...find_asset_urls(html)]);
}

self.addEventListener("install", (event) => {
  event.waitUntil(cache_app_shell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

function is_cacheable_request(request) {
  if (request.method !== "GET") {
    return false;
  }
  const url = new URL(request.url);
  return url.origin === self.location.origin && !url.pathname.startsWith("/__/");
}

/** Pages: network first so new deploys show up, cached index.html when offline. */
async function handle_navigation(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put("/index.html", response.clone());
    }
    return response;
  } catch (error) {
    const cached = await cache.match("/index.html");
    if (cached) {
      return cached;
    }
    throw error;
  }
}

/** Hashed assets and icons: cache first, then network (and remember the answer). */
async function handle_static(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  const path = new URL(request.url).pathname;
  if (response.ok && (path.startsWith("/assets/") || path.startsWith("/icons/"))) {
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!is_cacheable_request(request)) {
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(handle_navigation(request));
    return;
  }
  event.respondWith(handle_static(request));
});
