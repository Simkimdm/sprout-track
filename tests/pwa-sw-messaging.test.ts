import { describe, it, expect, afterEach, vi } from 'vitest';
import { postToServiceWorker } from '@/src/lib/notifications/client';

afterEach(() => {
  vi.unstubAllGlobals();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('postToServiceWorker', () => {
  it('does nothing when service workers are unsupported', () => {
    vi.stubGlobal('navigator', {});
    expect(() => postToServiceWorker({ type: 'REPLAY_OUTBOX' })).not.toThrow();
  });

  it('posts to the controlling worker when the page is controlled', () => {
    const controller = { postMessage: vi.fn() };
    const active = { postMessage: vi.fn() };
    vi.stubGlobal('navigator', {
      serviceWorker: { controller, ready: Promise.resolve({ active }) },
    });
    postToServiceWorker({ type: 'REPLAY_OUTBOX' });
    expect(controller.postMessage).toHaveBeenCalledWith({ type: 'REPLAY_OUTBOX' });
    expect(controller.postMessage).toHaveBeenCalledTimes(1);
  });

  it('falls back to the registration active worker when there is no controller', async () => {
    const active = { postMessage: vi.fn() };
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: null, ready: Promise.resolve({ active }) },
    });
    postToServiceWorker({ type: 'GET_OUTBOX_STATUS' });
    await flush();
    expect(active.postMessage).toHaveBeenCalledWith({ type: 'GET_OUTBOX_STATUS' });
  });

  it('falls back when the active worker is not ready yet', async () => {
    const active = { postMessage: vi.fn() };
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: null, ready: Promise.resolve({ active: null }) },
    });
    expect(() => postToServiceWorker({ type: 'REPLAY_OUTBOX' })).not.toThrow();
    await flush();
    expect(active.postMessage).not.toHaveBeenCalled();
  });

  it('swallows a rejecting ready promise', async () => {
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: null, ready: Promise.reject(new Error('no registration')) },
    });
    postToServiceWorker({ type: 'REPLAY_OUTBOX' });
    await flush();
  });
});
