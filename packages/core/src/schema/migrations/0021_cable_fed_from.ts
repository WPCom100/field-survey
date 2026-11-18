/**
 * T205 (D300 (5), D307): `cable.fed_from` — where a power feed is fed from, typed on survey as
 * the surveyor reads it (panel and circuit, e.g. `LP-2A / 14`). Null until surveyed, so no row is
 * rewritten here: a fresh iPad rebuilds the table from ops and must read the same. Frozen.
 */
export const statements: readonly string[] = [
  `ALTER TABLE cable ADD COLUMN fed_from TEXT`,
];
