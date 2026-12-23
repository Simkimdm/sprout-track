import { useEffect, useRef } from 'react';

/**
 * Global "app returned to foreground" refresh bus.
 *
 * Data fetching in this app is decentralized: every page/component fetches its
 * own data on mount, so a warm app (PWA or Capacitor WebView) that returns to
 * the foreground can show stale data. The dispatcher mounted in the app layout
 * broadcasts FOREGROUND_REFRESH_EVENT when the document becomes visible again
 * after at least FOREGROUND_REFRESH_MIN_HIDDEN_MS in the background; data-owning
 * components subscribe via useForegroundRefresh and refetch without a full page
 * reload, so open forms and running timers keep their state.
 *
 * Short foreground peeks (notification shade, app switcher) do not dispatch —
 * the per-component polling intervals cover those. Components must not
 * subscribe if they already refetch on their own visibilitychange listener,
 * or the requests would duplicate.
 */
export const FOREGROUND_REFRESH_EVENT = 'sprout:foreground-refresh';

/**
 * Minimum time in the background before a return to the foreground triggers
 * a refresh. Below this the displayed data is still fresh enough.
 */
export const FOREGROUND_REFRESH_MIN_HIDDEN_MS = 60_000;

export function dispatchForegroundRefresh(target: EventTarget): void {
  target.dispatchEvent(new Event(FOREGROUND_REFRESH_EVENT));
}

type VisibilityDocument = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;

export interface ForegroundRefreshDispatcherOptions {
  /** Override the minimum background time (tests). */
  minHiddenMs?: number;
  /** Clock override (tests). */
  now?: () => number;
}

/**
 * Listen for the document becoming visible again and dispatch the global
 * foreground-refresh event — but only when the app was hidden for at least
 * minHiddenMs. Returns the cleanup function. Kept separate from the component
 * so the behavior is unit-testable without a DOM.
 */
export function attachForegroundRefreshDispatcher(
  doc: VisibilityDocument,
  target: EventTarget,
  options: ForegroundRefreshDispatcherOptions = {},
): () => void {
  const minHiddenMs = options.minHiddenMs ?? FOREGROUND_REFRESH_MIN_HIDDEN_MS;
  const now = options.now ?? Date.now;
  let hiddenAt: number | null = doc.visibilityState === 'hidden' ? now() : null;

  const onVisibilityChange = () => {
    if (doc.visibilityState === 'visible') {
      if (hiddenAt !== null && now() - hiddenAt >= minHiddenMs) {
        dispatchForegroundRefresh(target);
      }
      hiddenAt = null;
    } else {
      hiddenAt = now();
    }
  };

  doc.addEventListener('visibilitychange', onVisibilityChange);
  return () => doc.removeEventListener('visibilitychange', onVisibilityChange);
}

/**
 * Subscribe a refetch callback to the global foreground-refresh event.
 * The handler is held in a ref so the subscription stays stable across renders
 * and always calls the latest closure.
 */
export function useForegroundRefresh(handler: () => void): void {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const listener = () => handlerRef.current();
    window.addEventListener(FOREGROUND_REFRESH_EVENT, listener);
    return () => window.removeEventListener(FOREGROUND_REFRESH_EVENT, listener);
  }, []);
}

/**
 * Mount once near the root of the authenticated app (next to
 * PwaServiceWorker in the family layout). Renders nothing.
 */
export function ForegroundRefreshDispatcher(): null {
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    return attachForegroundRefreshDispatcher(document, window);
  }, []);
  return null;
}
