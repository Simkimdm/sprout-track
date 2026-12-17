import { describe, it, expect } from 'vitest';
import {
  PULL_THRESHOLD,
  PULL_MAX_DISTANCE,
  PULL_RESISTANCE,
  computePullDistance,
  shouldTriggerRefresh,
  canStartPullGesture,
  hasBlockingScrollableAncestor,
  type ScrollableElementLike,
} from '@/src/utils/pullToRefresh';

describe('computePullDistance', () => {
  it('returns 0 for upward or zero drags', () => {
    expect(computePullDistance(-50)).toBe(0);
    expect(computePullDistance(0)).toBe(0);
  });

  it('applies resistance to downward drags', () => {
    expect(computePullDistance(100)).toBe(100 * PULL_RESISTANCE);
    expect(computePullDistance(PULL_THRESHOLD)).toBe(PULL_THRESHOLD * PULL_RESISTANCE);
  });

  it('caps the distance at the max', () => {
    expect(computePullDistance(10_000)).toBe(PULL_MAX_DISTANCE);
    expect(computePullDistance(PULL_MAX_DISTANCE / PULL_RESISTANCE)).toBe(PULL_MAX_DISTANCE);
  });
});

describe('shouldTriggerRefresh', () => {
  it('triggers at or past the threshold', () => {
    expect(shouldTriggerRefresh(PULL_THRESHOLD, false)).toBe(true);
    expect(shouldTriggerRefresh(PULL_THRESHOLD + 1, false)).toBe(true);
  });

  it('does not trigger below the threshold', () => {
    expect(shouldTriggerRefresh(PULL_THRESHOLD - 1, false)).toBe(false);
    expect(shouldTriggerRefresh(0, false)).toBe(false);
  });

  it('never triggers while a refresh is already running', () => {
    expect(shouldTriggerRefresh(PULL_THRESHOLD + 50, true)).toBe(false);
  });
});

describe('canStartPullGesture', () => {
  const base = {
    hasOnRefresh: true,
    isRefreshing: false,
    listScrollTop: 0,
    targetInExcludedOverlay: false,
    targetInOtherScrollable: false,
  };

  it('allows a pull when the list is at the top, wherever the touch starts', () => {
    expect(canStartPullGesture(base)).toBe(true);
  });

  it('rejects without a refresh handler or while refreshing', () => {
    expect(canStartPullGesture({ ...base, hasOnRefresh: false })).toBe(false);
    expect(canStartPullGesture({ ...base, isRefreshing: true })).toBe(false);
  });

  it('rejects when the log list is scrolled down', () => {
    expect(canStartPullGesture({ ...base, listScrollTop: 12 })).toBe(false);
  });

  it('rejects touches inside overlays (dialogs, dropdowns) or other scrollable regions', () => {
    expect(canStartPullGesture({ ...base, targetInExcludedOverlay: true })).toBe(false);
    expect(canStartPullGesture({ ...base, targetInOtherScrollable: true })).toBe(false);
  });
});

// Minimal fake-DOM element for ancestor walks
interface FakeEl extends ScrollableElementLike {
  children: FakeEl[];
}
const el = (opts: Partial<FakeEl> = {}): FakeEl => ({
  scrollTop: 0,
  scrollHeight: 100,
  clientHeight: 100,
  parentElement: null,
  children: [],
  ...opts,
});
const link = (child: FakeEl, parent: FakeEl) => {
  child.parentElement = parent;
  parent.children.push(child);
  return child;
};

describe('hasBlockingScrollableAncestor', () => {
  it('returns false when the touch is inside the own scroll container', () => {
    const list = el({ scrollHeight: 500, clientHeight: 200 });
    const row = link(el(), list);
    const target = link(el(), row);
    expect(hasBlockingScrollableAncestor(target, list)).toBe(false);
  });

  it('returns true when a scrollable element scrolled down sits between the target and the list', () => {
    const list = el({ scrollHeight: 500, clientHeight: 200 });
    const scrollArea = link(el({ scrollHeight: 800, clientHeight: 300, scrollTop: 40 }), list);
    const target = link(el(), scrollArea);
    expect(hasBlockingScrollableAncestor(target, list)).toBe(true);
  });

  it('returns false for a scrollable ancestor that is scrolled to its top (pull there is a page-level refresh)', () => {
    const list = el({ scrollHeight: 500, clientHeight: 200 });
    const scrollArea = link(el({ scrollHeight: 800, clientHeight: 300, scrollTop: 0 }), list);
    const target = link(el(), scrollArea);
    expect(hasBlockingScrollableAncestor(target, list)).toBe(false);
  });

  it('returns true for scrollable overlays detached from the list subtree when scrolled down', () => {
    const list = el({ scrollHeight: 500, clientHeight: 200 });
    const overlayRoot = el();
    const scrollArea = link(el({ scrollHeight: 600, clientHeight: 200, scrollTop: 10 }), overlayRoot);
    const target = link(el(), scrollArea);
    expect(hasBlockingScrollableAncestor(target, list)).toBe(true);
  });

  it('returns false when no ancestor (other than the list) is scrollable', () => {
    const list = el({ scrollHeight: 500, clientHeight: 200 });
    const navbar = el();
    const button = link(el(), navbar);
    const target = link(el(), button);
    expect(hasBlockingScrollableAncestor(target, list)).toBe(false);
  });

  it('treats non-scrollable ancestors as transparent', () => {
    const list = el({ scrollHeight: 500, clientHeight: 200 });
    const plain = link(el({ scrollHeight: 100, clientHeight: 100 }), el());
    const target = link(el(), plain);
    expect(hasBlockingScrollableAncestor(target, list)).toBe(false);
  });

  it('returns false for a null target', () => {
    const list = el();
    expect(hasBlockingScrollableAncestor(null, list)).toBe(false);
  });
});
