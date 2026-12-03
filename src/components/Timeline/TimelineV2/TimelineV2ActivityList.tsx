import { Baby as BabyIcon, Clock, History, RefreshCw, Timer } from 'lucide-react';
import { Fragment, useRef, useMemo, useState, useEffect, TouchEvent } from 'react';
import { ActivityType, TimelineActivityListProps } from '../types';
import { getActivityIcon, getActivityStyle, getActivityDescription, getActivityTime, formatWeightDisplay, feedQualityLabel, matchesFilterType } from '../utils';
import { groupBreastFeedSessions, buildGapMap, buildGapDividerMap, feedSessionGroupingToleranceMs, formatDurationWords, gapToNowSeconds, BreastFeedSession, FeedGapRow, FeedGapInfo } from '@/src/utils/feedSessionUtils';
import { motion, AnimatePresence } from 'framer-motion';
import { Label } from '@/src/components/ui/label';
import { useLocalization } from '@/src/context/localization';
import { useTimezone } from '@/app/context/timezone';
import { formatTimeDisplay, formatDateShort } from '@/src/utils/dateFormat';
import { useUnit } from '@/src/hooks/useUnit';
import { FOOD_ENJOYMENT_LABELS, formatFoodLogAmountSummary, isFoodLogActivity, isValidEnjoyment } from '@/src/utils/foodLogUtils';
import { useAuthedImage, useInView, photoFileUrl } from '@/src/hooks/useAuthedImage';
import { getVisibleThumbnails } from '@/src/utils/photoUtils';
import { TimelinePhotoInfo } from '@/app/api/types';
import { getBadgeColorOption, getBadgeTextColor } from '@/src/constants/caretakerBadge';
import { localizeSleepLocation } from '@/src/utils/sleepLocationUtils';

import '../timeline-activity-list.css';

// 3 thumbs on desktop, 2 on mobile (PRD 4.3); +N badge for overflow
function TimelinePhotoThumbs({ photos, onPhotoClick }: { photos: TimelinePhotoInfo[]; onPhotoClick: (photoId: string) => void }) {
  const [maxVisible, setMaxVisible] = useState(3);
  useEffect(() => {
    const update = () => setMaxVisible(window.innerWidth < 940 ? 2 : 3);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  const { visible, overflow } = getVisibleThumbnails(photos, maxVisible);
  return (
    <div className="flex gap-1.5">
      {visible.map((photo) => (
        <TimelineThumb key={photo.id} photo={photo} onClick={() => onPhotoClick(photo.id)} />
      ))}
      {overflow > 0 && (
        <span className="grid h-11 w-11 place-items-center rounded-[10px] border-[1.5px] border-dashed border-gray-300 bg-gray-100 text-xs font-bold text-gray-600 timeline-thumb-more">
          +{overflow}
        </span>
      )}
    </div>
  );
}

function TimelineThumb({ photo, onClick }: { photo: TimelinePhotoInfo; onClick: () => void }) {
  const { ref, inView } = useInView<HTMLButtonElement>();
  const { src } = useAuthedImage(photoFileUrl(photo.id, 'thumb'), inView);
  return (
    <button
      ref={ref}
      type="button"
      className="h-11 w-11 shrink-0 overflow-hidden rounded-[10px] bg-gray-100 shadow-sm"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={photo.caption || undefined}
    >
      {src && <img src={src} alt={photo.caption || ''} className="h-full w-full object-cover" />}
    </button>
  );
}

const TimelineV2ActivityList = ({
  activities,
  settings,
  isLoading,
  isAnimated = true,
  selectedDate,
  onActivitySelect,
  onPhotoClick,
  activeFilter,
  allActivities,
  historyActivities,
  filterHistory,
  showPreviousEntry,
  feedTimerFrom,
  feedSessionGroupingMinutes,
  gapById,
  dividerGapById,
  onRefresh,
}: TimelineActivityListProps) => {

  const { t } = useLocalization();
  const { unitSymbol } = useUnit();
  const { dateFormat, timeFormat } = useTimezone();

  const translateNotes = (notes: string): string => {
    if (notes === 'Auto-created from pump session') return t('Auto-created from pump session');
    if (notes.startsWith('Auto-created from pump: ')) {
      return `${t('Auto-created from pump:')} ${notes.slice('Auto-created from pump: '.length)}`;
    }
    return notes;
  };
  
  const contentRef = useRef<HTMLDivElement>(null);

  // Pull-to-refresh: track a downward touch drag while the list is scrolled
  // to the top; releasing past the threshold triggers onRefresh.
  const PULL_THRESHOLD = 70;
  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const touchStartY = useRef<number | null>(null);

  const handleTouchStart = (e: TouchEvent) => {
    if (!onRefresh || isRefreshing) return;
    if ((contentRef.current?.scrollTop ?? 0) <= 0) {
      touchStartY.current = e.touches[0].clientY;
    }
  };

  const handleTouchMove = (e: TouchEvent) => {
    if (touchStartY.current === null || !onRefresh || isRefreshing) return;
    if ((contentRef.current?.scrollTop ?? 0) > 0) {
      touchStartY.current = null;
      setPullDistance(0);
      return;
    }
    const delta = e.touches[0].clientY - touchStartY.current;
    if (delta > 0) {
      setPullDistance(Math.min(delta * 0.5, 100));
    } else {
      setPullDistance(0);
    }
  };

  const handleTouchEnd = async () => {
    if (touchStartY.current === null) return;
    touchStartY.current = null;
    if (pullDistance >= PULL_THRESHOLD && onRefresh && !isRefreshing) {
      setIsRefreshing(true);
      setPullDistance(0);
      try {
        await onRefresh();
      } finally {
        setIsRefreshing(false);
      }
    } else {
      setPullDistance(0);
    }
  };

  // Ticking clock so ongoing activities (e.g. sleep without endTime) show a live end time
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Group activities by time of day
  const getTimeOfDay = (date: Date): string => {
    const hour = date.getHours();
    if (hour >= 0 && hour < 6) return 'early-morning';
    if (hour >= 6 && hour < 12) return 'morning';
    if (hour >= 12 && hour < 17) return 'afternoon';
    if (hour >= 17 && hour < 21) return 'evening';
    return 'night'; // 21:00 (9 PM) to 23:59 (11:59 PM)
  };

  const getTimeOfDayLabel = (timeOfDay: string): string => {
    switch (timeOfDay) {
      case 'early-morning': return t('Early Morning');
      case 'morning': return t('Morning');
      case 'afternoon': return t('Afternoon');
      case 'evening': return t('Evening');
      case 'night': return t('Night');
      default: return timeOfDay;
    }
  };

  const groupedActivities = useMemo(() => {
    const groups: { [key: string]: ActivityType[] } = {
      'early-morning': [],
      morning: [],
      afternoon: [],
      evening: [],
      night: [],
    };
    
    activities.forEach(activity => {
      let groupingTime: Date;
      
      // Special logic for sleep activities
      if ('duration' in activity && 'startTime' in activity && activity.endTime) {
        const startTime = new Date(activity.startTime);
        const endTime = new Date(activity.endTime);
        
        const startDate = startTime.toDateString();
        const endDate = endTime.toDateString();
        
        if (startDate === endDate) {
          groupingTime = startTime;
        } else {
          const viewingDate = selectedDate || new Date();
          const viewingDateStr = viewingDate.toDateString();
          const startDateStr = startTime.toDateString();
          const endDateStr = endTime.toDateString();
          
          if (startDateStr === viewingDateStr) {
            groupingTime = startTime;
          } else if (endDateStr === viewingDateStr) {
            groupingTime = endTime;
          } else {
            groupingTime = startTime;
          }
        }
      } else {
        groupingTime = new Date(getActivityTime(activity));
      }
      
      const timeOfDay = getTimeOfDay(groupingTime);
      groups[timeOfDay].push(activity);
    });
    
    // Sort activities within each group (newest first)
    Object.keys(groups).forEach(key => {
      groups[key].sort((a, b) => {
        const timeA = new Date(getActivityTime(a));
        const timeB = new Date(getActivityTime(b));
        return timeB.getTime() - timeA.getTime();
      });
    });
    
    // Return groups in order: night (9 PM-12 AM), evening, afternoon, morning, early-morning (12 AM-6 AM)
    return [
      { timeOfDay: 'night', activities: groups.night },
      { timeOfDay: 'evening', activities: groups.evening },
      { timeOfDay: 'afternoon', activities: groups.afternoon },
      { timeOfDay: 'morning', activities: groups.morning },
      { timeOfDay: 'early-morning', activities: groups['early-morning'] },
    ].filter(group => group.activities.length > 0);
  }, [activities, selectedDate]);


  // Breast-feed rows of one session (linked L+R) render as one bracketed group
  const sessionByRowId = useMemo(() => {
    const map = new Map<string, BreastFeedSession<FeedGapRow>>();
    const breastRows = activities.filter(a =>
      'amount' in a && 'type' in a && (a as { type?: string }).type === 'BREAST'
    ) as unknown as FeedGapRow[];
    for (const session of groupBreastFeedSessions(breastRows, feedSessionGroupingToleranceMs(feedSessionGroupingMinutes))) {
      if (session.rows.length < 2) continue;
      for (const row of session.rows) map.set(row.id, session);
    }
    return map;
  }, [activities, feedSessionGroupingMinutes]);


  // Gap map for other types (diaper, note, ...) when a filter is active: start-anchored,
  // no duration needed — the filtered list is homogeneous, so gaps chain per type.
  // Keyed to the older entry of each pair so the divider renders between the two entries.
  // Previous-day activities (historyActivities) serve as anchors so the first entry of the
  // day shows its divider to the last entry of the previous day.
  const otherGapById = useMemo(() => {
    if (!activeFilter) return new Map<string, FeedGapInfo>();
    const isFeedRow = (a: ActivityType) => 'amount' in a && 'type' in a && !('foodId' in a);
    const isSleepRow = (a: ActivityType) => 'duration' in a && 'startTime' in a && !('activities' in a);
    const toPoint = (a: ActivityType) => {
      const startTs = new Date(getActivityTime(a)).getTime();
      return { rowIds: [a.id], startTs, endTs: startTs, durationSeconds: 0 };
    };
    const points = [
      ...(historyActivities ?? []),
      ...activities,
    ].filter(a => !isFeedRow(a) && !isSleepRow(a) && matchesFilterType(a, activeFilter)).map(toPoint);
    return buildGapDividerMap(points, 'start', new Set(activities.map(a => a.id)));
  }, [activities, activeFilter, historyActivities]);

  // Start of an entry for gap math: sleep rows anchor at their start, everything else at
  // its recorded time (getActivityTime returns endTime for completed sleeps, so handle those).
  const entryStartMs = (a: ActivityType): number =>
    'duration' in a && 'startTime' in a && !('activities' in a) && a.startTime
      ? new Date(String(a.startTime)).getTime()
      : new Date(getActivityTime(a)).getTime();

  // End of an entry for the end-anchored gap math (same rule as the between-entry dividers):
  // sleep rows end at endTime (or start + duration while ongoing), feed rows at start + feed
  // duration, everything else at its recorded time.
  const entryEndMs = (a: ActivityType): number => {
    if ('duration' in a && 'startTime' in a && !('activities' in a)) {
      const startMs = new Date(String((a as { startTime: string }).startTime)).getTime();
      const endTime = (a as { endTime?: string | null }).endTime;
      if (endTime) return new Date(endTime).getTime();
      return startMs + (((a as { duration?: number }).duration || 0) * 60_000);
    }
    const startMs = new Date(getActivityTime(a)).getTime();
    if ('amount' in a && 'type' in a && !('foodId' in a)) {
      const feedRow = a as { type?: string; feedDuration?: number; amount?: number | null };
      const durSec = feedRow.type === 'BREAST'
        ? (feedRow.feedDuration || (feedRow.amount ? feedRow.amount * 60 : 0))
        : (feedRow.feedDuration || 0);
      return startMs + durSec * 1000;
    }
    return startMs;
  };

  // Gap between the first entry of the day (the oldest displayed entry) and the previous
  // entry of the SAME type as the active filter — dividers only show with an active filter.
  // Usually anchored at a previous day, so the deep history (filterHistory) is included.
  // End-anchored like the between-entry dividers: oldest entry's start minus the previous
  // entry's END. When showPreviousEntry is enabled, that anchor entry is also rendered below
  // the day's entries, with the gap divider between the two.
  const firstOfDayGap = useMemo(() => {
    if (!activeFilter || activities.length === 0) return { gapSeconds: null as number | null, previousEntry: null as ActivityType | null };
    const displayedIds = new Set(activities.map((a) => a.id));
    const oldest = activities[activities.length - 1];
    const oldestTimeMs = entryStartMs(oldest);
    const candidatesDesc = [...(filterHistory ?? []), ...(historyActivities ?? []), ...(allActivities ?? [])]
      .filter((a) => !displayedIds.has(a.id) && matchesFilterType(a, activeFilter))
      .map((a) => ({ activity: a, timeMs: new Date(getActivityTime(a)).getTime() }))
      .sort((a, b) => b.timeMs - a.timeMs);
    const anchor = candidatesDesc.find((c) => c.timeMs < oldestTimeMs) ?? null;
    const gapSeconds = anchor ? (oldestTimeMs - entryEndMs(anchor.activity)) / 1000 : null;
    return {
      gapSeconds: gapSeconds != null && gapSeconds > 0 ? gapSeconds : null,
      previousEntry: showPreviousEntry !== false ? anchor?.activity ?? null : null,
    };
  }, [activeFilter, activities, allActivities, historyActivities, filterHistory, showPreviousEntry]);

  // Group each time-of-day bucket into render items; multi-row breast sessions become one item.
  // Feed/sleep items carry a dividerGap: the gap to the next newer same-type entry, keyed to the
  // older entry of the pair so the divider renders between the two entries (only when > 0).
  const renderGroups = useMemo(() => {
    const emitted = new Set<string>();
    const groups = groupedActivities.map((group) => {
      const items: { key: string; sessionRows: ActivityType[] | null; activity: ActivityType | null; dividerGap?: string; isPreviousEntry?: boolean; isNowDivider?: boolean }[] = [];
      for (const activity of group.activities) {
        if (emitted.has(activity.id)) continue;
        const session = sessionByRowId.get(activity.id);
        let item: { key: string; sessionRows: ActivityType[] | null; activity: ActivityType | null; dividerGap?: string; isPreviousEntry?: boolean; isNowDivider?: boolean };
        if (session) {
          const rows = [...session.rows]
            .sort((a, b) => new Date(getActivityTime(b as unknown as ActivityType)).getTime() - new Date(getActivityTime(a as unknown as ActivityType)).getTime())
            .map(r => r as unknown as ActivityType);
          rows.forEach(r => emitted.add(r.id));
          item = { key: `session-${session.sessionId ?? session.rows[0].id}`, sessionRows: rows, activity: null };
        } else {
          emitted.add(activity.id);
          item = { key: activity.id, sessionRows: null, activity };
        }
        const rows = item.sessionRows ?? (item.activity ? [item.activity] : []);
        const earliest = rows.reduce((min, r) => {
          const t = new Date(getActivityTime(r)).getTime();
          return t < min ? t : min;
        }, Infinity);
        const firstRow = rows.find(r => new Date(getActivityTime(r)).getTime() === earliest) ?? rows[0];
        const isFeed = !!firstRow && 'amount' in firstRow && 'type' in firstRow && !('foodId' in firstRow);
        const isSleep = !!firstRow && 'duration' in firstRow && 'startTime' in firstRow && !('activities' in firstRow);
        // divider maps are keyed to the older entry of a pair; for a multi-row session the
        // relevant key sits on its newest row (the pair with the next newer entry)
        const anchorRow = rows.reduce((newest, r) =>
          new Date(getActivityTime(r)).getTime() > new Date(getActivityTime(newest)).getTime() ? r : newest
        , rows[0]);
        // the between-entry gap divider only shows when a type filter is active;
        // feeds/sleep use the end-anchored map (durations included), other types start-anchored
        let gap: number | undefined;
        if (activeFilter && anchorRow) {
          gap = isFeed || isSleep
            ? dividerGapById?.get(anchorRow.id)?.gapSeconds ?? dividerGapById?.get(firstRow.id)?.gapSeconds
            : otherGapById.get(anchorRow.id)?.gapSeconds ?? otherGapById.get(firstRow.id)?.gapSeconds;
        }
        if (gap && gap > 0) item.dividerGap = formatDurationWords(gap);
        items.push(item);
      }
      return { ...group, items };
    });
    // With an active filter, the first entry of the day (oldest displayed, i.e. the last
    // rendered item) carries a divider with the gap to the previous same-type entry
    // (usually of the previous day). When that previous entry is rendered, the cross-day
    // gap moves to the divider above the previous entry; the oldest entry then shows its
    // between-entry gap to the next newer entry instead (the divider maps key the
    // cross-day gap to the oldest entry, so it has to be recomputed here).
    if (activeFilter && groups.length > 0) {
      const lastGroup = groups[groups.length - 1];
      const lastItem = lastGroup.items[lastGroup.items.length - 1];
      if (firstOfDayGap.previousEntry && firstOfDayGap.gapSeconds != null) {
        if (lastItem) {
          const flatItems = groups.flatMap((g) => g.items);
          const nextNewer = flatItems.length > 1 ? flatItems[flatItems.length - 2] : null;
          if (nextNewer) {
            const newestRow = (item: { sessionRows: ActivityType[] | null; activity: ActivityType | null }) => {
              const rows = item.sessionRows ?? (item.activity ? [item.activity] : []);
              return rows.reduce((n, r) => (entryStartMs(r) > entryStartMs(n) ? r : n));
            };
            const betweenSec = (entryStartMs(newestRow(nextNewer)) - entryEndMs(newestRow(lastItem))) / 1000;
            lastItem.dividerGap = betweenSec > 0 ? formatDurationWords(betweenSec) : undefined;
          } else {
            lastItem.dividerGap = undefined;
          }
        }
        lastGroup.items.push({
          key: `previous-${firstOfDayGap.previousEntry.id}`,
          sessionRows: null,
          activity: firstOfDayGap.previousEntry,
          dividerGap: formatDurationWords(firstOfDayGap.gapSeconds),
          isPreviousEntry: true,
        });
      } else if (firstOfDayGap.gapSeconds != null && lastItem) {
        lastItem.dividerGap = formatDurationWords(firstOfDayGap.gapSeconds);
      }
    }
    // The newest entry (top of the list) gets a divider with the elapsed time since that
    // entry ended — the "now" counterpart of the between-entry dividers, shown on every
    // viewed day. End-anchored like them.
    if (groups.length > 0) {
      const firstItem = groups[0].items[0];
      const rows = firstItem ? (firstItem.sessionRows ?? (firstItem.activity ? [firstItem.activity] : [])) : [];
      const newestEndTs = rows.length > 0 ? rows.reduce((max, r) => Math.max(max, entryEndMs(r)), -Infinity) : null;
      const sinceNowSec = gapToNowSeconds(newestEndTs, now.getTime());
      if (firstItem && sinceNowSec != null) {
        firstItem.dividerGap = formatDurationWords(sinceNowSec);
        firstItem.isNowDivider = true;
      }
    }
    return groups;
  }, [groupedActivities, sessionByRowId, dividerGapById, otherGapById, activeFilter, firstOfDayGap, now]);

  // Render one timeline event row (also used for each row of a grouped L+R session)
  const renderActivity = (activity: ActivityType, groupIndex: number, activityIndex: number, isPreviousEntry = false) => {
                          const style = getActivityStyle(activity);
                          const description = getActivityDescription(activity, settings, t);
                          const activityTime = new Date(getActivityTime(activity));

                          // Caretaker/account badge (hidden server-side for system-PIN entries).
                          // A resolved color sets the CSS vars; otherwise the CSS gray fallback applies.
                          const badgeOption = getBadgeColorOption(activity.caretakerBadgeColor);
                          const caretakerBadgeStyle = badgeOption
                            ? ({ '--badge-bg': badgeOption.hex, '--badge-fg': getBadgeTextColor(badgeOption.hex) } as React.CSSProperties)
                            : undefined;
                          let timeStr: string;
                          
                          if ('duration' in activity && 'startTime' in activity) {
                            const startTime = new Date(activity.startTime);
                            const startDateStr = startTime.toDateString();
                            
                            if (activity.endTime) {
                              const endTime = new Date(activity.endTime);
                              const endDateStr = endTime.toDateString();
                              const isOvernight = startDateStr !== endDateStr;
                              
                              const startTimeStr = formatTimeDisplay(startTime, timeFormat);
                              const endTimeStr = formatTimeDisplay(endTime, timeFormat);

                              if (isOvernight) {
                                // Show dates for overnight entries, but omit the date on the side that is today
                                const todayStr = new Date().toDateString();
                                const startPart = startDateStr === todayStr ? startTimeStr : `${formatDateShort(startTime, dateFormat)} ${startTimeStr}`;
                                const endPart = endDateStr === todayStr ? endTimeStr : `${formatDateShort(endTime, dateFormat)} ${endTimeStr}`;
                                timeStr = `${startPart} - ${endPart}`;
                              } else {
                                timeStr = `${isPreviousEntry ? `${formatDateShort(startTime, dateFormat)} ` : ''}${startTimeStr} - ${endTimeStr}`;
                              }
                            } else {
                              // ongoing: live end time (ticks every 30s)
                              timeStr = `${isPreviousEntry ? `${formatDateShort(startTime, dateFormat)} ` : ''}${formatTimeDisplay(startTime, timeFormat)} - ${formatTimeDisplay(now, timeFormat)}`;
                            }
                          } else {
                            timeStr = formatTimeDisplay(activityTime, timeFormat);
                            // Calendar events show their end time inline (or "All day")
                            if ('calendarEventId' in activity) {
                              if (activity.allDay) {
                                timeStr = t('All day');
                              } else if (activity.endTime) {
                                timeStr = `${timeStr} - ${formatTimeDisplay(new Date(activity.endTime), timeFormat)}`;
                              }
                            }
                            // Feeds with a duration also show the computed end inline: start-end
                            if ('amount' in activity && 'type' in activity && !('foodId' in activity)) {
                              // amount is minutes only for legacy BREAST rows; for bottles it is a volume
                              const durSec = activity.type === 'BREAST'
                                ? (activity.feedDuration || (activity.amount ? activity.amount * 60 : 0))
                                : (activity.feedDuration || 0);
                              if (durSec > 0) {
                                const end = new Date(activityTime.getTime() + durSec * 1000);
                                timeStr = `${timeStr} - ${formatTimeDisplay(end, timeFormat)}`;
                              }
                            }
                          }
                          
                          // Previous-day context entry: prefix the date (it is not the selected day)
                          if (isPreviousEntry && !('duration' in activity && 'startTime' in activity)) {
                            timeStr = `${formatDateShort(activityTime, dateFormat)} ${timeStr}`;
                          }

                          // Sub-line next to the recording time: this entry's duration
                          // (the gap since the previous same-type entry is the divider between entries)
                          let durationSuffix = '';
                          if ('amount' in activity && 'type' in activity && !('foodId' in activity) && activity.type !== 'SOLIDS') {
                            const durSec = activity.type === 'BREAST'
                              ? (activity.feedDuration || (activity.amount ? activity.amount * 60 : 0))
                              : (activity.feedDuration || 0);
                            if (durSec > 0) durationSuffix = formatDurationWords(durSec);
                          } else if ('duration' in activity && 'startTime' in activity && !('activities' in activity)) {
                            if (!(activity as { endTime?: string | null }).endTime) {
                              durationSuffix = formatDurationWords((now.getTime() - activityTime.getTime()) / 1000);
                            } else if (activity.duration) {
                              durationSuffix = formatDurationWords(activity.duration * 60);
                            }
                          }
                          
                          const getActivityColor = (bgClass: string) => {
                            if (bgClass.includes('bg-gradient-to-br from-gray-400')) return '#9ca3af'; // gray-400 - matches old timeline
                            if (bgClass.includes('bg-sky-200')) return '#7dd3fc'; // sky-300 - matches old timeline
                            if (bgClass.includes('bg-gradient-to-r from-teal-600')) return '#0d9488'; // teal-600 - matches old timeline
                            if (bgClass.includes('bg-[#FFFF99]')) return '#fef08a'; // yellow-200 - matches old timeline
                            if (bgClass.includes('bg-gradient-to-r from-orange-400')) return '#fb923c'; // orange-400 - matches old timeline
                            if (bgClass.includes('bg-gradient-to-r from-purple-200')) return '#c084fc'; // purple-400 - matches old timeline
                            if (bgClass.includes('bg-[#4875EC]')) return '#4875EC'; // blue - matches old timeline
                            if (bgClass.includes('bg-[#EA6A5E]')) return '#EA6A5E'; // red - matches old timeline
                            if (bgClass.includes('bg-[#43B755]')) return '#43B755'; // green - matches old timeline
                            if (bgClass.includes('bg-[#F3C4A2]')) return '#F3C4A2'; // peach - play activity
                            if (bgClass.includes('border-red-500')) return '#EF4444'; // red - vaccine
                            if (bgClass.includes('border-[#e11d48]')) return '#e11d48'; // rose - photo
                            if (bgClass.includes('bg-[#BBD444]')) return '#BBD444'; // lime - food
                            if (bgClass.includes('bg-violet-200')) return '#c4b5fd'; // violet-300 - calendar event
                            return '#9ca3af'; // default gray
                          };
                          
                          const activityColor = getActivityColor(style.bg);
                          
                          // Determine activity type class for styling
                          // Check play and pump FIRST since they also have duration and startTime
                          let activityTypeClass = '';
                          if ('calendarEventId' in activity) activityTypeClass = 'calendar-event';
                          else if ('photoLogId' in activity) activityTypeClass = 'photo';
                          else if (isFoodLogActivity(activity)) activityTypeClass = 'food';
                          else if ('activities' in activity && 'type' in activity && ['TUMMY_TIME', 'INDOOR_PLAY', 'OUTDOOR_PLAY', 'WALK', 'CUSTOM'].includes((activity as any).type)) activityTypeClass = 'play';
                          else if ('reason' in activity && 'amount' in activity && !('type' in activity) && !('leftAmount' in activity)) activityTypeClass = 'breast-milk-adjustment';
                          else if ('leftAmount' in activity || 'rightAmount' in activity) activityTypeClass = 'pump';
                          else if ('duration' in activity && 'type' in activity) activityTypeClass = 'sleep';
                          else if ('amount' in activity) activityTypeClass = 'feed';
                          else if ('condition' in activity) activityTypeClass = 'diaper';
                          else if ('content' in activity) activityTypeClass = 'note';
                          else if ('soapUsed' in activity) activityTypeClass = 'bath';
                          else if ('vaccineName' in activity) activityTypeClass = 'vaccine';
                          else if ('title' in activity && 'category' in activity) activityTypeClass = 'milestone';
                          else if ('value' in activity && 'unit' in activity) activityTypeClass = 'measurement';
                          else if ('doseAmount' in activity && 'medicineId' in activity) {
                            if ('medicine' in activity && activity.medicine && typeof activity.medicine === 'object' && 'isSupplement' in activity.medicine && (activity.medicine as any).isSupplement) {
                              activityTypeClass = 'supplement';
                            } else {
                              activityTypeClass = 'medicine';
                            }
                          }
                          
                          return (
                            <motion.div
                              key={activity.id}
                              className={`relative timeline-event ${activityTypeClass}`}
                              initial={isAnimated ? { opacity: 0, x: -20 } : false}
                              animate={isAnimated ? { opacity: 1, x: 0 } : false}
                              transition={isAnimated ? {
                                delay: (groupIndex * 0.1) + (activityIndex * 0.05),
                                duration: 0.3,
                                type: "tween",
                                ease: "easeOut"
                              } : { duration: 0 }}
                              onClick={() => {
                                setTimeout(() => onActivitySelect(activity), 0);
                              }}
                              style={{
                                '--activity-color': activityColor,
                              } as React.CSSProperties & { '--activity-color': string }}
                            >
                              {/* Event Icon */}
                              <div className={`flex-shrink-0 event-icon ${activityTypeClass}`}>
                                {getActivityIcon(activity)}
                              </div>
                              
                              {/* Event Content */}
                              <div className="flex-1 min-w-0 event-content">
                                <div className="flex items-center gap-1.5 mb-0.5 min-w-0">
                                  <Label className="text-sm font-semibold text-gray-900 event-title truncate">
                                    {description.type}
                                  </Label>
                                  {activity.caretakerName && (
                                    <span
                                      className="timeline-caretaker-badge"
                                      style={caretakerBadgeStyle}
                                    >
                                      {activity.caretakerName}
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-gray-600 event-details">
                                  {(() => {

                                    // Calendar event merged into the timeline: title + location
                                    if ('calendarEventId' in activity) {
                                      const parts = [activity.title];
                                      if (activity.location) parts.push(activity.location);
                                      return parts.join(' • ');
                                    }

                                    // Food log (issue #203 / #247)
                                    if (isFoodLogActivity(activity)) {
                                      const foodLog = activity as any;
                                      const enjoyment: unknown = foodLog.enjoyment;
                                      const parts = [];
                                      const amountSummary = formatFoodLogAmountSummary(foodLog, unitSymbol);
                                      if (amountSummary) parts.push(amountSummary);
                                      if (isValidEnjoyment(enjoyment)) {
                                        parts.push(t(FOOD_ENJOYMENT_LABELS[enjoyment]));
                                      }
                                      if (foodLog.isFirstTry) parts.push(t('First try!'));
                                      if (foodLog.hadReaction) parts.push(t('Reaction'));
                                      if (foodLog.notes) {
                                        const notes = foodLog.notes.length > 30 ? foodLog.notes.substring(0, 30) + '...' : foodLog.notes;
                                        parts.push(notes);
                                      }
                                      return parts.length > 0 ? parts.join(' • ') : t('Food');
                                    }

                                    // Breast milk adjustment before pump
                                    if ('reason' in activity && 'amount' in activity && !('type' in activity) && !('leftAmount' in activity)) {
                                      const amt = (activity as any).amount;
                                      const unit = ((activity as any).unitAbbr || 'oz').toLowerCase();
                                      const reason = (activity as any).reason || '';
                                      const sign = amt >= 0 ? '+' : '';
                                      return `${sign}${amt} ${unit}${reason ? ` (${t(reason)})` : ''}`;
                                    }

                                    // Pumping before duration check as it also has duration
                                    if ('leftAmount' in activity || 'rightAmount' in activity || 'totalAmount' in activity) {
                                      const amounts = [];
                                      const unit = ((activity as any).unit || 'oz').toLowerCase();
                                      if ((activity as any).totalAmount) amounts.push(`${(activity as any).totalAmount} ${unit}`);
                                      if ((activity as any).leftAmount) amounts.push(`${t('L:')} ${(activity as any).leftAmount} ${unit}`);
                                      if ((activity as any).rightAmount) amounts.push(`${t('R:')} ${(activity as any).rightAmount} ${unit}`);
                                      if ('duration' in activity && activity.duration) {
                                        amounts.push( `${activity.duration}m`);
                                      }
                                      return amounts.join(' • ');
                                    }
                                    
                                    // Play activity - check before sleep/duration
                                    if ('activities' in activity && 'type' in activity && ['TUMMY_TIME', 'INDOOR_PLAY', 'OUTDOOR_PLAY', 'WALK', 'CUSTOM'].includes((activity as any).type)) {
                                      const parts = [];
                                      if ((activity as any).duration) parts.push(`${(activity as any).duration} ${t('min')}`);
                                      if ((activity as any).activities) parts.push(t((activity as any).activities));
                                      return parts.length > 0 ? parts.join(' • ') : t('Activity');
                                    }

                                    if ('duration' in activity) {
                                      const location = ('location' in activity && activity.location && activity.location !== 'OTHER') ?
                                        activity.location.split('_').map((word: string) =>
                                          word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
                                        ).join(' ') : '';
                                      const duration = activity.duration ? `${Math.floor(activity.duration / 60)}h ${activity.duration % 60}m` : '';
                                      const parts = [];
                                      if (location) parts.push(localizeSleepLocation(location, t));

                                      if (!('endTime' in activity)) parts.push(t('Still asleep'));
                                      if ((activity as any).notes) {
                                        const notes = translateNotes((activity as any).notes);
                                        const truncatedNotes = notes.length > 30 ? notes.substring(0, 30) + '...' : notes;
                                        parts.push(truncatedNotes);
                                      }
                                      return parts.length > 0 ? parts.join(' • ') : t('Sleep');
                                    }
                                    
                                    if ('amount' in activity && 'type' in activity) {
                                      if (activity.type === 'BREAST') {
                                        const side = activity.side ? t(activity.side === 'LEFT' ? 'Left Side' : 'Right Side') : '';
                                        let duration = '';
                                        if (activity.feedDuration) {
                                          const minutes = Math.floor(activity.feedDuration / 60);
                                          const seconds = activity.feedDuration % 60;
                                          duration = seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes} ${t('min')}`;
                                        } else if (activity.amount) {
                                          duration = `${activity.amount} ${t('min')}`;
                                        }
                                        const quality = (activity as any).quality ? feedQualityLabel((activity as any).quality, t) : '';
                                        const parts = [side, quality].filter(Boolean);
                                        if ((activity as any).hadReaction) parts.push(t('Reaction'));
                                        if ((activity as any).notes) {
                                          const notes = translateNotes((activity as any).notes);
                                          const truncatedNotes = notes.length > 30 ? notes.substring(0, 30) + '...' : notes;
                                          parts.push(truncatedNotes);
                                        }
                                        return parts.join(' • ');
                                      } else if (activity.type === 'BOTTLE') {
                                        const unit = ((activity as any).unitAbbr || 'oz').toLowerCase();
                                        const parts = [];
                                        if ((activity as any).bottleType) {
                                          parts.push(t((activity as any).bottleType));
                                        }
                                        parts.push(`${activity.amount} ${unit}`);
                                        if ((activity as any).quality) parts.push(feedQualityLabel((activity as any).quality, t));
                                        if ((activity as any).hadReaction) parts.push(t('Reaction'));
                                        if ((activity as any).notes) {
                                          const notes = translateNotes((activity as any).notes);
                                          const truncatedNotes = notes.length > 30 ? notes.substring(0, 30) + '...' : notes;
                                          parts.push(truncatedNotes);
                                        }
                                        return parts.join(' • ');
                                      } else if (activity.type === 'SOLIDS') {
                                        const unit = ((activity as any).unitAbbr || 'g').toLowerCase();
                                        const food = activity.food ? activity.food : '';
                                        const parts = [];
                                        if (food) {
                                          parts.push(`${activity.amount} ${unit} ${t('of')} ${food}`);
                                        } else {
                                          parts.push(`${activity.amount} ${unit}`);
                                        }
                                        if ((activity as any).hadReaction) parts.push(t('Reaction'));
                                        if ((activity as any).notes) {
                                          const notes = translateNotes((activity as any).notes);
                                          const truncatedNotes = notes.length > 30 ? notes.substring(0, 30) + '...' : notes;
                                          parts.push(truncatedNotes);
                                        }
                                        return parts.join(' • ');
                                      }
                                    }
                                    
                                    if ('condition' in activity) {
                                      const details = [];
                                      if (activity.condition) {
                                        details.push(t(activity.condition.charAt(0) + activity.condition.slice(1).toLowerCase()));
                                      }
                                      if (activity.color) {
                                        details.push(t(activity.color.charAt(0) + activity.color.slice(1).toLowerCase()));
                                      }
                                      if (activity.blowout) {
                                        details.push(t('Blowout/Leakage'));
                                      }
                                      if (activity.creamApplied) {
                                        details.push(t('Diaper Cream Applied'));
                                      }
                                      if ((activity as any).notes) {
                                        const notes = translateNotes((activity as any).notes);
                                        const truncatedNotes = notes.length > 30 ? notes.substring(0, 30) + '...' : notes;
                                        details.push(truncatedNotes);
                                      }
                                      return details.length > 0 ? details.join(' • ') : t('Diaper');
                                    }
                                    
                                    if ('content' in activity) {
                                      return activity.content.length > 50 ? 
                                        activity.content.substring(0, 50) + '...' : 
                                        activity.content;
                                    }
                                    
                                    if ('soapUsed' in activity) {
                                      const details = [];
                                      if (activity.soapUsed) details.push(t('Soap'));
                                      if (activity.shampooUsed) details.push(t('Shampoo'));
                                      if (details.length === 0) details.push(t('Water only'));
                                      if (activity.notes) {
                                        const translatedNotes = translateNotes(activity.notes);
                                        const notes = translatedNotes.length > 30 ?
                                          translatedNotes.substring(0, 30) + '...' :
                                          translatedNotes;
                                        details.push(notes);
                                      }
                                      return details.join(' • ');
                                    }
                                    
                                    if ('vaccineName' in activity) {
                                      const parts = [(activity as any).vaccineName];
                                      if ((activity as any).doseNumber) parts.push(`${t('Dose')} #${(activity as any).doseNumber}`);
                                      return parts.join(' • ');
                                    }

                                    if ('title' in activity && 'category' in activity) {
                                      const title = activity.title.length > 40 ?
                                        activity.title.substring(0, 40) + '...' :
                                        activity.title;
                                      return title;
                                    }
                                    
                                    if ('value' in activity && 'unit' in activity) {
                                      if ('type' in activity && activity.type === 'WEIGHT') {
                                        return formatWeightDisplay(activity.value, activity.unit);
                                      }
                                      let unit = ('type' in activity && activity.type === 'TEMPERATURE') ?
                                        activity.unit : activity.unit.toLowerCase();
                                      return `${activity.value} ${unit}`;
                                    }
                                    
                                    if ('doseAmount' in activity && 'medicineId' in activity) {
                                      const unit = unitSymbol(activity.unitAbbr);
                                      const dose = activity.doseAmount ? `${activity.doseAmount} ${unit}`.trim() : '';
                                      let medName = t('Medicine');
                                      if ('medicine' in activity && activity.medicine && typeof activity.medicine === 'object') {
                                        if ('isSupplement' in activity.medicine && (activity.medicine as any).isSupplement) {
                                          medName = t('Supplement');
                                        }
                                        if ('name' in activity.medicine && activity.medicine.name) {
                                          medName = (activity.medicine as { name?: string }).name || medName;
                                        }
                                      }
                                      return `${medName} - ${dose}`;
                                    }
                                    
                                    return t('Activity logged');
                                  })()}
                                </div>
                              </div>

                              {/* Photo Thumbnails */}
                              {!!activity.photos?.length && (
                                <div className="flex-shrink-0">
                                  <TimelinePhotoThumbs
                                    photos={activity.photos}
                                    onPhotoClick={(photoId) => onPhotoClick?.(photoId)}
                                  />
                                </div>
                              )}

                              {/* Event Time: start on the first line, computed end + gap on the second */}
                              <div className="flex-shrink-0 text-right text-xs text-gray-500 event-time">
                                <div>{timeStr}</div>
                                {durationSuffix && (
                                  <div className="timeline-feed-subline">
                                    {durationSuffix && (
                                      <span className="timeline-feed-duration">
                                        <Timer className="h-3 w-3" aria-hidden="true" />
                                        {durationSuffix}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </motion.div>
                          );
  };

  return (
    <>
      {/* Scrollable Content */}
      <div
        className="h-full overflow-y-auto relative bg-white timeline-activity-scroll-container"
        ref={contentRef}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {/* Pull-to-refresh indicator */}
        {onRefresh && (pullDistance > 0 || isRefreshing) && (
          <div
            className="timeline-pull-indicator"
            style={{ height: isRefreshing ? 40 : pullDistance }}
            role="status"
            aria-live="polite"
          >
            <RefreshCw
              className={`h-4 w-4 text-gray-500 ${isRefreshing ? 'animate-spin' : ''} ${pullDistance >= PULL_THRESHOLD && !isRefreshing ? 'rotate-180' : ''} transition-transform`}
              aria-hidden="true"
            />
            <span className="text-xs text-gray-500">
              {isRefreshing
                ? t('Refreshing...')
                : pullDistance >= PULL_THRESHOLD
                  ? t('Release to refresh')
                  : t('Pull to refresh')}
            </span>
          </div>
        )}
        {/* Timeline View */}
        <div className="min-h-full bg-white relative timeline-activity-list px-5 pb-5">
          {/* Fade gradient at top - from white to transparent */}
          <div className="absolute position: sticky top-0 left-0 right-0 h-2 bg-gradient-to-b from-white to-transparent pointer-events-none z-20 timeline-top-gradient"></div>
          {activities.length > 0 ? (
            <div className="relative">
              {/* Timeline vertical line */}
              <div className="border-l-2 border-gray-200 pl-5 ml-2.5 timeline-container">
                <AnimatePresence>
                  {renderGroups.map((group, groupIndex) => (
                    <motion.div
                      key={group.timeOfDay}
                      className="relative timeline-hour-group mb-6"
                      initial={isAnimated ? { opacity: 0, y: -10 } : false}
                      animate={isAnimated ? { opacity: 1, y: 0 } : false}
                      transition={isAnimated ? {
                        delay: groupIndex * 0.05,
                        duration: 0.2,
                        ease: "easeOut"
                      } : { duration: 0 }}
                    >
                      {/* Time of Day Header */}
                      <div className="flex items-center mb-3 ml-2">
                        <div className="text-sm font-semibold text-gray-500">
                          {getTimeOfDayLabel(group.timeOfDay)}
                        </div>
                      </div>
                      
                      {/* Activities in this time period */}
                      <div className="space-y-0 pb-4">
                        {group.items.map((item, itemIndex) => (
                          <Fragment key={item.key}>
                            {item.isNowDivider && (
                              <div className="timeline-now-marker">
                                <Clock className="h-3 w-3" aria-hidden="true" />
                                {t('now')}
                              </div>
                            )}
                            {item.dividerGap && (
                              <div className="timeline-gap-divider" aria-hidden="true">
                                <span className="timeline-gap-divider-line" />
                                <span className="timeline-feed-gap">
                                  <History className="h-3 w-3" aria-hidden="true" />
                                  {item.dividerGap}
                                </span>
                                <span className="timeline-gap-divider-line" />
                              </div>
                            )}
                            {item.sessionRows ? (
                            <div key={item.key} className="timeline-feed-session">
                              {item.sessionRows.map((row, rowIndex) => renderActivity(row, groupIndex, itemIndex + rowIndex))}
                            </div>
                          ) : item.isPreviousEntry ? (
                            <div className="timeline-previous-entry">
                              {renderActivity(item.activity as ActivityType, groupIndex, itemIndex, true)}
                            </div>
                          ) : (
                            renderActivity(item.activity as ActivityType, groupIndex, itemIndex)
                          )}
                          </Fragment>
                        ))}
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            </div>
          ) : !isLoading && (
            <div className="absolute inset-0 flex items-center justify-center h-full">
              <div className="text-center p-6">
                <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-indigo-100 flex items-center justify-center">
                  <BabyIcon className="h-8 w-8 text-indigo-600" aria-hidden="true" />
                </div>
                <h3 className="text-lg font-medium text-gray-900 mb-1 timeline-empty-state">{t('No activities recorded')}</h3>
                <p className="text-sm text-gray-500 timeline-empty-description">
                  {t('Activities will appear here once you start tracking')}
                </p>
              </div>
            </div>
          )}
        </div>
        {/* Loading State */}
        {isLoading && activities.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center h-full">
            <div className="text-center p-6">
              <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-blue-100 flex items-center justify-center">
                <div className="animate-spin h-8 w-8 border-4 border-blue-500 border-t-transparent rounded-full"></div>
              </div>
              <h3 className="text-lg font-medium text-gray-900 mb-1 timeline-empty-state">{t('Loading activities...')}</h3>
            </div>
          </div>
        )}
      </div>
    </>
  );
};

export default TimelineV2ActivityList;

