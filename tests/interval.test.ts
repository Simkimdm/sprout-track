import { describe, it, expect } from 'vitest';
import { addMinutes, resolveInterval, resolveIntervalPatch } from '@/app/api/utils/interval';

const T = (min: number) => new Date(2026, 0, 1, 12, 0, 0).getTime() + min * 60_000;
const D = (min: number) => new Date(T(min));

describe('addMinutes', () => {
  it('adds minutes to a date', () => {
    expect(addMinutes(D(0), 90).getTime()).toBe(T(90));
  });
});

describe('resolveInterval (POST semantics)', () => {
  it('derives endTime from start + explicit duration (duration wins)', () => {
    const r = resolveInterval({ startTime: D(0), duration: 30, endTime: D(100) });
    expect(r.duration).toBe(30);
    expect(r.endTime?.getTime()).toBe(T(30));
  });

  it('derives duration from start + end when no duration given', () => {
    const r = resolveInterval({ startTime: D(0), endTime: D(45) });
    expect(r.endTime?.getTime()).toBe(T(45));
    expect(r.duration).toBe(45);
  });

  it('treats zero/negative duration as absent and falls back to endTime', () => {
    expect(resolveInterval({ startTime: D(0), duration: 0, endTime: D(20) }).duration).toBe(20);
    expect(resolveInterval({ startTime: D(0), duration: -5, endTime: D(20) }).endTime?.getTime()).toBe(T(20));
  });

  it('returns an open interval when neither end nor duration is given', () => {
    const r = resolveInterval({ startTime: D(0) });
    expect(r.endTime).toBeNull();
    expect(r.duration).toBeNull();
  });

  it('explicit null endTime with no duration is an open interval', () => {
    const r = resolveInterval({ startTime: D(0), endTime: null, duration: null });
    expect(r).toEqual({ startTime: D(0), endTime: null, duration: null });
  });
});

describe('resolveIntervalPatch (PUT semantics)', () => {
  const existing = { startTime: D(0), endTime: D(60), duration: 60 };

  it('returns empty when no time field is patched', () => {
    expect(resolveIntervalPatch(existing, {})).toEqual({});
  });

  it('explicit duration wins over endTime and re-derives endTime', () => {
    const r = resolveIntervalPatch(existing, { duration: 90, endTime: D(500) });
    expect(r.duration).toBe(90);
    expect(r.endTime?.getTime()).toBe(T(90));
  });

  it('explicit endTime re-derives duration', () => {
    const r = resolveIntervalPatch(existing, { endTime: D(120) });
    expect(r.endTime?.getTime()).toBe(T(120));
    expect(r.duration).toBe(120);
  });

  it('explicit endTime null clears the interval (reopen)', () => {
    const r = resolveIntervalPatch(existing, { endTime: null });
    expect(r.endTime).toBeNull();
    expect(r.duration).toBeNull();
  });

  it('explicit null duration clears endTime as well', () => {
    const r = resolveIntervalPatch(existing, { duration: null });
    expect(r).toEqual({ startTime: D(0), duration: null, endTime: null });
  });

  it('startTime-only change keeps endTime anchor and recomputes duration (no stale values)', () => {
    const r = resolveIntervalPatch(existing, { startTime: D(10) });
    expect(r.startTime?.getTime()).toBe(T(10));
    expect(r.endTime?.getTime()).toBe(T(60));
    expect(r.duration).toBe(50);
  });

  it('startTime-only change on a duration-only record shifts endTime, keeps duration', () => {
    const r = resolveIntervalPatch(
      { startTime: D(0), endTime: null, duration: 30 },
      { startTime: D(10) },
    );
    expect(r.duration).toBe(30);
    expect(r.endTime?.getTime()).toBe(T(40));
  });

  it('startTime-only change on an open record stays open', () => {
    const r = resolveIntervalPatch(
      { startTime: D(0), endTime: null, duration: null },
      { startTime: D(5) },
    );
    expect(r).toEqual({ startTime: D(5), endTime: null, duration: null });
  });
});
