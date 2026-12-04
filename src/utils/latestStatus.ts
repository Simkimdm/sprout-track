/**
 * "Latest status" derivation shared by the log-entry page (TimelineV2 →
 * ActivityTileGroup status bubbles) and Nursery Mode's timer blocks, so both
 * surfaces agree on what the last feed / sleep was and when a warning fires.
 */
import type { LatestStatusData } from '@/src/components/Timeline/types';
import type { SleepLogResponse } from '@/app/api/types';
import { FeedTimerCategory, feedCountsForTimer, foodCountsForTimer } from './feedTimerConfig';
import { groupBreastFeedSessions, feedRowDurationSeconds, SESSION_TOLERANCE_MS } from './feedSessionUtils';
import { findLatestPumpTime } from './pumpTimer';

/** Status bubbles/timers hide anything 24 h old or more (a likely-forgotten log). */
export const STATUS_WINDOW_MINUTES = 24 * 60;

const byTimeDesc = (key: string) => (a: any, b: any) => new Date(b[key]).getTime() - new Date(a[key]).getTime();

/**
 * Extract the latest feed / diaper / pump / sleep status from a mixed list of
 * activity rows (FeedLog, FoodLog, DiaperLog, PumpLog, SleepLog shapes).
 * `feedTimerCategories` is the baby's parsed feedTimerTypes (null = all feeds count).
 * `sessionToleranceMs` is the baby's feedSessionGroupingMinutes in ms (0 = never
 * auto-group breast feeds without a sessionId).
 */
export function computeLatestStatus(
  activities: readonly object[],
  feedTimerCategories: readonly FeedTimerCategory[] | null | undefined,
  sessionToleranceMs: number = SESSION_TOLERANCE_MS
): LatestStatusData {
  const status: LatestStatusData = {};

  // Food (issue #203) lives in FoodLog and is discriminated by `foodId`; when
  // the FOOD category counts it can reset the timer alongside breast/bottle feeds.
  const lastFeed = activities
    .filter((a) => {
      if (!('time' in a)) return false;
      if ('foodId' in a) return foodCountsForTimer(feedTimerCategories);
      return (
        'amount' in a && 'type' in a &&
        ((a as any).type === 'BOTTLE' || (a as any).type === 'BREAST') &&
        feedCountsForTimer(a as any, feedTimerCategories)
      );
    })
    .sort(byTimeDesc('time'))[0];

  if (lastFeed) {
    const feedAny = lastFeed as any;
    if (feedAny.type === 'BREAST') {
      // Linked/paired rows count as one feeding (#198): time the timer against
      // the whole nursing session, not just its latest row
      const breastFeeds = activities.filter((a) =>
        'amount' in a && (a as any).type === 'BREAST' && 'time' in a
      ) as any[];
      const session = groupBreastFeedSessions(breastFeeds, sessionToleranceMs)
        .find(s => s.rows.some((r: any) => r.id === feedAny.id));
      const rows: any[] = session?.rows ?? [feedAny];
      // Prefer explicit startTime/endTime; `time` only equals the session end
      // for newly logged feeds and can hold the start time after an edit
      const startMs = Math.min(...rows.map(r => new Date(r.startTime || r.time).getTime()));
      const endMs = Math.max(...rows.map(r => new Date(r.endTime || r.time).getTime()));
      status.lastFeedTime = new Date(startMs);
      status.lastFeedEndTime = new Date(endMs);
      status.lastFeedDurationMinutes = (session?.totalDuration ?? feedRowDurationSeconds(feedAny)) / 60;
    } else {
      status.lastFeedTime = new Date(feedAny.time);
    }
  }

  const lastDiaper = activities
    .filter((a) => 'condition' in a && 'time' in a)
    .sort(byTimeDesc('time'))[0];
  if (lastDiaper) {
    status.lastDiaperTime = new Date((lastDiaper as any).time);
  }

  // Latest bath (BathLog rows are the only ones with `soapUsed`); drives the
  // bath tile's "time since last bath" bubble
  const lastBath = activities
    .filter((a) => 'soapUsed' in a && 'time' in a)
    .sort(byTimeDesc('time'))[0] as any;
  if (lastBath) {
    status.lastBathTime = new Date(lastBath.time);
  }

  // Next-expiring medicine: for every medicine with a per-medicine dose timer
  // (warningTime "H:MM"), the due time is its latest dose + the timer; the
  // smallest due time wins (MedicineLog rows are the only ones with `medicineId`)
  const medicineLogs = activities
    .filter((a) => 'medicineId' in a && 'time' in a)
    .sort(byTimeDesc('time')) as any[];
  const latestDoseByMedicine = new Map<string, any>();
  for (const log of medicineLogs) {
    if (!latestDoseByMedicine.has(log.medicineId)) {
      latestDoseByMedicine.set(log.medicineId, log);
    }
  }
  let nextDue: LatestStatusData['nextMedicineDue'] | undefined;
  for (const log of latestDoseByMedicine.values()) {
    const warningTime: string = log.medicine?.warningTime ?? '';
    const thresholdMinutes = warningTimeToMinutes(warningTime);
    if (thresholdMinutes === null) continue;
    const lastDoseMs = new Date(log.time).getTime();
    const dueAtMs = lastDoseMs + thresholdMinutes * 60000;
    if (!nextDue || dueAtMs < nextDue.dueAt.getTime()) {
      nextDue = {
        medicineId: log.medicineId,
        medicineName: log.medicine?.name ?? null,
        lastDoseTime: new Date(lastDoseMs),
        warningTime,
        dueAt: new Date(dueAtMs),
      };
    }
  }
  status.nextMedicineDue = nextDue;

  status.lastPumpTime = findLatestPumpTime(activities);

  const sleepLogs = activities.filter((a) =>
    'duration' in a && 'startTime' in a &&
    'type' in a && ((a as any).type === 'NAP' || (a as any).type === 'NIGHT_SLEEP')
  );

  const ongoingSleep = sleepLogs.find(log => !(log as any).endTime);
  if (ongoingSleep) {
    status.ongoingSleep = ongoingSleep as unknown as SleepLogResponse;
  }

  const lastSleep = sleepLogs
    .filter((log) => typeof (log as any).endTime === 'string')
    .sort(byTimeDesc('endTime'))[0] as any;
  if (lastSleep) {
    status.lastSleepEndTime = new Date(lastSleep.endTime);
    status.lastEndedSleep = lastSleep as SleepLogResponse & { endTime: string };
  }

  return status;
}

/** The feed timer's anchor: the feed end when the baby counts from the end and one exists, else the start. */
export function effectiveFeedTime(
  lastFeedTime: Date | undefined,
  lastFeedEndTime: Date | undefined,
  feedTimerFrom: string | null | undefined
): Date | undefined {
  return feedTimerFrom === 'end' && lastFeedEndTime ? lastFeedEndTime : lastFeedTime;
}

/**
 * Anchor for the "time since last feed" badge/timer: the feed's start. When the
 * session end and total duration are known, end − duration is the start; clamped
 * to lastFeedTime so manually logged rows (whose `time` is the start, not the
 * end) never count the feeding's own duration twice.
 */
export function feedStartAnchor(
  lastFeedTime: Date | undefined,
  lastFeedEndTime: Date | undefined,
  lastFeedDurationMinutes: number | undefined
): Date | undefined {
  if (!lastFeedTime) return undefined;
  if (!lastFeedEndTime || !lastFeedDurationMinutes) return lastFeedTime;
  const fromEnd = new Date(lastFeedEndTime.getTime() - lastFeedDurationMinutes * 60_000);
  return fromEnd.getTime() < lastFeedTime.getTime() ? lastFeedTime : fromEnd;
}

/** Whole minutes between two instants. Epoch-based, so DST changes don't skew it. */
export function elapsedMinutes(from: Date, now: Date): number {
  return Math.floor((now.getTime() - from.getTime()) / 60000);
}

export function isWithinStatusWindow(minutes: number): boolean {
  return minutes < STATUS_WINDOW_MINUTES;
}

/** Baby warning times are stored as "hh:mm"; null when unset or malformed. */
export function warningTimeToMinutes(warningTime: string | null | undefined): number | null {
  if (!warningTime) return null;
  const [hours, minutes] = warningTime.split(':').map(Number);
  const total = hours * 60 + minutes;
  return Number.isFinite(total) ? total : null;
}

/** True once `minutes` reaches the warning threshold (same rule as the status bubbles). */
export function isPastWarning(minutes: number, warningTime: string | null | undefined): boolean {
  const threshold = warningTimeToMinutes(warningTime);
  return threshold !== null && minutes >= threshold;
}

/** Compact duration for badges/tiles: "H:MM" below 24 h, from 24 h on e.g. "12d 22m" or "1d 1h 30m". */
export function formatDurationShort(minutes: number): string {
  const total = Math.max(0, Math.floor(minutes));
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const mins = total % 60;
  if (days > 0) {
    return [`${days}d`, ...(hours > 0 ? [`${hours}h`] : []), `${mins}m`].join(' ');
  }
  return `${hours}:${mins.toString().padStart(2, '0')}`;
}

/** Screen-reader duration, e.g. "1 hour 23 minutes"; from 24 h on in days, e.g. "1 day 2 hours 30 minutes". */
export function formatDurationLabel(minutes: number, t: (key: string) => string): string {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  return [
    days > 0 ? `${days} ${days === 1 ? t('day') : t('days')}` : null,
    hours > 0 ? `${hours} ${hours === 1 ? t('hour') : t('hours')}` : null,
    `${mins} ${mins === 1 ? t('minute') : t('minutes')}`,
  ].filter(Boolean).join(' ');
}
