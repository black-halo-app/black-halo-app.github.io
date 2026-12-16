// Black Halo service worker: makes the web app work offline.
// This is a template: the swPrecache() plugin in vite.config.ts fills in
// __VERSION__ and __PRECACHE__ after each build and writes dist/sw.js.

const VERSION = '__VERSION__';
/** Every file of the build, relative to the site root (hashed names included). */
const PRECACHE = __PRECACHE__;
const CACHE = `black-halo-${VERSION}`;
/**
 * Servers send `Vary: Origin` (vite preview) or `Vary: Accept-Encoding` (GitHub
 * Pages). Module scripts are fetched with an Origin header that the install step's
 * requests didn't have, so honoring Vary would make every lookup miss. Our files
 * are the same whatever those headers say.
 */
const MATCH = { ignoreVary: true };

// Install: download the whole app at once, so it works offline after the first visit
// (lazily filling the cache would miss everything the first page load already fetched).
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((path) => new URL(path, self.registration.scope))))
      .then(() => self.skipWaiting()), // a new version takes over without waiting for old tabs
  );
});

// Activate: drop the caches of older versions.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('black-halo-') && key !== CACHE)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;

  // The page itself: network first, so a new deploy shows up as soon as you're
  // online; the cached copy when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () =>
        (await caches.match(request, { ...MATCH, ignoreSearch: true })) ??
        (await caches.match(new URL('./', self.registration.scope), MATCH)) ??
        Response.error()),
    );
    return;
  }

  // Everything else (hashed scripts, icons): cache first. Hashed names never
  // change content, so a cached copy is always right.
  event.respondWith(
    caches.match(request, MATCH).then((hit) => hit ?? fetch(request)),
  );
});
