import { describe, it, expect } from 'vitest';
import {
  extractDigits,
  clampDigits,
  isHourEntryComplete,
} from '@/src/utils/timeEntryInput';

describe('extractDigits', () => {
  it('strips non-digit characters', () => {
    expect(extractDigits('1a4:1x1', 4)).toBe('1411');
  });

  it('caps the result at maxLength', () => {
    expect(extractDigits('14119', 2)).toBe('14');
    expect(extractDigits('999', 4)).toBe('999');
  });

  it('returns an empty string when there are no digits', () => {
    expect(extractDigits(':', 2)).toBe('');
    expect(extractDigits('', 2)).toBe('');
  });
});

describe('clampDigits', () => {
  it('returns null for empty input', () => {
    expect(clampDigits('', 0, 23)).toBeNull();
  });

  it('parses and clamps into the range', () => {
    expect(clampDigits('14', 0, 23)).toBe(14);
    expect(clampDigits('25', 0, 23)).toBe(23);
    expect(clampDigits('99', 0, 59)).toBe(59);
    expect(clampDigits('14', 1, 12)).toBe(12);
    expect(clampDigits('0', 1, 12)).toBe(1);
  });
});

describe('isHourEntryComplete (24h mode, 0-23)', () => {
  it('is complete after two digits so "1411" advances to the minutes at "14"', () => {
    expect(isHourEntryComplete('14', 0, 23)).toBe(true);
    expect(isHourEntryComplete('1', 0, 23)).toBe(false);
  });

  it('treats a single digit that cannot start a valid hour as complete', () => {
    expect(isHourEntryComplete('9', 0, 23)).toBe(true);
    expect(isHourEntryComplete('3', 0, 23)).toBe(true);
    expect(isHourEntryComplete('0', 0, 23)).toBe(false); // 00-09 exist
    expect(isHourEntryComplete('1', 0, 23)).toBe(false); // 10-19 exist
    expect(isHourEntryComplete('2', 0, 23)).toBe(false); // 20-23 exist
  });

  it('is not complete for empty input', () => {
    expect(isHourEntryComplete('', 0, 23)).toBe(false);
  });
});

describe('isHourEntryComplete (12h mode, 1-12)', () => {
  it('waits for a second digit only when a valid hour can extend it', () => {
    expect(isHourEntryComplete('1', 1, 12)).toBe(false); // 10-12 exist
    expect(isHourEntryComplete('2', 1, 12)).toBe(true);  // no 20+ in 12h
    expect(isHourEntryComplete('9', 1, 12)).toBe(true);
    expect(isHourEntryComplete('12', 1, 12)).toBe(true);
  });
});
