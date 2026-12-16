/**
 * Unified interval (start/end/duration) resolution for activity logs.
 *
 * One rule for every interval-based log (sleep, play, pump):
 * - an explicit positive duration (minutes) wins and derives endTime
 * - otherwise an explicit endTime derives duration (null endTime = open interval)
 * - duration is always stored in minutes
 */

export interface IntervalFields {
  startTime: Date;
  endTime: Date | null;
  duration: number | null; // minutes
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

function durationMinutes(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / 60000);
}

export function resolveInterval(input: {
  startTime: Date;
  endTime?: Date | null;
  duration?: number | null;
}): IntervalFields {
  const { startTime } = input;
  const duration = input.duration != null && input.duration > 0 ? input.duration : null;
  if (duration != null) {
    return { startTime, endTime: addMinutes(startTime, duration), duration };
  }
  const endTime = input.endTime ?? null;
  if (endTime) {
    return { startTime, endTime, duration: durationMinutes(startTime, endTime) };
  }
  return { startTime, endTime: null, duration: null };
}

/**
 * Merge a partial time patch onto an existing interval and re-derive the
 * dependent fields, so start/end/duration can never go stale:
 * - explicit positive duration wins (derives endTime)
 * - explicit endTime (null clears the interval) derives duration
 * - explicit null/0 duration clears endTime as well
 * - only startTime changed: keep the existing anchor (endTime if set, else duration)
 */
export function resolveIntervalPatch(
  existing: IntervalFields,
  patch: { startTime?: Date; endTime?: Date | null; duration?: number | null },
): Partial<IntervalFields> {
  if (patch.startTime === undefined && patch.endTime === undefined && patch.duration === undefined) {
    return {};
  }
  const startTime = patch.startTime ?? existing.startTime;

  if (patch.duration !== undefined && patch.duration != null && patch.duration > 0) {
    return { startTime, duration: patch.duration, endTime: addMinutes(startTime, patch.duration) };
  }
  if (patch.endTime !== undefined) {
    const endTime = patch.endTime;
    return { startTime, endTime, duration: endTime ? durationMinutes(startTime, endTime) : null };
  }
  if (patch.duration !== undefined) {
    return { startTime, duration: null, endTime: null };
  }
  if (existing.endTime) {
    return { startTime, endTime: existing.endTime, duration: durationMinutes(startTime, existing.endTime) };
  }
  if (existing.duration != null && existing.duration > 0) {
    return { startTime, duration: existing.duration, endTime: addMinutes(startTime, existing.duration) };
  }
  return { startTime, endTime: null, duration: null };
}
