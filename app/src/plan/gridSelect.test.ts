import { gridSetAt, manualGridSet, type GridSet } from '@field-survey/core';
import { describe, expect, it } from 'vitest';

import type { GridMark } from './drawLayers';
import { gridLayer, gridSelectionAfterRemove, liveGridSelection, toggleGridSet, type GridSelection } from './gridSelect';

// Two square sets side by side: A–C / 1–3 at 100 pt spacing, and D–F / 1–3 to the east of it.
const WEST: GridSet = manualGridSet(
  [
    { x: 100, y: 50, label: 'A' },
    { x: 300, y: 50, label: 'C' },
    { x: 50, y: 100, label: '1' },
  ],
  { name: 'West' },
);
const EAST: GridSet = manualGridSet(
  [
    { x: 1100, y: 50, label: 'D' },
    { x: 1300, y: 50, label: 'F' },
    { x: 1050, y: 100, label: '1' },
  ],
  { name: 'East' },
);
const SETS = [WEST, EAST];
const marksOf = (sets: readonly GridSet[]): GridMark[] => sets.flatMap((gs, i) => (gs.bubbles ?? []).map((b) => ({ label: b.label, axis: b.axis, x: b.x, y: b.y, set: i })));

describe('selecting a grid set (T203)', () => {
  it('a row or line tap selects, the same tap again clears, another set moves the selection', () => {
    let sel: GridSelection = null;
    sel = toggleGridSet(sel, 1, 'list');
    expect(sel).toEqual({ index: 1, from: 'list' });
    sel = toggleGridSet(sel, 0, 'plan');
    expect(sel).toEqual({ index: 0, from: 'plan' });
    sel = toggleGridSet(sel, 0, 'list');
    expect(sel).toBeNull();
    expect(toggleGridSet({ index: 1, from: 'plan' }, null, 'plan')).toBeNull(); // a tap on no set
  });

  it('follows its row when a set above it is removed and clears when its own set is', () => {
    expect(gridSelectionAfterRemove({ index: 2, from: 'list' }, 0)).toEqual({ index: 1, from: 'list' });
    expect(gridSelectionAfterRemove({ index: 1, from: 'list' }, 1)).toBeNull();
    expect(gridSelectionAfterRemove({ index: 0, from: 'plan' }, 1)).toEqual({ index: 0, from: 'plan' });
    expect(gridSelectionAfterRemove(null, 0)).toBeNull();
    expect(liveGridSelection({ index: 2, from: 'list' }, SETS)).toBeNull(); // removed on another iPad
  });

  it('a tap on a line of the east set picks it, between the sets picks none', () => {
    expect(gridSetAt(SETS, { x: 1203, y: 20 }, 10)).toBe(1); // on column E
    expect(gridSetAt(SETS, { x: 103, y: 20 }, 10)).toBe(0); // on column A
    expect(gridSetAt(SETS, { x: 700, y: 20 }, 10)).toBeNull();
  });

  it('draws the selected set lines and fills its bubbles on top; the other set fades; calibration marks keep their look', () => {
    const calibrating: GridMark = { label: '?', axis: 'col', x: 5, y: 5, set: SETS.length };
    const none = gridLayer(SETS, [...marksOf(SETS), calibrating], null);
    expect(none.lines).toEqual([]);
    expect(none.marks.some((k) => k.selected || k.dim)).toBe(false);

    const { marks, lines } = gridLayer(SETS, [...marksOf(SETS), calibrating], { index: 1, from: 'list' });
    expect(lines.map((l) => l.label).sort()).toEqual(EAST.col_labels.concat(EAST.row_labels).map((l) => l.label).sort());
    const e = lines.find((l) => l.label === 'E')!;
    expect(e.x1).toBeCloseTo(1200, 6);
    expect(e.x2).toBeCloseTo(1200, 6);
    expect(marks.filter((k) => k.selected).map((k) => k.set)).toEqual([1, 1, 1]);
    expect(marks.slice(-3).every((k) => k.selected)).toBe(true); // drawn last, on top
    expect(marks.filter((k) => k.set === 0).every((k) => k.dim)).toBe(true);
    expect(marks.find((k) => k.label === '?')).toEqual(calibrating);
  });
});
