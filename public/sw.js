// Service Worker for Sprout Track
// - Offline support: app shell, pages, API reads and media are served from
//   versioned caches when the network is unavailable
// - Push notifications: push events and notification clicks
//
// Cache versioning: the app posts its Next.js build id (SET_CACHE_VERSION)
// after registration, so every deployment starts with fresh runtime caches
// and outdated ones are purged. Until then (and in dev) the fallback is 'v1'.

const SHELL_CACHE = 'st-shell'; // precached offline fallback page, never purged
const CACHE_PREFIX = 'st-';
const FALLBACK_CACHE_VERSION = 'v1';
const OFFLINE_URL = '/offline';
const PRECACHE_URLS = [OFFLINE_URL, '/manifest.json'];

let cacheVersion = FALLBACK_CACHE_VERSION;

const staticCacheName = () => `${CACHE_PREFIX}${cacheVersion}-static`;
const pagesCacheName = () => `${CACHE_PREFIX}${cacheVersion}-pages`;
const apiCacheName = () => `${CACHE_PREFIX}${cacheVersion}-api`;
const mediaCacheName = () => `${CACHE_PREFIX}${cacheVersion}-media`;
const assetsCacheName = () => `${CACHE_PREFIX}${cacheVersion}-assets`;

function currentRuntimeCaches() {
  return [
    staticCacheName(),
    pagesCacheName(),
    apiCacheName(),
    mediaCacheName(),
    assetsCacheName(),
  ];
}

async function purgeOutdatedCaches() {
  const keep = new Set([SHELL_CACHE, ...currentRuntimeCaches()]);
  const keys = await caches.keys();
  await Promise.all(
    keys.map((key) => {
      if (key.startsWith(CACHE_PREFIX) && !keep.has(key)) {
        return caches.delete(key);
      }
      return undefined;
    })
  );
}

// Only cache successful same-origin responses that are not marked no-store.
function isCacheable(response) {
  if (!response || response.status !== 200 || response.type !== 'basic') return false;
  const cacheControl = response.headers.get('Cache-Control');
  return !(cacheControl && cacheControl.includes('no-store'));
}

async function putInCache(cacheName, request, response) {
  if (!isCacheable(response)) return;
  const cache = await caches.open(cacheName);
  await cache.put(request, response.clone());
}

// Immutable, content-hashed build assets: cache first, network as fallback.
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    await putInCache(cacheName, request, response);
    return response;
  } catch (error) {
    const fallback = await cache.match(request);
    if (fallback) return fallback;
    throw error;
  }
}

// Pages: network first so online users always get fresh HTML; fall back to the
// cached page, then to the precached offline page.
async function networkFirstNavigation(request) {
  const cache = await caches.open(pagesCacheName());
  try {
    const response = await fetch(request);
    await putInCache(pagesCacheName(), request, response);
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;
    const offlinePage = await caches.match(OFFLINE_URL);
    if (offlinePage) return offlinePage;
    return new Response('Offline', {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
}

// API reads: network first, cached response as offline fallback. A structured
// 503 lets client code detect "offline, nothing cached" distinctly from a
// server error.
async function networkFirstApi(request) {
  const cache = await caches.open(apiCacheName());
  try {
    const response = await fetch(request);
    await putInCache(apiCacheName(), request, response);
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;
    return Response.json(
      { success: false, error: 'offline', offline: true },
      { status: 503 }
    );
  }
}

// Images/fonts/media: cache first (they rarely change), network as fallback.
function isMediaRequest(request) {
  if (
    request.destination === 'image' ||
    request.destination === 'video' ||
    request.destination === 'audio' ||
    request.destination === 'font'
  ) {
    return true;
  }
  return /\.(png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|mp3|wav|woff2?)$/i.test(
    new URL(request.url).pathname
  );
}

// Everything else same-origin (icons, videos, manifest, ...): serve the cached
// copy immediately and refresh it in the background.
async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then((response) => {
      putInCache(cacheName, request, response);
      return response;
    })
    .catch(() => cached);
  return cached || networkPromise;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Never fail installation because the shell could not be fetched
      // (e.g. first install while offline) — it is re-cached on later loads.
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const response = await fetch(url, { cache: 'no-store' });
            if (response && response.ok) {
              await cache.put(url, response);
            }
          } catch (error) {
            console.warn('SW precache failed for', url, error);
          }
        })
      );
      await purgeOutdatedCaches();
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await purgeOutdatedCaches();
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.origin !== self.location.origin) return;
  const data = event.data;
  if (!data) return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (
    data.type === 'SET_CACHE_VERSION' &&
    typeof data.version === 'string' &&
    /^[A-Za-z0-9_-]+$/.test(data.version) &&
    data.version !== cacheVersion
  ) {
    cacheVersion = data.version;
    event.waitUntil(purgeOutdatedCaches());
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Mutations (POST/PUT/PATCH/DELETE) always go to the network — they fail
  // while offline and are handled by the app's error states.
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Only same-origin requests are cached; cross-origin traffic passes through.
  if (url.origin !== self.location.origin) return;

  // Build assets are content-hashed and immutable.
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(request, staticCacheName()));
    return;
  }

  // Page navigations.
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  // Images/fonts/media are cached first — this also covers photo files under
  // /api/photos/file when they are loaded via <img> (destination 'image').
  if (isMediaRequest(request)) {
    event.respondWith(cacheFirst(request, mediaCacheName()));
    return;
  }

  // API reads (incl. photo files fetched directly, without an image destination).
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirstApi(request));
    return;
  }

  event.respondWith(staleWhileRevalidate(request, assetsCacheName()));
});

// Listen for push events
self.addEventListener('push', (event) => {
  const payload = event.data ? event.data.json() : {};

  const options = {
    title: payload.title || 'Sprout Track',
    body: payload.body || '',
    icon: payload.icon || '/sprout-128.png',
    badge: payload.badge || '/sprout-128.png',
    tag: payload.tag || 'default',
    data: payload.data || {},
    requireInteraction: false,
    silent: false,
  };

  event.waitUntil(
    self.registration.showNotification(options.title, options)
  );
});

// Handle notification clicks
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  // Future: Navigate to URL from data.payload.url
  if (event.notification.data && event.notification.data.url) {
    event.waitUntil(
      clients.openWindow(event.notification.data.url)
    );
  } else {
    // Default: Focus or open the app
    event.waitUntil(
      clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        // If a window is already open on the same origin, focus it
        // Use URL parsing to match any path on the same origin, not just '/'
        const appOrigin = self.location.origin;
        for (let i = 0; i < clientList.length; i++) {
          const client = clientList[i];
          try {
            const clientUrl = new URL(client.url);
            // Focus any window from our app origin
            if (clientUrl.origin === appOrigin && 'focus' in client) {
              return client.focus();
            }
          } catch (e) {
            // URL parsing failed, skip this client
            console.warn('Failed to parse client URL:', client.url);
          }
        }
        // Otherwise, open a new window
        if (clients.openWindow) {
          return clients.openWindow('/');
        }
      })
    );
  }
});

// Handle notification close
self.addEventListener('notificationclose', (event) => {
  // Could log analytics here if needed
  console.log('Notification closed:', event.notification.tag);
});
