import { describe, expect, it } from 'vitest';

import { ScrollReturn } from './scrollReturn';

describe('ScrollReturn (T202, D300 (14))', () => {
  it('goes back to the offset the view had when a pane hid it', () => {
    const s = new ScrollReturn();
    s.scrolled(120);
    s.scrolled(640);
    s.hide();
    // a hidden view's events (display: none lays it out at zero size) are not its offset
    s.scrolled(0);
    expect(s.show()).toBe(640);
    // once restored, nothing more to restore
    expect(s.show()).toBeNull();
  });

  it('restores nothing at the top, or when it never hid', () => {
    const s = new ScrollReturn();
    expect(s.show()).toBeNull();
    s.hide();
    expect(s.show()).toBeNull();
  });

  it('a second hide keeps the first offset', () => {
    const s = new ScrollReturn();
    s.scrolled(300);
    s.hide();
    s.scrolled(0);
    s.hide();
    expect(s.show()).toBe(300);
  });

  it('forget before the hide (a pin tap scrolls the list to its row) restores nothing', () => {
    const s = new ScrollReturn();
    s.scrolled(500);
    s.forget();
    s.hide();
    expect(s.show()).toBeNull();
    // the next round remembers again
    s.scrolled(200);
    s.hide();
    expect(s.show()).toBe(200);
  });

  it('forget while hidden (another pin tapped under the card) drops the remembered offset', () => {
    const s = new ScrollReturn();
    s.scrolled(500);
    s.hide();
    s.forget();
    expect(s.show()).toBeNull();
  });
});
