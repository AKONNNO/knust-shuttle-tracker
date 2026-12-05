/* KNUST Shuttle — service worker (push + offline shell). */
const CACHE = "knust-shuttle-v4";
const SHELL = ["/", "/index.html", "/manifest.webmanifest", "/icons/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL).catch(() => {}))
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

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(self.location.origin)) return;

  const url = new URL(request.url);

  // Never intercept Vite dev-server traffic: source modules (/src/...), Vite
  // internals (/@vite, /@fs, /@id, /@react-refresh) and HMR/transform requests
  // (?import, ?t=, ?url, ...). Serving or caching the dev server's live modules
  // is what produces "Failed to fetch dynamically imported module" after hot
  // reloads. In production these paths don't exist (modules are content-hashed
  // under /assets/), so this guard is a no-op there.
  if (
    url.pathname.startsWith("/src/") ||
    url.pathname.startsWith("/@") ||
    /[?&](import|direct|url|raw|worker|t)=/.test(url.search)
  ) {
    return;
  }

  // Skip API calls — never serve stale JSON.
  if (url.pathname.startsWith("/api/")) return;

  // Page navigations: network-first so every deploy is picked up immediately.
  // The cached shell is only used when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => putInCache(request, res))
        .catch(() => caches.match("/index.html"))
    );
    return;
  }

  // Content-hashed build assets are immutable: cache-first is safe and fast.
  if (new URL(request.url).pathname.startsWith("/assets/")) {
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
      .catch(() => caches.match(request))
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
