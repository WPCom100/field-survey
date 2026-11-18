/**
 * Selecting a grid set in the Grid panel (T203, D300 (2), D305): a row tap or a tap on one of the
 * set's lines or bubbles on the sheet selects it, the same tap again clears it, one at a time. The
 * selected set's lines are drawn in the accent with their labels and the other sets' bubbles fade;
 * a selection from the sheet scrolls the panel to the row. Pure: the plan screen holds the state.
 */

import { gridSetLines, type GridSet } from '@field-survey/core';

import type { GridLineMark, GridMark } from './drawLayers';

/** `from` says who selected: the panel scrolls to the row only for a tap on the sheet. */
export type GridSelection = { index: number; from: 'plan' | 'list' } | null;

/** A tap on set `index` (null = on no set): selects it, or clears it when it is already selected. */
export function toggleGridSet(sel: GridSelection, index: number | null, from: 'plan' | 'list'): GridSelection {
  if (index === null || sel?.index === index) return null;
  return { index, from };
}

/** The selection once set `removed` is gone: cleared if it was that set, else following its row. */
export function gridSelectionAfterRemove(sel: GridSelection, removed: number): GridSelection {
  if (!sel || sel.index === removed) return null;
  return sel.index > removed ? { ...sel, index: sel.index - 1 } : sel;
}

/** The selection still names a set of the sheet (another iPad may have removed it). */
export function liveGridSelection(sel: GridSelection, sets: readonly GridSet[]): GridSelection {
  return sel && sel.index < sets.length ? sel : null;
}

/**
 * The overlay's grid layer with a selection applied: the selected set's bubbles marked `selected`
 * and drawn last (on top), every other saved set's marked `dim`; the calibration's own marks (set
 * index ≥ the saved sets) keep their look. Lines: the selected set's, labelled.
 */
export function gridLayer(sets: readonly GridSet[], marks: readonly GridMark[], sel: GridSelection): { marks: GridMark[]; lines: GridLineMark[] } {
  const live = liveGridSelection(sel, sets);
  if (!live) return { marks: [...marks], lines: [] };
  const mine: GridMark[] = [];
  const rest: GridMark[] = [];
  for (const k of marks) {
    if (k.set === live.index) mine.push({ ...k, selected: true });
    else rest.push(k.set < sets.length ? { ...k, dim: true } : k);
  }
  const lines = gridSetLines(sets[live.index]!).map(({ label, x1, y1, x2, y2 }) => ({ label, x1, y1, x2, y2 }));
  return { marks: [...rest, ...mine], lines };
}
