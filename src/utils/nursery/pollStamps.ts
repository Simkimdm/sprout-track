/**
 * Change-detection for the nursery poller: instead of refetching every full
 * log list every cycle, the container polls one cheap "stamps" endpoint that
 * returns the max `updatedAt` per log table and only refetches the lists when
 * a stamp moved.
 */

export interface ActivityStamps {
  feed: string | null;
  sleep: string | null;
  diaper: string | null;
  pump: string | null;
  food: string | null;
}

export const STAMP_KEYS = ['feed', 'sleep', 'diaper', 'pump', 'food'] as const;

/**
 * True when `next` differs from `prev` in any stamp. A null `prev` (first poll,
 * baby switch, forced refresh) always counts as changed so the caller does a
 * full fetch once to (re)build its state.
 */
export function stampsChanged(prev: ActivityStamps | null, next: ActivityStamps): boolean {
  if (!prev) return true;
  return STAMP_KEYS.some(k => (prev[k] ?? null) !== (next[k] ?? null));
}
