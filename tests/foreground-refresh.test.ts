import { describe, it, expect } from 'vitest';
import {
  FOREGROUND_REFRESH_EVENT,
  FOREGROUND_REFRESH_MIN_HIDDEN_MS,
  attachForegroundRefreshDispatcher,
  dispatchForegroundRefresh,
} from '@/src/utils/foreground-refresh';

type VisibilityDoc = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;

function createFakeDocument(initialState: Document['visibilityState']) {
  const listeners = new Set<() => void>();
  const doc = {
    visibilityState: initialState,
    addEventListener: (type: string, cb: () => void) => {
      if (type === 'visibilitychange') listeners.add(cb);
    },
    removeEventListener: (type: string, cb: () => void) => {
      if (type === 'visibilitychange') listeners.delete(cb);
    },
  } as unknown as VisibilityDoc;
  return {
    doc,
    setState: (state: Document['visibilityState']) => {
      (doc as { visibilityState: Document['visibilityState'] }).visibilityState = state;
    },
    fire: () => listeners.forEach(cb => cb()),
    listenerCount: () => listeners.size,
  };
}

function createTarget() {
  const target = new EventTarget();
  let received = 0;
  target.addEventListener(FOREGROUND_REFRESH_EVENT, () => { received += 1; });
  return { target, received: () => received };
}

describe('dispatchForegroundRefresh', () => {
  it('dispatches the foreground-refresh event on the target', () => {
    const { target, received } = createTarget();

    dispatchForegroundRefresh(target);

    expect(received()).toBe(1);
  });
});

describe('attachForegroundRefreshDispatcher', () => {
  it('dispatches a refresh when the document becomes visible again', () => {
    const { doc, setState, fire } = createFakeDocument('hidden');
    const { target, received } = createTarget();

    const cleanup = attachForegroundRefreshDispatcher(doc, target, { minHiddenMs: 0 });
    setState('visible');
    fire();

    expect(received()).toBe(1);
    cleanup();
  });

  it('does not dispatch while the document stays hidden', () => {
    const { doc, fire } = createFakeDocument('hidden');
    const { target, received } = createTarget();

    const cleanup = attachForegroundRefreshDispatcher(doc, target, { minHiddenMs: 0 });
    fire();

    expect(received()).toBe(0);
    cleanup();
  });

  it('stops dispatching after cleanup removes the listener', () => {
    const { doc, setState, fire, listenerCount } = createFakeDocument('hidden');
    const { target, received } = createTarget();

    const cleanup = attachForegroundRefreshDispatcher(doc, target, { minHiddenMs: 0 });
    expect(listenerCount()).toBe(1);
    cleanup();
    expect(listenerCount()).toBe(0);

    setState('visible');
    fire();
    expect(received()).toBe(0);
  });

  it('does not dispatch when the app was hidden shorter than the minimum', () => {
    const { doc, setState, fire } = createFakeDocument('visible');
    const { target, received } = createTarget();
    let now = 1_000_000;
    const cleanup = attachForegroundRefreshDispatcher(doc, target, {
      minHiddenMs: FOREGROUND_REFRESH_MIN_HIDDEN_MS,
      now: () => now,
    });

    // Backgrounded at t=1_000_000, back after 30s — below the 60s minimum.
    now += 0;
    setState('hidden');
    fire();
    now += 30_000;
    setState('visible');
    fire();

    expect(received()).toBe(0);
    cleanup();
  });

  it('dispatches when the app was hidden at least the minimum time', () => {
    const { doc, setState, fire } = createFakeDocument('visible');
    const { target, received } = createTarget();
    let now = 1_000_000;
    const cleanup = attachForegroundRefreshDispatcher(doc, target, {
      minHiddenMs: FOREGROUND_REFRESH_MIN_HIDDEN_MS,
      now: () => now,
    });

    setState('hidden');
    fire();
    now += FOREGROUND_REFRESH_MIN_HIDDEN_MS;
    setState('visible');
    fire();

    expect(received()).toBe(1);
    cleanup();
  });

  it('measures the hidden time from the latest backgrounding', () => {
    const { doc, setState, fire } = createFakeDocument('visible');
    const { target, received } = createTarget();
    let now = 1_000_000;
    const cleanup = attachForegroundRefreshDispatcher(doc, target, {
      minHiddenMs: FOREGROUND_REFRESH_MIN_HIDDEN_MS,
      now: () => now,
    });

    // First backgrounding is shorter than the minimum — no dispatch...
    setState('hidden');
    fire();
    now += 30_000;
    setState('visible');
    fire();
    expect(received()).toBe(0);

    // ...and a later, longer backgrounding dispatches again.
    setState('hidden');
    fire();
    now += FOREGROUND_REFRESH_MIN_HIDDEN_MS;
    setState('visible');
    fire();
    expect(received()).toBe(1);
    cleanup();
  });
});
