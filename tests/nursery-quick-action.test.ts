import { describe, it, expect } from 'vitest';
import { diaperTypeFromEntry, sleepLocationFromEntry, DIAPER_QUICK_TYPES } from '@/src/utils/nursery/quickAction';
import { TileEntry } from '@/src/utils/nursery/tileLog';

describe('diaperTypeFromEntry', () => {
  it('returns the type of a diaper entry', () => {
    const entry: TileEntry = { kind: 'diaper', at: new Date().toISOString(), diaperType: 'BOTH' };
    expect(diaperTypeFromEntry(entry)).toBe('BOTH');
  });

  it('accepts every quick-action diaper type', () => {
    for (const diaperType of DIAPER_QUICK_TYPES) {
      const entry: TileEntry = { kind: 'diaper', at: new Date().toISOString(), diaperType };
      expect(diaperTypeFromEntry(entry)).toBe(diaperType);
    }
  });

  it('returns null for null/undefined and non-diaper entries', () => {
    expect(diaperTypeFromEntry(null)).toBeNull();
    expect(diaperTypeFromEntry(undefined)).toBeNull();
    expect(diaperTypeFromEntry({ kind: 'feed', at: '', feed: { type: 'BOTTLE' } })).toBeNull();
    expect(diaperTypeFromEntry({ kind: 'note', at: '', note: 'x' })).toBeNull();
  });

  it('returns null for an unknown diaper type', () => {
    const entry = { kind: 'diaper', at: '', diaperType: 'MYSTERY' } as unknown as TileEntry;
    expect(diaperTypeFromEntry(entry)).toBeNull();
  });
});

describe('sleepLocationFromEntry', () => {
  it('returns the location of a sleep entry', () => {
    const entry: TileEntry = { kind: 'sleep', at: '', location: 'Crib', durationMinutes: 30 };
    expect(sleepLocationFromEntry(entry)).toBe('Crib');
  });

  it('returns null when the sleep entry has no location', () => {
    const entry: TileEntry = { kind: 'sleep', at: '', location: null, durationMinutes: 30 };
    expect(sleepLocationFromEntry(entry)).toBeNull();
  });

  it('returns null for null/undefined and non-sleep entries', () => {
    expect(sleepLocationFromEntry(null)).toBeNull();
    expect(sleepLocationFromEntry(undefined)).toBeNull();
    expect(sleepLocationFromEntry({ kind: 'diaper', at: '', diaperType: 'WET' })).toBeNull();
  });
});
