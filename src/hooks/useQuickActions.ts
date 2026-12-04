'use client';

import { useCallback, useEffect, useRef } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocalization } from '@/src/context/localization';
import { useToast } from '@/src/components/ui/toast';
import { useTimezone } from '@/app/context/timezone';
import { getCapacitorPlugin } from '@/src/utils/native-app';
import {
  BreastSide,
  QuickActionRequest,
  parseQuickAction,
  parseQuickActionUrl,
  stripQuickParams,
} from '@/src/utils/quickActions';
import { ActiveBreastFeedResponse } from '@/app/api/types';
import {
  cacheDefaultBottleUnit,
  readCachedDefaultBottleUnit,
  BottleUnit,
} from '@/src/utils/defaultBottleUnit';

interface AppUrlOpenEvent {
  url: string;
}

interface CapacitorAppPlugin {
  addListener: (
    eventName: 'appUrlOpen',
    listenerFunc: (event: AppUrlOpenEvent) => void
  ) => Promise<{ remove: () => void }>;
}

function authHeaders(): Record<string, string> {
  const authToken = localStorage.getItem('authToken');
  return {
    'Content-Type': 'application/json',
    Authorization: authToken ? `Bearer ${authToken}` : '',
  };
}

async function readJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return { success: false };
  }
}

/**
 * Executes deep-link quick actions (?quick=feed-start / feed-stop / feed-switch /
 * bottle, or a sprouttrack://quick/... URL forwarded by the native shell) against
 * the regular /api endpoints, then cleans the query string. Mounted once in the
 * app layout so a shortcut works no matter which page the link points at.
 */
export function useQuickActions({ ready, babyId }: { ready: boolean; babyId: string | null }) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useLocalization();
  const { showToast } = useToast();
  const { toUTCString } = useTimezone();
  // Same action fired twice within this window (e.g. appUrlOpen + page load of
  // the same URL) is handled once; a later re-tap of the shortcut still runs.
  const lastHandledRef = useRef<{ key: string; at: number } | null>(null);
  const shouldHandle = useCallback((key: string): boolean => {
    const now = Date.now();
    const last = lastHandledRef.current;
    if (last && last.key === key && now - last.at < 3000) return false;
    lastHandledRef.current = { key, at: now };
    return true;
  }, []);

  const resolveAutoSide = useCallback(
    async (baby: string): Promise<BreastSide> => {
      try {
        const res = await fetch(`/api/feed-log/last?babyId=${baby}&type=BREAST`, {
          headers: authHeaders(),
          cache: 'no-store',
        });
        const data = await readJson(res);
        if (data.success && (data.data?.side === 'LEFT' || data.data?.side === 'RIGHT')) {
          return data.data.side === 'LEFT' ? 'RIGHT' : 'LEFT';
        }
      } catch { /* fall through to default */ }
      return 'LEFT';
    },
    []
  );

  const getActiveSession = useCallback(
    async (baby: string): Promise<ActiveBreastFeedResponse | null> => {
      const res = await fetch(`/api/active-breastfeed?babyId=${baby}`, {
        headers: authHeaders(),
        cache: 'no-store',
      });
      const data = await readJson(res);
      return data.success && data.data ? (data.data as ActiveBreastFeedResponse) : null;
    },
    []
  );

  const runAction = useCallback(
    async (action: QuickActionRequest, baby: string) => {
      try {
        if (action.id === 'feed-start') {
          const side = action.side ?? (await resolveAutoSide(baby));
          const res = await fetch('/api/active-breastfeed', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ babyId: baby, side }),
          });
          const data = await readJson(res);
          if (data.success) {
            showToast({ variant: 'success', message: `${t('Breastfeeding started')} (${side === 'LEFT' ? t('Left') : t('Right')})` });
          } else if (res.status === 409) {
            showToast({ variant: 'warning', message: t('A breastfeeding session is already active') });
          } else {
            showToast({ variant: 'error', message: data.error || t('Quick action failed') });
          }
          return;
        }

        if (action.id === 'feed-stop' || action.id === 'feed-switch') {
          const active = await getActiveSession(baby);
          if (!active) {
            showToast({
              variant: 'info',
              message: t('No active breastfeeding session'),
            });
            return;
          }

          if (action.id === 'feed-switch') {
            const res = await fetch(`/api/active-breastfeed?id=${active.id}&action=switch`, {
              method: 'PUT',
              headers: authHeaders(),
            });
            const data = await readJson(res);
            if (data.success) {
              showToast({ variant: 'success', message: t('Switched side') });
            } else {
              showToast({ variant: 'error', message: data.error || t('Quick action failed') });
            }
            return;
          }

          // feed-stop: fold the currently running side into the totals before ending
          const elapsed =
            active.activeSide && !active.isPaused && active.currentSideStartTime
              ? Math.max(0, Math.floor((Date.now() - new Date(active.currentSideStartTime).getTime()) / 1000))
              : 0;
          const leftTotal = (active.leftDuration ?? 0) + (active.activeSide === 'LEFT' ? elapsed : 0);
          const rightTotal = (active.rightDuration ?? 0) + (active.activeSide === 'RIGHT' ? elapsed : 0);
          const res = await fetch(`/api/active-breastfeed?id=${active.id}`, {
            method: 'DELETE',
            headers: authHeaders(),
            body: JSON.stringify({ leftDuration: leftTotal, rightDuration: rightTotal }),
          });
          const data = await readJson(res);
          if (data.success) {
            showToast({ variant: 'success', message: t('Breastfeeding stopped') });
          } else {
            showToast({ variant: 'error', message: data.error || t('Quick action failed') });
          }
          return;
        }

        if (action.id === 'bottle') {
          let amount: number | null = null;
          let unit: BottleUnit = readCachedDefaultBottleUnit();
          try {
            const settingsRes = await fetch('/api/settings', { headers: authHeaders(), cache: 'no-store' });
            const settingsData = await readJson(settingsRes);
            const cached = cacheDefaultBottleUnit(settingsData.success ? settingsData.data?.defaultBottleUnit : null);
            if (cached) unit = cached;
          } catch { /* keep cached unit */ }
          try {
            const feedRes = await fetch(`/api/feed-log?babyId=${baby}&type=BOTTLE`, { headers: authHeaders(), cache: 'no-store' });
            const feedData = await readJson(feedRes);
            if (feedData.success && Array.isArray(feedData.data)) {
              const bottleFeeds = feedData.data
                .filter((f: any) => f.type === 'BOTTLE' && f.amount != null)
                .slice(0, 20);
              if (bottleFeeds.length > 0) {
                const total = bottleFeeds.reduce((sum: number, f: any) => sum + f.amount, 0);
                amount = Math.round((total / bottleFeeds.length) * 10) / 10;
              }
            }
          } catch { /* log without amount */ }
          const payload: Record<string, unknown> = {
            babyId: baby,
            time: toUTCString(new Date()),
            type: 'BOTTLE',
          };
          if (amount != null) {
            payload.amount = amount;
            payload.unitAbbr = unit;
          }
          const res = await fetch('/api/feed-log', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify(payload),
          });
          const data = await readJson(res);
          if (data.success) {
            showToast({ variant: 'success', message: t('Bottle logged') });
          } else {
            showToast({ variant: 'error', message: data.error || t('Quick action failed') });
          }
          return;
        }
      } catch (error) {
        console.error('Quick action failed:', error);
        showToast({ variant: 'error', message: t('Quick action failed') });
      }
    },
    [resolveAutoSide, getActiveSession, showToast, t, toUTCString]
  );

  // Handle ?quick=... in the current URL (browser / PWA deep link).
  useEffect(() => {
    if (!ready || !babyId) return;
    const action = parseQuickAction(searchParams);
    if (!action) return;
    if (!shouldHandle(`qp:${searchParams.toString()}`)) return;

    const cleaned = stripQuickParams(searchParams);
    const query = cleaned.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });

    void runAction(action, babyId);
  }, [ready, babyId, searchParams, pathname, router, runAction, shouldHandle]);

  // Handle URLs forwarded by the native shell (universal links / custom scheme).
  useEffect(() => {
    if (!ready || !babyId) return;
    const app = getCapacitorPlugin<CapacitorAppPlugin>('App');
    if (!app || typeof app.addListener !== 'function') return;

    let disposed = false;
    let handle: { remove: () => void } | undefined;
    app
      .addListener('appUrlOpen', (event) => {
        if (disposed || !event?.url) return;
        const action = parseQuickActionUrl(event.url);
        if (!action) return;
        if (!shouldHandle(`native:${event.url}`)) return;
        void runAction(action, babyId);
      })
      .then((h) => {
        if (disposed) h.remove();
        else handle = h;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      handle?.remove();
    };
  }, [ready, babyId, runAction, shouldHandle]);
}
