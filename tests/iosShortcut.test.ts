import { describe, expect, it } from 'vitest';
import {
  API_KEY_PLACEHOLDER,
  FEED_SHORTCUTS,
  PAGE_SHORTCUTS,
  buildFeedShortcutPlist,
  buildPageShortcutPlist,
  buildShortcutPlist,
  familyPageUrl,
  hooksActivitiesUrl,
  shortcutFileName,
  toShortcutXml,
  vibrateAction,
  openUrlAction,
  httpPostJsonAction,
} from '@/src/utils/iosShortcut';

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function uuids(xml: string): string[] {
  return [...xml.matchAll(/<key>UUID<\/key>\s*<string>([^<]+)<\/string>/g)].map((m) => m[1]);
}

describe('iosShortcut plist builder', () => {
  it('emits a well-formed XML plist shell with balanced tags', () => {
    const xml = buildShortcutPlist([vibrateAction()]);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">');
    expect(xml).toContain('<plist version="1.0">');
    expect(xml.trim().endsWith('</plist>')).toBe(true);
    expect(count(xml, '<dict>')).toBe(count(xml, '</dict>'));
    expect(count(xml, '<array>')).toBe(count(xml, '</array>'));
    expect(count(xml, '<string>')).toBe(count(xml, '</string>'));
  });

  it('renders integers and booleans as plist types', () => {
    const xml = toShortcutXml({ n: 1300, flag: true, off: false });
    expect(xml).toContain('<integer>1300</integer>');
    expect(xml).toContain('<true/>');
    expect(xml).toContain('<false/>');
  });

  it('escapes XML special characters in values', () => {
    const xml = toShortcutXml({ v: 'a<b>&"c\'d' });
    expect(xml).toContain('a&lt;b&gt;&amp;&quot;c&apos;d');
    expect(xml).not.toContain('a<b>');
  });

  it('builds a feed shortcut with a downloadurl POST + vibrate and unique UUIDs', () => {
    const xml = buildFeedShortcutPlist({
      baseUrl: 'https://track.example.com/',
      apiKey: 'st_live_abc123',
      babyId: 'baby-1',
      body: FEED_SHORTCUTS[0].body,
    });
    expect(xml).toContain('is.workflow.actions.downloadurl');
    expect(xml).toContain('is.workflow.actions.vibrate');
    expect(xml).not.toContain('is.workflow.actions.openurl');
    expect(xml).toContain('https://track.example.com/api/hooks/v1/babies/baby-1/activities');
    expect(xml).toContain('Bearer st_live_abc123');
    expect(xml).toContain('<string>POST</string>');
    expect(xml).toContain('<string>JSON</string>');
    expect(xml).toContain('<string>Authorization</string>');
    expect(xml).toContain('<string>Content-Type</string>');
    expect(xml).toContain('<string>application/json</string>');
    for (const [k, v] of Object.entries(FEED_SHORTCUTS[0].body)) {
      expect(xml).toContain(`<string>${k}</string>`);
      expect(xml).toContain(`<string>${v}</string>`);
    }
    const ids = uuids(xml);
    expect(ids.length).toBe(2);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('falls back to the placeholder key when none is entered', () => {
    const xml = buildFeedShortcutPlist({
      baseUrl: 'https://track.example.com',
      apiKey: '   ',
      babyId: 'baby-1',
      body: FEED_SHORTCUTS[2].body,
    });
    expect(xml).toContain(`Bearer ${API_KEY_PLACEHOLDER}`);
  });

  it('escapes a hostile API key so it cannot break out of the plist', () => {
    const xml = buildFeedShortcutPlist({
      baseUrl: 'https://track.example.com',
      apiKey: 'st_live_a<b>&"c"',
      babyId: 'baby-1',
      body: { type: 'feed' },
    });
    expect(xml).toContain('Bearer st_live_a&lt;b&gt;&amp;&quot;c&quot;');
    expect(xml).not.toContain('Bearer st_live_a<b>');
  });

  it('builds a page shortcut as a single openurl action', () => {
    const xml = buildPageShortcutPlist('https://track.example.com/fam/log-entry');
    expect(xml).toContain('is.workflow.actions.openurl');
    expect(xml).toContain('https://track.example.com/fam/log-entry');
    expect(xml).not.toContain('is.workflow.actions.downloadurl');
  });

  it('generates different UUIDs on every build', () => {
    const a = buildPageShortcutPlist('https://x.test/fam');
    const b = buildPageShortcutPlist('https://x.test/fam');
    expect(uuids(a)[0]).not.toBe(uuids(b)[0]);
  });

  it('builds URLs with trimmed base, encoded ids, and optional page path', () => {
    expect(hooksActivitiesUrl('https://x.test/', 'baby 1')).toBe(
      'https://x.test/api/hooks/v1/babies/baby%201/activities'
    );
    expect(familyPageUrl('https://x.test', 'my-fam', '')).toBe('https://x.test/my-fam');
    expect(familyPageUrl('https://x.test/', 'my-fam', 'full-log')).toBe('https://x.test/my-fam/full-log');
  });

  it('sanitizes file names for the .shortcut download', () => {
    expect(shortcutFileName('Sprout Track - Start Left')).toBe('Sprout Track - Start Left.shortcut');
    expect(shortcutFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('abcdefghij.shortcut');
    expect(shortcutFileName('  lots   of   space  ')).toBe('lots of space.shortcut');
  });

  it('ships a catalog of feed and page shortcuts with unique ids and valid bodies', () => {
    const feedIds = FEED_SHORTCUTS.map((d) => d.id);
    expect(new Set(feedIds).size).toBe(feedIds.length);
    const sides = FEED_SHORTCUTS.filter((d) => d.body.action === 'start').map((d) => d.body.side).sort();
    expect(sides).toEqual(['LEFT', 'RIGHT']);
    for (const def of FEED_SHORTCUTS) {
      expect(def.body.type).toBe('feed');
      expect(def.body.feedType).toBe('BREAST');
      expect(['start', 'end']).toContain(def.body.action);
    }
    const pageIds = PAGE_SHORTCUTS.map((d) => d.id);
    expect(new Set(pageIds).size).toBe(pageIds.length);
    expect(PAGE_SHORTCUTS.map((d) => d.path)).toContain('log-entry');
  });

  it('action builders use the documented identifiers', () => {
    const xml = toShortcutXml({ actions: [openUrlAction('https://x.test/a'), httpPostJsonAction({ url: 'https://x.test/b', headers: { Authorization: 'Bearer k' }, body: { type: 'feed' } })] });
    expect(xml).toContain('is.workflow.actions.openurl');
    expect(xml).toContain('is.workflow.actions.downloadurl');
  });
});
