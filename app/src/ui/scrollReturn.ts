/**
 * The side panel keeps its scroll under a pushed pane (D300 (14), T202). A scroll view a pane hides
 * (the device card under a connection or item opened from it, a side list under the card or an
 * editor) remembers the offset it had when it was hidden and goes back to it when it shows again.
 *
 * Why explicit: a hidden view is `display: 'none'`, which lays it out at zero size, so the native
 * offset is not something to rely on; and the card's offset was lost outright when it unmounted.
 * The offset is the last one seen while the view showed: scroll events a hidden view sends are
 * ignored. A view scrolled on purpose while it hides (a pin tap scrolls the list to the device's
 * row) calls `forget`, so that scroll is not undone on the way back.
 *
 * `ScrollReturn` is the bookkeeping (no React, tested in Node); `useScrollReturn` wires it to a
 * scroll view through its `onScroll` and a `scrollTo` the caller gives.
 */

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

export class ScrollReturn {
  private y = 0;
  private hidden = false;
  private back: number | null = null;
  private forgot = false;

  /** A scroll event: kept only while the view shows. */
  scrolled(y: number): void {
    if (!this.hidden) this.y = y;
  }

  /** The view is hidden by a pane: remember where it was (unless `forget` came first). */
  hide(): void {
    if (this.hidden) return;
    this.hidden = true;
    this.back = this.forgot ? null : this.y;
    this.forgot = false;
  }

  /** The view shows again: the offset to go back to, or null (none, or at the top already). */
  show(): number | null {
    if (!this.hidden) return null;
    this.hidden = false;
    this.forgot = false;
    const to = this.back;
    this.back = null;
    return to !== null && to > 0 ? to : null;
  }

  /** The view is being scrolled somewhere on purpose: do not restore the remembered offset. */
  forget(): void {
    this.back = null;
    if (!this.hidden) this.forgot = true;
  }
}

/** Remember and restore a scroll view's offset across `hidden`; spread `scrollProps` on the view. */
export function useScrollReturn(hidden: boolean, scrollTo: (y: number) => void) {
  const [state] = useState(() => new ScrollReturn());
  const scrollToRef = useRef(scrollTo);
  useLayoutEffect(() => {
    scrollToRef.current = scrollTo;
  });
  // a layout effect runs in the commit, before the hidden view's native events can reach JS
  useLayoutEffect(() => {
    const s = state;
    if (hidden) {
      s.hide();
      return;
    }
    const to = s.show();
    if (to === null) return;
    // a frame later, once the view has its size back
    const frame = requestAnimationFrame(() => scrollToRef.current(to));
    return () => cancelAnimationFrame(frame);
  }, [hidden, state]);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => state.scrolled(e.nativeEvent.contentOffset.y), [state]);
  const forget = useCallback(() => state.forget(), [state]);
  return { scrollProps: { onScroll, scrollEventThrottle: 32 }, forget };
}
