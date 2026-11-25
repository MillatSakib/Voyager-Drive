const CACHE_NAME = "voyager-drive-static-v1";
const STATIC_ASSETS = [
  "/manifest.json",
  "/icons/icon-192x192.png",
  "/icons/icon-512x512.png",
  "/icons/icon.svg",
  "/favicon.ico",
  "/favicon-32x32.png",
  "/favicon-48x48.png",
];

// Install: Cache only public static assets
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch(() => {});
    })
  );
  self.skipWaiting();
});

// Activate: Clean up old caches
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Message listener: purge caches on logout
self.addEventListener("message", (event) => {
  if (event.data && (event.data.type === "LOGOUT" || event.data.type === "CLEAR_CACHE")) {
    event.waitUntil(
      caches.keys().then((keys) => {
        return Promise.all(keys.map((key) => caches.delete(key)));
      })
    );
  }
});

// Fetch: Strictly static assets only; NEVER cache API responses or authenticated HTML pages
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Never intercept API routes or non-GET requests
  if (event.request.method !== "GET" || url.pathname.startsWith("/api/")) {
    return;
  }

  // Only handle static asset caching for known paths
  const isStaticAsset =
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    STATIC_ASSETS.includes(url.pathname);

  if (!isStaticAsset) {
    return; // Pass through to network without caching authenticated HTML
  }

  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request).then((response) => {
        if (response.status === 200 && response.type === "basic") {
          const toCache = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, toCache).catch(() => {});
          });
        }
        return response;
      });
    })
  );
});
