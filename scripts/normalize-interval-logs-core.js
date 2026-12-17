/**
 * Normalize legacy interval logs (SleepLog/PlayLog/PumpLog) to one consistent rule
 * (pure core, unit tested).
 *
 * Historically the three interval logs derived their fields differently:
 * SleepLog stored duration only from start/end, PlayLog derived endTime only from
 * duration, PumpLog accepted both without a rule — so existing rows can carry
 * stale or missing endTime/duration combinations.
 *
 * Unified rule (mirrors resolveInterval in app/api/utils/interval.ts):
 * - an explicit positive duration (minutes) wins and derives endTime
 * - otherwise an explicit endTime derives duration
 * - otherwise both are null (open interval)
 */

/**
 * @param {{ startTime: Date|string, endTime?: Date|string|null, duration?: number|null }} row
 * @returns {{ endTime: Date|null, duration: number|null }}
 */
function normalizeInterval(row) {
  const start = row.startTime instanceof Date ? row.startTime : new Date(row.startTime);
  const duration = typeof row.duration === 'number' && row.duration > 0 ? row.duration : null;
  if (duration != null) {
    return { endTime: new Date(start.getTime() + duration * 60 * 1000), duration };
  }
  const end = row.endTime ? (row.endTime instanceof Date ? row.endTime : new Date(row.endTime)) : null;
  if (end) {
    return { endTime: end, duration: Math.round((end.getTime() - start.getTime()) / 60000) };
  }
  return { endTime: null, duration: null };
}

/**
 * @param {{ startTime: Date|string, endTime?: Date|string|null, duration?: number|null }} row
 * @returns {boolean} true when normalizeInterval would change endTime or duration
 */
function intervalNeedsUpdate(row) {
  const normalized = normalizeInterval(row);
  const rowEnd = row.endTime ? new Date(row.endTime).getTime() : null;
  const normEnd = normalized.endTime ? normalized.endTime.getTime() : null;
  return normEnd !== rowEnd || normalized.duration !== (row.duration ?? null);
}

/**
 * @param {{ model: string, scanned: number, updated: number }[]} stats
 * @returns {{ models: object, totalScanned: number, totalUpdated: number }}
 */
function summarizeIntervalNormalization(stats) {
  const models = {};
  let totalScanned = 0;
  let totalUpdated = 0;
  for (const s of stats) {
    models[s.model] = { scanned: s.scanned, updated: s.updated };
    totalScanned += s.scanned;
    totalUpdated += s.updated;
  }
  return { models, totalScanned, totalUpdated };
}

module.exports = {
  normalizeInterval,
  intervalNeedsUpdate,
  summarizeIntervalNormalization,
};
