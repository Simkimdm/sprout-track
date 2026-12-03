import { RefObject, useEffect, useRef, useState } from 'react';
import {
  canStartPullGesture,
  computePullDistance,
  hasBlockingScrollableAncestor,
  shouldTriggerRefresh,
  ScrollableElementLike,
} from '@/src/utils/pullToRefresh';

// Overlays that own their gestures: pulling there must never refresh the log.
const EXCLUDED_OVERLAY_SELECTOR = '[data-pull-refresh-exclude], [role="dialog"], [data-radix-popper-content-wrapper]';

interface UsePullToRefreshOptions {
  onRefresh?: () => void | Promise<void>;
  scrollContainerRef: RefObject<HTMLElement | null>;
}

// Pull-to-refresh via window-level touch listeners, so a downward drag
// refreshes not only when started on the log list but also on the
// header/navbar or filter bar above it. The gesture is only tracked while
// the log list is scrolled to the top and the touch did not start inside an
// overlay or another scrollable region.
export function usePullToRefresh({ onRefresh, scrollContainerRef }: UsePullToRefreshOptions) {
  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const touchStartY = useRef<number | null>(null);
  const pullDistanceRef = useRef(0);
  const onRefreshRef = useRef(onRefresh);
  const isRefreshingRef = useRef(false);

  onRefreshRef.current = onRefresh;

  const setPull = (value: number) => {
    pullDistanceRef.current = value;
    setPullDistance(value);
  };

  useEffect(() => {
    if (!onRefresh) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        touchStartY.current = null;
        return;
      }
      const container = scrollContainerRef.current;
      const target = e.target as (HTMLElement & ScrollableElementLike) | null;
      const allowed = canStartPullGesture({
        hasOnRefresh: !!onRefreshRef.current,
        isRefreshing: isRefreshingRef.current,
        listScrollTop: container?.scrollTop ?? 0,
        targetInExcludedOverlay: !!target?.closest?.(EXCLUDED_OVERLAY_SELECTOR),
        targetInOtherScrollable: hasBlockingScrollableAncestor(target, container),
      });
      touchStartY.current = allowed ? e.touches[0].clientY : null;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (touchStartY.current === null) return;
      if ((scrollContainerRef.current?.scrollTop ?? 0) > 0) {
        touchStartY.current = null;
        setPull(0);
        return;
      }
      setPull(computePullDistance(e.touches[0].clientY - touchStartY.current));
    };

    const finishGesture = async () => {
      if (touchStartY.current === null) return;
      touchStartY.current = null;
      const refresh = onRefreshRef.current;
      if (refresh && shouldTriggerRefresh(pullDistanceRef.current, isRefreshingRef.current)) {
        isRefreshingRef.current = true;
        setIsRefreshing(true);
        setPull(0);
        try {
          await refresh();
        } finally {
          isRefreshingRef.current = false;
          setIsRefreshing(false);
        }
      } else {
        setPull(0);
      }
    };

    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('touchend', finishGesture);
    window.addEventListener('touchcancel', finishGesture);
    return () => {
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', finishGesture);
      window.removeEventListener('touchcancel', finishGesture);
    };
  }, [onRefresh, scrollContainerRef]);

  return { pullDistance, isRefreshing };
}
