/** How long a pointer must stay down before the gesture counts as a long press. */
export const LONG_PRESS_MS = 600;

export interface LongPressHandlers {
  onPointerDown: () => void;
  onPointerUp: () => void;
  onPointerLeave: () => void;
  onPointerCancel: () => void;
  /** True right after a long press fired — the following click must be swallowed. */
  consumeClick: () => boolean;
}

/**
 * Long-press gesture for touch targets where a plain tap already does
 * something (e.g. a tile's quick action): holding the target fires
 * `onLongPress` and the click that follows the release is suppressed via
 * `consumeClick`, so the quick action doesn't fire on top of it.
 */
export function createLongPress(onLongPress: () => void): LongPressHandlers {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let fired = false;

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    onPointerDown: () => {
      clear();
      fired = false;
      timer = setTimeout(() => {
        fired = true;
        timer = null;
        onLongPress();
      }, LONG_PRESS_MS);
    },
    onPointerUp: clear,
    onPointerLeave: clear,
    onPointerCancel: clear,
    consumeClick: () => {
      if (fired) {
        fired = false;
        return true;
      }
      return false;
    },
  };
}
