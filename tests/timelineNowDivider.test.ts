import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';

vi.mock('@/src/context/localization', () => ({ useLocalization: () => ({ t: (k: string) => k }) }));
vi.mock('@/src/context/theme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('@/app/context/timezone', () => ({ useTimezone: () => ({ dateFormat: 'MM/DD/YYYY', timeFormat: '12h' }) }));
vi.mock('@/src/hooks/useUnit', () => ({ useUnit: () => ({ unitSymbol: (u: string) => u }) }));
vi.mock('@/src/hooks/useAuthedImage', () => ({
  useAuthedImage: () => ({ src: null }),
  useInView: () => ({ ref: () => {}, inView: false }),
  photoFileUrl: () => '',
}));

import TimelineV2ActivityList from '@/src/components/Timeline/TimelineV2/TimelineV2ActivityList';
import { gapToNowSeconds, buildFeedGapPoints, buildGapDividerMap, FeedGapRow, FeedGapInfo } from '@/src/utils/feedSessionUtils';

afterEach(() => {
  vi.useRealTimers();
});

// gap values as rendered inside the timeline-feed-gap span (word format, no parens)
const gapValues = (html: string) =>
  [...html.matchAll(/timeline-feed-gap">[\s\S]*?>([\dhms ]+)<\/span>/g)].map(m => m[1].trim());

const feed = (id: string, type: string, time: string, extra: Record<string, unknown> = {}) => ({
  id, babyId: 'b1', type, time, amount: type === 'BREAST' ? null : 100, ...extra,
});

// mirror of TimelineV2's dividerGapById computation (gaps keyed to the older entry)
const computeDividerGapById = (activities: any[], history: any[]): Map<string, FeedGapInfo> => {
  const isFeed = (a: any) => 'amount' in a && 'type' in a && !('foodId' in a) && a.type !== 'SOLIDS';
  const renderedIds = new Set(activities.map(a => a.id));
  return buildGapDividerMap(
    buildFeedGapPoints(activities.filter(isFeed) as FeedGapRow[], history.filter(isFeed) as FeedGapRow[]),
    'end', renderedIds
  );
};

const renderList = (activities: any[], selectedDate: Date, activeFilter: 'feed' | null = null) =>
  renderToString(
    React.createElement(TimelineV2ActivityList as any, {
      activities,
      settings: null,
      isLoading: false,
      isAnimated: false,
      selectedDate,
      onActivitySelect: () => {},
      activeFilter,
      allActivities: activities,
      historyActivities: [],
      dividerGapById: computeDividerGapById(activities, []),
    })
  );

// freeze "now" at 2026-11-28 15:00 local time
const NOW = new Date('2026-11-28T15:00:00');
const TODAY = new Date('2026-11-28T12:00:00');

describe('gapToNowSeconds', () => {
  it('returns the elapsed seconds from the newest entry end to now on the same day', () => {
    const end = new Date('2026-11-28T13:00:00').getTime();
    expect(gapToNowSeconds(end, NOW.getTime(), TODAY)).toBe(2 * 3600);
  });

  it('treats a missing viewed date as today', () => {
    const end = new Date('2026-11-28T14:30:00').getTime();
    expect(gapToNowSeconds(end, NOW.getTime(), undefined)).toBe(1800);
    expect(gapToNowSeconds(end, NOW.getTime(), null)).toBe(1800);
  });

  it('returns null when the viewed day is not today', () => {
    const end = new Date('2026-11-27T13:00:00').getTime();
    expect(gapToNowSeconds(end, NOW.getTime(), new Date('2026-11-27T12:00:00'))).toBeNull();
  });

  it('returns null when the newest entry lies in the future or has no end', () => {
    const future = new Date('2026-11-28T16:00:00').getTime();
    expect(gapToNowSeconds(future, NOW.getTime(), TODAY)).toBeNull();
    expect(gapToNowSeconds(null, NOW.getTime(), TODAY)).toBeNull();
  });
});

describe('TimelineV2ActivityList now-divider', () => {
  it('shows a divider with the time since the last entry above the newest entry (unfiltered, today)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const activities = [
      feed('f2', 'BOTTLE', '2026-11-28T13:00:00'),
      feed('f1', 'BOTTLE', '2026-11-28T10:00:00'),
    ];
    const html = renderList(activities, TODAY);
    // 15:00 - 13:00 = 2h since the last entry; no between-entry dividers without a filter
    expect(gapValues(html)).toEqual(['2h 0m']);
    // the "now" hint renders as its own marker above the divider, not inside it
    expect(html).toContain('timeline-now-marker');
    expect(html).toMatch(/timeline-now-marker"[\s\S]*?now<\/div>/);
    expect(html).not.toContain('timeline-feed-now');
    const iMarker = html.indexOf('timeline-now-marker');
    const iGap = html.indexOf('2h 0m');
    const iNew = html.indexOf('1:00 PM');
    expect(iNew).toBeGreaterThan(-1);
    expect(iGap).toBeGreaterThan(-1);
    expect(iMarker).toBeGreaterThan(-1);
    expect(iMarker).toBeLessThan(iGap);
    expect(iGap).toBeLessThan(iNew);
  });

  it('anchors the now-gap at the entry END (feed duration included in the entry)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const activities = [
      feed('b1', 'BREAST', '2026-11-28T13:00:00', { startTime: '2026-11-28T13:00:00', side: 'LEFT', feedDuration: 600 }),
    ];
    const html = renderList(activities, TODAY);
    // feed ended 13:10 -> 15:00 - 13:10 = 1h 50m
    expect(gapValues(html)).toEqual(['1h 50m']);
    expect(html).toContain('timeline-now-marker');
  });

  it('coexists with the between-entry dividers when a filter is active', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const activities = [
      feed('f2', 'BOTTLE', '2026-11-28T13:00:00'),
      feed('f1', 'BOTTLE', '2026-11-28T10:00:00'),
    ];
    const html = renderList(activities, TODAY, 'feed');
    // newest first: now-divider above f2 (2h 0m), between-entry divider above f1 (3h 0m)
    expect(gapValues(html)).toEqual(['2h 0m', '3h 0m']);
    // exactly one now-marker (above the top divider), the between-entry divider has none
    expect(html.match(/timeline-now-marker/g)).toHaveLength(1);
    expect(html).not.toContain('timeline-feed-now');
  });

  it('shows no now-divider when viewing a past day', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const activities = [feed('f1', 'BOTTLE', '2026-11-27T13:00:00')];
    const html = renderList(activities, new Date('2026-11-27T12:00:00'));
    expect(gapValues(html)).toEqual([]);
    expect(html).not.toContain('timeline-now-marker');
  });

  it('shows no now-divider when the last entry lies in the future', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const activities = [feed('f1', 'BOTTLE', '2026-11-28T16:00:00')];
    const html = renderList(activities, TODAY);
    expect(gapValues(html)).toEqual([]);
    expect(html).not.toContain('timeline-now-marker');
  });
});
