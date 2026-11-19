/**
 * Read model of the connection end editor (T22, Phase 3 §4.5): one cable with both of its ends
 * stacked — the end the editor was opened on first — each with its endpoint (a device, possibly
 * on another level, or a placeholder), From/To text (D32), status, note and who surveyed it; plus
 * the riser label check. No React or Expo imports: runs in Node.
 */

import { displayNumber, reviewFields, riserCheck, type RiserCheck, type Store } from '@field-survey/core';
import { PANIC_CODE, cableCodes, fedFromEnd, isSingleRowCode, loadRuleParams, takesFedFrom } from '@field-survey/rules';

import { draftEndLabel, loadDraftEndLabels, waitsForDraft } from '../cables/draftEnds';
import type { CardPhoto, JumpTarget } from '../card/model';
import { loadDeviceTypes, roleOfDevice } from '../library/neuron';
import { panicInputEnds } from './panic';
import { photoStrip } from '../photo/links';
import { chipsFor, loadChipRows } from '../suggestions/model';

// The riser matcher lives in core since T34 (the rule engine's R2b uses the same one).
export { riserCheck, type RiserCheck };

/**
 * The codes a connection may change to (T204): the project's codes of its own row kind — a
 * single-row cable (`P`, `0-10V`, a power feed, Unison since T208) among the single-row codes,
 * any other among the others — so a code change never turns one Connections row into two or back
 * (its ends' numbers stay as they are). Its own code is always among them: a two-row `U` pair
 * stored before T208 (the master's bus rows, D302) still lists `U`.
 */
export function connectionCodeChoices(codes: readonly string[], singleRow: boolean, current: string | null = null): string[] {
  return codes.filter((c) => c === current || isSingleRowCode(c) === singleRow);
}

/** Chips under an end's note until T40 brings the project's `connection_note` vocabulary (CLAUDE.md §3). */
export const CONNECTION_PHRASES: readonly string[] = [
  'Not run',
  'Run, not terminated',
  'Run, not terminated; no term kit',
  'Not surveyed',
  'Waiting on DMX Termination Kits',
  'Reterminated - all good',
  'Land 0-10V control wiring',
  'Lands in ERP; needs to be run down to the NSPS below it',
];

export const CABLE_NAME: Readonly<Record<string, string>> = {
  X: 'DMX',
  N: 'network',
  NG: 'network + ground',
  U: 'Unison',
  F: 'fiber',
  P: 'panic',
  UV: 'UHCI-WM partition sensor',
  '0-10V': '0-10V',
  '120V': '120V',
  '277V': '277V',
  '208V': '208V',
  D: 'DALI',
};

export type EndEndpoint =
  | { kind: 'device'; deviceId: string; label: string; model: string | null; levelId: string; levelCode: string | null; deleted: boolean }
  | { kind: 'placeholder'; label: string }
  /** Waits for its draft device to be placed (D235): `Equipment Rack 18U (draft on 06M, not placed yet)`. */
  | { kind: 'draft'; draftId: string; label: string }
  | { kind: 'none' };

export type EndView = {
  id: string;
  side: 'A' | 'B';
  /** `C-07`, or `NEW` until the server numbers it. */
  label: string;
  levelId: string | null;
  levelCode: string | null;
  endpoint: EndEndpoint;
  fromText: string | null;
  toText: string | null;
  status: string | null;
  note: string | null;
  surveyedBy: string | null;
  surveyedAt: string | null;
  statusSource: string | null;
  deleted: boolean;
  /** Fields with an open review item / an unsynced op of this iPad. */
  inReview: ReadonlySet<string>;
  pending: ReadonlySet<string>;
  /** Where "Jump to" goes: the endpoint device (same level → select, else open its level). */
  jump: JumpTarget | null;
  /** Photos linked to this end (D128), with their other links named. */
  photos: CardPhoto[];
};

export type CableView = {
  id: string;
  code: string | null;
  qty: number | null;
  singleRow: boolean;
  riserToLabel: string | null;
  vertical: string | null;
  deleted: boolean;
  /** Why it was deleted (T138: ⋯ → Delete… asks). */
  deleteReason: string | null;
  /**
   * Termination kits (T103, D213): this cable's own setting (null = its code's), what its code
   * says (the project's `R4b.kit`), and the result.
   */
  termKit: { own: boolean | null; code: boolean; takes: boolean };
  /** The codes this connection may change to (T204, `connectionCodeChoices`): the project's codes of its row kind. */
  codeChoices: string[];
  /**
   * Fed from (T205, D300 (5), D307): where a power feed is fed from, typed on survey (`LP-2A / 14`).
   * `applies` when the cable carries one (`takesFedFrom`: a feed, not a panel's load circuit); the
   * editor shows it under the From of `endId` (`fedFromEnd`: the device end) while it applies or
   * holds a value. `chips`: the Fed from values on the project's other feeds, this level's first.
   */
  fedFrom: FedFromView;
  /**
   * A panic input's source (T206, D300 (6)): on a `P` cable whose one device end is no EBDK, the
   * end naming where its panic comes from (`endId`) and the project's EBDKs it may be — the device
   * end's level first. The editor offers them beside the placeholders; null on any other cable.
   */
  panicSource: PanicSourceView | null;
  /** The end the editor was opened on, then the other (or null when the cable has one end). */
  ends: [EndView, EndView | null];
  riser: RiserCheck;
  /** Chips under a Note: the library's for the cable code (T99), then the project's `connection_note` list, else `CONNECTION_PHRASES`. */
  phrases: readonly string[];
};

export type PanicSourceView = {
  endId: string;
  /** `06M-03 EBDK`, with its level code; `current` = the source now. */
  ebdks: { id: string; label: string; levelCode: string | null; current: boolean }[];
};

export type FedFromView = {
  value: string | null;
  applies: boolean;
  endId: string | null;
  inReview: boolean;
  pending: boolean;
  chips: string[];
};

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

async function endView(store: Store, e: Row, fromDeviceLevel: string | null): Promise<EndView> {
  const id = String(e.id);
  let endpoint: EndEndpoint = { kind: 'none' };
  let jump: JumpTarget | null = null;
  const levelId = str(e.level_id);
  let levelCode: string | null = null;
  if (str(e.device_id)) {
    const d = await store.get<Row>('device', String(e.device_id));
    if (d) {
      const lv = await store.get<Row>('level', String(d.level_id));
      const code = lv ? String(lv.level) : null;
      const label = displayNumber('device', d, code);
      endpoint = {
        kind: 'device',
        deviceId: String(d.id),
        label,
        model: [str(d.device), str(d.type)].filter(Boolean).join(' ') || str(d.category),
        levelId: String(d.level_id),
        levelCode: code,
        deleted: !!d.deleted_at,
      };
      levelCode = code;
      if (!d.deleted_at) {
        jump = { deviceId: String(d.id), levelId: String(d.level_id), label, sameLevel: d.level_id === fromDeviceLevel };
      }
    }
  } else if (str(e.placeholder_id)) {
    const p = await store.get<Row>('placeholder', String(e.placeholder_id));
    endpoint = { kind: 'placeholder', label: p ? String(p.label) : '(placeholder)' };
  } else if (waitsForDraft(e)) {
    const draftId = String(e.draft_device_id);
    endpoint = { kind: 'draft', draftId, label: (await loadDraftEndLabels(store, [e])).get(draftId) ?? draftEndLabel(undefined, null) };
  }
  if (!levelCode && levelId) {
    const lv = await store.get<Row>('level', levelId);
    levelCode = lv ? String(lv.level) : null;
  }
  const ops = await store.opsFor(id);
  return {
    id,
    side: e.side === 'B' ? 'B' : 'A',
    label: displayNumber('cable_end', e),
    levelId: levelId ?? (endpoint.kind === 'device' ? endpoint.levelId : null),
    levelCode,
    endpoint,
    fromText: str(e.from_text),
    toText: str(e.to_text),
    status: str(e.status),
    note: str(e.note),
    surveyedBy: str(e.surveyed_by_id),
    surveyedAt: str(e.surveyed_at),
    statusSource: str(e.status_source),
    deleted: !!e.deleted_at,
    inReview: new Set(Object.keys(await reviewFields(store, id))),
    pending: new Set(ops.filter((o) => o.state === 'pending' && o.field).map((o) => o.field!)),
    jump,
    photos: await photoStrip(store, { kind: 'cable_end', id }),
  };
}

/** The cable of `endId` with both ends, this one first; null when the end is not on this iPad. */
export async function loadCableEnds(store: Store, endId: string): Promise<CableView | null> {
  const self = await store.get<Row>('cable_end', endId);
  if (!self) return null;
  const cable = await store.get<Row>('cable', String(self.cable_id));
  if (!cable) return null;
  const others = await store.list<Row>('cable_end', {
    where: 'cable_id = ? AND id <> ? AND deleted_at IS NULL',
    params: [String(self.cable_id), endId],
    orderBy: 'side, id',
  });
  const selfDevice = str(self.device_id) ? await store.get<Row>('device', String(self.device_id)) : null;
  const fromLevel = selfDevice ? String(selfDevice.level_id) : str(self.level_id);
  const mine = await endView(store, self, fromLevel);
  const other = others[0] ? await endView(store, others[0], fromLevel) : null;

  const project = String(cable.project_id);
  const fedFrom = await fedFromView(store, cable, [self, ...others]);
  const panicSource = await panicSourceView(store, cable, [self, ...others]);
  const ruleParams = await loadRuleParams(store, project);
  const codeKits = ruleParams.flagCode('R4b', 'kit', str(cable.cable));
  const ownKits = cable.term_kit == null ? null : !!cable.term_kit;
  const vocabRows = await store.list<Row>('vocab', {
    where: `project_id = ? AND list = 'connection_note' AND canonical_of_id IS NULL`,
    params: [project],
    orderBy: 'id',
  });
  return {
    id: String(cable.id),
    code: str(cable.cable),
    qty: num(cable.qty),
    singleRow: !!cable.single_row,
    riserToLabel: str(cable.riser_to_label),
    vertical: str(cable.vertical),
    deleted: !!cable.deleted_at,
    deleteReason: str(cable.delete_reason),
    termKit: { own: ownKits, code: codeKits, takes: ownKits ?? codeKits },
    codeChoices: connectionCodeChoices(cableCodes(ruleParams), !!cable.single_row, str(cable.cable)),
    fedFrom,
    panicSource,
    ends: [mine, other],
    // The riser governs the cable's To (R2): the A end's To text, else whichever end has one.
    riser: riserCheck(str(cable.riser_to_label), [mine, other].find((e) => e?.side === 'A' && e.toText)?.toText ?? mine.toText ?? other?.toText ?? null),
    // the cable code's suggestion chips first (T99, D174 (2)), then the project's list; the
    // "; no term kit" Note only on a cable that takes kits (T118, D213)
    phrases: chipsFor(await loadChipRows(store), { codes: [str(cable.cable)], params: ruleParams, termKit: ownKits }, 'connection_note', vocabRows.length ? vocabRows.map((v) => String(v.value)) : CONNECTION_PHRASES),
  };
}

/**
 * A panic input's source end and the EBDKs it may be (T206): null unless the cable is a `P` run
 * whose one device end is no EBDK (`panicInputEnds`). The project's live devices of role `ebdk`,
 * those on the device end's level first, then by level and ID.
 */
async function panicSourceView(store: Store, cable: Row, ends: readonly Row[]): Promise<PanicSourceView | null> {
  if (str(cable.cable) !== PANIC_CODE || cable.deleted_at) return null;
  const types = await loadDeviceTypes(store);
  const devices = new Map<string, Row>();
  for (const e of ends) {
    const d = str(e.device_id) ? await store.get<Row>('device', String(e.device_id)) : null;
    if (d) devices.set(String(d.id), d);
  }
  const input = panicInputEnds(PANIC_CODE, ends, (id) => (devices.has(id) ? roleOfDevice(types, devices.get(id)!) : null));
  if (!input?.sourceEnd) return null;
  const here = str(devices.get(String(input.deviceEnd.device_id))?.level_id);
  const rows = await store.db.query<Row>(
    `SELECT d.*, l.level AS level_code, l.floor_order AS level_sort FROM device d JOIN level l ON l.id = d.level_id
      WHERE l.project_id = ? AND d.deleted_at IS NULL AND l.deleted_at IS NULL`,
    [String(cable.project_id)],
  );
  const current = str(input.sourceEnd.device_id);
  const ebdks = rows
    .filter((d) => roleOfDevice(types, d) === 'ebdk')
    .sort((a, b) => Number(b.level_id === here) - Number(a.level_id === here) || (Number(a.level_sort ?? 0) - Number(b.level_sort ?? 0)) || String(a.level_code).localeCompare(String(b.level_code)) || String(a.display_id ?? '').localeCompare(String(b.display_id ?? '')))
    .map((d) => {
      const id = displayNumber('device', d, str(d.level_code));
      const name = str(d.panel_name) ?? str(d.device);
      return { id: String(d.id), label: name && name !== id ? `${id} ${name}` : id, levelCode: str(d.level_code), current: String(d.id) === current };
    });
  return { endId: String(input.sourceEnd.id), ebdks };
}

/**
 * The cable's Fed from as the editor shows it (T205, D307): its value, whether the cable carries
 * one (a feed code with no end on a `fixtures` / `fixture_run` placeholder), the end it sits under,
 * its review / unsynced marks, and the values already typed on the project's other live feeds —
 * the ones whose device end is on this end's level first, then by how often, then A–Z.
 */
async function fedFromView(store: Store, cable: Row, ends: readonly Row[]): Promise<FedFromView> {
  const id = String(cable.id);
  const kinds: (string | null)[] = [];
  for (const e of ends) {
    if (!str(e.placeholder_id)) continue;
    const p = await store.get<Row>('placeholder', String(e.placeholder_id));
    kinds.push(p ? str(p.kind) : null);
  }
  const value = str(cable.fed_from);
  const applies = takesFedFrom(str(cable.cable), kinds);
  const at = fedFromEnd(ends.map((e) => ({ side: String(e.side), device_id: str(e.device_id), id: String(e.id), level_id: str(e.level_id) })));
  const ops = await store.opsFor(id);
  const rows =
    applies || value
      ? await store.db.query<{ v: string; here: number; n: number }>(
          `SELECT c.fed_from AS v, MAX(CASE WHEN e.level_id = ? THEN 1 ELSE 0 END) AS here, COUNT(DISTINCT c.id) AS n
             FROM cable c JOIN cable_end e ON e.cable_id = c.id AND e.deleted_at IS NULL AND e.device_id IS NOT NULL
            WHERE c.project_id = ? AND c.deleted_at IS NULL AND c.id <> ? AND c.fed_from IS NOT NULL AND trim(c.fed_from) <> ''
            GROUP BY c.fed_from ORDER BY here DESC, n DESC, v`,
          [at?.level_id ?? '', String(cable.project_id), id],
        )
      : [];
  return {
    value,
    applies,
    endId: at?.id ?? null,
    inReview: 'fed_from' in (await reviewFields(store, id)),
    pending: ops.some((o) => o.state === 'pending' && o.field === 'fed_from'),
    chips: rows.map((r) => r.v).filter((v) => v !== value),
  };
}
