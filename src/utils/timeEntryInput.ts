/**
 * Pure helpers for the typed hour/minute entry in the TimeEntry header
 * spinbuttons. Kept separate from the component so the auto-advance behavior
 * (type "1411" and land on 14:11) is unit-testable.
 */

/**
 * Strips non-digit characters and caps the result at `maxLength` digits.
 */
export function extractDigits(raw: string, maxLength: number): string {
  return raw.replace(/\D/g, '').slice(0, maxLength);
}

/**
 * Clamps a digit string into the inclusive range [min, max].
 * Returns null for empty input (nothing to commit yet).
 */
export function clampDigits(digits: string, min: number, max: number): number | null {
  if (digits === '') return null;
  return Math.min(Math.max(parseInt(digits, 10), min), max);
}

/**
 * Whether a typed hour is complete and focus should advance to the minutes:
 * either two digits were entered, or a single digit that cannot be the first
 * digit of any valid hour in [hourMin, hourMax] (e.g. "9" in 24h mode can only
 * ever be 09, so it is complete immediately).
 */
export function isHourEntryComplete(digits: string, hourMin: number, hourMax: number): boolean {
  if (digits.length >= 2) return true;
  if (digits.length === 0) return false;
  const firstDigit = parseInt(digits[0], 10);
  for (let h = hourMin; h <= hourMax; h++) {
    if (Math.floor(h / 10) === firstDigit) return false;
  }
  return true;
}
