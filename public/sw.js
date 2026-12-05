/* KNUST Shuttle — service worker (push + offline shell). */
// Bumped to v5 so stale caches from earlier builds (which could hold HTML under
// /src module URLs and break dynamic imports after hot reloads) are purged on
// activate. Delete old caches per-activate is handled below.
const CACHE = "knust-shuttle-v5";
const SHELL = ["/", "/index.html", "/manifest.webmanifest", "/icons/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // Cache each shell file independently — if one URL fails (a transient
      // stall, or an asset the current environment doesn't serve), the rest
      // (crucially /index.html) still get cached, so the offline fallback works.
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function putInCache(request, response) {
  if (response && response.ok) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

// Small, self-contained offline page so navigations always resolve to a real
// Response (never `undefined`, which makes respondWith throw).
function offlineFallback() {
  return new Response(
    "<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Offline</title></head><body style='font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#0e7c41;color:#fff'><div style='text-align:center;padding:1rem'><h1 style='margin:0 0 .5rem'>You're offline</h1><p style='margin:0;opacity:.9'>KNUST Shuttle needs a connection to keep tracking. Reconnect and reload.</p></div></body></html>",
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

/** True when this request is Vite dev-server traffic that must never be intercepted. */
function isDevTraffic(url) {
  // Vite internals: /src modules, /@vite, /@fs, /@id, /@react-refresh and
  // /node_modules dependency modules (e.g. maplibre-gl). In production these
  // paths don't exist (modules are content-hashed under /assets/), so this
  // guard is a harmless no-op there. Serving or caching the dev server's live
  // modules is what produces "Failed to fetch dynamically imported module" and
  // "server responded with a MIME type of text/html" after hot reloads.
  return (
    url.pathname.startsWith("/src/") ||
    url.pathname.startsWith("/@") ||
    url.pathname.startsWith("/node_modules/") ||
    /[?&](import|direct|url|raw|worker|t)(=|&|$)/.test(url.search)
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(self.location.origin)) return;

  const url = new URL(request.url);

  if (isDevTraffic(url)) return;

  // Skip API calls — never serve stale JSON.
  if (url.pathname.startsWith("/api/")) return;

  // Page navigations: network-first so every deploy is picked up immediately.
  // The cached shell is only used when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => putInCache(request, res))
        .catch(() => caches.match("/index.html").then((r) => r || offlineFallback()))
    );
    return;
  }

  // Content-hashed build assets are immutable: cache-first is safe and fast.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request)
            .then((res) => putInCache(request, res))
            .catch(() => new Response("", { status: 503 }))
      )
    );
    return;
  }

  // Everything else (icons, manifest, …): network-first, cache fallback.
  event.respondWith(
    fetch(request)
      .then((res) => putInCache(request, res))
      .catch(() => caches.match(request).then((r) => r || new Response("", { status: 503 })))
  );
});

/* ---------- Web Push ---------- */

self.addEventListener("push", (event) => {
  let payload = { title: "KNUST Shuttle", body: "A shuttle is approaching!", url: "/tracker", data: {} };
  try {
    if (event.data) payload = Object.assign(payload, event.data.json());
  } catch {
    /* ignore malformed payload */
  }
  const options = {
    body: payload.body,
    icon: "/api/icon/192",
    badge: "/api/icon/96",
    data: { url: payload.url || "/tracker", ...(payload.data || {}) },
    vibrate: [120, 60, 120],
  };
  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/tracker";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ("focus" in client) {
          client.navigate(target);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
    })
  );
});

// Message helper: let the page ask for the subscription state.
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});
