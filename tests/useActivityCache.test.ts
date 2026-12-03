import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { useActivityCache } from '../src/components/Timeline/TimelineV2/useActivityCache';

// Capture the hook's API by rendering a probe component once (node env, no jsdom).
function getHook() {
  let api: ReturnType<typeof useActivityCache>;
  function Probe() {
    api = useActivityCache();
    return null;
  }
  renderToString(React.createElement(Probe));
  return api!;
}

const CENTER = new Date('2026-12-03T10:00:00');
// Local-time noon so the bucketed day matches CENTER in any timezone
const NOTE = { id: 'n1', content: 'hello', time: '2026-12-03T12:00:00' } as any;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('useActivityCache (offline contract with the service worker)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', { getItem: () => 'token-abc' });
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches /api/timeline without _t and without no-store headers, so the SW can cache it', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: [NOTE] }));
    const api = getHook();

    const result = await api.fetchWindow('baby1', CENTER, 0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/timeline?');
    expect(url).toContain('babyId=baby1');
    expect(url).toContain('startDate=');
    expect(url).not.toContain('_t=');
    // SW isCacheable() refuses no-store; the client must not send it
    expect(init.cache).not.toBe('no-store');
    const headers = (init.headers ?? {}) as Record<string, string>;
    const headerKeys = Object.keys(headers).map((k) => k.toLowerCase());
    expect(headerKeys).not.toContain('cache-control');
    expect(headerKeys).not.toContain('pragma');
    expect(headers['Authorization']).toBe('Bearer token-abc');

    expect(result.activities.map((a) => a.id)).toEqual(['n1']);
    expect(api.getActivitiesForDate(api.toDateKey(CENTER))?.map((a) => a.id)).toEqual(['n1']);
  });

  it('on a failed fetch (offline 503) falls back to the cached day instead of wiping it', async () => {
    const api = getHook();

    // Seed the cache for CENTER with one online fetch
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: [NOTE] }));
    await api.fetchWindow('baby1', CENTER, 0);
    expect(api.getActivitiesForDate(api.toDateKey(CENTER))?.length).toBe(1);

    // Now go "offline": the SW answers 503 {offline:true}
    fetchMock.mockResolvedValue(jsonResponse({ success: false, error: 'offline', offline: true }, 503));

    // refreshDate must return the cached entries, not []
    const refreshed = await api.refreshDate('baby1', CENTER);
    expect(refreshed.map((a) => a.id)).toEqual(['n1']);

    // fetchWindow over a window containing CENTER must keep CENTER's cached
    // entries in allActivities (no wipe on fetch failure)
    const otherDay = new Date('2026-12-04T10:00:00');
    const result = await api.fetchWindow('baby1', otherDay, 1);
    expect(result.allActivities.map((a) => a.id)).toContain('n1');
    // cache entry itself is untouched by the failed refresh
    expect(api.getActivitiesForDate(api.toDateKey(CENTER))?.map((a) => a.id)).toEqual(['n1']);
  });

  it('treats a non-ok response as an error (throw), not as an empty day', async () => {
    const api = getHook();
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: false, error: 'offline', offline: true }, 503));

    const result = await api.fetchWindow('baby1', CENTER, 0);
    // nothing cached, fetch failed -> empty result, but the fetch was NOT
    // interpreted as "no entries today" overwriting anything (cache stays empty)
    expect(result.activities).toEqual([]);
    expect(api.getActivitiesForDate(api.toDateKey(CENTER))).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
