import { TileEntry } from '@/src/utils/nursery/tileLog';

/** Diaper types that can be repeated with a one-tap quick action. */
export const DIAPER_QUICK_TYPES = ['WET', 'DIRTY', 'BOTH', 'DRY'] as const;

/** True when a raw diaper type string is one of the repeatable quick-action types. */
export function isDiaperQuickType(type: string | null | undefined): type is (typeof DIAPER_QUICK_TYPES)[number] {
  return !!type && (DIAPER_QUICK_TYPES as readonly string[]).includes(type);
}

/**
 * Last used diaper type from a tile entry, or null when the entry is missing,
 * of another kind, stale-shaped, or holds an unknown type.
 */
export function diaperTypeFromEntry(entry: TileEntry | null | undefined): string | null {
  if (!entry || entry.kind !== 'diaper') return null;
  return isDiaperQuickType(entry.diaperType) ? entry.diaperType : null;
}

/**
 * Last used sleep location from a tile entry, or null when the entry is
 * missing, of another kind, or has no location (location is optional on logs).
 */
export function sleepLocationFromEntry(entry: TileEntry | null | undefined): string | null {
  if (!entry || entry.kind !== 'sleep') return null;
  return entry.location || null;
}
