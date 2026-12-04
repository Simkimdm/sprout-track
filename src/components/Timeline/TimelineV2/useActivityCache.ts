import { useRef, useCallback } from 'react';
import { ActivityType } from '../types';
import { getActivityTime } from '../utils';
import { getPendingOfflineActivities } from '@/src/utils/offlineOutbox';

interface CacheEntry {
  activities: ActivityType[];
  fetchedAt: number;
}

interface FetchResult {
  activities: ActivityType[];
  allActivities: ActivityType[]; // all activities from the full fetched window
}

const STALE_MS = 5 * 60 * 1000; // 5 minutes

function toDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function bucketByDate(activities: ActivityType[]): Map<string, ActivityType[]> {
  const buckets = new Map<string, ActivityType[]>();
  for (const activity of activities) {
    const timeStr = getActivityTime(activity);
    const date = new Date(timeStr);
    const key = toDateKey(date);
    const bucket = buckets.get(key) || [];
    bucket.push(activity);
    buckets.set(key, bucket);

    // For overnight sleep, also add to the start-date bucket
    if ('duration' in activity && 'startTime' in activity && 'endTime' in activity && activity.endTime) {
      const startKey = toDateKey(new Date(activity.startTime as string));
      if (startKey !== key) {
        const startBucket = buckets.get(startKey) || [];
        startBucket.push(activity);
        buckets.set(startKey, startBucket);
      }
    }
  }
  return buckets;
}

function buildDateRange(centerDate: Date, radius: number): { startDate: Date; endDate: Date; dateKeys: string[] } {
  const startDate = new Date(centerDate);
  startDate.setDate(startDate.getDate() - radius);
  startDate.setHours(0, 0, 0, 0);

  const endDate = new Date(centerDate);
  endDate.setDate(endDate.getDate() + radius);
  endDate.setHours(23, 59, 59, 999);

  const dateKeys: string[] = [];
  const cursor = new Date(startDate);
  while (cursor <= endDate) {
    dateKeys.push(toDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }

  return { startDate, endDate, dateKeys };
}

export function useActivityCache() {
  const cache = useRef<Map<string, CacheEntry>>(new Map());
  const abortRef = useRef<AbortController | null>(null);
  const heatmapCache = useRef<{ activities: ActivityType[]; fetchedAt: number; windowKey: string } | null>(null);
  const statsHistoryCache = useRef<{ activities: ActivityType[]; fetchedAt: number; windowKey: string } | null>(null);

  // While offline, GET /api/timeline is answered by the service worker from
  // its cache with the last online response, which cannot contain entries
  // created offline (those sit in the SW outbox until the replay). Merge the
  // pending creates into the per-day buckets so they are visible immediately.
  const applyPendingOffline = useCallback(async (
    babyId: string,
    dateKeys: string[],
    buckets: Map<string, ActivityType[]>,
  ): Promise<void> => {
    if (typeof navigator !== 'undefined' && navigator.onLine) return;
    const pending = await getPendingOfflineActivities(babyId);
    if (pending.length === 0) return;
    const pendingBuckets = bucketByDate(pending);
    for (const key of dateKeys) {
      const existing = buckets.get(key) || [];
      const extras = (pendingBuckets.get(key) || []).filter((p) => !existing.some((b) => b.id === p.id));
      if (extras.length > 0) buckets.set(key, [...existing, ...extras]);
    }
  }, []);

  const isCached = useCallback((dateKey: string): boolean => {
    const entry = cache.current.get(dateKey);
    if (!entry) return false;
    const todayKey = toDateKey(new Date());
    // Today's data is always considered stale (refreshed by polling)
    if (dateKey === todayKey) return false;
    return (Date.now() - entry.fetchedAt) < STALE_MS;
  }, []);

  const getActivitiesForDate = useCallback((dateKey: string): ActivityType[] | null => {
    const entry = cache.current.get(dateKey);
    if (!entry) return null;
    return entry.activities;
  }, []);

  const fetchFromApi = useCallback(async (
    babyId: string,
    startDate: Date,
    endDate: Date,
    signal?: AbortSignal,
    types?: string
  ): Promise<ActivityType[]> => {
    const startDateISO = startDate.toISOString();
    const endDateISO = endDate.toISOString();

    // No cache-buster (_t) and no no-store headers: the service worker caches
    // this GET (network-first) so the currently viewed day stays available
    // offline. Online freshness is guaranteed by the SW's network-first strategy.
    let url = `/api/timeline?babyId=${babyId}&startDate=${encodeURIComponent(startDateISO)}&endDate=${encodeURIComponent(endDateISO)}`;
    if (types) {
      url += `&types=${encodeURIComponent(types)}`;
    }

    const authToken = localStorage.getItem('authToken');
    const response = await fetch(url, {
      signal,
      headers: {
        ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
      }
    });

    if (!response.ok) {
      // Throw so callers fall back to their cached data instead of treating
      // an offline 503 / server error as "no entries for this day".
      throw new Error(`Failed to fetch activities: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    return data.success ? data.data : [];
  }, []);

  const fetchWindow = useCallback(async (
    babyId: string,
    centerDate: Date,
    radius: number = 1
  ): Promise<FetchResult> => {
    // Cancel any in-flight request
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    const { startDate, endDate, dateKeys } = buildDateRange(centerDate, radius);

    // Check which dates we actually need to fetch
    const uncachedKeys = dateKeys.filter(key => !isCached(key));

    // If everything is cached, return from cache
    if (uncachedKeys.length === 0) {
      const centerKey = toDateKey(centerDate);
      const cachedBuckets = new Map<string, ActivityType[]>();
      for (const key of dateKeys) {
        const cached = getActivitiesForDate(key);
        if (cached) cachedBuckets.set(key, cached);
      }
      await applyPendingOffline(babyId, dateKeys, cachedBuckets);
      const allActivities: ActivityType[] = [];
      for (const key of dateKeys) {
        const bucket = cachedBuckets.get(key);
        if (bucket) allActivities.push(...bucket);
      }
      return {
        activities: cachedBuckets.get(centerKey) || [],
        allActivities
      };
    }

    try {
      const activities = await fetchFromApi(babyId, startDate, endDate, controller.signal);

      // Bucket into per-day cache
      const buckets = bucketByDate(activities);
      await applyPendingOffline(babyId, dateKeys, buckets);
      const now = Date.now();

      // Store each day's bucket in cache
      for (const key of dateKeys) {
        cache.current.set(key, {
          activities: buckets.get(key) || [],
          fetchedAt: now
        });
      }

      const centerKey = toDateKey(centerDate);
      // Keep the raw API window as allActivities (bucketByDate double-buckets
      // overnight entries into start and end day) and append only pending
      // offline creates that the server response cannot contain yet.
      const seenIds = new Set(activities.map((a) => a.id));
      const allActivities = [...activities];
      for (const key of dateKeys) {
        for (const item of buckets.get(key) || []) {
          if (!seenIds.has(item.id)) {
            seenIds.add(item.id);
            allActivities.push(item);
          }
        }
      }
      return {
        activities: cache.current.get(centerKey)?.activities || [],
        allActivities
      };
    } catch (error: any) {
      if (error.name === 'AbortError') {
        // Request was cancelled by a newer request — return empty
        return { activities: [], allActivities: [] };
      }
      console.error('Error fetching activities:', error);
      // Offline / server error: fall back to whatever is cached for the
      // requested days instead of wiping the view to an empty list.
      const centerKey = toDateKey(centerDate);
      const fallbackBuckets = new Map<string, ActivityType[]>();
      for (const key of dateKeys) {
        const cached = getActivitiesForDate(key);
        if (cached) fallbackBuckets.set(key, cached);
      }
      await applyPendingOffline(babyId, dateKeys, fallbackBuckets);
      const allCached: ActivityType[] = [];
      for (const key of dateKeys) {
        const bucket = fallbackBuckets.get(key);
        if (bucket) allCached.push(...bucket);
      }
      return { activities: fallbackBuckets.get(centerKey) || [], allActivities: allCached };
    }
  }, [isCached, getActivitiesForDate, fetchFromApi, applyPendingOffline]);

  const refreshDate = useCallback(async (
    babyId: string,
    date: Date
  ): Promise<ActivityType[]> => {
    const startDate = new Date(date);
    startDate.setHours(0, 0, 0, 0);
    const endDate = new Date(date);
    endDate.setHours(23, 59, 59, 999);

    try {
      const activities = await fetchFromApi(babyId, startDate, endDate);
      const dateKey = toDateKey(date);
      const buckets = bucketByDate(activities);
      await applyPendingOffline(babyId, [dateKey], buckets);
      const merged = buckets.get(dateKey) || [];
      cache.current.set(dateKey, {
        activities: merged,
        fetchedAt: Date.now()
      });
      return merged;
    } catch (error) {
      console.error('Error refreshing date:', error);
      const dateKey = toDateKey(date);
      const cached = cache.current.get(dateKey)?.activities || [];
      const buckets = new Map<string, ActivityType[]>([[dateKey, cached]]);
      await applyPendingOffline(babyId, [dateKey], buckets);
      return buckets.get(dateKey) || [];
    }
  }, [fetchFromApi, applyPendingOffline]);

  const invalidateDate = useCallback((date: Date) => {
    cache.current.delete(toDateKey(date));
  }, []);

  const invalidateAll = useCallback(() => {
    cache.current.clear();
    heatmapCache.current = null;
    statsHistoryCache.current = null;
  }, []);

  // Activities for the `days` before (and including) selectedDate, all types —
  // comparison baseline for the daily-stats tiles (trend vs average). The selected
  // day itself is included so overnight entries that end on it still bucket into
  // the previous day; consumers only read the days before the selected one.
  const fetchStatsHistory = useCallback(async (
    babyId: string,
    selectedDate: Date,
    days: number = 7
  ): Promise<ActivityType[]> => {
    const startOfWindow = new Date(selectedDate);
    startOfWindow.setHours(0, 0, 0, 0);
    startOfWindow.setDate(startOfWindow.getDate() - days);

    const endOfWindow = new Date(selectedDate);
    endOfWindow.setHours(23, 59, 59, 999);

    const windowKey = `${toDateKey(startOfWindow)}_${toDateKey(endOfWindow)}`;

    if (statsHistoryCache.current &&
        statsHistoryCache.current.windowKey === windowKey &&
        (Date.now() - statsHistoryCache.current.fetchedAt) < STALE_MS) {
      return statsHistoryCache.current.activities;
    }

    try {
      const activities = await fetchFromApi(babyId, startOfWindow, endOfWindow);
      statsHistoryCache.current = {
        activities,
        fetchedAt: Date.now(),
        windowKey
      };
      return activities;
    } catch (error) {
      console.error('Error fetching stats history:', error);
      return statsHistoryCache.current?.activities || [];
    }
  }, [fetchFromApi]);

  const fetchHeatmap = useCallback(async (
    babyId: string,
    selectedDate: Date
  ): Promise<ActivityType[]> => {
    const startOfWindow = new Date(selectedDate);
    startOfWindow.setHours(0, 0, 0, 0);
    startOfWindow.setDate(startOfWindow.getDate() - 29);

    const endOfWindow = new Date(selectedDate);
    endOfWindow.setHours(23, 59, 59, 999);

    const windowKey = `${toDateKey(startOfWindow)}_${toDateKey(endOfWindow)}`;

    // Check if we have a valid cached heatmap for this window
    if (heatmapCache.current &&
        heatmapCache.current.windowKey === windowKey &&
        (Date.now() - heatmapCache.current.fetchedAt) < STALE_MS) {
      return heatmapCache.current.activities;
    }

    try {
      const activities = await fetchFromApi(babyId, startOfWindow, endOfWindow, undefined, 'sleep,feed,diaper,pump');
      heatmapCache.current = {
        activities,
        fetchedAt: Date.now(),
        windowKey
      };
      return activities;
    } catch (error) {
      console.error('Error fetching heatmap data:', error);
      return heatmapCache.current?.activities || [];
    }
  }, [fetchFromApi]);

  return {
    fetchWindow,
    refreshDate,
    getActivitiesForDate,
    invalidateDate,
    invalidateAll,
    isCached,
    fetchHeatmap,
    fetchStatsHistory,
    toDateKey,
  };
}

export { toDateKey };
