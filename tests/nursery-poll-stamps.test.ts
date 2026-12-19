import { describe, it, expect } from 'vitest';
import { stampsChanged, ActivityStamps, STAMP_KEYS } from '@/src/utils/nursery/pollStamps';

const base: ActivityStamps = {
  feed: '2026-06-04T10:00:00.000Z',
  sleep: null,
  diaper: '2026-06-04T09:30:00.000Z',
  pump: null,
  food: null,
};

describe('stampsChanged', () => {
  it('treats a null previous stamps as changed (first poll / baby switch)', () => {
    expect(stampsChanged(null, base)).toBe(true);
  });

  it('is false when nothing moved', () => {
    expect(stampsChanged(base, { ...base })).toBe(false);
  });

  it('is true when any single stamp moved', () => {
    for (const key of STAMP_KEYS) {
      const next = { ...base, [key]: '2026-06-04T11:00:00.000Z' };
      expect(stampsChanged(base, next)).toBe(true);
    }
  });

  it('is true when a stamp appears or disappears', () => {
    expect(stampsChanged(base, { ...base, sleep: '2026-06-04T11:00:00.000Z' })).toBe(true);
    expect(stampsChanged(base, { ...base, feed: null })).toBe(true);
  });

  it('normalizes undefined and null to the same value', () => {
    const prev = { ...base, pump: undefined as unknown as string | null };
    expect(stampsChanged(prev, base)).toBe(false);
  });
});
