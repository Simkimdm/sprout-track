import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const swSource = fs.readFileSync(path.join(process.cwd(), 'public', 'sw.js'), 'utf8');
const ORIGIN = 'https://sprout-track.test';

type Listener = (event: any) => void;

function makeResponse(body: string, init: ResponseInit = {}): Response {
  const res = new Response(body, init);
  Object.defineProperty(res, 'type', { value: 'basic', configurable: true });
  return res;
}

function req(
  url: string,
  init: { method?: string; mode?: string; destination?: string } = {}
): Request {
  return {
    url,
    method: init.method ?? 'GET',
    mode: init.mode ?? 'cors',
    destination: init.destination ?? '',
    headers: new Headers(),
  } as unknown as Request;
}

function createHarness() {
  const listeners: Record<string, Listener[]> = {};
  const store = new Map<string, Map<string, Response>>();
  const keyOf = (r: unknown) => (typeof r === 'string' ? r : (r as Request).url);

  const makeCache = (name: string) => {
    const map = store.get(name)!;
    return {
      match: async (r: unknown) => map.get(keyOf(r)),
      put: async (r: unknown, res: Response) => {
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

  const selfMock: any = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Listener) => {
      (listeners[type] ||= []).push(fn);
    },
    skipWaiting: vi.fn(async () => {}),
    clients: { claim: vi.fn(async () => {}) },
    registration: { showNotification: vi.fn(async () => {}) },
  };
  const clientsMock = {
    matchAll: vi.fn(async () => []),
    openWindow: vi.fn(async () => {}),
  };
  const fetchMock = vi.fn();

  const run = new Function('self', 'caches', 'fetch', 'clients', 'console', swSource);
  run(selfMock, cachesMock, fetchMock, clientsMock, console);

  const fire = (type: string, event: any): Promise<unknown> | undefined => {
    let waited: Promise<unknown> | undefined;
    for (const fn of listeners[type] || []) {
      fn({ waitUntil: (p: Promise<unknown>) => (waited = p), ...event });
    }
    return waited;
  };

  const fireFetch = async (request: Request): Promise<Response | undefined> => {
    let responded: Promise<Response> | undefined;
    fire('fetch', {
      request,
      respondWith: (p: Promise<Response>) => {
        responded = p;
      },
    });
    return responded ? await responded : undefined;
  };

  return { listeners, store, selfMock, fetchMock, fire, fireFetch };
}

describe('service worker (public/sw.js)', () => {
  let h: ReturnType<typeof createHarness>;

  beforeEach(() => {
    h = createHarness();
  });

  it('registers install, activate, fetch, message and push handlers', () => {
    for (const type of ['install', 'activate', 'fetch', 'message', 'push', 'notificationclick']) {
      expect(h.listeners[type]?.length, type).toBeGreaterThan(0);
    }
  });

  it('precaches the offline page into the shell cache on install and never fails when offline', async () => {
    h.fetchMock.mockRejectedValue(new Error('offline'));
    const install = h.fire('install', {});
    await install;
    expect(h.selfMock.skipWaiting).toHaveBeenCalled();
    expect(h.store.has('st-shell')).toBe(true);

    h.fetchMock.mockImplementation(async (input: any) =>
      makeResponse(typeof input === 'string' && input.endsWith('manifest.json') ? '{}' : '<html>offline page</html>')
    );
    await h.fire('install', {});
    expect(h.store.get('st-shell')!.has('/offline')).toBe(true);
    expect(h.store.get('st-shell')!.has('/manifest.json')).toBe(true);
  });

  it('passes non-GET and cross-origin requests through untouched', async () => {
    expect(await h.fireFetch(req(`${ORIGIN}/api/feed-log`, { method: 'POST' }))).toBeUndefined();
    expect(await h.fireFetch(req('https://other.example.com/x'))).toBeUndefined();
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

    const msg = h.fire('message', {
      origin: ORIGIN,
      data: { type: 'SET_CACHE_VERSION', version: 'build123' },
    });
    await msg;
    expect(h.store.has('st-v1-pages')).toBe(false);

    await h.fireFetch(req(url, { mode: 'navigate' }));
    expect(h.store.has('st-build123-pages')).toBe(true);
    expect(h.store.get('st-build123-pages')!.has(url)).toBe(true);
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
});
