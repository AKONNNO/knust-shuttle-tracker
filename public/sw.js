/* KNUST Shuttle — service worker (push + offline shell). */
const CACHE = "knust-shuttle-v3";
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

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(self.location.origin)) return;
  // Skip API calls — never serve stale JSON.
  if (request.url.includes("/api/")) return;
  // Only navigation requests may end up as HTML — otherwise the SPA fallback
  // (index.html) gets cached under asset URLs (e.g. the MapLibre worker) and
  // poisons the cache with text/html.
  const isNavigation = request.mode === "navigate";
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((res) => {
          const isHtml = (res.headers.get("content-type") || "").includes("text/html");
          if (res && res.ok && (isNavigation || !isHtml)) {
            const clone = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached || caches.match("/index.html"));
      return cached || network;
    })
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
