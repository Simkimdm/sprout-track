import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const swSource = fs.readFileSync(path.join(process.cwd(), 'public', 'sw.js'), 'utf8');
const ORIGIN = 'https://sprout-track.test';
const SYNC_TAG = 'sprout-track-outbox-sync';

type Listener = (event: any) => void;

function makeResponse(body: string, init: ResponseInit = {}): Response {
  const res = new Response(body, init);
  Object.defineProperty(res, 'type', { value: 'basic', configurable: true });
  return res;
}

interface FakeReqInit {
  method?: string;
  mode?: string;
  destination?: string;
  body?: string;
  headers?: Record<string, string>;
}

function req(url: string, init: FakeReqInit = {}): any {
  const method = init.method ?? 'GET';
  const r = new Request(url, {
    method,
    headers: init.headers ?? {},
    body: method !== 'GET' && method !== 'HEAD' ? (init.body ?? '') : undefined,
  });
  // undici does not allow mode 'navigate' via the constructor — shadow the getters
  Object.defineProperty(r, 'mode', { value: init.mode ?? 'cors', configurable: true });
  Object.defineProperty(r, 'destination', { value: init.destination ?? '', configurable: true });
  return r;
}

function createIndexedDBMock() {
  const dbs = new Map<string, Map<string, any[]>>();
  let autoId = 1;

  function makeDb(name: string) {
    return {
      objectStoreNames: { contains: (s: string) => dbs.get(name)!.has(s) },
      createObjectStore: (s: string) => {
        dbs.get(name)!.set(s, []);
      },
      transaction: (storeName: string) => {
        // real IDB throws NotFoundError synchronously when the store is missing
        if (!dbs.get(name)!.has(storeName)) {
          const err = new Error(`NotFoundError: object store '${storeName}' does not exist`);
          err.name = 'NotFoundError';
          throw err;
        }
        const rows = dbs.get(name)!.get(storeName)!;
        const tx: any = {};
        tx.objectStore = (s: string) => {
          // real IDB throws NotFoundError when the store is outside the tx scope
          if (s !== storeName) {
            const err = new Error(`NotFoundError: '${s}' is not in this transaction's scope`);
            err.name = 'NotFoundError';
            throw err;
          }
          return {
          add: (entry: any) => {
            entry.id = autoId++;
            rows.push(entry);
            return { result: entry.id };
          },
          put: (entry: any) => {
            if (entry.k !== undefined) {
              const i = rows.findIndex((r) => r.k === entry.k);
              if (i >= 0) rows[i] = entry;
              else rows.push(entry);
            } else {
              const i = rows.findIndex((r) => r.id === entry.id);
              if (i >= 0) rows[i] = entry;
              else rows.push(entry);
            }
            return { result: entry.id ?? entry.k };
          },
          delete: (id: any) => {
            const i = rows.findIndex((r) => r.id === id || r.k === id);
            if (i >= 0) rows.splice(i, 1);
            return { result: undefined };
          },
          get: (k: any) => ({ result: rows.find((r) => r.k === k) }),
          // real IDB returns structured clones — in-memory header mutations must not leak back
          getAll: () => ({ result: rows.map((r) => structuredClone(r)) }),
          clear: () => {
            rows.length = 0;
            return { result: undefined };
          },
          };
        };
        setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
        return tx;
      },
      close: () => {},
    };
  }

  return {
    open: (name: string) => {
      if (!dbs.has(name)) dbs.set(name, new Map());
      const request: any = {};
      setTimeout(() => {
        request.result = makeDb(name);
        request.onupgradeneeded && request.onupgradeneeded();
        request.onsuccess && request.onsuccess();
      }, 0);
      return request;
    },
    deleteDatabase: (name: string) => {
      dbs.delete(name);
      const request: any = {};
      setTimeout(() => request.onsuccess && request.onsuccess(), 0);
      return request;
    },
    __rows: (name: string) => dbs.get(name)?.get('requests') ?? [],
    __meta: (name: string) => dbs.get(name)?.get('meta') ?? [],
  };
}

function createHarness(sharedIdb?: ReturnType<typeof createIndexedDBMock>) {
  const listeners: Record<string, Listener[]> = {};
  const store = new Map<string, Map<string, Response>>();
  const flags = { failPuts: false };
  const keyOf = (r: unknown) => (typeof r === 'string' ? r : (r as any).url);

  const makeCache = (name: string) => {
    const map = store.get(name)!;
    return {
      match: async (r: unknown) => map.get(keyOf(r)),
      put: async (r: unknown, res: Response) => {
        if (flags.failPuts) throw new Error('QuotaExceededError');
        map.set(keyOf(r), res);
      },
      delete: async (r: unknown) => map.delete(keyOf(r)),
    };
  };

  const cachesMock = {
    open: async (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      return makeCache(name);
    },
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
    match: async (r: unknown) => {
      const key = keyOf(r);
      for (const map of store.values()) {
        const hit = map.get(key);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  const clientMocks = [{ postMessage: vi.fn() }, { postMessage: vi.fn() }];
  const syncRegister = vi.fn(() => Promise.resolve());
  const subscribeMock = vi.fn();
  const selfMock: any = {
    location: { origin: ORIGIN },
    navigator: { userAgent: 'SproutTrackTest/1.0' },
    addEventListener: (type: string, fn: Listener) => {
      (listeners[type] ||= []).push(fn);
    },
    skipWaiting: vi.fn(async () => {}),
    clients: {
      claim: vi.fn(async () => {}),
      matchAll: vi.fn(async () => clientMocks),
    },
    registration: {
      showNotification: vi.fn(async () => {}),
      sync: { register: syncRegister },
      pushManager: { subscribe: subscribeMock },
    },
  };
  const clientsMock = selfMock.clients;
  const fetchMock = vi.fn();
  const idbMock = sharedIdb ?? createIndexedDBMock();

  const run = new Function('self', 'caches', 'fetch', 'clients', 'indexedDB', 'console', swSource);
  run(selfMock, cachesMock, fetchMock, clientsMock, idbMock, console);

  const fire = (type: string, event: any): Promise<unknown> | undefined => {
    let waited: Promise<unknown> | undefined;
    for (const fn of listeners[type] || []) {
      fn({ waitUntil: (p: Promise<unknown>) => (waited = p), ...event });
    }
    return waited;
  };

  const fireFetch = async (request: any): Promise<Response | undefined> => {
    let responded: Promise<Response> | undefined;
    fire('fetch', {
      request,
      respondWith: (p: Promise<Response>) => {
        responded = p;
      },
    });
    return responded ? await responded : undefined;
  };

  return { listeners, store, selfMock, fetchMock, fire, fireFetch, clientMocks, syncRegister, subscribeMock, idbMock, flags };
}

describe('service worker (public/sw.js)', () => {
  let h: ReturnType<typeof createHarness>;

  beforeEach(() => {
    h = createHarness();
  });

  it('registers install, activate, fetch, message, sync and push handlers', () => {
    for (const type of ['install', 'activate', 'fetch', 'message', 'sync', 'push', 'pushsubscriptionchange', 'notificationclick']) {
      expect(h.listeners[type]?.length, type).toBeGreaterThan(0);
    }
  });

  it('precaches the offline page into the shell cache on install and never fails when offline', async () => {
    h.fetchMock.mockRejectedValue(new Error('offline'));
    await h.fire('install', {});
    expect(h.selfMock.skipWaiting).toHaveBeenCalled();
    expect(h.store.has('st-shell')).toBe(true);

    h.fetchMock.mockImplementation(async (input: any) =>
      makeResponse(typeof input === 'string' && input.endsWith('manifest.json') ? '{}' : '<html>offline page</html>')
    );
    await h.fire('install', {});
    expect(h.store.get('st-shell')!.has('/offline')).toBe(true);
    expect(h.store.get('st-shell')!.has('/manifest.json')).toBe(true);
  });

  it('passes cross-origin requests through untouched', async () => {
    expect(await h.fireFetch(req('https://other.example.com/x'))).toBeUndefined();
    expect(await h.fireFetch(req('https://other.example.com/x', { method: 'POST' }))).toBeUndefined();
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('serves /_next/static assets cache-first', async () => {
    const url = `${ORIGIN}/_next/static/chunks/main-abc.js`;
    h.fetchMock.mockResolvedValueOnce(makeResponse('js-content', { headers: { 'Content-Type': 'text/javascript' } }));
    const first = await h.fireFetch(req(url));
    expect(await first!.text()).toBe('js-content');
    expect(h.fetchMock).toHaveBeenCalledTimes(1);

    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const second = await h.fireFetch(req(url));
    expect(await second!.text()).toBe('js-content');
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    expect(h.store.get('st-v1-static')!.has(url)).toBe(true);
  });

  it('serves navigations network-first and falls back to the cached page when offline', async () => {
    const url = `${ORIGIN}/my-family/home`;
    h.fetchMock.mockResolvedValueOnce(makeResponse('<html>home</html>', { headers: { 'Content-Type': 'text/html' } }));
    const online = await h.fireFetch(req(url, { mode: 'navigate' }));
    expect(await online!.text()).toBe('<html>home</html>');
    expect(h.store.get('st-v1-pages')!.has(url)).toBe(true);

    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const offline = await h.fireFetch(req(url, { mode: 'navigate' }));
    expect(await offline!.text()).toBe('<html>home</html>');
  });

  it('caches navigation HTML even when marked no-store, so an offline reload still gets the page', async () => {
    const url = `${ORIGIN}/my-family/log-entry`;
    h.fetchMock.mockResolvedValueOnce(
      makeResponse('<html>app</html>', {
        headers: { 'Content-Type': 'text/html', 'Cache-Control': 'private, no-cache, no-store, max-age=0, must-revalidate' },
      })
    );
    const online = await h.fireFetch(req(url, { mode: 'navigate' }));
    expect(online!.status).toBe(200);
    expect(h.store.get('st-v1-pages')!.has(url)).toBe(true);

    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const offline = await h.fireFetch(req(url, { mode: 'navigate' }));
    expect(await offline!.text()).toBe('<html>app</html>');
  });

  it('falls back to the precached /offline page for uncached navigations while offline', async () => {
    h.fetchMock.mockImplementation(async () => makeResponse('<html>offline page</html>'));
    await h.fire('install', {});

    h.fetchMock.mockRejectedValue(new Error('offline'));
    const res = await h.fireFetch(req(`${ORIGIN}/my-family/never-visited`, { mode: 'navigate' }));
    expect(res).toBeDefined();
    expect(await res!.text()).toBe('<html>offline page</html>');
  });

  it('serves cached API GET responses when offline and returns a structured 503 otherwise', async () => {
    const url = `${ORIGIN}/api/baby-last-activities?babyId=1`;
    h.fetchMock.mockResolvedValueOnce(makeResponse(JSON.stringify({ success: true, data: [] }), { headers: { 'Content-Type': 'application/json' } }));
    const online = await h.fireFetch(req(url));
    expect(online!.status).toBe(200);
    expect(h.store.get('st-v1-api')!.has(url)).toBe(true);

    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const cached = await h.fireFetch(req(url));
    expect(cached!.status).toBe(200);
    expect(await cached!.json()).toEqual({ success: true, data: [] });

    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const uncached = await h.fireFetch(req(`${ORIGIN}/api/other`));
    expect(uncached!.status).toBe(503);
    expect(await uncached!.json()).toMatchObject({ offline: true });
  });

  it('caches API GETs under a key without the _t cache-buster so offline reloads still hit', async () => {
    const url = `${ORIGIN}/api/timeline?babyId=1&startDate=2026-12-03T00%3A00%3A00.000Z&endDate=2026-12-03T23%3A59%3A59.999Z`;
    h.fetchMock.mockResolvedValueOnce(makeResponse(JSON.stringify({ success: true, data: ['entry-1'] }), { headers: { 'Content-Type': 'application/json' } }));
    const online = await h.fireFetch(req(`${url}&_t=111`));
    expect(online!.status).toBe(200);
    // stored under the canonical key (no _t), not the busted URL
    expect(h.store.get('st-v1-api')!.has(url)).toBe(true);
    expect(h.store.get('st-v1-api')!.has(`${url}&_t=111`)).toBe(false);

    // offline with a fresh _t still matches the cached entry
    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const offline = await h.fireFetch(req(`${url}&_t=222`));
    expect(offline!.status).toBe(200);
    expect(await offline!.json()).toEqual({ success: true, data: ['entry-1'] });
  });

  it('does not cache API responses marked no-store', async () => {
    const url = `${ORIGIN}/api/auth/session`;
    h.fetchMock.mockResolvedValueOnce(
      makeResponse('{"user":1}', { headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' } })
    );
    await h.fireFetch(req(url));
    expect(h.store.get('st-v1-api')?.has(url) ?? false).toBe(false);

    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const res = await h.fireFetch(req(url));
    expect(res!.status).toBe(503);
  });

  it('serves image requests cache-first from the media cache', async () => {
    const url = `${ORIGIN}/api/photos/file/123`;
    h.fetchMock.mockResolvedValueOnce(makeResponse('img-bytes', { headers: { 'Content-Type': 'image/jpeg' } }));
    await h.fireFetch(req(url, { destination: 'image' }));
    expect(h.store.get('st-v1-media')!.has(url)).toBe(true);

    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const res = await h.fireFetch(req(url, { destination: 'image' }));
    expect(await res!.text()).toBe('img-bytes');
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('versions runtime caches by build id and purges outdated caches', async () => {
    const url = `${ORIGIN}/my-family/home`;
    h.fetchMock.mockResolvedValue(makeResponse('<html>home</html>'));
    await h.fireFetch(req(url, { mode: 'navigate' }));
    expect(h.store.has('st-v1-pages')).toBe(true);

    await h.fire('message', {
      origin: ORIGIN,
      data: { type: 'SET_CACHE_VERSION', version: 'build123' },
    });
    expect(h.store.has('st-v1-pages')).toBe(false);

    await h.fireFetch(req(url, { mode: 'navigate' }));
    expect(h.store.has('st-build123-pages')).toBe(true);
    expect(h.store.get('st-build123-pages')!.has(url)).toBe(true);
  });

  it('persists the cache version in IDB and restores it after a worker restart', async () => {
    h.fetchMock.mockResolvedValue(makeResponse('<html>home</html>'));
    await h.fire('message', { origin: ORIGIN, data: { type: 'SET_CACHE_VERSION', version: 'build123' } });
    expect(h.store.has('st-v1-pages')).toBe(false);

    // Simulate a browser/worker restart: new worker instance, same IndexedDB.
    const h2 = createHarness(h.idbMock);
    h2.fetchMock.mockResolvedValue(makeResponse('<html>home2</html>'));
    await h2.fireFetch(req(`${ORIGIN}/my-family/home`, { mode: 'navigate' }));
    // the restored build id is used, not the 'v1' fallback
    expect(h2.store.has('st-build123-pages')).toBe(true);
    expect(h2.store.has('st-v1-pages')).toBe(false);

    // offline navigation now hits the restored build's page cache
    h2.fetchMock.mockRejectedValue(new Error('offline'));
    const offline = await h2.fireFetch(req(`${ORIGIN}/my-family/home`, { mode: 'navigate' }));
    expect(await offline!.text()).toBe('<html>home2</html>');
  });

  it('ignores a corrupted persisted cache version and keeps the fallback', async () => {
    // poison the meta store directly (as a tampered/legacy entry would be)
    h.idbMock.__meta('sprout-track-outbox').push({ k: 'cacheVersion', value: 'bad version!' });
    const h2 = createHarness(h.idbMock);
    h2.fetchMock.mockResolvedValue(makeResponse('<html>x</html>'));
    await h2.fireFetch(req(`${ORIGIN}/a`, { mode: 'navigate' }));
    expect(h2.store.has('st-v1-pages')).toBe(true);
    expect(h2.store.has('st-bad version!-pages')).toBe(false);
  });

  it('ignores version messages from other origins and keeps SKIP_WAITING working', async () => {
    await h.fire('message', { origin: 'https://evil.example', data: { type: 'SET_CACHE_VERSION', version: 'x' } });
    h.fetchMock.mockResolvedValue(makeResponse('<html>home</html>'));
    await h.fireFetch(req(`${ORIGIN}/a`, { mode: 'navigate' }));
    expect(h.store.has('st-v1-pages')).toBe(true);

    h.fire('message', { origin: ORIGIN, data: { type: 'SKIP_WAITING' } });
    expect(h.selfMock.skipWaiting).toHaveBeenCalled();
  });

  it('still shows push notifications', async () => {
    const push = h.fire('push', {
      data: { json: () => ({ title: 'Feeding reminder', body: 'Due now' }) },
    });
    await push;
    expect(h.selfMock.registration.showNotification).toHaveBeenCalledWith(
      'Feeding reminder',
      expect.objectContaining({ body: 'Due now' })
    );
  });

  it('resubscribes and re-registers the subscription on pushsubscriptionchange (token rotation)', async () => {
    const keyBytes = new Uint8Array(65);
    keyBytes[0] = 4; // uncompressed EC point marker
    const publicKey = btoa(String.fromCharCode(...keyBytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const subscription = {
      endpoint: 'https://push.example.com/sub/123',
      getKey: (name: string) => (name === 'p256dh' ? new Uint8Array(65).fill(7) : new Uint8Array(16).fill(9)),
    };
    h.subscribeMock.mockResolvedValue(subscription);
    h.fetchMock.mockImplementation((input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === '/api/notifications/vapid-key') {
        return Promise.resolve(
          makeResponse(JSON.stringify({ success: true, data: { publicKey } }), {
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url === '/api/notifications/subscribe') {
        return Promise.resolve(
          makeResponse('{"success":true,"data":{"id":"s1"}}', { headers: { 'Content-Type': 'application/json' } })
        );
      }
      return Promise.reject(new Error('unexpected fetch ' + url));
    });

    await h.fire('pushsubscriptionchange', {});

    expect(h.subscribeMock).toHaveBeenCalledTimes(1);
    const subArgs = h.subscribeMock.mock.calls[0][0];
    expect(subArgs.userVisibleOnly).toBe(true);
    expect(subArgs.applicationServerKey).toBeInstanceOf(Uint8Array);
    expect(subArgs.applicationServerKey.byteLength).toBe(65);

    const postCall = h.fetchMock.mock.calls.find(
      (c) => (typeof c[0] === 'string' ? c[0] : c[0].url) === '/api/notifications/subscribe'
    );
    expect(postCall).toBeDefined();
    expect(postCall![1].method).toBe('POST');
    const body = JSON.parse(postCall![1].body as string);
    expect(body.endpoint).toBe('https://push.example.com/sub/123');
    expect(body.keys.p256dh).toBe(btoa(String.fromCharCode(...new Uint8Array(65).fill(7))));
    expect(body.keys.auth).toBe(btoa(String.fromCharCode(...new Uint8Array(16).fill(9))));
    expect(body.userAgent).toBe('SproutTrackTest/1.0');
  });

  it('does not resubscribe on pushsubscriptionchange when the VAPID key cannot be fetched', async () => {
    h.fetchMock.mockRejectedValue(new Error('offline'));
    await h.fire('pushsubscriptionchange', {});
    expect(h.subscribeMock).not.toHaveBeenCalled();
  });
});

describe('service worker offline outbox', () => {
  let h: ReturnType<typeof createHarness>;

  beforeEach(() => {
    h = createHarness();
  });

  const outboxRows = () => h.idbMock.__rows('sprout-track-outbox');

  // Routes the replay-time fetch mock: proactive refresh-token call vs entry calls.
  function routeFetch(entryImpl: (input: any) => Response, token = 'fresh-token') {
    h.fetchMock.mockImplementation((input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === '/api/auth/refresh-token') {
        return Promise.resolve(
          makeResponse(JSON.stringify({ success: true, data: { token } }), {
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.resolve(entryImpl(input));
    });
  }

  async function enqueueOne(url = `${ORIGIN}/api/feed-log?babyId=1`, method = 'POST', body = '{"type":"BREAST"}') {
    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const res = await h.fireFetch(req(url, { method, body, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer old-token' } }));
    return res!;
  }

  it('queues a failed mutation with an idempotency key and acknowledges it with 202', async () => {
    const res = await enqueueOne();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ success: true, queued: true, offline: true, data: null });
    expect(res.headers.get('X-Offline-Queued')).toBe('true');

    expect(outboxRows()).toHaveLength(1);
    const entry = outboxRows()[0];
    expect(entry.method).toBe('POST');
    expect(entry.url).toBe(`${ORIGIN}/api/feed-log?babyId=1`);
    expect(entry.body).toBe('{"type":"BREAST"}');
    expect(entry.status).toBe('pending');
    expect(entry.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(entry.headers['authorization']).toBeUndefined(); // token is never persisted

    expect(h.syncRegister).toHaveBeenCalledWith(SYNC_TAG);
    expect(h.clientMocks[0].postMessage).toHaveBeenCalledWith({ type: 'OUTBOX_UPDATE', pending: 1, failed: 0 });
  });

  it('passes mutations through while online without queueing, tagged with an Idempotency-Key', async () => {
    h.fetchMock.mockResolvedValueOnce(makeResponse('{"success":true}', { headers: { 'Content-Type': 'application/json' } }));
    const res = await h.fireFetch(req(`${ORIGIN}/api/feed-log`, { method: 'POST', body: '{}' }));
    expect(res!.status).toBe(200);
    expect(outboxRows()).toHaveLength(0);
    const outgoing = h.fetchMock.mock.calls[0][0] as any;
    expect(outgoing.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a failing cache write never breaks a successful network fetch', async () => {
    h.flags.failPuts = true;
    const url = `${ORIGIN}/_next/static/chunks/main-xyz.js`;
    h.fetchMock.mockResolvedValueOnce(makeResponse('js-content', { headers: { 'Content-Type': 'text/javascript' } }));
    const res = await h.fireFetch(req(url));
    expect(res!.status).toBe(200);
    expect(await res!.text()).toBe('js-content');
    expect(h.store.get('st-v1-static')?.has(url) ?? false).toBe(false);
  });

  it('never queues auth or external webhook mutations', async () => {
    h.fetchMock.mockRejectedValue(new Error('offline'));
    expect(await h.fireFetch(req(`${ORIGIN}/api/auth/login`, { method: 'POST' }))).toBeUndefined();
    expect(await h.fireFetch(req(`${ORIGIN}/api/hooks/v1/babies/x/activities`, { method: 'POST' }))).toBeUndefined();
    expect(await h.fireFetch(req(`${ORIGIN}/not-api`, { method: 'POST' }))).toBeUndefined();
    expect(outboxRows()).toHaveLength(0);
  });

  it('rejects oversized outbox bodies with a distinct 413 instead of silently losing the upload', async () => {
    const bigBody = 'x'.repeat(8 * 1024 * 1024 + 1);
    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const res = await h.fireFetch(
      req(`${ORIGIN}/api/photos/upload`, {
        method: 'POST',
        body: bigBody,
        headers: { 'Content-Type': 'multipart/form-data; boundary=x' },
      })
    );
    expect(res!.status).toBe(413);
    expect(res!.headers.get('X-Offline-Queue-Rejected')).toBe('body-too-large');
    expect(await res!.json()).toMatchObject({ success: false, offline: true, queued: false });
    expect(outboxRows()).toHaveLength(0);
    expect(h.syncRegister).not.toHaveBeenCalled();
  });

  it('still queues a body at exactly the size limit', async () => {
    const body = 'x'.repeat(8 * 1024 * 1024);
    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const res = await h.fireFetch(
      req(`${ORIGIN}/api/photos/upload`, {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'multipart/form-data; boundary=x' },
      })
    );
    expect(res!.status).toBe(202);
    expect(outboxRows()).toHaveLength(1);
    expect(outboxRows()[0].status).toBe('pending');
  });

  it('replays queued mutations in FIFO order on the sync event and notifies clients', async () => {
    await enqueueOne(`${ORIGIN}/api/feed-log?babyId=1`, 'POST', '{"a":1}');
    await enqueueOne(`${ORIGIN}/api/diaper-log?babyId=1`, 'POST', '{"b":2}');
    const key1 = outboxRows()[0].headers['Idempotency-Key'];

    h.fetchMock.mockClear();
    routeFetch(() => makeResponse('{"success":true}', { headers: { 'Content-Type': 'application/json' } }));
    await h.fire('sync', { tag: SYNC_TAG });

    // calls: [0] proactive refresh-token, [1] feed-log, [2] diaper-log
    expect(h.fetchMock).toHaveBeenCalledTimes(3);
    const [first, second] = h.fetchMock.mock.calls.slice(1).map((c) => c[0] as Request);
    expect(first.url).toBe(`${ORIGIN}/api/feed-log?babyId=1`);
    expect(second.url).toBe(`${ORIGIN}/api/diaper-log?babyId=1`);
    expect(first.method).toBe('POST');
    expect(first.headers.get('Idempotency-Key')).toBe(key1);
    expect(first.headers.get('authorization')).toBe('Bearer fresh-token'); // re-attached at replay, not persisted
    expect(await first.text()).toBe('{"a":1}');

    expect(outboxRows()).toHaveLength(0);
    expect(h.clientMocks[0].postMessage).toHaveBeenCalledWith({ type: 'OUTBOX_RESULT', synced: 2, failed: [] });
  });

  it('keeps 4xx conflicts (e.g. 409 from a concurrent active session) as failed and skips them on later syncs', async () => {
    await enqueueOne(`${ORIGIN}/api/active-activity`, 'POST', '{"type":"SLEEP"}');

    h.fetchMock.mockClear();
    routeFetch(() => makeResponse('{"success":false,"error":"exists"}', { status: 409, headers: { 'Content-Type': 'application/json' } }));
    await h.fire('sync', { tag: SYNC_TAG });

    expect(outboxRows()).toHaveLength(1);
    expect(outboxRows()[0].status).toBe('failed');
    expect(outboxRows()[0].error).toBe(409);
    // the replay-attached token must never be persisted, even when marking failed
    expect(outboxRows()[0].headers['authorization']).toBeUndefined();
    expect(h.clientMocks[0].postMessage).toHaveBeenCalledWith({
      type: 'OUTBOX_RESULT',
      synced: 0,
      failed: [{ url: `${ORIGIN}/api/active-activity`, method: 'POST', status: 409 }],
    });

    // A later sync must not retry the failed entry.
    h.fetchMock.mockClear();
    routeFetch(() => makeResponse('{"success":true}'));
    await h.fire('sync', { tag: SYNC_TAG });
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(outboxRows()[0].status).toBe('failed');
  });

  it('treats 404 on a DELETE replay as already-applied and deletes the entry', async () => {
    await enqueueOne(`${ORIGIN}/api/active-activity/abc`, 'DELETE');
    h.fetchMock.mockClear();
    routeFetch(() => makeResponse('{"success":false}', { status: 404 }));
    await h.fire('sync', { tag: SYNC_TAG });
    expect(outboxRows()).toHaveLength(0);
  });

  it('treats 404 on a POST replay as failed (target no longer exists), not as success', async () => {
    await enqueueOne(`${ORIGIN}/api/feed-log`, 'POST', '{"x":1}');
    h.fetchMock.mockClear();
    routeFetch(() => makeResponse('{"success":false}', { status: 404 }));
    await h.fire('sync', { tag: SYNC_TAG });
    expect(outboxRows()).toHaveLength(1);
    expect(outboxRows()[0].status).toBe('failed');
    expect(outboxRows()[0].error).toBe(404);
  });

  it('keeps entries pending on 401 when the token refresh fails (re-login will sync them)', async () => {
    await enqueueOne();
    h.fetchMock.mockClear();
    h.fetchMock.mockImplementation((input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === '/api/auth/refresh-token') {
        return Promise.resolve(makeResponse('{"success":false,"error":"No refresh token"}', { status: 401 }));
      }
      return Promise.resolve(makeResponse('{"success":false}', { status: 401 }));
    });
    await h.fire('sync', { tag: SYNC_TAG });
    expect(outboxRows()).toHaveLength(1);
    expect(outboxRows()[0].status).toBe('pending');
    // no OUTBOX_RESULT with failed entries
    const resultMsgs = h.clientMocks[0].postMessage.mock.calls
      .map((c) => c[0])
      .filter((m) => m.type === 'OUTBOX_RESULT');
    expect(resultMsgs).toHaveLength(0);
  });

  it('never caches /api/auth/ GET responses and answers 503 offline', async () => {
    const url = `${ORIGIN}/api/auth/session`;
    h.fetchMock.mockResolvedValueOnce(makeResponse('{"user":1}', { headers: { 'Content-Type': 'application/json' } }));
    const online = await h.fireFetch(req(url));
    expect(online!.status).toBe(200);
    expect(h.store.get('st-v1-api')?.has(url) ?? false).toBe(false);

    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const offline = await h.fireFetch(req(url));
    expect(offline!.status).toBe(503);
  });

  it('CLEAR_CACHES drops all app caches AND the outbox, re-precaches /offline and resets the indicator', async () => {
    await enqueueOne();
    h.fetchMock.mockClear();
    h.fetchMock.mockResolvedValue(makeResponse('<html>x</html>'));
    await h.fireFetch(req(`${ORIGIN}/my-family/home`, { mode: 'navigate' }));
    await h.fireFetch(req(`${ORIGIN}/_next/static/chunks/a.js`));
    expect(h.store.has('st-v1-pages')).toBe(true);
    expect(h.store.has('st-v1-static')).toBe(true);
    expect(outboxRows()).toHaveLength(1);

    h.fetchMock.mockClear();
    h.fetchMock.mockResolvedValue(makeResponse('<html>offline page</html>'));
    await h.fire('message', { origin: ORIGIN, data: { type: 'CLEAR_CACHES' } });
    expect(h.store.has('st-v1-pages')).toBe(false);
    expect(h.store.has('st-v1-static')).toBe(false);
    expect(h.store.get('st-shell')?.has('/offline')).toBe(true);
    expect(outboxRows()).toHaveLength(0);
    expect(h.clientMocks[0].postMessage).toHaveBeenCalledWith({ type: 'OUTBOX_UPDATE', pending: 0, failed: 0 });
  });

  it('RETRY_FAILED_OUTBOX resets failed entries to pending and replays them (manual retry)', async () => {
    await enqueueOne(`${ORIGIN}/api/active-activity`, 'POST', '{"type":"SLEEP"}');
    h.fetchMock.mockClear();
    routeFetch(() => makeResponse('{"success":false}', { status: 409 }));
    await h.fire('sync', { tag: SYNC_TAG });
    expect(outboxRows()[0].status).toBe('failed');

    // user resolved the conflict (e.g. ended the other session) and taps Retry
    h.fetchMock.mockClear();
    routeFetch(() => makeResponse('{"success":true}', { headers: { 'Content-Type': 'application/json' } }));
    await h.fire('message', { origin: ORIGIN, data: { type: 'RETRY_FAILED_OUTBOX' } });

    expect(outboxRows()).toHaveLength(0);
    // calls: [0] proactive refresh, [1] the retried entry
    expect(h.fetchMock).toHaveBeenCalledTimes(2);
    const retried = h.fetchMock.mock.calls[1][0] as Request;
    expect(retried.url).toBe(`${ORIGIN}/api/active-activity`);
    expect(retried.headers.get('authorization')).toBe('Bearer fresh-token');
    expect(h.clientMocks[0].postMessage).toHaveBeenCalledWith({ type: 'OUTBOX_RESULT', synced: 1, failed: [] });
  });

  it('SET_OUTBOX_OWNER keeps entries for the same user but wipes the outbox for a different caretaker/family', async () => {
    await enqueueOne();
    // first app load: owner ct1/fam1 — entries stay
    await h.fire('message', { origin: ORIGIN, data: { type: 'SET_OUTBOX_OWNER', caretakerId: 'ct1', familyId: 'fam1' } });
    expect(outboxRows()).toHaveLength(1);

    // same user again — still kept
    await h.fire('message', { origin: ORIGIN, data: { type: 'SET_OUTBOX_OWNER', caretakerId: 'ct1', familyId: 'fam1' } });
    expect(outboxRows()).toHaveLength(1);

    // a different user logs in on this shared device — outbox wiped
    await h.fire('message', { origin: ORIGIN, data: { type: 'SET_OUTBOX_OWNER', caretakerId: 'ct2', familyId: 'fam2' } });
    expect(outboxRows()).toHaveLength(0);
    expect(h.clientMocks[0].postMessage).toHaveBeenCalledWith({ type: 'OUTBOX_UPDATE', pending: 0, failed: 0 });
  });

  it('CLEAR_CACHES with keepOutbox (forced/auto logout) wipes caches but keeps pending entries', async () => {
    await enqueueOne();
    h.fetchMock.mockClear();
    h.fetchMock.mockResolvedValue(makeResponse('<html>x</html>'));
    await h.fireFetch(req(`${ORIGIN}/my-family/home`, { mode: 'navigate' }));
    expect(h.store.has('st-v1-pages')).toBe(true);
    expect(outboxRows()).toHaveLength(1);

    h.fetchMock.mockClear();
    h.fetchMock.mockResolvedValue(makeResponse('<html>offline page</html>'));
    await h.fire('message', { origin: ORIGIN, data: { type: 'CLEAR_CACHES', keepOutbox: true } });

    expect(h.store.has('st-v1-pages')).toBe(false); // caches wiped
    expect(h.store.get('st-shell')?.has('/offline')).toBe(true);
    expect(outboxRows()).toHaveLength(1); // pending entry survives auto-logout
    expect(outboxRows()[0].status).toBe('pending');
    // broadcast reports the real count, not 0/0
    expect(h.clientMocks[0].postMessage).toHaveBeenCalledWith({ type: 'OUTBOX_UPDATE', pending: 1, failed: 0 });
  });

  it('a replay in flight during CLEAR_CACHES cannot write an entry back after the wipe', async () => {
    await enqueueOne();
    h.fetchMock.mockClear();
    let resolveReplay: ((r: Response) => void) | undefined;
    let entryCalls = 0;
    h.fetchMock.mockImplementation((input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === '/api/auth/refresh-token') {
        return Promise.resolve(makeResponse(JSON.stringify({ success: true, data: { token: 't' } })));
      }
      entryCalls++;
      if (entryCalls === 1) return new Promise<Response>((res) => { resolveReplay = res; });
      return Promise.resolve(makeResponse('<html>offline page</html>'));
    });

    const syncP = h.fire('sync', { tag: SYNC_TAG });
    await vi.waitFor(() => expect(entryCalls).toBe(1));
    // logout wipe arrives while the replay fetch is still pending
    const clearP = h.fire('message', { origin: ORIGIN, data: { type: 'CLEAR_CACHES' } });
    // replay now answers 409 and would mark the entry failed (idbPut)...
    resolveReplay!(makeResponse('{"success":false}', { status: 409 }));
    await Promise.all([syncP, clearP]);

    // ...but the wipe ran after the replay, so nothing survives
    expect(outboxRows()).toHaveLength(0);
    const updates = h.clientMocks[0].postMessage.mock.calls
      .map((c) => c[0])
      .filter((m) => m.type === 'OUTBOX_UPDATE');
    expect(updates[updates.length - 1]).toEqual({ type: 'OUTBOX_UPDATE', pending: 0, failed: 0 });
  });

  it('stale-while-revalidate without a cache entry propagates the network error', async () => {
    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(h.fireFetch(req(`${ORIGIN}/icon.svg`))).rejects.toThrow('offline');
  });

  it('attaches a fresh token at replay (not persisted) and retries once on 401', async () => {
    await enqueueOne();
    const key = outboxRows()[0].headers['Idempotency-Key'];
    expect(outboxRows()[0].headers['authorization']).toBeUndefined(); // never persisted
    h.fetchMock.mockClear();

    let entryCalls = 0;
    routeFetch(() => {
      entryCalls++;
      return entryCalls === 1
        ? makeResponse('{"success":false}', { status: 401 })
        : makeResponse('{"success":true}', { headers: { 'Content-Type': 'application/json' } });
    });

    await h.fire('sync', { tag: SYNC_TAG });

    // calls: [0] proactive refresh, [1] entry (401, already carries fresh token),
    //        [2] per-entry refresh, [3] retry (200)
    const calls = h.fetchMock.mock.calls.map((c) => c[0] as any);
    expect(String(calls[0].url ?? calls[0])).toBe('/api/auth/refresh-token');
    expect(calls[1].headers.get('authorization')).toBe('Bearer fresh-token');
    const retried = calls[3] as Request;
    expect(retried.headers.get('Authorization')).toBe('Bearer fresh-token');
    expect(retried.headers.get('Idempotency-Key')).toBe(key);
    expect(outboxRows()).toHaveLength(0);
  });

  it('stops replaying when the network is still down and keeps entries pending', async () => {
    await enqueueOne();
    h.fetchMock.mockRejectedValue(new Error('still offline'));
    await h.fire('sync', { tag: SYNC_TAG });
    expect(outboxRows()).toHaveLength(1);
    expect(outboxRows()[0].status).toBe('pending');
  });

  it('runs only one replay at a time when triggered concurrently (multiple tabs share one worker)', async () => {
    await enqueueOne();
    h.fetchMock.mockClear();
    let resolveFetch: ((r: Response) => void) | undefined;
    let entryCalls = 0;
    h.fetchMock.mockImplementation((input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === '/api/auth/refresh-token') {
        return Promise.resolve(makeResponse(JSON.stringify({ success: true, data: { token: 't' } })));
      }
      entryCalls++;
      return new Promise<Response>((res) => { resolveFetch = res; });
    });
    const p1 = h.fire('message', { origin: ORIGIN, data: { type: 'REPLAY_OUTBOX' } });
    const p2 = h.fire('message', { origin: ORIGIN, data: { type: 'REPLAY_OUTBOX' } });
    await vi.waitFor(() => expect(entryCalls).toBe(1));
    resolveFetch!(makeResponse('{"success":true}', { headers: { 'Content-Type': 'application/json' } }));
    await Promise.all([p1, p2]);
    expect(entryCalls).toBe(1); // one entry fetch despite two triggers
    expect(outboxRows()).toHaveLength(0);
  });

  it('replays on REPLAY_OUTBOX message and answers GET_OUTBOX_STATUS to the sender', async () => {
    await enqueueOne();
    h.fetchMock.mockResolvedValue(makeResponse('{"success":true}', { headers: { 'Content-Type': 'application/json' } }));

    h.fetchMock.mockClear();
    routeFetch(() => makeResponse('{"success":true}', { headers: { 'Content-Type': 'application/json' } }));
    await h.fire('message', { origin: ORIGIN, data: { type: 'REPLAY_OUTBOX' } });
    expect(outboxRows()).toHaveLength(0);

    const source = { postMessage: vi.fn() };
    await enqueueOne();
    await h.fire('message', { origin: ORIGIN, data: { type: 'GET_OUTBOX_STATUS' }, source });
    expect(source.postMessage).toHaveBeenCalledWith({ type: 'OUTBOX_UPDATE', pending: 1, failed: 0 });
  });
});
