/**
 * T223 (D329): `device.unison_host_id` — the device a station's or sensor's own Unison run goes
 * to, as a person picked it on that device's card: the answer for a device whose area the riser
 * shows no landing for, and the correction of the one it shows. Null = read the riser's landing of
 * the device's own cell, else its level's host (`level.unison_host_id`, T208). No row is rewritten
 * here: a fresh iPad rebuilds the table from ops and must read the same. Frozen.
 */
export const statements: readonly string[] = [
  `ALTER TABLE device ADD COLUMN unison_host_id TEXT`,
];
