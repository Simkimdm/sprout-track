import { describe, it, expect } from 'vitest';
// @ts-ignore - plain CommonJS core module without type declarations
import { normalizeInterval, intervalNeedsUpdate, summarizeIntervalNormalization } from '../scripts/normalize-interval-logs-core';

const T = (min: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, 0) + min * 60_000);

describe('normalizeInterval', () => {
  it('explicit positive duration wins and derives endTime', () => {
    const r = normalizeInterval({ startTime: T(0), duration: 30, endTime: T(100) });
    expect(r.duration).toBe(30);
    expect(r.endTime?.getTime()).toBe(T(30).getTime());
  });

  it('derives duration from endTime when no duration is set', () => {
    const r = normalizeInterval({ startTime: T(0), endTime: T(45) });
    expect(r.endTime?.getTime()).toBe(T(45).getTime());
    expect(r.duration).toBe(45);
  });

  it('treats zero/negative duration as absent', () => {
    expect(normalizeInterval({ startTime: T(0), duration: 0, endTime: T(20) }).duration).toBe(20);
    expect(normalizeInterval({ startTime: T(0), duration: -5 }).endTime).toBeNull();
  });

  it('open interval when neither end nor duration is set', () => {
    expect(normalizeInterval({ startTime: T(0) })).toEqual({ endTime: null, duration: null });
    expect(normalizeInterval({ startTime: T(0), endTime: null, duration: null })).toEqual({ endTime: null, duration: null });
  });

  it('repairs a stale row: duration set but endTime missing (old sleep/play behavior)', () => {
    const r = normalizeInterval({ startTime: T(0), endTime: null, duration: 60 });
    expect(r.endTime?.getTime()).toBe(T(60).getTime());
    expect(r.duration).toBe(60);
  });

  it('repairs a stale row: endTime set but duration missing (old pump behavior)', () => {
    const r = normalizeInterval({ startTime: T(10), endTime: T(70), duration: null });
    expect(r.duration).toBe(60);
    expect(r.endTime?.getTime()).toBe(T(70).getTime());
  });

  it('accepts ISO strings as well as Date objects', () => {
    const r = normalizeInterval({ startTime: T(0).toISOString(), endTime: T(30).toISOString() });
    expect(r.duration).toBe(30);
  });
});

describe('intervalNeedsUpdate', () => {
  it('false for already consistent rows', () => {
    expect(intervalNeedsUpdate({ startTime: T(0), endTime: T(60), duration: 60 })).toBe(false);
    expect(intervalNeedsUpdate({ startTime: T(0), endTime: null, duration: null })).toBe(false);
    expect(intervalNeedsUpdate({ startTime: T(0), endTime: T(30), duration: null })).toBe(true);
  });

  it('true when duration exists without endTime', () => {
    expect(intervalNeedsUpdate({ startTime: T(0), endTime: null, duration: 45 })).toBe(true);
  });

  it('true when duration disagrees with endTime', () => {
    expect(intervalNeedsUpdate({ startTime: T(0), endTime: T(60), duration: 30 })).toBe(true);
  });
});

describe('summarizeIntervalNormalization', () => {
  it('aggregates per-model and total counts', () => {
    const s = summarizeIntervalNormalization([
      { model: 'sleepLog', scanned: 10, updated: 2 },
      { model: 'pumpLog', scanned: 5, updated: 1 },
    ]);
    expect((s.models as Record<string, { scanned: number; updated: number }>).sleepLog).toEqual({ scanned: 10, updated: 2 });
    expect(s.totalScanned).toBe(15);
    expect(s.totalUpdated).toBe(3);
  });
});
