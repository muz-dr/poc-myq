const CACHE_VERSION = "myq-core-v2-shell-1";
const STATIC_CACHE = "myq-core-v2-cdn-1";

const APP_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./login.html",
  "./analytics.html",
  "./form-engine.html",
  "./admin.html",
  "./public-form.html",
  "./poster-generator.html",
  "./css/core.css",
  "./css/components.css",
  "./images/jata-negara.png",
  "./api/firebase-config.js",
  "./api/security.js",
  "./api/offline.js",
  "./api/db.js",
  "./api/integrations.js",
  "./js/master-data.js",
  "./js/auth-guard.js",
  "./js/module-ir.js",
  "./js/module-rca.js",
  "./js/module-mdro.js",
  "./js/module-kpi.js",
  "./js/module-woundcare.js",
  "./js/module-form-engine.js",
  "./js/module-analytics.js",
  "./js/module-admin.js",
  "./js/module-public.js"
];

const BYPASS_HOSTS = [
  "firestore.googleapis.com",
  "identitytoolkit.googleapis.com",
  "securetoken.googleapis.com",
  "firebase.googleapis.com",
  "firebaseinstallations.googleapis.com",
  "www.google-analytics.com",
  "analytics.google.com",
  "tile.openstreetmap.org",
  "server.arcgisonline.com"
];

const CACHEABLE_CDN_HOSTS = [
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "cdn.jsdelivr.net",
  "cdnjs.cloudflare.com",
  "unpkg.com",
  "www.gstatic.com"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async (cache) => {
      await Promise.allSettled(
        APP_SHELL_ASSETS.map((url) =>
          fetch(url, { cache: "no-cache" })
            .then((res) => {
              if (res && res.ok) return cache.put(url, res);
            })
            .catch(() => null)
        )
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_VERSION && k !== STATIC_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (msg.type === "CLEAR_CACHES") {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
    );
  }
});

function isBypassUrl(urlObj) {
  return BYPASS_HOSTS.some((h) => urlObj.hostname === h || urlObj.hostname.endsWith(`.${h}`));
}

function isCacheableCdn(urlObj) {
  return CACHEABLE_CDN_HOSTS.some((h) => urlObj.hostname === h || urlObj.hostname.endsWith(`.${h}`));
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok && fresh.type !== "opaque") {
      cache.put(request, fresh.clone()).catch(() => null);
    }
    return fresh;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
    if (cached) return cached;
    if (request.mode === "navigate") {
      const fallback = await cache.match("./index.html");
      if (fallback) return fallback;
    }
    return new Response("Offline", { status: 503, statusText: "Offline" });
  }
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then((fresh) => {
      if (fresh && (fresh.ok || fresh.type === "opaque")) {
        cache.put(request, fresh.clone()).catch(() => null);
      }
      return fresh;
    })
    .catch(() => null);
  return cached || (await networkPromise) || new Response("", { status: 504 });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let urlObj;
  try {
    urlObj = new URL(req.url);
  } catch {
    return;
  }
  if (urlObj.protocol !== "http:" && urlObj.protocol !== "https:") return;
  if (isBypassUrl(urlObj)) return;

  if (urlObj.origin === self.location.origin) {
    event.respondWith(networkFirst(req, CACHE_VERSION));
    return;
  }

  if (isCacheableCdn(urlObj)) {
    event.respondWith(staleWhileRevalidate(req, STATIC_CACHE));
  }
});
