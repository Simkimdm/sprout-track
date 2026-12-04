# Offline Caching and Sync

How Sprout Track works offline: what is cached, how writes are queued and replayed, and — most importantly — how several devices of the same family behave when they sync at the same time.

> **Native app shell:** inside the Capacitor WebView no service worker is registered (`shouldRegisterServiceWorker()` in `src/utils/native-app.ts`), so none of this applies there; push is delivered natively instead. See [Native App Integration](./NativeAppIntegration.md). Everything below applies to browsers (installed PWA or plain tab) over HTTPS/localhost.

## Components

| Piece | Where | Role |
|---|---|---|
| Service worker | `public/sw.js` | Caching strategies, offline outbox, replay, push handlers |
| Cache Storage | `st-shell`, `st-<build>-static/pages/api/media/assets` | Versioned caches, see below |
| Outbox | IndexedDB `sprout-track-outbox`, store `requests` | Queued mutations, per device |
| Idempotency store | log DB, table `idempotency_keys` (`prisma/log-schema.prisma`) | One stored response per `Idempotency-Key`, scoped to the caller |
| Client hooks | `PwaServiceWorker`, `OfflineIndicator`, `src/lib/notifications/client.ts` | SW registration, build-id sync, replay trigger, status UI |
| Server wrapper | `withAuthContext` in `app/api/utils/auth.ts` + `app/api/utils/idempotency.ts` | Auth-first idempotency for non-GET requests with an `Idempotency-Key` header |

The worker is registered with `updateViaCache: 'none'` so `sw.js` updates are always checked.

## Reading offline (Cache Storage)

Only same-origin GET requests are cached; cross-origin traffic and all non-GET requests pass through (mutations go to the outbox, see below). Only `200` responses without `Cache-Control: no-store` are cached — except page navigations, which are cached even when `no-store` (see table below).

| Request | Strategy | Cache |
|---|---|---|
| `/_next/static/*` (hashed build assets) | Cache-first (immutable) | `st-<build>-static` |
| Page navigations | Network-first → cached page → precached `/offline` page. HTML is cached even when `no-store` (Next.js marks dynamic pages `no-store`; the cache is only read when the network fails and is wiped on logout via `CLEAR_CACHES`), so an offline **reload** of a visited page still loads the app | `st-<build>-pages` |
| Media (`destination` image/video/audio/font or media extension; includes `<img>` photo files under `/api/photos/file/*`) | Cache-first | `st-<build>-media` |
| `GET /api/auth/*` | **Never cached** — network only, `503 {offline:true}` offline | — |
| `GET /api/*` | Network-first → cached response → structured `503 {offline:true}` | `st-<build>-api` |
| Other same-origin GET (icons, videos, manifest, …) | Stale-while-revalidate | `st-<build>-assets` |

A `503 {offline:true}` from the API branch is classified as "transient" by `classifySlugValidationResponse()` (`src/utils/session-timeout.ts`), so being offline never logs the user out or redirects to login.

**Current day available offline:** API GETs are cached under a canonical key with the `_t` cache-buster parameter stripped (`apiCacheKey()` in `public/sw.js`), so a reload with a fresh `_t` still hits the cached entry offline. The timeline client (`useActivityCache.ts`) therefore no longer sends `no-store`/no-cache headers or `_t` for `/api/timeline` — its network-first fetch is cached by the worker, and the currently viewed day stays readable offline. On a failed fetch (offline 503, 5xx) the client throws and falls back to its in-memory day cache instead of rendering an empty list.

**Offline-created entries visible immediately:** while offline, `GET /api/timeline` is served from the worker's API cache with the last online response, so entries created offline (queued in the outbox, 202) would not appear until the replay. `useActivityCache` therefore merges pending outbox creates (`getPendingOfflineActivities()` in `src/utils/offlineOutbox.ts`, reading the `sprout-track-outbox` IndexedDB read-only) into the fetched day buckets whenever `navigator.onLine` is false — deduped by id, shown with a `pending-<idempotencyKey>` id. Once back online the replay deletes the outbox entries and the normal server data takes over.

**Pull-to-refresh:** app-wide, the `[slug]` layout (`app/(app)/[slug]/client-layout.tsx`) installs a pull-down gesture on the main scroll container (`<main id="main-content">`, threshold 70 px) that reloads the page via `window.location.reload()` — except on `/log-entry`, where the timeline's own handler takes over. On the log-entry page the timeline (`TimelineV2ActivityList`) additionally supports the same gesture, which calls `refreshCurrentDay()` in `TimelineV2` — a forced re-fetch of the selected day bypassing the in-memory cache. Both use `usePullToRefresh` (`src/hooks/usePullToRefresh.ts`) with the gesture decision logic in `src/utils/pullToRefresh.ts`.

**Cache versioning:** the build id is resolved once in `next.config.ts` (`generateBuildId`; git short hash locally, per-build timestamp in Docker) and inlined as `NEXT_PUBLIC_BUILD_ID`. The client posts it to the worker (`SET_CACHE_VERSION`), runtime caches are named with it, and outdated caches are purged **only** on `SET_CACHE_VERSION` — never during install/activate, where the fallback version `v1` is still in effect and purging could wipe the previous deployment's caches while the old worker still controls clients. The reported id is also persisted in the outbox DB's `meta` store (key `cacheVersion`) and restored when the worker starts (`cacheVersionReady` in `public/sw.js`): module state is lost whenever the browser terminates the worker, and an offline PWA launch would otherwise read/write `st-v1-*` caches while the real data lives in `st-<buildId>-*`. A restore never overrides a version already set in the current worker instance, and invalid persisted values are ignored.

**Logout on shared devices:** every logout path — the five explicit `/api/auth/logout` handlers **and** both forced/expired-session redirects in `app/(app)/[slug]/client-layout.tsx` (before the `navigateToShell` early return, so the native WebView clears too) — calls `clearServiceWorkerCaches()` (`src/lib/notifications/client.ts`), which posts `CLEAR_CACHES`. The worker then deletes every `st-*` cache and re-precaches only the public `/offline` page. The **outbox is wiped only on explicit logout** (`keepOutbox` false): on forced/auto logout (idle timeout, expired session — possibly while offline) `keepOutbox: true` keeps pending entries, so unsynced changes are not lost; they sync after the next login as the same user (tokens are never persisted in the outbox, the replay attaches a fresh one via the refresh cookie, and the idempotency context matches the same caretaker/family). A replay under a *different* user on a shared device fails the route-level family check (403/404 → `failed`), so nothing crosses families. The worker broadcasts `OUTBOX_UPDATE` with the real counts (0/0 after a wipe).

**Outbox owner (shared-device data-at-rest):** on every app load the page decodes the session identity (caretaker/family) from the JWT in `localStorage` and posts it to the worker (`SET_OUTBOX_OWNER`, `syncOutboxOwner()` in `src/lib/notifications/client.ts`). The worker stores it in the outbox DB's `meta` store (DB version 2, key `owner`). If a **different caretaker/family** than the stored owner logs in on the device, the worker **wipes the whole `requests` store** before storing the new owner — so pending payloads of the previous user no longer sit at rest in IndexedDB after a forced/auto logout (`keepOutbox`) on a shared device. An explicit logout (`CLEAR_CACHES` without `keepOutbox`) wipes the outbox *and* deletes the stored owner.

## Writing offline (the outbox)

```
form POST /api/... ──online──► fetch passthrough (tagged with Idempotency-Key)
       │ offline (network error)
       ▼
enqueue into IndexedDB outbox (url, method, headers incl. Idempotency-Key,
                              body as text or ArrayBuffer, queuedAt, status)
       │
       ▼
app gets synthetic 202 { success:true, queued:true, offline:true, data:null }
       │
       ▼  when back online
replay FIFO  (Background Sync event | REPLAY_OUTBOX from page on 'online'/load | activate)
```

- **Never queued:** `/api/auth/*` (login/refresh), `/api/hooks/*` (external webhooks have their own dedupe), `/api/app-config/verify-admin-password`.
- **Size limit:** bodies larger than 8 MiB (`OUTBOX_MAX_BODY_BYTES`, e.g. multi-MB photo uploads) are not queued — they would risk the IndexedDB quota and be lost silently when the write is rejected. The app instead gets a distinct `413 { success:false, error:'offline-queue-limit', queued:false }` with header `X-Offline-Queue-Rejected: body-too-large`, so the UI can tell the user the entry was **not** saved.
- The online request is also tagged with the `Idempotency-Key` (via `new Request(request, { headers, duplex: 'half' })` — FetchEvent headers are immutable in real browsers), so even a lost response after server-side processing dedupes on replay.
- The `202` body carries `data: null` explicitly; callers must check `queued` before using `data` (see `ContactForm`).
- **Push subscription renewal:** on `pushsubscriptionchange` (push-service token rotation, permission revoked in browser settings) the worker fetches a fresh VAPID key, calls `pushManager.subscribe()` again and POSTs the new subscription to `/api/notifications/subscribe` (that POST itself is outbox-queued when offline).

### Replay and per-entry outcomes

Replay runs FIFO and is serialized: a mutex makes concurrent triggers (sync event + `online` from several tabs) no-ops, and all outbox mutations (replay **and** the logout wipe) go through one task chain, so a replay in flight during logout cannot write an entry back after the wipe.

Per entry:

| Outcome | Handling |
|---|---|
| 2xx | Entry deleted, counted as `synced` |
| 404 **and** method is DELETE | Already gone (e.g. session ended by another user) → success, entry deleted. 404 on POST/PUT/PATCH = target no longer exists → `failed` |
| 401 | Refresh access token via `POST /api/auth/refresh-token` (httpOnly cookie) and retry once with the fresh token; if the refresh fails the entry stays **pending** (syncs after the next login) — never `failed` |
| other 4xx (e.g. 409 active-session conflict) | Kept as `failed`, surfaced via `OUTBOX_RESULT` + red `OfflineIndicator` with a **Retry** button; **never auto-retried** (see below) |
| 5xx / network error | Processing stops; entries stay pending for the next sync |

After each run the worker broadcasts `OUTBOX_UPDATE {pending, failed}` (drives the `OfflineIndicator` pill) and, if anything changed, `OUTBOX_RESULT {synced, failed[]}`.

## Server-side idempotency (no duplicates)

`withAuthContext` wraps all app-user API routes. For non-GET requests with an `Idempotency-Key` header it:

1. **Authenticates first** — unauthenticated requests get 401 before any lookup (the stored response can contain family data).
2. Looks up the key and returns the stored response **only if** key + `caretakerId` + `familyId` + method + path (incl. query string) all match **and** the row is younger than 48 h (TTL enforced at lookup time; expired rows are deleted and treated as absent).
3. Otherwise runs the handler once (concurrent same-key requests in one process share a single execution via an in-flight map; each caller gets a cloned response) and stores the first 2xx response with the caller context. **Only the status + a minimal marker body are persisted** (full mutation responses can contain family/child data — they are not written to the log DB). Since the key is client-controlled, storage is bounded: expired rows are deleted at lookup, and a **1 % probabilistic maintenance roll** (plus lookup-time TTL deletes) enforces the **per-caller cap of 500 keys** by dropping the caller's oldest rows — so the steady-state per-request cost is just the single INSERT, with no extra count/findMany/deleteMany on every mutation.

## Multiple devices of the same family syncing at once

This is the core multi-user scenario. Key facts:

- **Every device has its own service worker and its own IndexedDB outbox.** There is no shared queue — phone and tablet queue and replay completely independently. Each queued request gets its own `Idempotency-Key` (UUID per request), so the server creates both entries; a *replayed* request (same device, same key) is deduped instead.
- **Entries carry their client-supplied event time** (`time` in the POST body, honored by the log routes). The server merges concurrent entries by that time — two devices logging for the same baby at the same moment simply produce two entries, ordered by event time in the timeline. No last-write-wins, no corruption.
- **Each device sees the other's entries on its next fetch once online** (API GETs are network-first). Offline, a device only sees its own cache plus its own pending entries — it cannot see another device's not-yet-synced entries.
- **Multi-tab on one device:** all tabs share one worker + one outbox; replay triggers are serialized (mutex + task chain), and the Idempotency-Key dedupes server-side regardless.

### Concrete example

Family "smith" has a phone (User A) and a nursery tablet (User B), both on the same family:

```
20:00  Phone offline:  A logs "bottle 120 ml" (time=20:00)  → queued on phone, 202 shown
20:05  Tablet online:  B logs "diaper"        (time=20:05)  → written immediately
20:30  Phone back online → replays its outbox:
        POST /api/feed-log (key K1, time=20:00) → 201, stored under K1, entry deleted
20:31  Tablet refreshes → GET /api/... (network-first) → sees BOTH entries, ordered 20:00 / 20:05
```

Conflict case — both start an "active" session while offline:

```
Phone offline:  POST /api/active-activity {type: SLEEP}   → queued (key K1)
Tablet offline: POST /api/active-activity {type: FEED}    → queued (key K2)
Both sync later: first replay wins (201); second gets 409
("an active session already exists for this baby") → stays 'failed'
on that device, red banner in the OfflineIndicator, no auto-retry.
```

This is the *only* hard conflict: the server enforces one active session per baby. All regular logs (feed/diaper/sleep/bath/…) have no such constraint and merge cleanly by time.

**Why no auto-retry on 409:** the conflict is semantic, not transient — the winning session may stay active for hours (a sleep). Auto-retrying would either keep failing for the whole session and then suddenly create a session with a stale start time, or need to kill the other user's session (unacceptable cross-user behavior). Instead the losing device shows a red banner with a **Retry** button (`RETRY_FAILED_OUTBOX` message → failed entries reset to `pending` and replayed): after the user resolves the conflict (e.g. ends the other session or logs the event as a regular timed entry), one tap syncs it.

### What protects the data

| Risk | Protection |
|---|---|
| Duplicate entry from a replayed request | `Idempotency-Key` + server-side stored response (scoped to caller/method/path/query/TTL) |
| Stored response leaked to another user | Auth before lookup; response only for same caretakerId/familyId + same endpoint |
| Expired token during replay | Refresh via httpOnly cookie + one retry; else stays pending |
| Cross-family replay (shared device, next user logged in) | Stored response not matched (identity mismatch); the request itself fails the route-level family check (403/404) → `failed`, no data crosses families |
| Cached family data readable after logout | `CLEAR_CACHES` on every logout path wipes Cache Storage + outbox |

## Failure and edge-case matrix

| Situation | Behavior |
|---|---|
| First install while offline | Install never fails; shell precache retried on later loads |
| Navigation offline, page never visited | Serves precached `/offline` page |
| Reload offline, page visited before | Serves the cached page HTML (even `no-store`), then cached `/_next/static/*` assets and cached API GETs — full app loads offline |
| API GET offline, never cached | `503 {offline:true}` |
| Quota error while writing cache | Never breaks the network response (`putInCache` swallows errors) |
| Cache put fails / SWR without cache entry | Network error propagates (no `undefined` responses) |
| Replay while still offline | Stops at first network error, everything stays pending |
| Bearer token at rest | The outbox never stores the `authorization` header (denylist at enqueue, stripped again on every write-back); at replay a fresh token is attached **in-memory only** via the refresh cookie |
| Same event logged on two devices by accident | Two entries (same as online today; keys are per request, not per event) |
| Safari/Firefox (no Background Sync) | Replay via `REPLAY_OUTBOX` on window `online` and on app load — posted through `postToServiceWorker()`, which falls back to the active worker when the page has no controller; the indicator also re-asks `GET_OUTBOX_STATUS` on `online`, so the pill never keeps a stale count after reconnect |
| Offline PWA launch after the browser killed the worker | Cache version restored from IndexedDB (`cacheVersionReady`), offline page/API caches hit immediately |
| Offline mutation with a body over 8 MiB | `413` with `X-Offline-Queue-Rejected`, nothing queued, nothing lost silently |
| Push subscription revoked/rotated by the push service | `pushsubscriptionchange` resubscribes and re-registers with the server |

## Tests

- `tests/service-worker.test.ts` (39 tests): caching strategies, offline fallbacks, no-store, `/api/auth` exclusion, outbox enqueue/202, outbox size limit (413 vs. queued at the limit), FIFO replay, 409→failed, 404 rules, 401→refresh/pending, mutex, logout wipe incl. race, `CLEAR_CACHES`, cache versioning incl. persistence across a worker restart, push, `pushsubscriptionchange` resubscribe.
- `tests/idempotency.test.ts` (11 tests): auth-before-lookup, caller/path/query/TTL scoping, in-flight dedupe, store-only-on-2xx, GET passthrough.

See also [PWA and Notifications](./PWAAndNotifications.md) for the manifest/install/push side.
