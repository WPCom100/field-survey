/**
 * T208 (D314): `level.unison_host_id` — the device a level's stations and sensors run their
 * Unison to (an NSPS, a rack, a P-ACP …, on this level or another), as a person picked it: the
 * answer for a level whose riser shows no landing, and the correction of one it shows wrong.
 * Null = read the riser's landing (`source_ref.unison`, T211). No row is rewritten here: a fresh
 * iPad rebuilds the table from ops and must read the same. Frozen.
 */
export const statements: readonly string[] = [
  `ALTER TABLE level ADD COLUMN unison_host_id TEXT`,
];
