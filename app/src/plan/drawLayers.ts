/**
 * Two more layers of the plan overlay (T45): the source-sheet **boundaries** the composite's
 * optional-content group drew (D100 — the display PDF has it off, Skia draws them instead) and
 * the **grid bubbles** of the sheet's calibration while the Grid panel is open, with the bubbles a
 * manual calibration in progress would claim ringed dashed (T96) and the lines of the set selected
 * in the panel highlighted (T203). Both are drawn on
 * the UI thread every pan/zoom frame from plain data under the sheet → view map (D95), in view
 * points so line widths and text stay a constant size on screen. Worklets: no default parameters
 * (`worklets.test.ts`).
 */

import { PaintStyle, Skia, type SkCanvas, type SkFont } from '@shopify/react-native-skia';

import { ring as RING } from '../ui/tokens';
import { apply, type Affine } from './viewport';

export type BoundaryLine = { points: [number, number][] };
export type BoundaryLabel = { text: string; x: number; y: number };
export type GridMark = {
  label: string;
  axis: 'col' | 'row';
  x: number;
  y: number;
  set: number;
  /** Dashed: claimed by the set being tapped, not saved yet (T96). */
  preview?: boolean;
  /** Of the set selected in the Grid panel: filled in the accent (T203). */
  selected?: boolean;
  /** Of another set while one is selected: faded (T203). */
  dim?: boolean;
};
/** A line of the selected grid set, end to end in sheet points, labelled at both ends (T203). */
export type GridLineMark = { label: string; x1: number; y1: number; x2: number; y2: number };

export const BOUNDARY_COLOR = '#d81b60'; // the composite's magenta
const BOUNDARY_PX = 1.5;
const DASH_PX = [10, 6];
/** One colour per grid set, cycled. */
export const GRID_SET_COLORS = ['#1565c0', '#2e7d32', '#ef6c00', '#6a1b9a', '#00838f'];
const MARK_R = 11;
const PREVIEW_DASH_PX = [4, 3];
/** The selected set (T203): the accent, as the selected pin's ring. */
export const GRID_SELECTED_COLOR = RING.selected;
const SELECTED_LINE_PX = 3;
const SELECTED_R = 13;
const DIM_ALPHA = '55';

export function drawBoundaries(canvas: SkCanvas, lines: readonly BoundaryLine[], labels: readonly BoundaryLabel[], m: Affine, font: SkFont): void {
  'worklet';
  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  paint.setStyle(PaintStyle.Stroke);
  paint.setStrokeWidth(BOUNDARY_PX);
  paint.setColor(Skia.Color(BOUNDARY_COLOR));
  paint.setPathEffect(Skia.PathEffect.MakeDash(DASH_PX, 0));
  for (let i = 0; i < lines.length; i++) {
    const pts = lines[i]!.points;
    if (pts.length < 2) continue;
    const path = Skia.Path.Make();
    for (let j = 0; j < pts.length; j++) {
      const p = apply(m, { x: pts[j]![0], y: pts[j]![1] });
      if (j === 0) path.moveTo(p.x, p.y);
      else path.lineTo(p.x, p.y);
    }
    canvas.drawPath(path, paint);
  }
  const text = Skia.Paint();
  text.setAntiAlias(true);
  text.setColor(Skia.Color(BOUNDARY_COLOR));
  const halo = Skia.Paint();
  halo.setAntiAlias(true);
  halo.setStyle(PaintStyle.Stroke);
  halo.setStrokeWidth(3);
  halo.setColor(Skia.Color('#ffffff'));
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i]!;
    const p = apply(m, { x: l.x, y: l.y });
    canvas.drawText(l.text, p.x + 4, p.y - 4, halo, font);
    canvas.drawText(l.text, p.x + 4, p.y - 4, text, font);
  }
}

/**
 * The Grid panel's layer: the selected set's lines (T203) under every set's bubbles. A selected
 * set's line is drawn thick in the accent over a white halo, its label in a filled accent bubble at
 * both ends; its bubbles are filled the same way, and the other sets' bubbles fade.
 */
export function drawGridMarks(canvas: SkCanvas, marks: readonly GridMark[], lines: readonly GridLineMark[], m: Affine, font: SkFont): void {
  'worklet';
  if (lines.length > 0) {
    const halo = Skia.Paint();
    halo.setAntiAlias(true);
    halo.setStyle(PaintStyle.Stroke);
    halo.setStrokeWidth(SELECTED_LINE_PX + 3);
    halo.setColor(Skia.Color('#ffffffcc'));
    const line = Skia.Paint();
    line.setAntiAlias(true);
    line.setStyle(PaintStyle.Stroke);
    line.setStrokeWidth(SELECTED_LINE_PX);
    line.setColor(Skia.Color(GRID_SELECTED_COLOR));
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!;
      const p = apply(m, { x: l.x1, y: l.y1 });
      const q = apply(m, { x: l.x2, y: l.y2 });
      canvas.drawLine(p.x, p.y, q.x, q.y, halo);
      canvas.drawLine(p.x, p.y, q.x, q.y, line);
    }
    const disc = Skia.Paint();
    disc.setAntiAlias(true);
    disc.setColor(Skia.Color(GRID_SELECTED_COLOR));
    const white = Skia.Paint();
    white.setAntiAlias(true);
    white.setColor(Skia.Color('#ffffff'));
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!;
      const w = font.measureText(l.label).width;
      const r = Math.max(SELECTED_R, w / 2 + 4);
      for (let e = 0; e < 2; e++) {
        const p = apply(m, e === 0 ? { x: l.x1, y: l.y1 } : { x: l.x2, y: l.y2 });
        canvas.drawCircle(p.x, p.y, r, disc);
        canvas.drawText(l.label, p.x - w / 2, p.y + 4, white, font);
      }
    }
  }
  const ring = Skia.Paint();
  ring.setAntiAlias(true);
  ring.setStyle(PaintStyle.Stroke);
  ring.setStrokeWidth(2);
  const fill = Skia.Paint();
  fill.setAntiAlias(true);
  fill.setColor(Skia.Color('#ffffffdd'));
  const dashed = Skia.Paint();
  dashed.setAntiAlias(true);
  dashed.setStyle(PaintStyle.Stroke);
  dashed.setStrokeWidth(2);
  dashed.setPathEffect(Skia.PathEffect.MakeDash(PREVIEW_DASH_PX, 0));
  const text = Skia.Paint();
  text.setAntiAlias(true);
  for (let i = 0; i < marks.length; i++) {
    const k = marks[i]!;
    const p = apply(m, { x: k.x, y: k.y });
    const w = font.measureText(k.label).width;
    if (k.selected) {
      fill.setColor(Skia.Color(GRID_SELECTED_COLOR));
      text.setColor(Skia.Color('#ffffff'));
      canvas.drawCircle(p.x, p.y, SELECTED_R, fill);
      canvas.drawText(k.label, p.x - w / 2, p.y + 4, text, font);
      continue;
    }
    const color = GRID_SET_COLORS[k.set % GRID_SET_COLORS.length]! + (k.dim ? DIM_ALPHA : '');
    const edge = k.preview ? dashed : ring;
    edge.setColor(Skia.Color(color));
    text.setColor(Skia.Color(color));
    fill.setColor(Skia.Color(k.dim ? '#ffffff66' : '#ffffffdd'));
    canvas.drawCircle(p.x, p.y, MARK_R, fill);
    canvas.drawCircle(p.x, p.y, MARK_R, edge);
    canvas.drawText(k.label, p.x - w / 2, p.y + 4, text, font);
  }
}
