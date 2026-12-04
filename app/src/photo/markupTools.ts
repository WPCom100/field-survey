/**
 * The photo markup's tools (T21, T241, D342): the plan's drawing tools on a photo. Pure — no React,
 * no Skia — so the chips, the widths and the recolour are tested in Node; `MarkupCanvas` draws.
 *
 * The plan's draw mode (`PlanScreen`'s `INK_TOOLS` / `INK_WIDTHS`) has Pen, Highlight, Note, Erase,
 * Recolour, three widths and Undo; the photo sheet had Pen, Circle, Arrow, Text, Erase and Undo. Since
 * T241 the photo has every tool of both: Highlight and Recolour join it, and the three widths are
 * **factors** of the photo's base line width (the plan's are screen points), with the plan's names.
 * A highlighter stroke is four times the pen's width, as on the plan.
 */

import { strokeAt, withStrokeColor, type StrokeList, type StrokePoint, type StrokeTool } from '@field-survey/core';

export type MarkupTool = Extract<StrokeTool, 'pen' | 'highlighter' | 'arrow' | 'ellipse' | 'text'> | 'erase' | 'recolor';

/** The tool chips, in the order the sheet shows them (the plan's words for the tools it shares). */
export const MARKUP_TOOLS: readonly [MarkupTool, string][] = [
  ['pen', '✎ Pen'],
  ['highlighter', '▬ Highlight'],
  ['ellipse', '○ Circle'],
  ['arrow', '→ Arrow'],
  ['text', 'T Text'],
  ['erase', '⌫ Erase'],
  ['recolor', '🎨 Recolour'],
];

/** Line width factors with the plan's names (the plan's 1.5 / 3 / 6 pt have the same ratios). */
export const MARKUP_WIDTHS: readonly [number, string][] = [
  [0.5, 'thin'],
  [1, 'medium'],
  [2, 'thick'],
];

/** The tools whose touch draws a stroke (the others erase, recolour or place text). */
export function drawsStroke(tool: MarkupTool): tool is Extract<MarkupTool, 'pen' | 'highlighter' | 'arrow' | 'ellipse'> {
  return tool === 'pen' || tool === 'highlighter' || tool === 'arrow' || tool === 'ellipse';
}

/** The pen's width at factor 1 on a list: 1/250 of the image's longer side (T21), 4 with no list. */
export function baseLineWidth(list: Pick<StrokeList, 'width' | 'height'> | null): number {
  return list ? Math.max(list.width, list.height) / 250 : 4;
}

/** The width a stroke of `tool` is drawn at: the base × the chosen factor, × 4 for the highlighter (as the plan). */
export function strokeWidth(tool: MarkupTool, base: number, factor: number): number {
  return base * factor * (tool === 'highlighter' ? 4 : 1);
}

/**
 * Recolour the topmost stroke under a point (image pixels, `tolerance` in the same): the list with
 * that stroke in `color`, or the same list when none is there or it already has the colour.
 */
export function recolorMarkupAt(list: StrokeList, p: StrokePoint, tolerance: number, color: string): StrokeList {
  const hit = strokeAt(list, p.x, p.y, tolerance);
  if (!hit || hit.color === color) return list;
  return withStrokeColor(list, hit.id, color);
}
