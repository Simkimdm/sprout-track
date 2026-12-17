export const PULL_THRESHOLD = 70;
export const PULL_MAX_DISTANCE = 100;
export const PULL_RESISTANCE = 0.5;

export function computePullDistance(deltaY: number): number {
  if (deltaY <= 0) return 0;
  return Math.min(deltaY * PULL_RESISTANCE, PULL_MAX_DISTANCE);
}

export function shouldTriggerRefresh(
  pullDistance: number,
  isRefreshing: boolean,
  threshold: number = PULL_THRESHOLD,
): boolean {
  return !isRefreshing && pullDistance >= threshold;
}

export interface PullGestureStartInput {
  hasOnRefresh: boolean;
  isRefreshing: boolean;
  listScrollTop: number;
  targetInExcludedOverlay: boolean;
  targetInOtherScrollable: boolean;
}

// A pull gesture may start anywhere on the page (log list, header/navbar,
// filter bar) as long as the log list itself is scrolled to the top and the
// touch did not begin inside an overlay or another scrollable region.
export function canStartPullGesture(input: PullGestureStartInput): boolean {
  if (!input.hasOnRefresh || input.isRefreshing) return false;
  if (input.listScrollTop > 0) return false;
  if (input.targetInExcludedOverlay || input.targetInOtherScrollable) return false;
  return true;
}

export interface ScrollableElementLike {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  parentElement: ScrollableElementLike | null;
}

function isScrollable(el: ScrollableElementLike): boolean {
  return el.scrollHeight > el.clientHeight;
}

// Walks up from the touch target: the own list container is not "blocking"
// (pulling there is the original gesture), any other scrollable ancestor is —
// but only while it is scrolled down. A scrollable ancestor sitting at its top
// cannot be scrolled further up by the gesture, so a downward pull there is a
// page-level pull-to-refresh (e.g. the log list, which is the real scroller on
// the log-entry page while <main> itself does not scroll).
export function hasBlockingScrollableAncestor(
  target: ScrollableElementLike | null,
  ownContainer: ScrollableElementLike | null,
): boolean {
  let el = target ? target.parentElement : null;
  while (el) {
    if (el === ownContainer) return false;
    if (isScrollable(el) && el.scrollTop > 0) return true;
    el = el.parentElement;
  }
  return false;
}
