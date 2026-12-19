import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createLongPress, LONG_PRESS_MS } from '@/src/utils/nursery/longPress';

describe('createLongPress', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fires onLongPress only after the full hold', () => {
    const onLongPress = vi.fn();
    const lp = createLongPress(onLongPress);
    lp.onPointerDown();
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(onLongPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it('does not fire when the pointer is released early', () => {
    const onLongPress = vi.fn();
    const lp = createLongPress(onLongPress);
    lp.onPointerDown();
    vi.advanceTimersByTime(LONG_PRESS_MS - 100);
    lp.onPointerUp();
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('does not fire on pointer leave or cancel', () => {
    const onLongPress = vi.fn();
    const lp = createLongPress(onLongPress);
    lp.onPointerDown();
    lp.onPointerLeave();
    vi.advanceTimersByTime(1000);
    lp.onPointerDown();
    lp.onPointerCancel();
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('consumeClick swallows exactly the click after a fired long press', () => {
    const lp = createLongPress(vi.fn());
    lp.onPointerDown();
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(lp.consumeClick()).toBe(true);
    expect(lp.consumeClick()).toBe(false);
  });

  it('consumeClick is false when no long press fired', () => {
    const lp = createLongPress(vi.fn());
    lp.onPointerDown();
    lp.onPointerUp();
    expect(lp.consumeClick()).toBe(false);
  });

  it('a second press starts a fresh timer', () => {
    const onLongPress = vi.fn();
    const lp = createLongPress(onLongPress);
    lp.onPointerDown();
    vi.advanceTimersByTime(LONG_PRESS_MS - 50);
    lp.onPointerUp();
    lp.onPointerDown();
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(onLongPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });
});
