/**
 * Read model of the device card (T20, Phase 3 §4.3): one device with its accessories, photos,
 * connections, punch items, missing parts, rule drafts, open findings and history. Reads only
 * (writes go through `actions.ts` → `Editor`); no React or Expo imports, so it runs in Node.
 */

import { defaultDeviceText, displayNumber, isNew, reviewFields, type Role, type StoredOp, type Store } from '@field-survey/core';
import { BUS_ROLES, DEFAULT_PARAMS, UNISON_HOST_ROLES, cableTitle, deviceFromText, editableKeys, fillLibraryCable, isUnisonFarEnd, loadRuleParams, parseLibraryAccessories, type DeviceCables, type LibraryCable, type RuleParams } from '@field-survey/rules';

import { loadDraftEndLabels, waitsForDraft } from '../cables/draftEnds';
import { cablesFor, codesOfDevice, deviceAddressNeeds, loadDeviceTypes, roleOfDevice, typeOf } from '../library/neuron';
import { photoStrip } from '../photo/links';
import { baselineEvents, type BaselineEvent } from '../setup/lock';
import { chipsFor, loadChipRows } from '../suggestions/model';

/** Seed of the device-note chips until T40 puts the project's `vocab` lists on the iPad (CLAUDE.md §3). */
export const STANDARD_PHRASES: readonly string[] = [
  'Not run',
  'Run, not terminated',
  'Run, not terminated; no term kit',
  'Not surveyed',
  'Waiting on DMX Termination Kits',
  'Need to be ordered',
  'Confirm whether on site',
  'Confirm whether on site (provided in box)',
  'Replace wire nuts with Wagos (provided in box)',
  'Re-pull correct wire type (Belden 8471) and re-terminate with Wagos (provided in box); provide ground',
  'Not installed: install P-NSPS-D and land 120V and Unison wire',
  'Missing all Device Neuron IDs',
  'Lands in ERP; needs to be run down to the NSPS below it',
  'Reterminated - all good',
  'Empty box on wall.',
  'Land 0-10V control wiring',
];

/** Master column names for the device's op fields (D76 maps them to snake_case). */
export const FIELD_LABEL: Readonly<Record<string, string>> = {
  display_id: 'ID',
  category: 'Category',
  device: 'Device',
  type: 'Type',
  room_location: 'Room / Location',
  drawing_position: 'Drawing Position',
  status: 'Status',
  notes: 'Notes',
  pin: 'Pin',
  neuron_id: 'Neuron ID',
  neuron_method: 'Neuron ID method',
  neuron_evidence_photo_id: 'Neuron ID evidence',
  ip_address: 'IP address',
  dmx_address: 'DMX address',
  origin: 'Origin',
  found_on_site: 'Found on site',
  panel_name: 'Panel name',
  library_type_id: 'Library type',
  level_id: 'Level',
};

export type CardDevice = {
  id: string;
  projectId: string;
  levelId: string;
  levelCode: string;
  /** `06M-04`, `01-S15`, or `06M-?` while the server has not numbered it (D93). */
  label: string;
  isNew: boolean;
  category: string | null;
  device: string | null;
  type: string | null;
  room: string | null;
  drawingPosition: string | null;
  status: string | null;
  notes: string | null;
  pin: { sheet: string; x: number; y: number } | null;
  neuronId: string | null;
  neuronMethod: string | null;
  /** T146 (D245, D246): an IPv4 dotted quad, no subnet; `<universe>/<address>`. */
  ipAddress: string | null;
  dmxAddress: string | null;
  /**
   * Which addresses the device needs, by its type's flags, else by the wires it gets (T68 / D185,
   * T146 / D245); the card hides a section whose address is neither needed nor captured.
   */
  needsNeuronId: boolean;
  needsIpAddress: boolean;
  needsDmxAddress: boolean;
  fieldAddition: boolean;
  /** Placed from a draft (T46): Put back in the unplaced list deletes it (T139). */
  placedFromDraft: boolean;
  deleted: boolean;
  deleteReason: string | null;
};

export type CardAccessory = {
  id: string;
  model: string;
  expected: number | null;
  found: number | null;
  notes: string | null;
  /** Found fewer than expected (the D52 lint, shown before the rule engine exists). */
  short: boolean;
};

export type CardPhoto = {
  id: string;
  /** Photo number or `NEW`. */
  label: string;
  thumb: string | null;
  image: string | null;
  markup: string | null;
  subject: string | null;
  /** Some of its bytes (image, thumbnail, markup) are still on this iPad only (`📷 waiting`, as the queue counts). */
  waiting: boolean;
};

/**
 * An optional cable the device may take and lacks: the greyed "+ add N → switch" row (T105, Phase
 * 3 §10) — its type's, or one an accessory it carries adds (T199, D288).
 */
export type CardCableOffer = {
  /** Stable React key: `<code>#<n>`. */
  key: string;
  /** `N → switch`. */
  title: string;
  /** The run with its empty texts filled from the per-code settings (`R2g.*`), as R2g's drafts are. */
  cable: LibraryCable;
  /** The accessory that adds it (`ERP-FT-LVD`); null = the device's own type. */
  via: string | null;
};

/** An accessory group of the type (D197 (4)): "one of these back boxes", "two ERn modules". */
export type AccessoryGroup = { label: string; min: number; max: number | null };

/** An optional accessory of the device's type it has no row for: "+ add <model>" (T105), with its group (T113). */
export type CardAccessoryOffer = { model: string; expected: number | null; group: AccessoryGroup | null };

/**
 * The card's "+ add" rows gathered for display (T113): an ungrouped offer is a block of its own
 * (the D52 NSPS power supply keeps its row), a group's offers share one block under the group's
 * label, in the type's slot order. `found` = what the device's rows of the group's
 * members count (null while none is counted); `members` = every model of the group on the type.
 */
export type CardAccessoryOfferBlock = { group: AccessoryGroup | null; members: string[]; found: number | null; offers: CardAccessoryOffer[] };

export type JumpTarget = { deviceId: string; levelId: string; label: string; sameLevel: boolean };

export type CardConnection = {
  /** The cable end on this device. */
  id: string;
  /** Its cable, which ⋯ → Delete… removes with both ends (T138). */
  cableId: string;
  /** `C-07` or `NEW`. */
  label: string;
  cable: string | null;
  /** Stored To text (D32), else the far end's label. */
  to: string;
  status: string | null;
  note: string | null;
  statusSource: string | null;
  singleRow: boolean;
  /** The far end's device, when it is one (placeholders have nowhere to jump). */
  jump: JumpTarget | null;
  /** The far end waits for its draft device to be placed (D235): `Equipment Rack 18U (draft on 06M, not placed yet)`. */
  farDraft: string | null;
};

export type CardPunch = {
  id: string;
  label: string;
  /** The Punch List's Device text, derived from this device (D148): what the export writes. */
  deviceText: string | null;
  item: string;
  type: string | null;
  owner: string | null;
  tracking: string;
  notes: string | null;
  open: boolean;
};

export type CardPart = {
  id: string;
  label: string;
  part: string;
  qty: number | null;
  owner: string | null;
  partStatus: string;
  notes: string | null;
  /** `#4` (punch), `C-07` (end), `device`: the generated Source column. */
  sources: string[];
};

/** A rule proposal on this device or one of its ends (`DRAFT ⚑ R3a`). */
export type CardDraft = {
  id: string;
  ruleId: string;
  kind: string;
  /** The proposal's subject entity (the device, an end, a numbering group…). */
  subjectId: string | null;
  title: string;
  sub: string;
  why: string | null;
  /** The proposal payload; `editable` names the keys the Edit form offers (T33). */
  payload: Record<string, unknown>;
  editable: string[];
  /** Chips under an editable field of the Edit form (T99): a punch draft's `item`, a part draft's `part`. */
  chips?: Readonly<Record<string, readonly string[]>>;
};

/** A proposal row as the card's draft row (also the Lint view's drafts without a device, T100). */
export function cardDraftOf(p: Row): CardDraft {
  const pl = p.payload && typeof p.payload === 'object' ? (p.payload as Row) : {};
  return {
    id: String(p.id),
    ruleId: String(p.rule_id),
    kind: String(p.kind),
    subjectId: p.subject && typeof p.subject === 'object' ? str((p.subject as Row).entity_id) : null,
    title: p.kind === 'cable' ? cableDraftTitle(pl) : (str(pl.item) ?? str(pl.part) ?? str(pl.text) ?? str(pl.now) ?? String(p.kind)),
    sub: [p.kind === 'part' ? 'part' : p.kind === 'cable' ? 'cable' : str(pl.type), str(pl.owner), str(pl.part_status) ?? str(pl.tracking_status)].filter(Boolean).join(' · '),
    why: str(pl.why),
    payload: pl,
    editable: editableKeys(p.kind as Parameters<typeof editableKeys>[0], pl),
  };
}

export type CardFinding = { id: string; lintId: string; message: string };

/** The lint that asks for one device's Unison host (R2e on a level with several, T223). */
export const UNISON_HOST_LINT = 'lint.unison_host';

/** A device a station's or sensor's Unison can be set to land on: `02-04 DIN28 Area 46`. */
export type CardUnisonHost = { id: string; label: string; sameLevel: boolean };

/**
 * The card's Unison host row (T223, D329), on a station or sensor, a device asked for its host,
 * or one that has a pick: the device picked on this card (`device.unison_host_id`) — null = the
 * rules read the riser's landing of its own chain, else its level's host — and the project's
 * NSPS, racks and DIN boxes to pick from, this level's first.
 */
export type CardUnison = { picked: CardUnisonHost | null; asked: boolean; choices: CardUnisonHost[] };

export type HistoryEntry = {
  opId: string;
  at: string;
  userId: string;
  /** Field label, or `(row added)` / `Deleted` / `Restored` / `ID assigned`. */
  what: string;
  was: string | null;
  now: string | null;
  changeType: string;
  reason: string | null;
  pending: boolean;
  inReview: boolean;
  /**
   * A connection's delete / restore line (T138): its cable, and whether this line offers
   * Restore… (the cable's latest delete while it is still deleted).
   */
  cable?: { id: string; restorable: boolean };
};

export type DeviceCard = {
  device: CardDevice;
  accessories: CardAccessory[];
  photos: CardPhoto[];
  photosWaiting: number;
  connections: CardConnection[];
  /** The type's optional cables the device lacks (none for a deleted device or a rejected type). */
  cableOffers: CardCableOffer[];
  /** The type's optional accessories the device has no row for. */
  accessoryOffers: CardAccessoryOffer[];
  /** The same offers in blocks by the type's accessory groups (T113). */
  accessoryOfferGroups: CardAccessoryOfferBlock[];
  punch: CardPunch[];
  parts: CardPart[];
  drafts: CardDraft[];
  findings: CardFinding[];
  /** The Unison host row; null on a device that runs no Unison of its own (T223). */
  unison: CardUnison | null;
  history: HistoryEntry[];
  /** Fields with an open review item (IN REVIEW outline). */
  inReview: ReadonlySet<string>;
  /** Fields with an unsynced op of this iPad (per-field dot, Phase 3 §13). */
  pending: ReadonlySet<string>;
  /**
   * Chips under Notes (D174 (2)): the library's for the device's type, then for its category
   * (T99), then the project's `device_note` vocabulary, else `STANDARD_PHRASES`.
   */
  phrases: readonly string[];
  /** Chips under Type (T104): the project's `type` vocabulary. */
  typeChips: readonly string[];
};

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Numbered rows first by number, `NEW` (no number yet) last. */
function byNumber(a: Row, b: Row): number {
  const na = num(a.number);
  const nb = num(b.number);
  if (na === null || nb === null) return Number(na === null) - Number(nb === null) || String(a.id).localeCompare(String(b.id));
  return na - nb;
}

function inList(ids: readonly string[]): string {
  return ids.map(() => '?').join(',');
}

async function levelCodes(store: Store, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const want = [...new Set(ids)];
  if (!want.length) return out;
  for (const r of await store.db.query<{ id: string; level: string }>(`SELECT id, level FROM level WHERE id IN (${inList(want)})`, want)) {
    out.set(r.id, r.level);
  }
  return out;
}

/** A value as the history shows it: `(blank)` for empty, pins as coordinates. */
export function formatValue(field: string | null, v: unknown): string {
  if (v === null || v === undefined || v === '') return '(blank)';
  if (field === 'pin' && typeof v === 'object') {
    const p = v as Row;
    return num(p.x) !== null && num(p.y) !== null ? `(${Math.round(Number(p.x))}, ${Math.round(Number(p.y))})` : '(blank)';
  }
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** One op of the device's log as a history line (D51: creates read `(row added)`). */
export function historyEntry(op: StoredOp): HistoryEntry {
  const base = {
    opId: op.op_id,
    at: op.client_ts,
    userId: op.user_id,
    changeType: op.change_type,
    reason: op.reason,
    pending: op.state === 'pending',
    inReview: op.state === 'review',
    was: null,
    now: null,
  };
  switch (op.kind) {
    case 'create':
      return { ...base, what: '(row added)' };
    case 'delete':
      return { ...base, what: 'Deleted' };
    case 'restore':
      return { ...base, what: 'Restored' };
    case 'assign':
      return { ...base, what: 'ID assigned', now: formatValue(op.field, op.now) };
    default:
      return {
        ...base,
        what: FIELD_LABEL[op.field ?? ''] ?? op.field ?? op.kind,
        was: formatValue(op.field, op.was),
        now: formatValue(op.field, op.now),
      };
  }
}

/**
 * The level's baseline lock and unlock events as History lines (T47, D164), each placed before the
 * first older entry: what follows a "Baseline locked" line is the change log R6 asks for.
 */
export function withBaselineEvents(history: HistoryEntry[], events: BaselineEvent[], levelCode: string): HistoryEntry[] {
  const out = [...history];
  for (const e of events) {
    const line: HistoryEntry = {
      opId: e.opId,
      at: e.at,
      userId: e.userId,
      what: `${e.locked ? 'Baseline locked' : 'Baseline unlocked'} (${levelCode})`,
      was: null,
      now: null,
      changeType: 'Master edit',
      reason: e.reason,
      pending: e.pending,
      inReview: false,
    };
    insertByTime(out, line);
  }
  return out;
}

/** Puts a line before the first older entry of a newest-first history. */
function insertByTime(out: HistoryEntry[], line: HistoryEntry): void {
  const i = out.findIndex((h) => h.at < line.at);
  out.splice(i < 0 ? out.length : i, 0, line);
}

/**
 * The delete / restore ops of the device's cables as History lines (T138): `Connection deleted`
 * with what it was (`X C-03 → 06M-02`); the latest delete of a cable still deleted offers Restore….
 */
export function withCableEvents(history: HistoryEntry[], cables: readonly { id: string; title: string; deleted: boolean; ops: readonly StoredOp[] }[]): HistoryEntry[] {
  const out = [...history];
  for (const c of cables) {
    const events = c.ops.filter((o) => o.kind === 'delete' || o.kind === 'restore');
    const last = events.at(-1);
    for (const op of events) {
      insertByTime(out, {
        ...historyEntry(op),
        what: op.kind === 'delete' ? 'Connection deleted' : 'Connection restored',
        now: c.title,
        cable: { id: c.id, restorable: c.deleted && op === last && op.kind === 'delete' },
      });
    }
  }
  return out;
}

/** A `cable` draft as the card titles it: `120V → P-NSPS-D Power Supply` (its device end's To, else the far end's text). */
export function cableDraftTitle(payload: Row): string {
  const cable = payload.cable && typeof payload.cable === 'object' ? (payload.cable as Row) : {};
  const ends = Array.isArray(payload.ends) ? (payload.ends as Row[]) : [];
  return cableTitle(str(cable.cable), str(ends[0]?.to_text), str(ends[1]?.from_text));
}

const modelKey = (s: string) => s.replace(/\s+/g, '').toUpperCase();

type TypeLists = { state: string; default_cables?: unknown; optional_cables?: unknown; optional_accessories?: unknown };

/**
 * The optional cables a device with runs of `codes` lacks, out of `plan` — its cables as the
 * Library gives them (`cablesFor`: its type's and its carried accessories', T199, D288) — each
 * offered once the runs before it of its code exist: the required runs come first (R2g drafts them,
 * and an optional 120V added in their place would satisfy that draft with the wrong texts), then
 * the optional ones in order, a draft type's rows among them (offered, never drafted, D288 (2)).
 * A run only an accessory the device does not carry would give is not offered (D288 (4)); every
 * row counts, whatever its code (T196, D287 (5)). The texts a row leaves empty come from the
 * per-code settings, by the device's `role` for a power feed, To the device itself without one
 * (`fillLibraryCable`, T204).
 */
export function optionalCableOffers(
  plan: Pick<DeviceCables<unknown>, 'required' | 'optional'> | null,
  codes: readonly (string | null)[],
  role: Role = 'other',
  params: RuleParams = DEFAULT_PARAMS,
  deviceText: string | null = null,
): CardCableOffer[] {
  if (!plan) return [];
  const have = new Map<string, number>();
  for (const c of codes) if (c) have.set(c, (have.get(c) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const r of plan.required) seen.set(r.cable.code, (seen.get(r.cable.code) ?? 0) + 1);
  const out: CardCableOffer[] = [];
  for (const r of plan.optional) {
    const code = r.cable.code;
    const n = seen.get(code) ?? 0;
    seen.set(code, n + 1);
    if ((have.get(code) ?? 0) !== n) continue; // already there, or an earlier run of the code is missing
    const { cable } = fillLibraryCable(r.cable, role, params, deviceText);
    out.push({ key: `${code}#${n + 1}`, title: cableTitle(cable.code, cable.to, cable.far), cable, via: r.via });
  }
  return out;
}

/** The optional accessories of `type` with no row among `models` (compared without spaces or case). */
export function optionalAccessoryOffers(type: TypeLists | null, models: readonly string[]): CardAccessoryOffer[] {
  if (!type || type.state === 'rejected') return [];
  const have = new Set(models.map(modelKey));
  return parseLibraryAccessories(type.optional_accessories)
    .filter((a) => !have.has(modelKey(a.model)))
    .map((a) => ({ model: a.model, expected: a.expected_qty, group: a.group ?? null }));
}

/**
 * Whether the device carries an accessory (T201, D300 (11)): a row, or a slot of its type with an
 * expected quantity ≥ 1 of its own (counted with no row, as `cablesOfDevice` counts it — D288).
 * The card's Accessories section starts open when it does and folded when it carries none.
 */
export function carriesAccessories(card: Pick<DeviceCard, 'accessories' | 'accessoryOffers'>): boolean {
  return card.accessories.length > 0 || card.accessoryOffers.some((o) => (o.expected ?? 0) >= 1);
}

const groupKey = (g: AccessoryGroup) => JSON.stringify([g.label, g.min, g.max]);

/** `offers` in blocks by group (see `CardAccessoryOfferBlock`); `rows` = the device's accessories. */
export function accessoryOfferBlocks(
  type: TypeLists | null,
  offers: readonly CardAccessoryOffer[],
  rows: readonly Pick<CardAccessory, 'model' | 'found'>[],
): CardAccessoryOfferBlock[] {
  const slots = type ? parseLibraryAccessories(type.optional_accessories) : [];
  const out: CardAccessoryOfferBlock[] = [];
  const byGroup = new Map<string, CardAccessoryOfferBlock>();
  for (const o of offers) {
    if (!o.group) {
      out.push({ group: null, members: [o.model], found: null, offers: [o] });
      continue;
    }
    const k = groupKey(o.group);
    let block = byGroup.get(k);
    if (!block) {
      const members = [...new Map(slots.filter((a) => a.group && groupKey(a.group) === k).map((a) => [modelKey(a.model), a.model])).values()];
      const keys = new Set(members.map(modelKey));
      const counted = rows.filter((r) => keys.has(modelKey(r.model)) && r.found !== null);
      block = { group: o.group, members, found: counted.length ? counted.reduce((n, r) => n + (r.found ?? 0), 0) : null, offers: [] };
      byGroup.set(k, block);
      out.push(block);
    }
    block.offers.push(o);
  }
  // In the type's slot order, so a block does not move when one of its members is added.
  const first = (b: CardAccessoryOfferBlock) => {
    const keys = new Set(b.members.map(modelKey));
    const i = slots.findIndex((a) => keys.has(modelKey(a.model)));
    return i < 0 ? slots.length : i;
  };
  return out.map((b, i) => ({ b, i, at: first(b) })).sort((x, y) => x.at - y.at || x.i - y.i).map((x) => x.b);
}

/** `ERn Modules · needs 2 · found 1` for a block's head. */
export function accessoryGroupLine(block: Pick<CardAccessoryOfferBlock, 'group' | 'found'>): string | null {
  const g = block.group;
  if (!g) return null;
  const need = g.max === null ? `at least ${g.min}` : g.min === g.max ? `${g.min}` : `${g.min} to ${g.max}`;
  return `${g.label} · needs ${need}${block.found !== null ? ` · found ${block.found}` : ''}`;
}

/** Everything the card shows for one device; null when the device is not on this iPad. */
export async function loadDeviceCard(store: Store, deviceId: string): Promise<DeviceCard | null> {
  const d = await store.get<Row>('device', deviceId);
  if (!d) return null;
  const level = await store.get<Row>('level', String(d.level_id));
  if (!level) return null;
  const levelCode = String(level.level);
  const projectId = String(level.project_id);
  const pinRow = d.pin && typeof d.pin === 'object' ? (d.pin as Row) : null;
  const types = await loadDeviceTypes(store);
  const type = d.deleted_at ? null : typeOf(types, d);
  const ruleParams = await loadRuleParams(store, projectId);
  const accessoryRows = await store.list<Row>('accessory', { where: 'device_id = ?', params: [deviceId], orderBy: 'model, id' });
  // what the device carries (T199, D288): its accessory rows, a forced slot of its type with none
  const carriedRows = accessoryRows.map((a) => ({ model: str(a.model), expected_qty: num(a.expected_qty), found_qty: num(a.found_qty) }));
  const needs = deviceAddressNeeds(types, d, await codesOfDevice(store, deviceId), ruleParams, carriedRows);

  const device: CardDevice = {
    id: deviceId,
    projectId,
    levelId: String(d.level_id),
    levelCode,
    label: displayNumber('device', d, levelCode),
    isNew: isNew('device', d),
    category: str(d.category),
    device: str(d.device),
    type: str(d.type),
    room: str(d.room_location),
    drawingPosition: str(d.drawing_position),
    status: str(d.status),
    notes: str(d.notes),
    pin:
      pinRow && str(pinRow.sheet) && num(pinRow.x) !== null && num(pinRow.y) !== null
        ? { sheet: String(pinRow.sheet), x: Number(pinRow.x), y: Number(pinRow.y) }
        : null,
    neuronId: str(d.neuron_id),
    neuronMethod: str(d.neuron_method),
    ipAddress: str(d.ip_address),
    dmxAddress: str(d.dmx_address),
    needsNeuronId: needs.neuron,
    needsIpAddress: needs.ip,
    needsDmxAddress: needs.dmx,
    fieldAddition: d.origin === 'field_addition',
    placedFromDraft: !!str(d.baseline_ref_id),
    deleted: !!d.deleted_at,
    deleteReason: str(d.delete_reason),
  };

  // --- accessories
  const accessories = accessoryRows.map(
    (a): CardAccessory => {
      const expected = num(a.expected_qty);
      const found = num(a.found_qty);
      return {
        id: String(a.id),
        model: str(a.model) ?? '(no model)',
        expected,
        found,
        notes: str(a.notes),
        short: expected !== null && found !== null && found < expected,
      };
    },
  );

  // --- photos taken from it or linked to it (D128), and which have not reached the server
  const photos = await photoStrip(store, { kind: 'device', id: deviceId });

  // --- connections: this device's ends, with the far end to jump to
  const ends = await store.list<Row>('cable_end', { where: 'device_id = ?', params: [deviceId] });
  const cableIds = [...new Set(ends.map((e) => String(e.cable_id)))];
  const cables = new Map<string, Row>();
  /** Every live end of those cables by `cable_id|side`: the far end is the other side. */
  const others = new Map<string, Row>();
  if (cableIds.length) {
    for (const c of await store.db.query<Row>(`SELECT * FROM cable WHERE id IN (${inList(cableIds)})`, cableIds)) cables.set(String(c.id), c);
    for (const e of await store.db.query<Row>(
      `SELECT * FROM cable_end WHERE deleted_at IS NULL AND cable_id IN (${inList(cableIds)})`,
      cableIds,
    )) {
      others.set(String(e.cable_id) + '|' + String(e.side), e);
    }
  }
  const farDeviceIds = [...others.values()].map((e) => str(e.device_id)).filter((s): s is string => !!s);
  const farDevices = new Map<string, Row>();
  if (farDeviceIds.length) {
    for (const r of await store.db.query<Row>(`SELECT * FROM device WHERE deleted_at IS NULL AND id IN (${inList(farDeviceIds)})`, farDeviceIds)) {
      farDevices.set(String(r.id), r);
    }
  }
  const farCodes = await levelCodes(store, [...farDevices.values()].map((r) => String(r.level_id)));
  const placeholderIds = [...others.values()].map((e) => str(e.placeholder_id)).filter((s): s is string => !!s);
  const placeholders = new Map<string, string>();
  if (placeholderIds.length) {
    for (const r of await store.db.query<{ id: string; label: string }>(
      `SELECT id, label FROM placeholder WHERE id IN (${inList(placeholderIds)})`,
      placeholderIds,
    )) {
      placeholders.set(r.id, r.label);
    }
  }

  const draftLabels = await loadDraftEndLabels(store, [...others.values()]);

  const connections: CardConnection[] = [];
  /** Every cable with an end here, deleted ones too, for the History's delete / restore lines (T138). */
  const cableLines: { id: string; title: string; deleted: boolean; ops: StoredOp[] }[] = [];
  for (const e of ends) {
    const cable = cables.get(String(e.cable_id));
    if (!cable) continue;
    const other = others.get(String(e.cable_id) + '|' + (e.side === 'A' ? 'B' : 'A')) ?? null;
    // the host's end of a station's or sensor's own Unison run is that device's connection, listed
    // there; the host's card shows its one generic row (T208, D314 (2))
    if (isUnisonFarEnd(cable, e, other)) continue;
    const far = other && str(other.device_id) ? (farDevices.get(String(other.device_id)) ?? null) : null;
    const farLabel = far ? displayNumber('device', far, farCodes.get(String(far.level_id)) ?? null) : null;
    const farDraft = waitsForDraft(other) ? (draftLabels.get(String(other!.draft_device_id)) ?? null) : null;
    const farPlaceholder = other && str(other.placeholder_id) ? (placeholders.get(String(other.placeholder_id)) ?? null) : null;
    const farText = farLabel ?? farPlaceholder ?? farDraft;
    const label = displayNumber('cable_end', e);
    const to = str(e.to_text) ?? farText ?? '(far end not set)';
    const cableOps = await store.opsFor(String(cable.id));
    if (cableOps.some((o) => o.kind === 'delete' || o.kind === 'restore')) {
      cableLines.push({ id: String(cable.id), title: `${str(cable.cable) ?? '?'} ${label} → ${to}`, deleted: !!cable.deleted_at, ops: cableOps });
    }
    if (cable.deleted_at) continue;
    connections.push({
      id: String(e.id),
      cableId: String(cable.id),
      label,
      cable: str(cable.cable),
      to,
      status: str(e.status),
      note: str(e.note),
      statusSource: str(e.status_source),
      singleRow: !!cable.single_row,
      jump:
        far && farLabel
          ? { deviceId: String(far.id), levelId: String(far.level_id), label: farLabel, sameLevel: far.level_id === d.level_id }
          : null,
      farDraft,
    });
  }
  connections.sort(
    (a, b) => Number(a.label === 'NEW') - Number(b.label === 'NEW') || a.label.localeCompare(b.label, 'en', { numeric: true }) || a.id.localeCompare(b.id),
  );

  const cableOffers = optionalCableOffers(d.deleted_at ? null : cablesFor(types, d, carriedRows), connections.map((c) => c.cable), roleOfDevice(types, d), ruleParams, deviceFromText(d as Parameters<typeof deviceFromText>[0]));
  const accessoryOffers = optionalAccessoryOffers(type, accessories.map((a) => a.model));
  const accessoryOfferGroups = accessoryOfferBlocks(type, accessoryOffers, accessories);

  // --- punch items (sort_last last, then by number) and missing parts with their sources
  const punchRows = await store.list<Row>('punch_item', { where: 'device_id = ?', params: [deviceId] });
  punchRows.sort((a, b) => Number(!!a.sort_last) - Number(!!b.sort_last) || byNumber(a, b));
  const deviceText = defaultDeviceText(d);
  const punch = punchRows.map(
    (p): CardPunch => ({
      id: String(p.id),
      label: displayNumber('punch_item', p),
      deviceText,
      item: str(p.item) ?? '(no text)',
      type: str(p.type),
      owner: str(p.owner),
      tracking: str(p.tracking_status) ?? 'Open',
      notes: str(p.notes),
      open: str(p.tracking_status) !== 'Closed',
    }),
  );

  const partRows = (await store.list<Row>('missing_part', { where: 'device_id = ?', params: [deviceId] })).sort(byNumber);
  const partIds = partRows.map((m) => String(m.id));
  const sourcesOf = new Map<string, string[]>();
  if (partIds.length) {
    const links = await store.db.query<{ missing_part_id: string; target_kind: string; target_id: string }>(
      `SELECT missing_part_id, target_kind, target_id FROM part_source WHERE deleted_at IS NULL AND missing_part_id IN (${inList(partIds)})`,
      partIds,
    );
    for (const l of links) {
      let label = l.target_kind;
      if (l.target_kind === 'punch') {
        const p = await store.get<Row>('punch_item', l.target_id);
        label = p ? `#${displayNumber('punch_item', p)}` : '#?';
      } else if (l.target_kind === 'cable_end') {
        const e = await store.get<Row>('cable_end', l.target_id);
        label = e ? displayNumber('cable_end', e) : 'C-?';
      }
      sourcesOf.set(l.missing_part_id, [...(sourcesOf.get(l.missing_part_id) ?? []), label]);
    }
  }
  const parts = partRows.map(
    (m): CardPart => ({
      id: String(m.id),
      label: displayNumber('missing_part', m),
      part: str(m.part) ?? str(m.part_no) ?? '(no part)',
      qty: num(m.qty),
      owner: str(m.owner),
      partStatus: str(m.part_status) ?? 'Needed',
      notes: str(m.notes),
      sources: sourcesOf.get(String(m.id)) ?? [],
    }),
  );

  // --- rule drafts on the device, its ends or the far ends of its cables (R2f's `Not started` on
  // a far end shows here, where the surveyor is), and open findings on the device
  const farEnds = [...others.values()].filter((e) => String(e.device_id ?? '') !== deviceId).map((e) => String(e.id));
  const subjects = [deviceId, ...ends.map((e) => String(e.id)), ...farEnds];
  const drafts = (
    await store.list<Row>('proposal', {
      where: `state = 'proposed' AND json_extract(subject, '$.entity_id') IN (${inList(subjects)})`,
      params: subjects,
      orderBy: 'rule_id, id',
    })
  ).map(cardDraftOf);
  const findings = (
    await store.list<Row>('finding', {
      where: `state = 'open' AND json_extract(subject, '$.entity_id') = ?`,
      params: [deviceId],
      orderBy: 'lint_id, id',
    })
  ).map((f): CardFinding => ({ id: String(f.id), lintId: String(f.lint_id), message: str(f.message) ?? String(f.lint_id) }));

  // --- the Unison host row (T223, D329): a station or sensor, a device asked, or one with a pick
  const pickedHost = str(d.unison_host_id);
  const asked = findings.some((f) => f.lintId === UNISON_HOST_LINT);
  let unison: CardUnison | null = null;
  if (!d.deleted_at && (BUS_ROLES.includes(roleOfDevice(types, d)) || pickedHost || asked)) {
    const rows = await store.db.query<Row>(
      `SELECT d.*, l.level AS level_code FROM device d JOIN level l ON l.id = d.level_id
       WHERE l.project_id = ? AND l.deleted_at IS NULL AND d.deleted_at IS NULL AND d.id <> ?`,
      [projectId, deviceId],
    );
    const choices = rows
      .filter((r) => String(r.id) === pickedHost || UNISON_HOST_ROLES.includes(roleOfDevice(types, r)))
      .map((r): CardUnisonHost => {
        const number = displayNumber('device', r, String(r.level_code));
        return { id: String(r.id), label: [number, str(r.panel_name) ?? str(r.device)].filter(Boolean).join(' '), sameLevel: String(r.level_id) === device.levelId };
      })
      .sort((a, b) => Number(b.sameLevel) - Number(a.sameLevel) || a.label.localeCompare(b.label, undefined, { numeric: true }));
    unison = { picked: choices.find((c) => c.id === pickedHost) ?? null, asked, choices };
  }

  // --- history (newest first), review and unsynced marks per field
  const ops = await store.opsFor(deviceId);
  const history = withCableEvents(withBaselineEvents(ops.map(historyEntry).reverse(), await baselineEvents(store, device.levelId), levelCode), cableLines);
  const pending = new Set(ops.filter((o) => o.state === 'pending' && o.field).map((o) => o.field!));
  const inReview = new Set(Object.keys(await reviewFields(store, deviceId)));

  // --- chips: the library's suggestions for the type, category and codes (T99, D174), then the
  // project's vocabulary lists
  const vocabOf = async (list: string) =>
    (await store.list<Row>('vocab', { where: `project_id = ? AND list = ? AND canonical_of_id IS NULL`, params: [projectId, list], orderBy: 'id' })).map((v) => String(v.value));
  const chipRows = await loadChipRows(store, [type?.id]);
  const chipCtx = { typeId: type?.id ?? null, category: str(d.category) };
  const deviceNotes = await vocabOf('device_note');
  const typeChips = await vocabOf('type');
  const phrases = chipsFor(chipRows, chipCtx, 'device_note', deviceNotes.length ? deviceNotes : STANDARD_PHRASES);
  // a draft on one of the device's ends (or a far end) also offers that cable's code chips
  // (and its kit chips, by the project's R4b.kit and the cable's own setting — T118, D213)
  const cableOfEnd = new Map<string, Row | undefined>();
  for (const e of [...ends, ...others.values()]) cableOfEnd.set(String(e.id), cables.get(String(e.cable_id)));
  const punchItems = drafts.some((dr) => dr.kind === 'punch') ? await vocabOf('punch_item') : [];
  for (const dr of drafts) {
    const field = dr.kind === 'punch' ? 'item' : dr.kind === 'part' ? 'part' : null;
    if (!field || !dr.editable.includes(field)) continue;
    const cable = cableOfEnd.get(dr.subjectId ?? '');
    const ctx = { ...chipCtx, codes: [str(cable?.cable)], params: ruleParams, termKit: cable?.term_kit == null ? null : !!cable.term_kit };
    const chips = dr.kind === 'punch' ? chipsFor(chipRows, ctx, 'punch_item', punchItems) : chipsFor(chipRows, ctx, 'part');
    if (chips.length) dr.chips = { [field]: chips };
  }

  return {
    device,
    accessories,
    photos,
    photosWaiting: photos.filter((p) => p.waiting).length,
    connections,
    cableOffers,
    accessoryOffers,
    accessoryOfferGroups,
    punch,
    parts,
    drafts,
    findings,
    unison,
    history,
    inReview,
    pending,
    phrases,
    typeChips,
  };
}
