import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  QUICK_ACTION_DEFINITIONS,
  QUICK_PAGES,
  buildPagePath,
  buildQuickActionPath,
  buildQuickActionSchemeUrl,
  buildQuickActionUrl,
  isQuickActionId,
  normalizeSide,
  parseQuickAction,
  parseQuickActionUrl,
  stripQuickParams,
} from '@/src/utils/quickActions';
import { buildManifest } from '@/src/utils/pwa-manifest';

const publicDir = path.join(process.cwd(), 'public');
const publicExists = (src: string) => fs.existsSync(path.join(publicDir, src.replace(/^\//, '')));

describe('normalizeSide / isQuickActionId', () => {
  it('normalizes side shorthands and case', () => {
    expect(normalizeSide('L')).toBe('LEFT');
    expect(normalizeSide('left')).toBe('LEFT');
    expect(normalizeSide('R')).toBe('RIGHT');
    expect(normalizeSide('right')).toBe('RIGHT');
    expect(normalizeSide('x')).toBeNull();
    expect(normalizeSide(null)).toBeNull();
  });

  it('recognizes only known action ids', () => {
    expect(isQuickActionId('feed-start')).toBe(true);
    expect(isQuickActionId('bottle')).toBe(true);
    expect(isQuickActionId('delete-everything')).toBe(false);
  });
});

describe('parseQuickAction', () => {
  it('parses ?quick=...&side=... from URLSearchParams and raw strings', () => {
    expect(parseQuickAction(new URLSearchParams('quick=feed-start&side=LEFT'))).toEqual({ id: 'feed-start', side: 'LEFT' });
    expect(parseQuickAction('quick=feed-stop')).toEqual({ id: 'feed-stop', side: null });
  });

  it('ignores unknown or missing actions', () => {
    expect(parseQuickAction('quick=rm-rf')).toBeNull();
    expect(parseQuickAction('foo=bar')).toBeNull();
    expect(parseQuickAction('')).toBeNull();
  });

  it('ignores an invalid side', () => {
    expect(parseQuickAction('quick=feed-start&side=UP')).toEqual({ id: 'feed-start', side: null });
  });
});

describe('parseQuickActionUrl', () => {
  it('parses a full https URL carrying the quick param', () => {
    expect(parseQuickActionUrl('https://sprout.example.com/fam/log-entry?quick=feed-switch&foo=1')).toEqual({ id: 'feed-switch', side: null });
    expect(parseQuickActionUrl('https://sprout.example.com/fam/?quick=bottle')).toEqual({ id: 'bottle', side: null });
  });

  it('parses the custom scheme used by the native shell', () => {
    expect(parseQuickActionUrl('sprouttrack://quick/feed-stop?side=R')).toEqual({ id: 'feed-stop', side: 'RIGHT' });
    expect(parseQuickActionUrl('sprouttrack://quick/feed-start')).toEqual({ id: 'feed-start', side: null });
  });

  it('returns null for unrelated or malformed URLs', () => {
    expect(parseQuickActionUrl('https://sprout.example.com/fam/calendar')).toBeNull();
    expect(parseQuickActionUrl('sprouttrack://quick/nope')).toBeNull();
    expect(parseQuickActionUrl('not a url')).toBeNull();
    expect(parseQuickActionUrl('')).toBeNull();
  });
});

describe('stripQuickParams', () => {
  it('removes quick/side but keeps other params', () => {
    const cleaned = stripQuickParams(new URLSearchParams('quick=feed-stop&side=LEFT&date=2025-01-01'));
    expect(cleaned.get('quick')).toBeNull();
    expect(cleaned.get('side')).toBeNull();
    expect(cleaned.get('date')).toBe('2025-01-01');
  });

  it('does not mutate the input', () => {
    const input = new URLSearchParams('quick=bottle&babyId=1');
    stripQuickParams(input);
    expect(input.get('quick')).toBe('bottle');
  });
});

describe('builders', () => {
  it('builds the in-app path', () => {
    expect(buildQuickActionPath('fam', 'feed-start', 'LEFT')).toBe('/fam/log-entry?quick=feed-start&side=LEFT');
    expect(buildQuickActionPath('fam', 'feed-stop')).toBe('/fam/log-entry?quick=feed-stop');
  });

  it('builds absolute and scheme URLs', () => {
    expect(buildQuickActionUrl('https://x.test/', 'fam', 'bottle')).toBe('https://x.test/fam/log-entry?quick=bottle');
    expect(buildQuickActionSchemeUrl('feed-switch')).toBe('sprouttrack://quick/feed-switch');
    expect(buildQuickActionSchemeUrl('feed-start', 'RIGHT')).toBe('sprouttrack://quick/feed-start?side=RIGHT');
  });

  it('builds page paths', () => {
    expect(buildPagePath('fam', '/calendar')).toBe('/fam/calendar');
  });
});

describe('definitions', () => {
  it('reference icon files that exist in public/', () => {
    for (const def of [...QUICK_ACTION_DEFINITIONS, ...QUICK_PAGES]) {
      expect(publicExists(def.icon), def.icon).toBe(true);
    }
  });

  it('have unique manifest short names per action+side', () => {
    const names = QUICK_ACTION_DEFINITIONS.map((d) => `${d.id}:${d.side ?? 'auto'}`);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('buildManifest shortcuts', () => {
  const manifest = buildManifest('fam');

  it('keeps the existing manifest fields', () => {
    expect(manifest.id).toBe('/fam/');
    expect(manifest.start_url).toBe('/fam/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.length).toBeGreaterThan(0);
  });

  it('exposes one shortcut per quick action and per page, all inside scope', () => {
    expect(manifest.shortcuts.length).toBe(QUICK_ACTION_DEFINITIONS.length + QUICK_PAGES.length);
    for (const shortcut of manifest.shortcuts) {
      expect(shortcut.url.startsWith('/fam/')).toBe(true);
      expect(shortcut.name.length).toBeGreaterThan(0);
      expect(shortcut.icons.length).toBeGreaterThan(0);
      for (const icon of shortcut.icons) {
        expect(publicExists(icon.src), icon.src).toBe(true);
      }
    }
  });

  it('points quick-action shortcuts at parseable quick params', () => {
    const actionShortcuts = manifest.shortcuts.slice(0, QUICK_ACTION_DEFINITIONS.length);
    for (const shortcut of actionShortcuts) {
      const parsed = parseQuickAction(new URL(`https://x.test${shortcut.url}`).searchParams);
      expect(parsed).not.toBeNull();
    }
  });
});
