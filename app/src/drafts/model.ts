/**
 * Draft review read model (T44, Phase 3 §3.3, PLAN §7.1): the BOM and riser extraction drafts
 * (`draft_device`, `draft_cable`, T42 / T43) per level with their confidence, sources, conflicts
 * and the choices a person must make before Accept (D28: nothing is picked for them), the
 * mismatch list, and the endpoints a cable draft can be given (D6). Hand-entered drafts (the K12
 * fallback) read the same way. Pure: a `Store` in, plain rows out; tested in Node.
 */

import { isRole, roleOfCategory, type Role, type Store } from '@field-survey/core';
import { BUS_ROLES, UNISON_HOST_ROLES, cableCodes, deviceOfDraft, loadRuleParams, type HostBasis, type RuleParams } from '@field-survey/rules';

import { accessoryTypeOf, listsAccessory, loadDeviceTypes, roleOfDevice, typeOfModel, type DeviceTypes } from '../library/neuron';

// ------------------------------------------------------------------ shapes

export type DraftState = 'proposed' | 'accepted' | 'edited' | 'rejected';

/** A level key: a level id, `pool` (no level: a pooled BOM venue or the Material List), or `code:09` (a floor the project lacks). */
export type LevelKey = string;
export const POOL = 'pool';

export type ReviewLevel = {
  key: LevelKey;
  code: string;
  title: string;
  levelId: string | null;
  inScope: boolean;
  devices: number;
  cables: number;
  open: number;
  /** The device a person picked as this level's Unison host (`level.unison_host_id`, T208); null = the riser's landing. */
  unisonHostId: string | null;
};

/** Where a draft came from, for its crop: the stored PDF (by file name and kind), a page and a box in points ([x, y, w, h], top-left). */
export type DraftSource = { kind: 'bom' | 'riser'; label: string; file: string | null; batchId: string | null; page: number; bbox: [number, number, number, number] | null };

export type ModelChoice = { options: string[] };
export type QtyChoice = { bom: number | null; riser: number | null };
export type LevelChoice = { options: { id: string; code: string }[] };

export type DeviceDraftRow = {
  id: string;
  levelId: string | null;
  levelCode: string | null;
  levelBasis: string | null;
  model: string | null;
  modelRaw: string | null;
  candidates: string[];
  name: string | null;
  category: string | null;
  /** T115 (D201): what the extraction read the device as; null = its category's role. */
  role: Role | null;
  qty: number | null;
  accessories: { model: string; qty: number | null; role: string }[];
  confidence: number | null;
  conflicts: string[];
  state: DraftState;
  extraction: string | null;
  src: string;
  sources: DraftSource[];
  /** Under 0.7 or carrying a conflict: waits in Needs review (D11). */
  flagged: boolean;
  /** Choices Accept needs first (D28). */
  needs: { model?: ModelChoice; qty?: QtyChoice; level?: LevelChoice; category?: true };
  /** Devices made from this draft (T46) and live devices of its model already on its level (the master, D30). */
  placed: number;
  onLevel: number;
  reviewItemId: string | null;
  sourceRef: Record<string, unknown> | null;
  importBatchId: string | null;
  /** T126: its model is an accessory-only library type — an accessory, never a device to place. */
  accessoryOf: AccessoryOf | null;
};

/**
 * What an accessory draft belongs to (T126): the accessory type's model, and the nearest open or
 * accepted draft of its level whose type lists it (`listsAccessory`) and has no device placed yet —
 * the one Fold puts it on — or null when there is none (then it can only be rejected).
 */
export type AccessoryOf = { model: string; parentId: string | null; parentLabel: string | null };

export type EndpointKind = 'device' | 'draft_device' | 'placeholder';
/** `riser`: the text the riser printed for a candidate, kept when the label (`endpointLabel`, T137) reads otherwise. */
export type Endpoint = { kind: EndpointKind; id: string; label: string; levelId: string | null; confidence?: number | null; riser?: string | null };
export type Side = 'from' | 'to';

export type CableDraftRow = {
  id: string;
  levelId: string | null;
  levelCode: string | null;
  toLevelId: string | null;
  toLevelCode: string | null;
  code: string | null;
  qty: number | null;
  fromLabel: string | null;
  toLabel: string | null;
  origin: string | null;
  candidates: Record<Side, Endpoint[]>;
  /** The endpoint each side resolves to: a chosen one, else the only candidate. */
  ends: Record<Side, Endpoint | null>;
  chosen: Record<Side, boolean>;
  /** A side a person decided: chosen among several candidates, or picked outside them. */
  handPicked: Record<Side, boolean>;
  /** Confirm endpoint was tapped (D6) — kept on the chosen entries until the cable is made. */
  confirmed: boolean;
  confidence: number | null;
  conflicts: string[];
  state: DraftState;
  extraction: string | null;
  src: string;
  sources: DraftSource[];
  flagged: boolean;
  /** Accepted and its cable made (`placed` = 1), or accepted and waiting for an endpoint device to be placed (T46). */
  committed: boolean;
  waiting: boolean;
  sourceRef: Record<string, unknown> | null;
  importBatchId: string | null;
  /** A riser line with no wire bubble (T108, D192): the reviewer says what it is. */
  unknownCode: boolean;
  /** The extraction's guess at its code (`candidates` side `code`); never written as the code. */
  codeGuess: CodeGuess | null;
  /** The code a reviewer changed by hand (T128): the draft's code before its first change (`candidates` side `code_set`), else undefined. */
  codeWas?: string | null;
  /** The code differs from the one the draft came with (T128): Accept writes `edited`. */
  codeEdited: boolean;
  /**
   * The levels the draft is listed under (T211, D300 (15)): its own first, then its far end's
   * when that is another project level (`cableLevelKeys`). One draft, one record (D2): accepted on
   * either, it is accepted on both.
   */
  levelKeys: LevelKey[];
  /** The far end's level when it is another (the second of `levelKeys`), and its code. */
  farLevelId: string | null;
  farLevelCode: string | null;
};

/**
 * Where a level's Unison chain lands, read from the riser (T211; Landry: record the landing, no
 * cable — D301): the host draft (an NSPS or a rack) whose `source_ref.unison` names the level.
 * Listed under the chain's level and the host's; nothing to accept.
 */
export type UnisonLanding = {
  /** `<host draft id>:<level code>`, for selection. */
  id: string;
  hostId: string;
  /** The host as an endpoint reads (`endpointLabel`: the device it became, else the draft). */
  host: Endpoint;
  hostKey: LevelKey;
  hostLevelCode: string | null;
  hostState: DraftState;
  /** The level whose stations and sensors land there. */
  levelId: string | null;
  levelCode: string | null;
  key: LevelKey;
  /** The riser cell whose chain it is (a grid riser: `CONCOURSE LVL - AREA 45`); null on a riser read as level bands. */
  cell: string | null;
  /** Chips of that level whose line reaches the host, and lines with no bubble folded into it. */
  chips: number;
  lines: string[];
  source: DraftSource | null;
};

/** A riser line's guessed code (D194); `reason` `load` — a load-circuit label, 120V to Fixtures (D221). */
export type CodeGuess = { value: string; confidence: number | null; source: 'label' | 'model' | null; reason: 'load' | null };

export type Mismatch = { draftId: string; kind: 'device' | 'cable'; text: string };

export type DraftFilter = 'open' | 'review' | 'conflict' | 'accepted' | 'rejected' | 'all';
export const FILTERS: readonly [DraftFilter, string][] = [
  ['open', 'Open'],
  ['review', 'Needs review'],
  ['conflict', 'Conflict'],
  ['accepted', 'Accepted'],
  ['rejected', 'Rejected'],
  ['all', 'All'],
];

/**
 * A level's Unison host as Review drafts lists it (T208, D314): the device its stations and
 * sensors run their Unison to — the one a person picked, else the one the riser lands the level's
 * chain on — or the question still open. What R2e reads (`unisonHosts` in the rules), told from
 * the same rows.
 */
export type UnisonHostRow = {
  /** `host:<level id>`, for selection. */
  id: string;
  levelId: string;
  levelCode: string;
  key: LevelKey;
  /** The level's live stations and sensors (by role). */
  devices: number;
  /** The host R2e reads now; null = not known. */
  host: Endpoint | null;
  basis: HostBasis | null;
  /** The riser's landings of this level (T211), read-only: what a pick overrides. */
  landings: UnisonLanding[];
  /**
   * `picked` / `riser`: known. `pending`: the riser lands it on a draft nobody has placed yet.
   * `ask`: stations or sensors and no host — a person picks. `idle`: a landing nobody runs to yet.
   * `several`: the riser lands each area's chain on its own host (T223, D329) — the level names
   * none and nothing is picked here; a device no landing covers is asked on its card.
   */
  state: 'picked' | 'riser' | 'pending' | 'ask' | 'idle' | 'several';
};

export type DraftReviewData = {
  levels: ReviewLevel[];
  devices: DeviceDraftRow[];
  cables: CableDraftRow[];
  /** Each level's Unison landing the riser shows (T211). */
  landings: UnisonLanding[];
  /** Each level's Unison host, where it has one, a landing, or stations and sensors waiting for one (T208). */
  hosts: UnisonHostRow[];
  placeholders: { id: string; label: string; kind: string; levelId: string | null }[];
  /** Live devices of the project, for the endpoint pickers. */
  devicesLive: { id: string; levelId: string; label: string; displayId: string | null; panelName: string | null; category: string | null; role: Role; device: string | null; baselineRef: string | null }[];
  /** The project's cable codes (`cableCodes`: the master's, then any its Rules give a signal word — T121). */
  codes: string[];
  /** The project's rule parameters: a code's placeholder and a feed's To follow its settings (T204). */
  params: RuleParams;
};

/** The minimum for Accept all (Phase 3 §3.3); each accept is still recorded as a reviewed op. */
export const BULK_MIN = 0.9;
/** Under this a draft waits in Needs review (D11). */
export const REVIEW_BELOW = 0.7;

// ------------------------------------------------------------------ small parsers

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function json<T>(v: unknown): T | null {
  if (v == null) return null;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return null;
    }
  }
  return v as T;
}

function strings(v: unknown): string[] {
  const a = json<unknown[]>(v);
  return Array.isArray(a) ? a.map((x) => str(x)).filter((x): x is string => !!x) : [];
}

/**
 * A source_ref's box as [x, y, w, h]: the riser writes that form; a BOM line writes
 * [x0, top, x1, bottom] (T42), told apart by its `kind`.
 */
export function cropBox(ref: Record<string, unknown> | null | undefined): [number, number, number, number] | null {
  const b = ref?.bbox;
  if (!Array.isArray(b) || b.length !== 4 || !b.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const [a, c, d, e] = b as number[];
  if (ref?.kind === 'bom_line') return d! > a! && e! > c! ? [a!, c!, d! - a!, e! - c!] : null;
  return d! > 0 && e! > 0 ? [a!, c!, d!, e!] : null;
}

export const RISER_KINDS: ReadonlySet<string> = new Set(['riser_symbol', 'riser_bubble', 'riser_text', 'riser_line', 'riser_unison']);

function sourceOf(ref: Record<string, unknown>, batchId: string | null): DraftSource | null {
  const page = num(ref.page);
  if (page == null) return null;
  if (ref.kind === 'bom_line') {
    const line = ref.line != null ? ` line ${String(ref.line)}` : '';
    const job = str(ref.job) ? ` (job ${String(ref.job)})` : '';
    return { kind: 'bom', label: `BOM p.${page}${line}${job}`, file: str(ref.file), batchId, page, bbox: cropBox(ref) };
  }
  if (RISER_KINDS.has(String(ref.kind))) {
    const sheet = str(ref.sheet) ?? `p.${page}`;
    const lvl = str(ref.level_code);
    const mark = ref.bubble ? ` · bubble ${String(ref.bubble)}` : ref.line ? ` · line ${String(ref.line)}` : ref.chip ? ` · Unison chip ${String(ref.chip)}` : '';
    return { kind: 'riser', label: `Riser ${sheet}${lvl ? ` · level ${lvl}` : ''}${mark}`, file: str(ref.file), batchId, page, bbox: cropBox(ref) };
  }
  return null;
}

/**
 * Every source of a draft, primary first: its own `source_ref`, the riser symbol a BOM draft met
 * (`source_ref.riser`, D28), the pooled BOM line a riser draft drew down (`source_ref.bom`, whose
 * box is on that BOM draft — `bomRefs` maps draft id → its source_ref).
 */
export function sourcesOf(ref: Record<string, unknown> | null, batchId: string | null, bomRefs?: ReadonlyMap<string, Record<string, unknown>>): DraftSource[] {
  if (!ref) return [];
  const out: DraftSource[] = [];
  const own = sourceOf(ref, RISER_KINDS.has(String(ref.kind)) || ref.kind === 'bom_line' ? batchId : null);
  if (own) out.push(own);
  const riser = json<Record<string, unknown>>(ref.riser);
  if (riser) {
    const s = sourceOf(riser, null);
    if (s) out.push(s);
  }
  const bom = json<Record<string, unknown>>(ref.bom);
  if (bom) {
    const id = str(bom.draft_id);
    const pooled = id ? bomRefs?.get(id) : undefined;
    const s = pooled ? sourceOf({ ...pooled, kind: 'bom_line' }, null) : null;
    if (s) out.push({ ...s, label: `${s.label}${bom.venue ? ` · ${String(bom.venue)}` : ''} (pooled)` });
  }
  return out;
}

/** The Src column: B (BOM), R (riser), R+B (both, D28), hand (typed in, K12), BOM↑ (a promoted excluded line, D12). */
export function srcBadge(ref: Record<string, unknown> | null, extraction: string | null): string {
  if (!ref) return extraction === 'manual' ? 'hand' : '—';
  if (ref.promoted) return 'BOM↑';
  const bom = ref.kind === 'bom_line' || !!ref.bom;
  const riser = RISER_KINDS.has(String(ref.kind)) || !!ref.riser;
  return bom && riser ? 'R+B' : riser ? 'R' : bom ? 'B' : extraction === 'manual' ? 'hand' : '—';
}

// ------------------------------------------------------------------ device choices

const CHOICE_CONFLICTS = new Set(['model:SR/LR', 'qty:bom≠riser']);

/**
 * `level:06/06M` → [`06`, `06M`]: the riser and BOM flag a panel-class draft on a floor the project
 * splits by the level codes alone (`split_level`, T172), whether or not the two levels are joined.
 */
export function splitLevelCodes(c: string): [string, string] | null {
  const m = /^level:([^/]+)\/([^/]+)$/.exec(c);
  return m ? [m[1]!, m[2]!] : null;
}

/** The choices Accept needs on a device draft (D28): model among candidates, BOM or riser quantity, 06 or 06M, a category. */
export function deviceNeeds(
  d: { candidates: string[]; conflicts: string[]; qty: number | null; category: string | null; sourceRef: Record<string, unknown> | null; levelId: string | null },
  levels: readonly { id: string; code: string; splitOfId: string | null }[],
): DeviceDraftRow['needs'] {
  const out: DeviceDraftRow['needs'] = {};
  if (d.candidates.length > 1) out.model = { options: d.candidates };
  if (d.conflicts.includes('qty:bom≠riser')) {
    const ref = d.sourceRef ?? {};
    const riserRef = json<Record<string, unknown>>(ref.riser);
    const bomRef = json<Record<string, unknown>>(ref.bom);
    // a BOM draft the riser met: own qty = BOM, the riser's in source_ref.riser.qty;
    // a riser draft that drew down a pooled line: own qty = riser, the pooled line's in source_ref.bom.qty
    const riser = riserRef ? num(riserRef.qty) : RISER_KINDS.has(String(ref.kind)) ? d.qty : null;
    const bom = bomRef ? num(bomRef.qty) : ref.kind === 'bom_line' ? d.qty : null;
    if (riser !== bom) out.qty = { bom, riser };
  }
  const split = d.conflicts.map(splitLevelCodes).find((s) => s != null);
  if (split) {
    // the two codes the server names (T172, D263), and any level joined to the draft's by Split of
    const here = levels.find((l) => l.id === d.levelId);
    const parentId = here?.splitOfId ?? here?.id;
    const options = levels.filter((l) => split.includes(l.code) || l.id === parentId || (parentId != null && l.splitOfId === parentId)).map((l) => ({ id: l.id, code: l.code }));
    if (options.length > 1) out.level = { options };
  }
  if (!d.category) out.category = true;
  return out;
}

/** True when the conflict is one Accept itself settles by a choice (as opposed to one it only acknowledges). */
export const isChoiceConflict = (c: string): boolean => CHOICE_CONFLICTS.has(c) || splitLevelCodes(c) != null;

// ------------------------------------------------------------------ cable endpoints

function endpointOf(v: Record<string, unknown>): (Endpoint & { side: Side; chosen: boolean; manual: boolean; confirmed: boolean; follows: boolean }) | null {
  const side = v.side === 'from' || v.side === 'to' ? v.side : null;
  const kind = v.kind === 'device' || v.kind === 'draft_device' || v.kind === 'placeholder' ? v.kind : null;
  const id = str(v.id);
  if (!side || !kind || !id) return null;
  return { side, kind, id, label: str(v.label) ?? id, levelId: str(v.level_id), confidence: num(v.confidence), chosen: v.chosen === true, manual: v.manual === true, confirmed: v.confirmed === true, follows: v.follows_code === true };
}

/** A cable draft's candidates per side, and the endpoint each side resolves to: the chosen one, else the only candidate. */
export function cableEnds(raw: unknown): Pick<CableDraftRow, 'candidates' | 'ends' | 'chosen' | 'handPicked' | 'confirmed'> {
  const list = (json<unknown[]>(raw) ?? []).map((v) => (v && typeof v === 'object' ? endpointOf(v as Record<string, unknown>) : null)).filter((e): e is NonNullable<typeof e> => !!e);
  const candidates: Record<Side, Endpoint[]> = { from: [], to: [] };
  const ends: Record<Side, Endpoint | null> = { from: null, to: null };
  const chosen: Record<Side, boolean> = { from: false, to: false };
  const handPicked: Record<Side, boolean> = { from: false, to: false };
  let confirmed = true;
  for (const side of ['from', 'to'] as const) {
    const mine = list.filter((e) => e.side === side);
    candidates[side] = mine.filter((e) => !e.manual).map((e) => ({ kind: e.kind, id: e.id, label: e.label, levelId: e.levelId, confidence: e.confidence, riser: e.label }));
    const pick = mine.find((e) => e.chosen);
    const only = mine.length === 1 ? mine[0] : undefined;
    const e = pick ?? only ?? null;
    ends[side] = e ? { kind: e.kind, id: e.id, label: e.label, levelId: e.levelId, confidence: e.confidence, riser: e.manual ? null : e.label } : null;
    chosen[side] = !!pick;
    // a To set by a code change (T128, `follows_code`) is not the reviewer's pick
    handPicked[side] = !!pick && !pick.follows && (pick.manual || mine.length > 1);
    if (!pick?.confirmed) confirmed = false;
  }
  return { candidates, ends, chosen, handPicked, confirmed };
}

/** The `{side: code, value, confidence, source}` candidate the riser job writes for a line with no bubble (D192). */
export function codeGuessOf(raw: unknown): CodeGuess | null {
  const g = (json<unknown[]>(raw) ?? []).find((v): v is Record<string, unknown> => !!v && typeof v === 'object' && (v as Record<string, unknown>).side === 'code');
  const value = str(g?.value);
  if (!g || !value) return null;
  return { value, confidence: num(g.confidence), source: g.source === 'label' || g.source === 'model' ? g.source : null, reason: g.reason === 'load' ? 'load' : null };
}

/** The draft's code before a reviewer first changed it (T128: the `{side: 'code_set', was}` entry); undefined when never changed. */
export function codeWasOf(raw: unknown): string | null | undefined {
  const g = (json<unknown[]>(raw) ?? []).find((v): v is Record<string, unknown> => !!v && typeof v === 'object' && (v as Record<string, unknown>).side === 'code_set');
  return g ? (str(g.was) ?? null) : undefined;
}

/** A draft cable's `candidates` as a list of objects (stored as JSON). */
export function candidateList(raw: unknown): Record<string, unknown>[] {
  return (json<unknown[]>(raw) ?? []).filter((v): v is Record<string, unknown> => !!v && typeof v === 'object');
}

/** The candidates list with `pick` as the side's chosen endpoint (added when it was not a candidate); null clears the choice. */
export function withChosen(raw: unknown, side: Side, pick: Endpoint | null, confirmed = false): Record<string, unknown>[] {
  const list = candidateList(raw);
  const flag = confirmed ? { confirmed: true } : {};
  const same = (v: Record<string, unknown>) => !!pick && v.kind === pick.kind && v.id === pick.id;
  const out = list
    .filter((v) => !(v.side === side && v.manual === true && !same(v)))
    .map((v) => {
      if (v.side !== side) return v;
      const rest = Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'chosen' && k !== 'confirmed' && k !== 'follows_code'));
      return same(v) ? { ...rest, chosen: true, ...flag } : rest;
    });
  if (pick && !out.some((v) => v.side === side && same(v))) {
    out.push({ side, kind: pick.kind, id: pick.id, label: pick.label, level_id: pick.levelId, confidence: null, chosen: true, manual: true, ...flag });
  }
  return out;
}

// ------------------------------------------------------------------ mismatch list

/**
 * One sentence per conflict worth a reader's eye, for the level's mismatch list (Phase 3 §3.3).
 * Only while the draft is `proposed`: Accept, Edit or Reject settles them (T133) — the accessory
 * line excepted, which stands until the draft is folded or rejected (T126). `nRun`: an N cable
 * draft not rejected has this draft as an end, which answers `network:no_N_run` (T133, T108).
 */
export function deviceMismatches(d: DeviceDraftRow, levelCode: (id: string | null) => string | null, nRun = false): string[] {
  const model = d.name ? `${d.model ?? '?'} ${d.name}` : (d.model ?? '?');
  const out: string[] = [];
  const open = d.state === 'proposed';
  for (const c of open ? d.conflicts : []) {
    const split = splitLevelCodes(c);
    if (split) out.push(`${model}: on ${split.join(' or ')}? — pick the level`);
    else if (c === 'qty:bom≠riser') out.push(d.needs.qty ? `BOM qty ${d.needs.qty.bom ?? '?'} ≠ riser ${d.needs.qty.riser ?? '?'} (${model})` : `BOM and riser quantities differ (${model})`);
    else if (c === 'model:SR/LR') out.push(`SR or LR? ${d.candidates.join(' / ')} — pick one`);
    else if (c === 'source:riser_only') out.push(`Riser device not in the BOM: ${model}`);
    else if (c === 'cards:bom≠riser') out.push(`Option cards differ between the BOM and the riser (${model})`);
    else if (c === 'pairing:ebdk≠erp') out.push(`EBDK and relay panels do not pair one to one (${model})`);
    else if (c === 'network:no_N_run' && !nRun) out.push(`No network (N) run drawn to ${model} on the riser`);
  }
  if (d.accessoryOf && d.state !== 'rejected') {
    out.push(d.accessoryOf.parentLabel ? `${model} is an accessory of ${d.accessoryOf.parentLabel} — fold it in` : `${model} is an accessory and no draft here lists it — reject it`);
  }
  const venue = str(d.sourceRef?.venue);
  const code = levelCode(d.levelId);
  if (open && venue && code && d.levelBasis === 'venue' && firstNumber(venue) !== firstNumber(code)) out.push(`BOM venue "${venue}" → ${code} (level alias)`);
  return out;
}

export function cableMismatches(c: CableDraftRow): string[] {
  const what = `${c.code ?? '?'} from ${c.fromLabel ?? c.ends.from?.label ?? '?'}`;
  const out: string[] = [];
  for (const k of c.conflicts) {
    if (k === 'endpoint:unresolved') out.push(`${what}: far end not found — pick it`);
    else if (k === 'endpoint:low_confidence') out.push(`${what}: far end "${c.toLabel ?? '?'}" is a guess (${pct(c.confidence)}) — check the crop`);
    else if (k === 'code:unknown' && c.state === 'proposed') {
      const guess = c.codeGuess ? ` (guess: ${c.codeGuess.value}${c.codeGuess.reason === 'load' ? ' (load circuits)' : ''})` : '';
      out.push(`A riser line with no wire code from ${c.fromLabel ?? '?'}${c.toLabel ? ` → "${c.toLabel}"` : ''} — what is it?${guess}`);
    }
  }
  return out;
}

function firstNumber(s: string): number | null {
  const m = /(\d+)/.exec(s);
  return m ? Number(m[1]) : null;
}

export const pct = (c: number | null): string => (c == null ? '—' : c.toFixed(2));

// ------------------------------------------------------------------ the loader

type LevelRow = { id: string; level: string; floor_order: number | null; in_scope: number | boolean | null; split_of_id: string | null; unison_host_id?: string | null };

/** `project_pool` on a draft (T143): a person put it in the pool, so the extraction's level code no longer counts. */
export const POOL_BASIS = 'project_pool';

export function levelKeyOf(levelId: string | null, ref: Record<string, unknown> | null, basis: string | null = null): LevelKey {
  if (levelId) return levelId;
  if (basis === POOL_BASIS) return POOL;
  const code = str(ref?.level_code);
  return code ? `code:${code}` : POOL;
}

/** Everything the review screens show for one project (every level; the screen filters). */
export async function loadDraftReview(store: Store, projectId: string): Promise<DraftReviewData> {
  const levels = await store.list<LevelRow>('level', { where: 'project_id = ?', params: [projectId], orderBy: 'floor_order, level' });
  const codeOf = new Map(levels.map((l) => [l.id, l.level]));
  const levelCode = (id: string | null) => (id ? (codeOf.get(id) ?? null) : null);
  const lvls = levels.map((l) => ({ id: l.id, code: l.level, splitOfId: l.split_of_id }));

  const rawDevices = await store.list<Record<string, unknown>>('draft_device', { where: 'project_id = ?', params: [projectId], includeDeleted: true });
  const rawCables = await store.list<Record<string, unknown>>('draft_cable', { where: 'project_id = ?', params: [projectId] });
  const live = await store.db.query<Record<string, unknown>>(
    `SELECT d.id, d.level_id, d.display_id, d.panel_name, d.category, d.device, d.library_type_id, d.baseline_ref_id FROM device d JOIN level l ON l.id = d.level_id
     WHERE l.project_id = ? AND d.deleted_at IS NULL`,
    [projectId],
  );
  const types = await loadDeviceTypes(store);
  const placeholders = await store.list<{ id: string; label: string; kind: string; level_id: string | null }>('placeholder', {
    where: 'project_id = ? AND deleted_at IS NULL',
    params: [projectId],
    orderBy: 'label',
  });
  const reviews = await store.list<Record<string, unknown>>('review_item', {
    where: `project_id = ? AND state = 'open' AND kind IN ('source_conflict', 'extraction')`,
    params: [projectId],
  });
  const reviewOf = new Map<string, string>();
  for (const r of reviews) {
    const subj = json<Record<string, unknown>>(r.subject);
    const id = str(subj?.entity_id);
    if (id) reviewOf.set(id, String(r.id));
  }

  const bomRefs = new Map<string, Record<string, unknown>>();
  for (const d of rawDevices) {
    const ref = json<Record<string, unknown>>(d.source_ref);
    if (ref?.kind === 'bom_line') bomRefs.set(String(d.id), ref);
  }

  const placedBy = new Map<string, number>();
  for (const d of live) if (d.baseline_ref_id) placedBy.set(String(d.baseline_ref_id), (placedBy.get(String(d.baseline_ref_id)) ?? 0) + 1);
  const modelKey = (s: unknown) => String(s ?? '').replace(/\s+/g, '').toUpperCase();
  const onLevel = new Map<string, number>();
  for (const d of live) {
    const k = `${String(d.level_id)}|${modelKey(d.device)}`;
    onLevel.set(k, (onLevel.get(k) ?? 0) + 1);
  }

  const devices: DeviceDraftRow[] = rawDevices
    .filter((d) => d.deleted_at == null)
    .map((d) => {
      const ref = json<Record<string, unknown>>(d.source_ref);
      const candidates = strings(d.candidates);
      const conflicts = strings(d.conflicts);
      const confidence = num(d.confidence);
      const levelId = str(d.level_id);
      const base = { candidates, conflicts, qty: num(d.qty), category: str(d.category), sourceRef: ref, levelId };
      const row: DeviceDraftRow = {
        id: String(d.id),
        levelId,
        levelCode: levelCode(levelId) ?? (str(d.level_basis) === POOL_BASIS ? null : str(ref?.level_code)),
        levelBasis: str(d.level_basis),
        model: str(d.model),
        modelRaw: str(d.model_raw),
        candidates,
        name: str(d.name),
        category: str(d.category),
        role: isRole(d.role) ? d.role : null,
        qty: num(d.qty),
        accessories: (json<Record<string, unknown>[]>(d.accessories) ?? []).map((a) => ({ model: str(a.model) ?? '?', qty: num(a.qty), role: str(a.role) ?? 'accessory' })),
        confidence,
        conflicts,
        state: (str(d.state) ?? 'proposed') as DraftState,
        extraction: str(d.extraction),
        src: srcBadge(ref, str(d.extraction)),
        sources: sourcesOf(ref, str(d.import_batch_id), bomRefs),
        flagged: conflicts.length > 0 || (confidence != null && confidence < REVIEW_BELOW),
        needs: deviceNeeds(base, lvls),
        placed: placedBy.get(String(d.id)) ?? 0,
        onLevel: levelId ? (onLevel.get(`${levelId}|${modelKey(d.model)}`) ?? 0) : 0,
        reviewItemId: reviewOf.get(String(d.id)) ?? null,
        sourceRef: ref,
        importBatchId: str(d.import_batch_id),
        accessoryOf: null,
      };
      return row;
    });
  markAccessories(devices, types);

  const draftDevice = new Map(devices.map((d) => [d.id, d]));
  const cables: CableDraftRow[] = rawCables.map((c) => {
    const ref = json<Record<string, unknown>>(c.source_ref);
    const conflicts = strings(c.conflicts);
    const confidence = num(c.confidence);
    const e = cableEnds(c.candidates);
    const state = (str(c.state) ?? 'proposed') as DraftState;
    const committed = c.placed === true || c.placed === 1;
    const levelId = str(c.level_id);
    const toLevelId = str(c.to_level_id);
    const decided = state === 'accepted' || state === 'edited';
    const row: CableDraftRow = {
      id: String(c.id),
      levelId,
      levelCode: levelCode(levelId) ?? str(ref?.level_code),
      toLevelId,
      toLevelCode: levelCode(toLevelId),
      code: str(c.code),
      qty: num(c.qty),
      fromLabel: str(c.from_label),
      toLabel: str(c.to_label),
      origin: str(c.origin),
      candidates: e.candidates,
      ends: e.ends,
      chosen: e.chosen,
      handPicked: e.handPicked,
      confirmed: e.confirmed,
      confidence,
      conflicts,
      state,
      extraction: str(c.extraction),
      src: srcBadge(ref, str(c.extraction)),
      sources: sourcesOf(ref, str(c.import_batch_id)),
      flagged: conflicts.length > 0 || (confidence != null && confidence < REVIEW_BELOW),
      committed,
      waiting: decided && !committed,
      sourceRef: ref,
      importBatchId: str(c.import_batch_id),
      unknownCode: conflicts.includes('code:unknown'),
      codeGuess: codeGuessOf(c.candidates),
      codeWas: codeWasOf(c.candidates),
      codeEdited: false,
      levelKeys: [],
      farLevelId: null,
      farLevelCode: null,
    };
    row.codeEdited = row.codeWas !== undefined && row.codeWas !== row.code;
    // a draft-device endpoint shows that draft's current label
    for (const side of ['from', 'to'] as const) {
      const end = row.ends[side];
      const dd = end?.kind === 'draft_device' ? draftDevice.get(end.id) : undefined;
      if (end && dd && !end.levelId) end.levelId = dd.levelId;
    }
    row.levelKeys = cableLevelKeys(row, (id) => codeOf.has(id));
    row.farLevelId = row.levelKeys[1] ?? null;
    row.farLevelCode = levelCode(row.farLevelId);
    return row;
  });

  const levelRows: ReviewLevel[] = levels.map((l) => ({
    key: l.id,
    code: l.level,
    title: l.level,
    levelId: l.id,
    inScope: l.in_scope === 1 || l.in_scope === true,
    devices: 0,
    cables: 0,
    open: 0,
    unisonHostId: str(l.unison_host_id),
  }));
  const byKey = new Map(levelRows.map((l) => [l.key, l]));
  const bump = (key: LevelKey, code: string | null, what: 'devices' | 'cables', open: boolean) => {
    let l = byKey.get(key);
    if (!l) {
      l = key === POOL
        ? { key, code: 'Pool', title: 'Pool (no level)', levelId: null, inScope: true, devices: 0, cables: 0, open: 0, unisonHostId: null }
        : { key, code: code ?? '?', title: `${code ?? '?'} (not in the project)`, levelId: null, inScope: false, devices: 0, cables: 0, open: 0, unisonHostId: null };
      byKey.set(key, l);
      levelRows.push(l);
    }
    l[what]++;
    if (open) l.open++;
  };
  for (const d of devices) bump(levelKeyOf(d.levelId, d.sourceRef, d.levelBasis), d.levelCode, 'devices', d.state === 'proposed');
  // a cross-floor draft counts on both its levels (T211): one draft, listed twice
  for (const c of cables) for (const key of c.levelKeys) bump(key, key === c.farLevelId ? c.farLevelCode : c.levelCode, 'cables', c.state === 'proposed');

  const params = await loadRuleParams(store, projectId);
  const data: DraftReviewData = {
    levels: levelRows,
    devices,
    cables,
    landings: [],
    hosts: [],
    codes: cableCodes(params),
    params,
    placeholders: placeholders.map((p) => ({ id: p.id, label: p.label, kind: p.kind, levelId: p.level_id })),
    devicesLive: live.map((d) => ({
      id: String(d.id),
      levelId: String(d.level_id),
      displayId: str(d.display_id),
      panelName: str(d.panel_name),
      category: str(d.category),
      role: roleOfDevice(types, d),
      device: str(d.device),
      baselineRef: str(d.baseline_ref_id),
      label: [str(d.display_id) ?? `${levelCode(String(d.level_id)) ?? '?'}-?`, str(d.panel_name) ?? str(d.device) ?? str(d.category)].filter(Boolean).join(' '),
    })),
  };
  // every endpoint reads as what it is now, the riser's text a note (T137)
  for (const c of cables) {
    for (const side of ['from', 'to'] as const) {
      c.candidates[side] = c.candidates[side].map((e) => endpointLabel(data, e));
      const end = c.ends[side];
      if (end) c.ends[side] = endpointLabel(data, end);
    }
  }
  data.landings = unisonLandings(data, levels.map((l) => l.id));
  data.hosts = unisonHostRows(data);
  return data;
}

/**
 * The levels a cable draft is listed under (T211, D300 (15)): its own (`levelKeyOf`), then its
 * far end's when that is another project level — the To end's level, else the draft's
 * `to_level_id` (a To that is a placeholder, or not chosen yet). Read from the ends, never from a
 * second wire chip on the far floor, so a run drawn with a chip at its source only is listed too.
 */
export function cableLevelKeys(c: Pick<CableDraftRow, 'levelId' | 'sourceRef' | 'ends' | 'toLevelId'>, isLevel: (id: string) => boolean): LevelKey[] {
  const home = levelKeyOf(c.levelId, c.sourceRef);
  const to = c.ends.to;
  const far = to?.levelId ? to.levelId : c.toLevelId;
  return far && far !== home && isLevel(far) ? [home, far] : [home];
}

/**
 * The level column (T211): on the draft's own level its far end's level (`→ B2`); on the far
 * level, where it is listed too, where it comes from (`from B1`) — one draft, listed on both.
 */
export function otherLevelText(c: Pick<CableDraftRow, 'levelKeys' | 'levelCode' | 'farLevelCode'>, key: LevelKey): string {
  if (c.levelKeys[0] !== key) return `from ${c.levelCode ?? '?'}`;
  return c.farLevelCode ? `→ ${c.farLevelCode}` : '';
}

/** The draft is listed under `key` (T211): its own level, or its far end's. */
export const listedOn = (c: Pick<CableDraftRow, 'levelKeys'>, key: LevelKey): boolean => c.levelKeys.includes(key);

/**
 * Each host draft's `source_ref.unison` entries (T211), one landing per entry: the level whose
 * chain lands on it (its id when this iPad has that level, else its code) and the host as it
 * reads now — the device it has become (`deviceForDraft`), else the draft. In the chains' floor
 * order. A rejected host keeps its landing (the riser still shows it).
 */
export function unisonLandings(data: Pick<DraftReviewData, 'devices' | 'devicesLive' | 'levels'>, floorOrder: readonly string[]): UnisonLanding[] {
  const known = new Set(floorOrder);
  const order = new Map(floorOrder.map((id, i) => [id, i]));
  const code = (id: string | null) => (id ? (data.levels.find((l) => l.levelId === id)?.code ?? null) : null);
  const out: UnisonLanding[] = [];
  for (const d of data.devices) {
    const list = json<unknown[]>(d.sourceRef?.unison);
    if (!Array.isArray(list)) continue;
    const lookAlike = deviceForDraft(data, d);
    // a chain printed with its cell lands on the device placed from that very draft, as R2e reads it (T223)
    const placed = data.devicesLive.filter((x) => x.baselineRef === d.id);
    const exact = placed.length === 1 ? placed[0]! : null;
    for (const v of list) {
      if (!v || typeof v !== 'object') continue;
      const u = v as Record<string, unknown>;
      const cell = str(u.cell);
      const dev = cell ? exact : lookAlike;
      const host: Endpoint = dev ? { kind: 'device', id: dev.id, label: dev.label, levelId: dev.levelId } : { kind: 'draft_device', id: d.id, label: draftDeviceLabel(d), levelId: d.levelId };
      const id = str(u.level_id);
      const levelId = id && known.has(id) ? id : null;
      const levelCode = code(levelId) ?? str(u.level_code);
      out.push({
        id: `${d.id}:${levelCode ?? '?'}${cell ? `:${cell}` : ''}`,
        hostId: d.id,
        host,
        hostKey: levelKeyOf(d.levelId, d.sourceRef, d.levelBasis),
        hostLevelCode: d.levelCode,
        hostState: d.state,
        levelId,
        levelCode,
        key: levelKeyOf(levelId, { level_code: levelCode }),
        cell,
        chips: num(u.chips) ?? 1,
        lines: strings(u.lines),
        source: sourceOf(u, d.importBatchId),
      });
    }
  }
  const rank = (l: UnisonLanding) => (l.levelId != null ? (order.get(l.levelId) ?? Infinity) : Infinity);
  return out.sort((a, b) => rank(a) - rank(b) || (a.levelCode ?? '').localeCompare(b.levelCode ?? '', undefined, { numeric: true }));
}

/**
 * Each project level's Unison host (T208, D314), in the levels' order: the device its
 * `unisonHostId` names while that device is live, else the one device its riser landings have
 * become; a level with stations or sensors and neither is `ask`. Listed when the level has a
 * host, a landing, or stations and sensors — the same reading as R2e's (`unisonHosts`), so the
 * panel and the drafts agree.
 */
export function unisonHostRows(data: Pick<DraftReviewData, 'levels' | 'devicesLive' | 'landings'>): UnisonHostRow[] {
  const out: UnisonHostRow[] = [];
  for (const level of data.levels) {
    if (!level.levelId || !level.inScope) continue;
    const landings = data.landings.filter((l) => (l.levelId ? l.levelId === level.levelId : l.levelCode === level.code));
    const devices = data.devicesLive.filter((d) => d.levelId === level.levelId && BUS_ROLES.includes(d.role)).length;
    const picked = level.unisonHostId ? (data.devicesLive.find((d) => d.id === level.unisonHostId) ?? null) : null;
    const landed = new Map<string, Endpoint>();
    for (const l of landings) if (l.host.kind === 'device') landed.set(l.host.id, l.host);
    const pending = landed.size === 0 && landings.some((l) => l.hostState !== 'rejected');
    let host: Endpoint | null = null;
    let basis: HostBasis | null = null;
    // several hosts, each chain printed with its cell: the level names none (T223; `unisonHosts`)
    const live = landings.filter((l) => l.hostState !== 'rejected');
    const several = landings.length > 0 && landings.every((l) => !!l.cell) && new Set(live.map((l) => l.hostId)).size > 1;
    if (several) {
      out.push({ id: `host:${level.levelId}`, levelId: level.levelId, levelCode: level.code, key: level.key, devices, host: null, basis: null, landings, state: 'several' });
      continue;
    }
    if (picked) {
      host = { kind: 'device', id: picked.id, label: picked.label, levelId: picked.levelId };
      basis = 'picked';
    } else if (landed.size === 1) {
      host = [...landed.values()][0]!;
      basis = 'riser';
    }
    if (!host && !landings.length && !devices) continue;
    out.push({
      id: `host:${level.levelId}`,
      levelId: level.levelId,
      levelCode: level.code,
      key: level.key,
      devices,
      host,
      basis,
      landings,
      state: basis ?? (pending ? 'pending' : devices ? 'ask' : 'idle'),
    });
  }
  return out;
}

/** A level's host row text (T208): `06M’s stations and sensors (12) → 06M-01 Equipment rack · picked`. */
export function hostText(h: Pick<UnisonHostRow, 'levelCode' | 'devices' | 'host' | 'state' | 'landings'>): string {
  const who = `${h.levelCode}’s stations and sensors (${h.devices})`;
  if (h.state === 'several') return `${who}: each runs to its own area’s host — ${new Set(h.landings.map((l) => l.hostId)).size} hosts on the riser`;
  if (h.host) return `${who} → ${h.host.label} · ${h.state === 'picked' ? 'picked' : 'from the riser'}`;
  if (h.state === 'pending') return `${who}: waiting for ${h.landings.map((l) => l.host.label).join(', ')} to be placed`;
  if (h.landings.length > 1) return `${who}: the riser shows ${h.landings.length} landings — pick the host`;
  return h.state === 'ask' ? `${who}: no host yet — pick the device their Unison lands on` : `${who}: no host`;
}

/**
 * The devices to offer first as a level's Unison host (T208): what its riser landings have
 * become, then the NSPS and racks of the level itself (R2e's old hosts, by role), by label.
 */
export function hostSuggestions(data: Pick<DraftReviewData, 'devicesLive'>, h: Pick<UnisonHostRow, 'levelId' | 'landings'>): Endpoint[] {
  const out = new Map<string, Endpoint>();
  for (const l of h.landings) if (l.host.kind === 'device') out.set(l.host.id, l.host);
  const here = data.devicesLive.filter((d) => d.levelId === h.levelId && UNISON_HOST_ROLES.includes(d.role)).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  for (const d of here) if (!out.has(d.id)) out.set(d.id, { kind: 'device', id: d.id, label: d.label, levelId: d.levelId });
  return [...out.values()];
}

/** The level's own host row, and nothing for a level key that is not a project level. */
export function hostOn(data: Pick<DraftReviewData, 'hosts'>, key: LevelKey): UnisonHostRow | null {
  return data.hosts.find((h) => h.key === key) ?? null;
}

/** A landing's row text (T211): `B1’s stations and sensors → P-NSPS-D (draft, B2)`. */
export function landingText(l: Pick<UnisonLanding, 'levelCode' | 'host' | 'hostState'> & { cell?: string | null }): string {
  const host = `${l.host.label}${l.host.kind === 'device' ? ' (in the baseline)' : ''}`;
  // a grid riser's landing is one area's chain (T223): `02 · CONCOURSE LVL - AREA 45’s stations …`
  const who = l.cell ? `${l.levelCode ?? '?'} · ${l.cell}` : (l.levelCode ?? '?');
  return `${who}’s stations and sensors → ${host}${l.hostState === 'rejected' ? ' · host draft rejected' : ''}`;
}

/** The landings listed under a level (T211): its own chain's, and every chain that lands on a host there. */
export function landingsOn(data: Pick<DraftReviewData, 'landings'>, key: LevelKey): UnisonLanding[] {
  return data.landings.filter((l) => l.key === key || l.hostKey === key);
}

/** An end's identity for "the same connection" (T211): a draft device that has become a device (`deviceForDraft`) is that device. */
export function endIdentity(data: Pick<DraftReviewData, 'devices' | 'devicesLive'>, e: Pick<Endpoint, 'kind' | 'id'>): string {
  if (e.kind === 'draft_device') {
    const d = data.devices.find((x) => x.id === e.id);
    const dev = d ? deviceForDraft(data, d) : null;
    if (dev) return `device:${dev.id}`;
  }
  return `${e.kind}:${e.id}`;
}

/**
 * An open cable draft with this code and these two ends, either way round (T211): what + Draft
 * cable offers instead of a second draft for one cable (D2) — Landry's duplicate of the DMX run
 * from B1 to B2, added by hand on B2 where the draft was not listed. Open (proposed) drafts only;
 * a draft whose ends are not both resolved does not match.
 */
export function openDraftLike(data: Pick<DraftReviewData, 'cables' | 'devices' | 'devicesLive'>, code: string, a: Pick<Endpoint, 'kind' | 'id'>, b: Pick<Endpoint, 'kind' | 'id'>): CableDraftRow | null {
  const want = [endIdentity(data, a), endIdentity(data, b)].sort().join('|');
  return (
    data.cables.find((c) => {
      if (c.state !== 'proposed' || c.code !== code || !c.ends.from || !c.ends.to) return false;
      return [endIdentity(data, c.ends.from), endIdentity(data, c.ends.to)].sort().join('|') === want;
    }) ?? null
  );
}

// ------------------------------------------------------------------ accessory drafts (T126)

/** A draft's place in its BOM (page, line), for "nearest, preceding first" (D27); a hand draft has none. */
const bomOrder = (d: DeviceDraftRow): number | null => {
  const page = num(d.sourceRef?.page);
  const line = num(d.sourceRef?.line);
  return page != null && line != null ? page * 100_000 + line : null;
};

/** `a` sorts before `b`, element by element. */
function before(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}

/**
 * Flag every live draft whose model is an accessory-only type (T126) and find its parent: a draft
 * of the same level key, not rejected, not an accessory itself, nothing placed from it, whose type
 * lists the accessory — the same import first, then the nearest line before it, then after it.
 * A flagged draft waits in Needs review.
 */
export function markAccessories(devices: DeviceDraftRow[], types: DeviceTypes): void {
  const accessory = new Map<string, NonNullable<ReturnType<typeof accessoryTypeOf>>>();
  for (const d of devices) {
    const t = d.state === 'rejected' ? null : accessoryTypeOf(types, d.model);
    if (t) accessory.set(d.id, t);
  }
  if (!accessory.size) return;
  for (const d of devices) {
    const acc = accessory.get(d.id);
    if (!acc) continue;
    const key = levelKeyOf(d.levelId, d.sourceRef, d.levelBasis);
    const at = bomOrder(d);
    let best: DeviceDraftRow | null = null;
    let bestScore: number[] | null = null;
    for (const p of devices) {
      if (p === d || p.state === 'rejected' || p.placed > 0 || accessory.has(p.id) || levelKeyOf(p.levelId, p.sourceRef, p.levelBasis) !== key) continue;
      const pt = typeOfModel(types, p.model);
      if (!pt || !listsAccessory(types, pt, acc)) continue;
      const po = bomOrder(p);
      const score = [p.importBatchId === d.importBatchId ? 0 : 1, at != null && po != null && po <= at ? 0 : 1, at != null && po != null ? Math.abs(at - po) : Infinity];
      if (!bestScore || before(score, bestScore)) {
        best = p;
        bestScore = score;
      }
    }
    d.accessoryOf = { model: acc.model, parentId: best?.id ?? null, parentLabel: best ? (best.name ? `${best.name} (${best.model ?? '?'})` : (best.model ?? '?')) : null };
    d.flagged = true;
  }
}

// ------------------------------------------------------------------ views

export function matchesFilter(r: { state: DraftState; flagged: boolean; conflicts: string[] }, f: DraftFilter): boolean {
  switch (f) {
    case 'open':
      return r.state === 'proposed';
    case 'review':
      return r.state === 'proposed' && r.flagged;
    case 'conflict':
      return r.state === 'proposed' && r.conflicts.length > 0;
    case 'accepted':
      return r.state === 'accepted' || r.state === 'edited';
    case 'rejected':
      return r.state === 'rejected';
    default:
      return true;
  }
}

export type SortKey = 'confidence' | 'model' | 'state';

/** The rows of one level under a filter; lowest confidence first by default (what needs eyes first). */
export function devicesOn(data: DraftReviewData, key: LevelKey, f: DraftFilter, sort: SortKey = 'confidence'): DeviceDraftRow[] {
  const rows = data.devices.filter((d) => levelKeyOf(d.levelId, d.sourceRef, d.levelBasis) === key && matchesFilter(d, f));
  return sortRows(rows, sort, (d) => d.model ?? '');
}

export function cablesOn(data: DraftReviewData, key: LevelKey, f: DraftFilter, sort: SortKey = 'confidence'): CableDraftRow[] {
  const rows = data.cables.filter((c) => listedOn(c, key) && matchesFilter(c, f));
  // open lines with no wire code first (T108: "What is this cable?"), then by the sort
  const asking = (c: CableDraftRow) => c.state === 'proposed' && c.unknownCode;
  return sortRows(rows, sort, (c) => `${c.code ?? ''} ${c.fromLabel ?? ''}`).sort((a, b) => Number(asking(b)) - Number(asking(a)));
}

const STATE_ORDER: Record<DraftState, number> = { proposed: 0, edited: 1, accepted: 1, rejected: 2 };

function sortRows<T extends { confidence: number | null; state: DraftState; id: string }>(rows: T[], sort: SortKey, text: (r: T) => string): T[] {
  return [...rows].sort((a, b) => {
    if (sort === 'model') return text(a).localeCompare(text(b)) || a.id.localeCompare(b.id);
    if (sort === 'state') return STATE_ORDER[a.state] - STATE_ORDER[b.state] || (a.confidence ?? 2) - (b.confidence ?? 2) || a.id.localeCompare(b.id);
    return (a.confidence ?? 2) - (b.confidence ?? 2) || text(a).localeCompare(text(b)) || a.id.localeCompare(b.id);
  });
}

/** The header counts of one level: devices, cables, and the open drafts that wait in Needs review. */
export function levelCounts(data: DraftReviewData, key: LevelKey): { devices: number; cables: number; review: number; bulk: number } {
  const ds = data.devices.filter((d) => levelKeyOf(d.levelId, d.sourceRef, d.levelBasis) === key && d.state !== 'rejected');
  const cs = data.cables.filter((c) => listedOn(c, key) && c.state !== 'rejected');
  const review = [...ds, ...cs].filter((r) => r.state === 'proposed' && r.flagged).length;
  return { devices: ds.length, cables: cs.length, review, bulk: bulkDevices(data, key).length + bulkCables(data, key).length };
}

/** Device drafts Accept all takes: open, ≥ 0.9, no conflict, nothing to choose, on a level. */
export function bulkDevices(data: DraftReviewData, key: LevelKey, min = BULK_MIN): DeviceDraftRow[] {
  return data.devices.filter(
    (d) =>
      levelKeyOf(d.levelId, d.sourceRef, d.levelBasis) === key &&
      d.state === 'proposed' &&
      d.levelId != null &&
      d.confidence != null &&
      d.confidence >= min &&
      d.conflicts.length === 0 &&
      Object.keys(d.needs).length === 0 &&
      !d.accessoryOf,
  );
}

/** Cable drafts Accept all takes: open, ≥ 0.9, no conflict, a code and both ends resolved. Their cables stay unconfirmed (D6). */
export function bulkCables(data: DraftReviewData, key: LevelKey, min = BULK_MIN): CableDraftRow[] {
  return data.cables.filter(
    (c) =>
      listedOn(c, key) &&
      c.state === 'proposed' &&
      c.confidence != null &&
      c.confidence >= min &&
      c.conflicts.length === 0 &&
      c.code != null &&
      c.ends.from != null &&
      c.ends.to != null,
  );
}

/** The level's mismatch list: device sentences, then cable sentences, each pointing at its draft. */
export function mismatchList(data: DraftReviewData, key: LevelKey): Mismatch[] {
  const code = (id: string | null) => data.levels.find((l) => l.levelId === id)?.code ?? null;
  const out: Mismatch[] = [];
  const nRun = new Set<string>();
  for (const c of data.cables) {
    if (c.code !== 'N' || c.state === 'rejected') continue;
    for (const e of [c.ends.from, c.ends.to]) if (e?.kind === 'draft_device') nRun.add(e.id);
  }
  for (const d of data.devices) {
    if (levelKeyOf(d.levelId, d.sourceRef, d.levelBasis) !== key || d.state === 'rejected') continue;
    for (const text of deviceMismatches(d, code, nRun.has(d.id))) out.push({ draftId: d.id, kind: 'device', text });
  }
  for (const c of data.cables) {
    if (!listedOn(c, key) || c.state !== 'proposed') continue;
    for (const text of cableMismatches(c)) out.push({ draftId: c.id, kind: 'cable', text });
  }
  return out;
}

// ------------------------------------------------------------------ endpoint options

/**
 * The live device a draft device has become: one placed from it (`baseline_ref`, T46), else the
 * one device on its level that is plainly the same — the same panel tag, or the only device of
 * its role (T115; its category when the role is `other`) when the draft names no tag and counts
 * one (the seeded master's panels, racks and NSPS, D30). Null when there is none or more than one.
 */
export function deviceForDraft(
  data: Pick<DraftReviewData, 'devicesLive'>,
  d: Pick<DeviceDraftRow, 'id' | 'levelId' | 'name' | 'category' | 'qty'> & { role?: Role | null },
): DraftReviewData['devicesLive'][number] | null {
  // one matcher with the rules (`deviceOfDraft`, T208): the Unison host R2e reads is the device this panel names
  return deviceOfDraft(data.devicesLive, { ...d, role: draftRole(d) });
}

/** A draft's role (T115): the one the extraction read, else its category's. */
export function draftRole(d: { role?: Role | null; category: string | null }): Role {
  return d.role ?? roleOfCategory(d.category);
}

/** A draft device as an endpoint reads (T137): its model and name, and its level — `P-NSPS-D (draft, 03)`. */
export function draftDeviceLabel(d: Pick<DeviceDraftRow, 'model' | 'name' | 'category' | 'levelCode'>): string {
  const what = [...new Set([d.model, d.name].filter((x): x is string => !!x))].join(' ') || d.category || '?';
  return `${what} (draft${d.levelCode ? `, ${d.levelCode}` : ''})`;
}

/**
 * An endpoint labelled from what it is now (T137): a draft device by its model, name and level, a
 * device by its ID and text, a placeholder by its label. A candidate's riser text stays as `riser`
 * when the label does not already say it (`PARADIGM P-NSPS-DIN` on a `P-NSPS-D`); the stored
 * candidates are not rewritten. An endpoint this iPad has no record for keeps its stored label.
 */
export function endpointLabel(data: Pick<DraftReviewData, 'devices' | 'devicesLive' | 'placeholders'>, e: Endpoint): Endpoint {
  let label: string | undefined;
  if (e.kind === 'draft_device') {
    const d = data.devices.find((x) => x.id === e.id);
    label = d ? draftDeviceLabel(d) : undefined;
  } else if (e.kind === 'device') label = data.devicesLive.find((x) => x.id === e.id)?.label;
  else label = data.placeholders.find((x) => x.id === e.id)?.label;
  const now = label ?? e.label;
  const riser = e.riser?.trim() && !now.toUpperCase().includes(e.riser.trim().toUpperCase()) ? e.riser.trim() : null;
  return { ...e, label: now, riser };
}

/**
 * Where an endpoint choice sits in the picker (T207): the riser's own reading of this end first,
 * then this level, then the other levels, then the project's placeholders.
 */
export type EndpointGroup = 'riser' | 'level' | 'other' | 'placeholder';
/** One row of the end picker: the endpoint, its group, and the text a search matches (upper case). */
export type EndpointChoice = { end: Endpoint; group: EndpointGroup; match: string };

/**
 * A draft that stands for a device of its own in the picker (T207): not rejected, not an
 * accessory (T126), not every unit placed (its devices are listed), and not a draft the baseline
 * already has as one device (`deviceForDraft` with nothing placed, D30 — listed as that device).
 */
function pickableDraft(data: Pick<DraftReviewData, 'devicesLive'>, d: DeviceDraftRow): boolean {
  if (d.state === 'rejected' || d.accessoryOf) return false;
  if (d.placed >= Math.max(1, d.qty ?? 1)) return false;
  return !(d.placed === 0 && deviceForDraft(data, d));
}

const sortKey = (s: string) => s.toUpperCase();
const byLabel = (a: Endpoint, b: Endpoint) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' });

/**
 * What a cable draft's end can be set to (T207, D300 (7): "Select the devices directly"), best
 * first and grouped, every level's devices and draft devices not yet placed (T136) included:
 *
 * 1. `riser` — the end's candidates (an existing draft's own reading), a candidate draft that has
 *    become a device listed as that device first (`(in the baseline)`).
 * 2. `level` — the live devices of `levelId` by label, then its draft devices not yet placed.
 * 3. `other` — the same for every other level in floor order, then drafts with no level (the pool).
 * 4. `placeholder` — the project's placeholders by label.
 *
 * Each endpoint once (its first group); labels by `endpointLabel`'s rules. A row's `match` holds
 * its label, the riser's text and what else names it (a device's Device text, panel tag and
 * category; a draft's model, name and category), for `matchChoices`.
 */
export function endpointChoices(data: DraftReviewData, levelId: string | null, candidates: readonly Endpoint[] = []): EndpointChoice[] {
  const out: EndpointChoice[] = [];
  const seen = new Set<string>();
  const add = (end: Endpoint, group: EndpointGroup, ...also: (string | null | undefined)[]) => {
    const k = `${end.kind}:${end.id}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ end, group, match: [end.label, end.riser, ...also].filter((x): x is string => !!x).map(sortKey).join('\n') });
  };
  const draftById = new Map(data.devices.map((d) => [d.id, d]));
  const liveById = new Map(data.devicesLive.map((d) => [d.id, d]));
  const deviceEnd = (d: DraftReviewData['devicesLive'][number], label = d.label): Endpoint => ({ kind: 'device', id: d.id, label, levelId: d.levelId });
  const draftEnd = (d: DeviceDraftRow): Endpoint => ({ kind: 'draft_device', id: d.id, label: draftDeviceLabel(d), levelId: d.levelId });
  const deviceWords = (d: DraftReviewData['devicesLive'][number]) => [d.device, d.panelName, d.category];
  const draftWords = (d: DeviceDraftRow) => [d.model, d.name, d.category];

  for (const e of candidates) {
    const dd = e.kind === 'draft_device' ? draftById.get(e.id) : undefined;
    const dev = dd ? deviceForDraft(data, dd) : null;
    if (dev) add(deviceEnd(dev, `${dev.label} (in the baseline)`), 'riser', ...deviceWords(dev));
    const live = e.kind === 'device' ? liveById.get(e.id) : undefined;
    add(e, 'riser', ...(dd ? draftWords(dd) : live ? deviceWords(live) : []));
  }

  const devicesOf = (id: string | null) => data.devicesLive.filter((d) => d.levelId === id).map((d) => ({ d, end: deviceEnd(d) })).sort((a, b) => byLabel(a.end, b.end));
  const draftsOf = (id: string | null) => data.devices.filter((d) => d.levelId === id && pickableDraft(data, d)).map((d) => ({ d, end: draftEnd(d) })).sort((a, b) => byLabel(a.end, b.end));
  const level = (id: string | null, group: EndpointGroup) => {
    for (const { d, end } of devicesOf(id)) add(end, group, ...deviceWords(d));
    for (const { d, end } of draftsOf(id)) add(end, group, ...draftWords(d));
  };
  if (levelId) level(levelId, 'level');
  for (const l of data.levels) if (l.levelId && l.levelId !== levelId) level(l.levelId, 'other');
  for (const { d, end } of draftsOf(null)) add(end, 'other', ...draftWords(d));
  for (const p of data.placeholders) add({ kind: 'placeholder', id: p.id, label: p.label, levelId: p.levelId }, 'placeholder', p.kind);
  return out;
}

/** The choices a search keeps (every word, in any order, anywhere in what names the row); all of them with no query. */
export function matchChoices(list: readonly EndpointChoice[], query: string): EndpointChoice[] {
  const words = query.trim().toUpperCase().split(/\s+/).filter(Boolean);
  return words.length ? list.filter((c) => words.every((w) => c.match.includes(w))) : [...list];
}

/** `endpointChoices` for one side of a draft (From on its level, To on its far end's), searched. */
export function endpointOptions(data: DraftReviewData, c: CableDraftRow, side: Side, query = ''): Endpoint[] {
  const levelId = side === 'from' ? c.levelId : (c.toLevelId ?? c.levelId);
  return matchChoices(endpointChoices(data, levelId, c.candidates[side]), query).map((x) => x.end);
}

/**
 * Open drafts that wait in Needs review (D11: under 0.7 or carrying a conflict), counted for the
 * Needs review screen's Extraction tab, which links to the draft review. No review items are
 * written for them: the draft's own state is the record.
 */
export async function flaggedDraftCounts(store: Store, projectId: string): Promise<{ devices: number; cables: number }> {
  const count = async (table: 'draft_device' | 'draft_cable') => {
    const rows = await store.db.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ? AND deleted_at IS NULL AND state = 'proposed'
       AND ((conflicts IS NOT NULL AND conflicts NOT IN ('[]', 'null')) OR (confidence IS NOT NULL AND confidence < ?))`,
      [projectId, REVIEW_BELOW],
    );
    return Number(rows[0]?.n ?? 0);
  };
  return { devices: await count('draft_device'), cables: await count('draft_cable') };
}
