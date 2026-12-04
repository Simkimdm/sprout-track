// Service Worker for Sprout Track
// - Offline support: app shell, pages, API reads and media are served from
//   versioned caches when the network is unavailable
// - Push notifications: push events and notification clicks
//
// Cache versioning: the app posts its Next.js build id (SET_CACHE_VERSION)
// after registration, so every deployment starts with fresh runtime caches
// and outdated ones are purged. The id is also persisted in IndexedDB and
// restored when the worker starts, because module state is lost whenever the
// browser terminates the worker — an offline PWA launch would otherwise look
// in 'st-v1-*' caches while the data lives in 'st-<buildId>-*'. Until a real
// id is known (and in dev) the fallback is 'v1'.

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
  await cacheVersionReady; // never purge under the fallback name before the restore ran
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

// ---------------------------------------------------------------------------
// Offline outbox: mutations that fail because the network is unavailable are
// stored in IndexedDB and replayed (in order) once the browser is back online,
// via Background Sync where supported plus an explicit REPLAY_OUTBOX message
// from the page (window 'online' event) as a fallback.
//
// Every queued request gets an Idempotency-Key header; the server stores the
// first response per key, so a replay (e.g. after a crash between processing
// and outbox deletion) can never create a duplicate entry. Entries keep their
// client-supplied timestamps, so concurrent users logging for the same baby
// merge by event time; the only conflict is the one-active-session-per-baby
// rule, which surfaces as a 409 and is kept as 'failed' for the user to see.
// ---------------------------------------------------------------------------

const OUTBOX_DB = 'sprout-track-outbox';
const OUTBOX_DB_VERSION = 2;
const OUTBOX_STORE = 'requests';
const OUTBOX_META_STORE = 'meta'; // key/value, e.g. the outbox owner (session identity)
const OUTBOX_OWNER_KEY = 'owner';
const OUTBOX_SYNC_TAG = 'sprout-track-outbox-sync';
// Bodies larger than this are never queued: they would risk the IndexedDB
// quota (photo uploads are multipart with several MB per file) and the write
// would be lost silently when the quota rejects it. The caller gets a
// distinct 413 instead of the generic network error.
const OUTBOX_MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MiB
// Auth and external webhook endpoints are never queued.
const OUTBOX_EXCLUDED_PREFIXES = ['/api/auth/', '/api/hooks/'];
const OUTBOX_EXCLUDED_PATHS = ['/api/app-config/verify-admin-password'];
// Headers that must not be copied into a stored request.
const OUTBOX_HEADER_DENYLIST = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'transfer-encoding',
  // Never persist the bearer token in IndexedDB — a fresh token is attached
  // at replay time (refresh via the httpOnly cookie).
  'authorization',
]);

function isOutboxExcluded(pathname) {
  return (
    OUTBOX_EXCLUDED_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ||
    OUTBOX_EXCLUDED_PATHS.includes(pathname)
  );
}

function openOutboxDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OUTBOX_DB, OUTBOX_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        db.createObjectStore(OUTBOX_STORE, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(OUTBOX_META_STORE)) {
        db.createObjectStore(OUTBOX_META_STORE, { keyPath: 'k' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function runOutboxTx(storeName, mode, fn) {
  return openOutboxDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const result = fn(store);
        tx.oncomplete = () => {
          db.close();
          resolve(result && result.result !== undefined ? result.result : undefined);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      })
  );
}

function idbAdd(entry) {
  return runOutboxTx(OUTBOX_STORE, 'readwrite', (store) => store.add(entry));
}

function idbPut(entry) {
  return runOutboxTx(OUTBOX_STORE, 'readwrite', (store) => store.put(entry));
}

// The bearer token is attached in-memory at replay time and must never be
// persisted — strip it whenever an entry is written back.
function idbPutSanitized(entry) {
  if (entry.headers) delete entry.headers['authorization'];
  return idbPut(entry);
}

function idbDelete(id) {
  return runOutboxTx(OUTBOX_STORE, 'readwrite', (store) => store.delete(id));
}

function idbGetAll() {
  return runOutboxTx(OUTBOX_STORE, 'readonly', (store) => store.getAll()).then(
    (entries) => entries || []
  );
}

function idbMetaGet(k) {
  return runOutboxTx(OUTBOX_META_STORE, 'readonly', (store) => store.get(k)).then(
    (result) => result || null
  );
}

function idbMetaPut(k, value) {
  return runOutboxTx(OUTBOX_META_STORE, 'readwrite', (store) => store.put({ k, ...value }));
}

function getOutboxOwner() {
  return idbMetaGet(OUTBOX_OWNER_KEY).catch(() => null);
}

async function setOutboxOwner(owner) {
  await idbMetaPut(OUTBOX_OWNER_KEY, owner).catch(() => {});
}

// ---------------------------------------------------------------------------
// Cache version persistence (see the header comment): the last build id
// reported via SET_CACHE_VERSION is stored in the outbox DB's meta store and
// restored when this worker starts. The restore is guarded so a
// SET_CACHE_VERSION that already ran in this worker instance always wins.
// ---------------------------------------------------------------------------

const CACHE_VERSION_META_KEY = 'cacheVersion';
const CACHE_VERSION_RE = /^[A-Za-z0-9_-]+$/;

async function getPersistedCacheVersion() {
  const row = await idbMetaGet(CACHE_VERSION_META_KEY).catch(() => null);
  const value = row && typeof row.value === 'string' ? row.value : null;
  return value && CACHE_VERSION_RE.test(value) ? value : null;
}

async function setPersistedCacheVersion(version) {
  await idbMetaPut(CACHE_VERSION_META_KEY, { value: version }).catch(() => {});
}

const cacheVersionReady = (async () => {
  try {
    const stored = await getPersistedCacheVersion();
    if (stored && cacheVersion === FALLBACK_CACHE_VERSION) cacheVersion = stored;
  } catch (error) {
    // IndexedDB unavailable (private mode, ...) — keep the fallback version.
  }
})();

async function getOutboxCounts() {
  const entries = await idbGetAll();
  return {
    pending: entries.filter((e) => e.status !== 'failed').length,
    failed: entries.filter((e) => e.status === 'failed').length,
  };
}

async function notifyClients(message) {
  const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clientList) {
    client.postMessage(message);
  }
}

async function broadcastOutboxUpdate() {
  const counts = await getOutboxCounts();
  await notifyClients({ type: 'OUTBOX_UPDATE', ...counts });
}

function registerOutboxSync() {
  try {
    if (self.registration.sync && typeof self.registration.sync.register === 'function') {
      self.registration.sync.register(OUTBOX_SYNC_TAG).catch(() => {});
    }
  } catch (error) {
    // Background Sync unsupported (Safari/Firefox) — the page's online-event
    // REPLAY_OUTBOX message covers those browsers.
  }
}

async function enqueueMutation(request, idempotencyKey) {
  const headers = {};
  request.headers.forEach((value, key) => {
    if (!OUTBOX_HEADER_DENYLIST.has(key.toLowerCase())) headers[key] = value;
  });
  headers['Idempotency-Key'] = idempotencyKey;
  const contentType = (headers['content-type'] || '').toLowerCase();
  const isBinary = !(
    contentType.includes('json') ||
    contentType.includes('text') ||
    contentType.includes('urlencoded')
  );
  const body = isBinary ? await request.arrayBuffer() : await request.text();
  const bodySize = isBinary ? body.byteLength : new TextEncoder().encode(body).byteLength;
  if (bodySize > OUTBOX_MAX_BODY_BYTES) return false; // too large to queue safely
  const entry = {
    url: request.url,
    method: request.method,
    headers,
    body,
    bodyIsBinary: isBinary,
    idempotencyKey: headers['Idempotency-Key'],
    queuedAt: Date.now(),
    status: 'pending',
  };
  await idbAdd(entry);
  registerOutboxSync();
  await broadcastOutboxUpdate();
  return true;
}

async function handleMutation(request) {
  const idempotencyKey = crypto.randomUUID();
  const backup = request.clone();
  // Tag even the online attempt, so that if the server processed the request
  // but the response was lost, the queued replay still dedupes. FetchEvent
  // request headers may be immutable, so build a new Request with the header.
  let outgoing = request;
  try {
    const headers = new Headers(request.headers);
    headers.set('Idempotency-Key', idempotencyKey);
    outgoing = new Request(request, { headers, duplex: 'half' });
  } catch (error) {
    // Fall back to the original request; the queued replay still carries the key.
  }
  try {
    return await fetch(outgoing);
  } catch (networkError) {
    let queued = false;
    try {
      queued = await enqueueMutation(backup, idempotencyKey);
    } catch (queueError) {
      console.warn('Failed to queue mutation for offline sync:', queueError);
      throw networkError;
    }
    if (!queued) {
      // Body too large for the outbox (e.g. a multi-MB photo upload): answer
      // with a distinct 413 so the UI can tell the user the entry was NOT
      // saved, instead of showing the generic network error.
      return new Response(
        JSON.stringify({ success: false, error: 'offline-queue-limit', offline: true, queued: false, data: null }),
        {
          status: 413,
          headers: { 'Content-Type': 'application/json', 'X-Offline-Queue-Rejected': 'body-too-large' },
        }
      );
    }
    // Optimistic acknowledgement so the UI can show the entry as saved-pending.
    // data is explicitly null: callers must check `queued` before using data.
    return new Response(
      JSON.stringify({ success: true, queued: true, offline: true, data: null }),
      {
        status: 202,
        headers: { 'Content-Type': 'application/json', 'X-Offline-Queued': 'true' },
      }
    );
  }
}

function rebuildOutboxRequest(entry) {
  const init = {
    method: entry.method,
    headers: new Headers(entry.headers),
    credentials: 'same-origin',
  };
  const hasBody = entry.body && (entry.bodyIsBinary ? entry.body.byteLength > 0 : entry.body.length > 0);
  if (hasBody) init.body = entry.body;
  return new Request(entry.url, init);
}

// The access token in a queued request may have expired while offline; the
// httpOnly refresh cookie lets the worker mint a fresh one.
async function refreshAccessToken() {
  try {
    const response = await fetch('/api/auth/refresh-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
    });
    if (!response.ok) return null;
    const data = await response.json();
    return (data && data.data && data.data.token) || null;
  } catch (error) {
    return null;
  }
}

// One replay at a time: several tabs share this worker and its outbox, and
// the sync event plus REPLAY_OUTBOX messages can fire concurrently. The
// Idempotency-Key dedupes server-side anyway, but a mutex avoids double work.
let replayInProgress = false;

// All outbox mutations (replay AND the logout wipe) run through this chain,
// so a replay can never write an entry back AFTER CLEAR_CACHES wiped the
// outbox — the wipe is simply queued behind a running replay.
let outboxChain = Promise.resolve();
function enqueueOutboxTask(fn) {
  const result = outboxChain.then(() => fn());
  outboxChain = result.catch(() => {});
  return result;
}

async function replayOutbox() {
  if (replayInProgress) return { synced: 0, failed: [] };
  replayInProgress = true;
  try {
    return await enqueueOutboxTask(doReplayOutbox);
  } finally {
    replayInProgress = false;
  }
}

async function doReplayOutbox() {
  const entries = (await idbGetAll()).sort((a, b) => a.id - b.id);
  // Stored entries carry no authorization header (not persisted) — attach a
  // fresh token up front via the httpOnly refresh cookie, so replayed
  // requests don't each burn a 401 round trip.
  if (entries.some((e) => e.status !== 'failed' && !e.headers['authorization'])) {
    const token = await refreshAccessToken();
    if (token) {
      // In-memory only — never persist the token back into the outbox.
      for (const entry of entries) {
        if (entry.status !== 'failed' && !entry.headers['authorization']) {
          entry.headers['authorization'] = 'Bearer ' + token;
        }
      }
    }
  }
  let synced = 0;
  const failed = [];
  for (const entry of entries) {
    if (entry.status === 'failed') continue;
    let response;
    try {
      response = await fetch(rebuildOutboxRequest(entry));
      if (response.status === 401) {
        const token = await refreshAccessToken();
        if (token) {
          // Stored headers are lowercased (Headers.forEach) — keep it that way.
          // In-memory only: the token is never persisted back into the outbox.
          entry.headers['authorization'] = 'Bearer ' + token;
          response = await fetch(rebuildOutboxRequest(entry));
        }
      }
    } catch (error) {
      break; // still offline — retry on the next sync/online event
    }
    if (response.status === 401) {
      // Token rejected and the refresh failed (e.g. the refresh cookie
      // expired during a long offline period). Keep the entry PENDING —
      // it syncs after the user logs in again; never mark it failed.
      break;
    }
    if (response.status >= 200 && response.status < 300) {
      await idbDelete(entry.id).catch(() => {});
      synced++;
    } else if (response.status === 404 && entry.method === 'DELETE') {
      // DELETE of an already-gone target (e.g. session ended by another
      // user meanwhile) is the desired end state. A 404 on POST/PUT/PATCH
      // means the target no longer exists — that is a real failure (below).
      await idbDelete(entry.id).catch(() => {});
      synced++;
    } else if (response.status >= 400 && response.status < 500) {
      // e.g. 409: another user already started an active session for this
      // baby. Keep the entry as failed and surface it — never auto-retry.
      entry.status = 'failed';
      entry.error = response.status;
      await idbPutSanitized(entry).catch(() => {});
      failed.push({ url: entry.url, method: entry.method, status: response.status });
    } else {
      break; // 5xx — server-side problem, retry on the next sync
    }
  }
  await broadcastOutboxUpdate();
  if (synced > 0 || failed.length > 0) {
    await notifyClients({ type: 'OUTBOX_RESULT', synced, failed });
  }
  return { synced, failed };
}

// Only cache successful same-origin responses that are not marked no-store.
function isCacheable(response) {
  if (!response || response.status !== 200 || response.type !== 'basic') return false;
  const cacheControl = response.headers.get('Cache-Control');
  return !(cacheControl && cacheControl.includes('no-store'));
}

async function putInCache(cacheName, request, response) {
  try {
    if (!isCacheable(response)) return;
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
  } catch (error) {
    // A failed cache write (quota, clone, ...) must never turn a successful
    // network response into an error for the page.
    console.warn('SW cache put failed:', error);
  }
}

// Immutable, content-hashed build assets: cache first, network as fallback.
async function cacheFirst(request, cacheName) {
  await cacheVersionReady;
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

// Pages: cache even when the response is marked no-store (Next.js marks
// dynamic pages no-store). The pages cache is only read when the network
// fails — network-first keeps online loads fresh — and CLEAR_CACHES wipes
// it on logout, so nothing survives across users on shared devices.
async function putPageInCache(request, response) {
  try {
    if (!response || response.status !== 200 || response.type !== 'basic') return;
    const cache = await caches.open(pagesCacheName());
    await cache.put(request, response.clone());
  } catch (error) {
    console.warn('SW page cache put failed:', error);
  }
}

// Pages: network first so online users always get fresh HTML; fall back to the
// cached page, then to the precached offline page.
async function networkFirstNavigation(request) {
  await cacheVersionReady;
  const cache = await caches.open(pagesCacheName());
  try {
    const response = await fetch(request);
    await putPageInCache(request, response);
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
// The cache key strips volatile cache-buster params (_t) so that a repeated
// load (which re-appends _t) still hits the same cache entry offline.
function apiCacheKey(request) {
  const url = new URL(request.url);
  url.searchParams.delete('_t');
  return url.toString();
}

async function networkFirstApi(request) {
  await cacheVersionReady;
  const cache = await caches.open(apiCacheName());
  const key = apiCacheKey(request);
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      try {
        await cache.put(key, response.clone());
      } catch (error) {
        // A failed cache write must never turn a successful network
        // response into an error for the page.
        console.warn('SW cache put failed:', error);
      }
    }
    return response;
  } catch (error) {
    const cached = await cache.match(key);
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
  await cacheVersionReady;
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) {
    // Refresh in the background; a failure must not affect the cached copy.
    fetch(request)
      .then((response) => {
        putInCache(cacheName, request, response);
      })
      .catch(() => {});
    return cached;
  }
  // Nothing cached: let the network response (or its error) propagate.
  return fetch(request);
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
      // No cache purge here: cacheVersion is still the fallback at install
      // time, and purging now could delete the previous deployment's caches
      // while the old worker still controls clients. Purging happens only
      // once a client reports the real build id (SET_CACHE_VERSION).
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // See install: purge only on SET_CACHE_VERSION, when the real build id
      // is known — not here with the fallback version.
      await replayOutbox();
      await self.clients.claim();
    })()
  );
});

// Background Sync (Chrome/Edge): fired when connectivity returns.
self.addEventListener('sync', (event) => {
  if (event.tag === OUTBOX_SYNC_TAG) {
    event.waitUntil(replayOutbox());
  }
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
    event.waitUntil(
      (async () => {
        await setPersistedCacheVersion(data.version); // survives worker restarts
        await purgeOutdatedCaches();
      })()
    );
    return;
  }
  if (data.type === 'REPLAY_OUTBOX') {
    event.waitUntil(replayOutbox());
    return;
  }
  if (data.type === 'SET_OUTBOX_OWNER') {
    // The page reports the session identity (from the JWT) on app load. If a
    // DIFFERENT caretaker/family logs in on this device, wipe the outbox:
    // queued payloads must not survive at rest across users on shared devices.
    event.waitUntil(
      enqueueOutboxTask(async () => {
        const owner = {
          caretakerId: typeof data.caretakerId === 'string' ? data.caretakerId : null,
          familyId: typeof data.familyId === 'string' ? data.familyId : null,
        };
        const current = await getOutboxOwner();
        if (current && (current.caretakerId !== owner.caretakerId || current.familyId !== owner.familyId)) {
          await runOutboxTx(OUTBOX_STORE, 'readwrite', (store) => store.clear()).catch(() => {});
        }
        await setOutboxOwner(owner);
        await broadcastOutboxUpdate();
      })
    );
    return;
  }
  if (data.type === 'RETRY_FAILED_OUTBOX') {
    // Manual retry (OfflineIndicator button): reset failed entries to pending
    // and replay. No AUTO-retry on 4xx like 409 — that is a semantic conflict
    // (one active session per baby), not a transient error; auto-retrying
    // would either fail for the whole session or create a session with a
    // stale start time. The user decides after resolving the conflict.
    event.waitUntil(
      enqueueOutboxTask(async () => {
        const entries = await idbGetAll();
        for (const entry of entries) {
          if (entry.status === 'failed') {
            entry.status = 'pending';
            delete entry.error;
            await idbPutSanitized(entry).catch(() => {});
          }
        }
        await broadcastOutboxUpdate();
        await doReplayOutbox();
      })
    );
    return;
  }
  if (data.type === 'GET_OUTBOX_STATUS') {
    event.waitUntil(
      getOutboxCounts().then((counts) => {
        const reply = { type: 'OUTBOX_UPDATE', ...counts };
        if (event.source && event.source.postMessage) {
          event.source.postMessage(reply);
        } else {
          notifyClients(reply);
        }
      })
    );
    return;
  }
  if (data.type === 'CLEAR_CACHES') {
    // Logout: drop all cached app data so the next user on a shared device
    // cannot read the previous family's data offline. Only the public offline
    // page is re-cached.
    // Outbox: wiped on EXPLICIT logout (the user chose to end the session on
    // this device). On FORCED/auto logout (idle timeout, expired session —
    // possibly offline) keepOutbox=true keeps pending entries so they sync
    // after the next login as the same user (tokens are never persisted in
    // the outbox; a replay under a different user fails the family check).
    const keepOutbox = !!(data && data.keepOutbox);
    event.waitUntil(
      (async () => {
        const keys = await caches.keys();
        await Promise.all(
          keys.map((key) => (key.startsWith(CACHE_PREFIX) ? caches.delete(key) : undefined))
        );
        // Clear the outbox via a transaction — unlike deleteDatabase this can
        // never be blocked by another tab holding the DB open (onblocked would
        // have resolved "done" without wiping). Enqueued on the outbox chain so
        // a replay that is currently in flight finishes first and its writes
        // are wiped too.
        await enqueueOutboxTask(async () => {
          if (!keepOutbox) {
            await runOutboxTx(OUTBOX_STORE, 'readwrite', (store) => store.clear()).catch((error) => {
              console.warn('SW outbox clear failed:', error);
            });
            await runOutboxTx(OUTBOX_META_STORE, 'readwrite', (store) => store.delete(OUTBOX_OWNER_KEY)).catch(() => {});
          }
          await broadcastOutboxUpdate(); // 0/0 after a wipe, real counts when kept
        });
        const cache = await caches.open(SHELL_CACHE);
        try {
          const response = await fetch(OFFLINE_URL, { cache: 'no-store' });
          if (response && response.ok) await cache.put(OFFLINE_URL, response);
        } catch (error) {
          console.warn('SW re-precache of offline page failed:', error);
        }
      })()
    );
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Cross-origin traffic always passes through untouched.
  if (url.origin !== self.location.origin) return;

  // Mutations: pass through while online; queue in the outbox while offline.
  if (request.method !== 'GET') {
    if (url.pathname.startsWith('/api/') && !isOutboxExcluded(url.pathname)) {
      event.respondWith(handleMutation(request));
    }
    return;
  }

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

  // Auth endpoints are never cached — session data must not survive logout
  // in the Cache Storage (shared-device concern).
  if (url.pathname.startsWith('/api/auth/')) {
    event.respondWith(
      fetch(request).catch(() =>
        Response.json({ success: false, error: 'offline', offline: true }, { status: 503 })
      )
    );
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

// Base64 helpers for the resubscribe flow (same encoding as the page client).
function base64Encode(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

// A push subscription can be revoked or replaced by the push service
// (APNs/FCM token rotation, permission revoked in browser settings). Create a
// fresh subscription and register it with the server so notifications keep
// arriving. The subscribe POST itself goes through the outbox when offline.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const pushManager = self.registration.pushManager;
        if (!pushManager) return;
        const keyResponse = await fetch('/api/notifications/vapid-key', { credentials: 'same-origin' });
        if (!keyResponse.ok) return;
        const keyData = await keyResponse.json();
        const publicKey = keyData && keyData.data && keyData.data.publicKey;
        if (!publicKey) return;
        const subscription = await pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
        const p256dh = subscription.getKey('p256dh');
        const auth = subscription.getKey('auth');
        if (!p256dh || !auth) return;
        await fetch('/api/notifications/subscribe', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            endpoint: subscription.endpoint,
            keys: { p256dh: base64Encode(p256dh), auth: base64Encode(auth) },
            deviceLabel: 'PWA (resubscribe)',
            userAgent: self.navigator.userAgent,
          }),
        });
      } catch (error) {
        console.warn('pushsubscriptionchange resubscribe failed:', error);
      }
    })()
  );
});

// Handle notification clicks
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  // Navigate to the URL from the push payload, but only if it is on our own
  // origin — a compromised or malicious payload must not open an external
  // site (phishing) from a trusted notification click.
  if (event.notification.data && event.notification.data.url) {
    let targetUrl;
    try {
      targetUrl = new URL(event.notification.data.url, self.location.origin);
    } catch (e) {
      targetUrl = null;
    }
    if (targetUrl && targetUrl.origin === self.location.origin) {
      event.waitUntil(clients.openWindow(targetUrl.pathname + targetUrl.search + targetUrl.hash));
    }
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
