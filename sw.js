// Keeps the page working in the car without mobile data (after the first visit).
// Bump VERSION whenever a file changes so phones pick up the new page.
const VERSION = "vacctl-web-0.4.1";
const FILES = ["./", "./index.html", "./rules-engine.js", "./manifest.webmanifest", "./logo.svg", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(FILES)));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))));
  self.clients.claim();
});

// Network first (new versions arrive at once), cache when offline.
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  if (new URL(event.request.url).pathname.includes("/fw/")) return;   // firmware: always fresh from the network
  event.respondWith(
    fetch(event.request)
      .then(response => {
        const copy = response.clone();
        caches.open(VERSION).then(cache => cache.put(event.request, copy));
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
