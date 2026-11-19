/**
 * Rule parameters (T102, D176, D211): the owners, wordings and statuses the rules write, as
 * settings instead of constants. `PARAMS` is the catalogue — every parameter with its built-in
 * default (the D175 / D177 / D210 readings, so a project with no rows behaves exactly as before)
 * and the line the Rules tab shows beside it. Stored values live in `rule_param` rows:
 *
 * - `project_id` = a project: that project's value (`accepted`), edited as `Master edit` ops;
 * - `project_id` null: the app-level default, a `draft` until accepted; project creation copies
 *   the accepted ones (server `projects.py`), so a later app-level edit never moves a project.
 *
 * A project reads its own rows only; no row, or `value` null, is the built-in default. Per-code
 * parameters (`*_by_code`) store a map `{code: value}` merged over the default map, `*` standing
 * for any code without an entry — adding a cable code's owner or wording is an entry, not a
 * release. A plain value stored for a per-code parameter (one written before the parameter was
 * per code, T103) reads as that value for every code. A **sparse** map (`sparse`, T199) has
 * entries for some keys only and no fallback: a key with none has no value (`RuleParams.entry`).
 * `text_by_role` is such a map keyed by device role instead of cable code.
 *
 * Templates name what they are filled with in angle brackets (`Run <signal> to <far end>`); a
 * placeholder with nothing to fill it drops out with the joining word before it ("Run DMX").
 * Pure: no store, no React.
 */

import { vocab, type ConnectionStatus, type Owner } from '@field-survey/core';

import { hashUuid, stableStringify } from './hash';

export type ParamKind = 'owner' | 'text' | 'status' | 'bool' | 'side' | 'owner_by_code' | 'text_by_code' | 'bool_by_code' | 'status_by_code' | 'text_by_role';

/** One code's entry of a per-code map: a string (owner, text) or a flag (`bool_by_code`). */
export type CodeEntry = string | boolean;

/** A stored or resolved value: a string (owner, text, status, side), a flag, or a per-code map. */
export type ParamValue = string | boolean | Readonly<Record<string, CodeEntry>>;

export interface ParamSpec {
  /** The rule that reads it (`R3a`, `E7`…; `R3` = the signal words R3a / R3b share, `R5` = the gate). */
  rule: string;
  key: string;
  kind: ParamKind;
  /** What the value is, as the Rules tab labels it. */
  label: string;
  /** "What this changes": the records and texts that follow the value. */
  changes: string;
  default: ParamValue;
  /** Placeholders a template may use (text kinds). */
  placeholders?: readonly string[];
  /** A map with no fallback (T199): a key without an entry has no value — not `*`'s, not the key itself. */
  sparse?: boolean;
}

/** `[rule, key]`, or `[rule, key, code]` for one code of a per-code parameter. */
export type ParamRef = readonly [rule: string, key: string, code?: string | null];

/** `''` in a status parameter: the end gets no status (`Unsurveyed`). */
export const NO_STATUS = '';

const FAR = ['<signal>', '<far end>'] as const;

/** The catalogue, in the order the Rules tab lists it (grouped by `rule`). */
export const PARAMS: readonly ParamSpec[] = [
  // --- R3: the signal word per cable code (R3a / R3b item text, card labels)
  {
    rule: 'R3',
    key: 'signal',
    kind: 'text_by_code',
    label: 'Signal word per cable code',
    changes: 'The <signal> of every Run / Terminate item ("Run DMX to …", "Terminate network to …"). A new code with a word here is also accepted by the cable-code lint.',
    default: { X: 'DMX', N: 'network', NG: 'network & ground', U: 'Unison', F: 'fiber', P: 'panic', UV: 'UHCI-WM partition sensor', '0-10V': '0-10V', '120V': '120V', '277V': '277V', '208V': '208V', D: 'DALI' },
  },
  // --- R3a: Run and Terminate items
  {
    rule: 'R3a',
    key: 'run.item',
    kind: 'text_by_code',
    label: 'Run item text',
    changes: 'The item raised on an end that is Not installed (wire not pulled).',
    default: { '*': 'Run <signal> to <far end>', '0-10V': 'Run and land 0-10V control wiring' },
    placeholders: FAR,
  },
  {
    rule: 'R3a',
    key: 'run.owner',
    kind: 'owner_by_code',
    label: 'Run item owner',
    changes: 'Who pulls the wire: the Owner of each Run item.',
    default: { '*': 'EC' },
  },
  {
    rule: 'R3a',
    key: 'run.end',
    kind: 'side',
    label: 'Which end holds the Run item',
    changes: 'When both ends of a wire are surveyed Not installed, the one Run item goes on this end (D177: the start of the run).',
    default: 'A',
  },
  {
    rule: 'R3a',
    key: 'terminate.item',
    kind: 'text_by_code',
    label: 'Termination item text',
    changes: 'The item raised on an end that is Issue "not terminated" / "not landed" (the wire is run).',
    default: { '*': 'Terminate <signal> to <far end>', '0-10V': 'Land 0-10V control wiring', '120V': 'Land 120V power', '277V': 'Land 277V power', '208V': 'Land 208V power' },
    placeholders: FAR,
  },
  {
    rule: 'R3a',
    key: 'terminate.owner',
    kind: 'owner_by_code',
    label: 'Termination item owner',
    changes: 'Who terminates: the Owner of each Termination item.',
    default: { '*': 'EC', X: 'EC/ETC', N: 'ETC', NG: 'ETC', U: 'ETC', F: 'EC/ETC' },
  },
  // --- R3b: termination kit item (T103: every cable code that takes kits, `R4b.kit`)
  { rule: 'R3b', key: 'item', kind: 'text', label: 'Item text', changes: 'The kit item of an end Issue "no term kit" on a cable that takes termination kits.', default: 'Terminate <signal> to <far end>', placeholders: FAR },
  { rule: 'R3b', key: 'owner', kind: 'owner', label: 'Owner', changes: 'The Owner of each kit item.', default: 'EC/ETC' },
  {
    rule: 'R3b',
    key: 'notes',
    kind: 'text_by_code',
    label: 'Notes',
    changes: 'The Notes of each kit item (and how an imported kit item is recognised).',
    default: { '*': 'Waiting on <signal> Termination Kits', X: 'Waiting on DMX Termination Kits', F: 'Waiting on Fiber Termination Kits', N: 'Waiting on Network Termination Kits', NG: 'Waiting on Network Termination Kits' },
    placeholders: ['<signal>'],
  },
  // --- R3c: the address items (T146, D245, D246): Neuron ID, IP address, DMX address
  // T169 (D258): one item per floor and kind, worded "all" when no device on the floor that needs the address has one, "some" otherwise
  { rule: 'R3c', key: 'item', kind: 'text', label: 'Neuron ID item text (none has one)', changes: 'The Neuron ID item of a floor where no device has its Neuron ID yet.', default: 'Missing all Device Neuron IDs' },
  { rule: 'R3c', key: 'some.item', kind: 'text', label: 'Neuron ID item text (some have one)', changes: 'The Neuron ID item of a floor where some devices have their Neuron ID and some do not.', default: 'Missing some Device Neuron IDs' },
  { rule: 'R3c', key: 'owner', kind: 'owner', label: 'Neuron ID item owner', changes: 'The Owner of the Neuron ID item (EC or ETC, depending on the job — D246).', default: 'EC' },
  { rule: 'R3c', key: 'ip.item', kind: 'text', label: 'IP address item text (none has one)', changes: 'The IP address item of a floor where no device has its IP address yet.', default: 'Missing all Device IP addresses' },
  { rule: 'R3c', key: 'ip.some.item', kind: 'text', label: 'IP address item text (some have one)', changes: 'The IP address item of a floor where some devices have their IP address and some do not.', default: 'Missing some Device IP addresses' },
  { rule: 'R3c', key: 'ip.owner', kind: 'owner', label: 'IP address item owner', changes: 'The Owner of the IP address item (ETC owns IP addresses — D246).', default: 'ETC' },
  { rule: 'R3c', key: 'dmx.item', kind: 'text', label: 'DMX address item text (none has one)', changes: 'The DMX address item of a floor where no device has its DMX address yet.', default: 'Missing all Device DMX addresses' },
  { rule: 'R3c', key: 'dmx.some.item', kind: 'text', label: 'DMX address item text (some have one)', changes: 'The DMX address item of a floor where some devices have their DMX address and some do not.', default: 'Missing some Device DMX addresses' },
  { rule: 'R3c', key: 'dmx.owner', kind: 'owner', label: 'DMX address item owner', changes: 'The Owner of the DMX address item (EC or ETC, depending on the job — D246).', default: 'EC' },
  { rule: 'R3c', key: 'device_text', kind: 'text', label: 'Device text (none has one)', changes: 'The Punch List Device cell of an address item worded "all".', default: 'All devices' },
  { rule: 'R3c', key: 'some.device_text', kind: 'text', label: 'Device text (some have one)', changes: 'The Punch List Device cell of an address item worded "some" (its Notes list the devices).', default: 'See notes' },
  { rule: 'R3c', key: 'all.notes', kind: 'text', label: 'Notes (none has one)', changes: 'The Notes of an address item worded "all" (no list: every device on the floor that needs the address is missing it).', default: 'All devices on this floor' },
  {
    rule: 'R3c',
    key: 'neuron_codes',
    kind: 'bool_by_code',
    label: 'Cable codes that need a Neuron ID',
    changes: 'A device that gets a wire of a code that is on needs a Neuron ID (stations and sensors ride the Unison bus and always count; an NSPS or rack hosts the bus and never does unless its type says Needed). The Neuron ID setting on a type overrides it.',
    default: { '*': false, U: true },
  },
  {
    rule: 'R3c',
    key: 'ip_codes',
    kind: 'bool_by_code',
    label: 'Cable codes that need an IP address',
    changes: 'A device that gets a wire of a code that is on needs an IP address. The IP address setting on a type overrides it.',
    default: { '*': false, N: true, NG: true },
  },
  {
    rule: 'R3c',
    key: 'dmx_codes',
    kind: 'bool_by_code',
    label: 'Cable codes that need a DMX address',
    changes: 'A device that gets a wire of a code that is on needs a DMX address. The DMX address setting on a type overrides it.',
    default: { '*': false, X: true },
  },
  // --- R4: parts
  { rule: 'R4a', key: 'owner', kind: 'owner', label: 'Owner of missing parts', changes: 'The Owner every rule-made part gets (R4b); a part with another owner is flagged.', default: 'EC' },
  {
    rule: 'R4b',
    key: 'kit',
    kind: 'bool_by_code',
    label: 'Takes termination kits',
    changes: 'A cable of a code that is on gets a termination kit part at each device end: on an unpulled run once its Run item is accepted, on a pulled one once its kit item is. A cable\'s own Termination kits setting overrides its code. Off: no kit item, no kit part, and a kit part on such a cable is flagged.',
    default: { '*': false, X: true, F: true, N: true, NG: true },
  },
  {
    rule: 'R4b',
    key: 'part',
    kind: 'text_by_code',
    label: 'Part text',
    changes: 'The kit part made for each end.',
    default: { '*': '<signal> termination kit - <far end> run', X: 'DMX termination kit - <far end> run', F: 'Fiber termination kit - <far end> run', N: 'Network termination kit - <far end> run', NG: 'Network termination kit - <far end> run' },
    placeholders: FAR,
  },
  { rule: 'R4b', key: 'notes', kind: 'text', label: 'Notes', changes: 'The Notes of each kit part.', default: 'Need to be ordered' },
  // --- R2g: library runs (T199, D290 (3), D293). What a run gets where its row in the Library
  // gives no text of its own; a text typed on the row wins. These carry the values R2c / R2d wrote
  // by role before the by-role tables retired. An EBDK's panic (P) run has no far end and no To
  // here: it runs to a device a person picks (D293 (1), D294); a panic run on any other device is
  // an input From `panic_source` To the device (T206, D300 (6)).
  // A power feed (120V, 277V, 208V — any `<n>V` code, T204) reads From its source To the device.
  {
    rule: 'R2g',
    key: 'from',
    kind: 'text_by_code',
    sparse: true,
    label: 'From text per cable code',
    changes: 'The From of a library run whose row gives none — a power feed\'s source (T204). No entry: the device\'s own name; a power feed with none reads "<n>v Power".',
    default: { '120V': '120v Power', '277V': '277v Power', '208V': '208v Power' },
  },
  { rule: 'R2g', key: 'to', kind: 'text_by_code', sparse: true, label: 'To text per cable code', changes: 'The To of a library run whose row gives none. A power feed reads the next setting first, and with neither its device\'s own name.', default: { '0-10V': 'Fixtures' } },
  {
    rule: 'R2g',
    // the key from before T204, kept so stored rows need no migration; read for every feed code
    key: 'to_120v',
    kind: 'text_by_role',
    sparse: true,
    label: 'Power feed To text by what it feeds',
    changes: 'The To of a power feed (120V, 277V, 208V) whose row gives none, by the role of the device it feeds (D52, D293 (3), T204). A role with no entry reads the To text per cable code, else the device\'s own name.',
    default: { nsps: 'P-NSPS-D Power Supply', equipment_rack: 'Equipment rack' },
  },
  {
    rule: 'R2g',
    key: 'far',
    kind: 'text_by_code',
    sparse: true,
    label: 'Far end per cable code',
    changes: 'The far end of a library run whose row names none: the project\'s placeholder of that label, else the text — a power feed\'s source. No entry: the far end is left for a person to pick (an EBDK\'s panic run goes to a device, D294); a power feed with none ends on "<n>v Power".',
    default: { '0-10V': 'Fixtures', '120V': '120v Power', '277V': '277v Power', '208V': '208v Power' },
  },
  {
    rule: 'R2g',
    key: 'panic_source',
    kind: 'text',
    label: 'Panic source of a device that receives panic',
    changes: 'Only an EBDK creates a panic output (D300 (6), T206): a panic (P) run on any other device reads From this source To the device, its far end on the project\'s placeholder of this label (else the text). On the connection a person picks or adds another placeholder, or picks an EBDK: the run is then that EBDK\'s, one cable. The per-code From / To / far end of P are an EBDK\'s.',
    default: 'Panic source (by others)',
  },
  { rule: 'R2g', key: 'status', kind: 'status_by_code', sparse: true, label: 'Starting status per cable code', changes: 'The status a library run starts with where its row gives none. No entry: Unsurveyed. P is treated as run.', default: { P: 'Installed, untested' } },
  // --- R2e: Unison — one connection per station and sensor, one generic row per host (T208, D314).
  // The `bus.to_nsps` / `bus.to_rack` wordings of the per-level pair went with it: a stored row of one is not read.
  { rule: 'R2e', key: 'host.to', kind: 'text', label: 'Unison host row To text', changes: 'The To of the one generic Unison row a source device (NSPS, rack, P-ACP) has for the stations and sensors that land on it; its far end is the project\'s placeholder of that kind. A station\'s or sensor\'s own row reads To the source device\'s name.', default: 'Stations & Sensors' },
  { rule: 'R2e', key: 'status', kind: 'status', label: 'Unison starting status', changes: 'The status a drafted Unison row starts with, a station\'s or sensor\'s own and the source device\'s generic row (none = Unsurveyed).', default: NO_STATUS },
  // --- R2f: out-of-scope runs
  { rule: 'R2f', key: 'status', kind: 'status', label: 'Status of an out-of-scope run', changes: 'What an unsurveyed end on, or running to, an out-of-scope level is offered.', default: 'Not started' },
  // --- R5: the survey gate
  { rule: 'R5', key: 'enabled', kind: 'bool', label: 'Far-end items wait for that floor\'s survey', changes: 'Off: R3a / R3b items are raised on ends of levels nobody has surveyed yet.', default: true },
  // --- E5: 0-10V card short
  { rule: 'E5', key: 'item', kind: 'text', label: 'Item text', changes: 'The panel\'s item when its ERP-FT-LVD cards are short.', default: 'Land 0-10V control wiring' },
  { rule: 'E5', key: 'owner', kind: 'owner', label: 'Owner', changes: 'The Owner of that item.', default: 'EC' },
  // --- quick actions (the device card)
  { rule: 'E6', key: 'item', kind: 'text', label: 'Item text', changes: 'The Spot-check fixed item.', default: 'Spot check: <found>', placeholders: ['<found>'] },
  { rule: 'E6', key: 'owner', kind: 'owner', label: 'Owner', changes: 'The Owner of the Spot-check item.', default: 'ETC' },
  { rule: 'E6', key: 'notes', kind: 'text', label: 'Notes', changes: 'The Notes of the Spot-check item.', default: 'Reterminated - all good' },
  { rule: 'E7', key: 'device_note', kind: 'text', label: 'Device note', changes: 'Appended to the device Notes by Non-ETC device.', default: 'Not Installed; installed <category> at location appears to be a <make>, confirm.', placeholders: ['<category>', '<make>'] },
  { rule: 'E7', key: 'item', kind: 'text', label: 'Item text', changes: 'The item Non-ETC device makes.', default: 'Confirm existing <category> at location is a <make>, not a <model>', placeholders: ['<category>', '<make>', '<model>'] },
  { rule: 'E7', key: 'owner', kind: 'owner', label: 'Owner', changes: 'The Owner of that item.', default: 'EC' },
  { rule: 'E9', key: 'room', kind: 'text', label: 'Room / Location', changes: 'What Relocated writes in Room / Location.', default: '<new room>; moved from <old room>', placeholders: ['<new room>', '<old room>'] },
  { rule: 'not_found', key: 'note', kind: 'text', label: 'Device note', changes: 'Appended to the device Notes by Not found on site.', default: 'Not Installed.' },
];

const SPEC = new Map(PARAMS.map((p) => [`${p.rule}|${p.key}`, p] as const));

export function paramSpec(rule: string, key: string): ParamSpec | null {
  return SPEC.get(`${rule}|${key}`) ?? null;
}

/** A map kind: a value per cable code (or, `text_by_role`, per device role). */
export function isByCode(kind: ParamKind): boolean {
  return kind === 'owner_by_code' || kind === 'text_by_code' || kind === 'bool_by_code' || kind === 'status_by_code' || kind === 'text_by_role';
}

/**
 * The row id of a parameter: a hash of (scope, rule, key), the same on every iPad and on the
 * server (`app/rule_params.py`), so two people setting one parameter offline make one row (D169).
 */
export function ruleParamId(projectId: string | null, ruleId: string, key: string): string {
  return hashUuid('field-survey:rule_param', [projectId ?? 'app', ruleId, key]);
}

/** A `rule_param` row as the rules read it. */
export interface RuleParamRow {
  id: string;
  project_id: string | null;
  rule_id: string;
  key: string;
  value: unknown;
  state: 'draft' | 'accepted' | 'rejected';
  deleted_at: string | null;
}

const OWNERS: readonly string[] = vocab.OWNER;
const STATUSES: readonly string[] = vocab.CONNECTION_STATUS;

/** Is `v` a usable value of one entry of this kind (a per-code map's entry, or a plain value)? */
export function validEntry(kind: ParamKind, v: unknown): v is CodeEntry {
  switch (kind) {
    case 'owner':
    case 'owner_by_code':
      return typeof v === 'string' && OWNERS.includes(v);
    case 'text':
    case 'text_by_code':
    case 'text_by_role':
      return typeof v === 'string' && v.trim() !== '';
    case 'status':
    case 'status_by_code':
      return typeof v === 'string' && (v === NO_STATUS || STATUSES.includes(v));
    case 'side':
      return v === 'A' || v === 'B';
    case 'bool':
    case 'bool_by_code':
      return typeof v === 'boolean';
  }
}

const trimmed = (v: CodeEntry): CodeEntry => (typeof v === 'string' ? v.trim() : v);

/**
 * The value a stored one resolves to: a per-code map merged over the default map (bad entries
 * dropped), else the stored value when valid, else the default. Never throws on bad data: a
 * value another app version wrote falls back to the default.
 */
export function resolveValue(spec: ParamSpec, stored: unknown): ParamValue {
  if (isByCode(spec.kind)) {
    const out: Record<string, CodeEntry> = { ...(spec.default as Record<string, CodeEntry>) };
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      for (const [code, v] of Object.entries(stored as Record<string, unknown>)) {
        if (code.trim() && validEntry(spec.kind, v)) out[code.trim()] = trimmed(v);
      }
    } else if (stored != null && validEntry(spec.kind, stored)) {
      // a plain value from before the parameter was per code (T103): the same for every code
      for (const code of Object.keys(out)) out[code] = trimmed(stored);
      out['*'] = trimmed(stored);
    }
    return out;
  }
  if (stored != null && validEntry(spec.kind, stored)) return typeof stored === 'string' && spec.kind === 'text' ? stored.trim() : stored;
  return spec.default;
}

/** The parameters one scope resolves to (a project's live, accepted rows), with lookups. */
export class RuleParams {
  private readonly values = new Map<string, ParamValue>();
  private readonly stored = new Map<string, RuleParamRow>();

  /** `rows`: the scope's rows; deleted, rejected and draft rows are skipped. */
  constructor(rows: readonly RuleParamRow[] = []) {
    for (const r of rows) {
      if (r.deleted_at != null || r.state !== 'accepted') continue;
      const spec = paramSpec(r.rule_id, r.key);
      if (!spec || r.value == null) continue;
      this.stored.set(`${r.rule_id}|${r.key}`, r);
      this.values.set(`${r.rule_id}|${r.key}`, resolveValue(spec, r.value));
    }
  }

  /** The resolved value; a per-code parameter's whole map (see `code`). */
  get(rule: string, key: string): ParamValue {
    const spec = paramSpec(rule, key);
    if (!spec) throw new Error(`Unknown rule parameter ${rule}.${key}`);
    return this.values.get(`${rule}|${key}`) ?? resolveValue(spec, null);
  }

  /** One code of a per-code text / owner parameter: its entry, else `*`, else the code itself. */
  code(rule: string, key: string, code: string | null | undefined): string {
    const map = this.get(rule, key) as Record<string, CodeEntry>;
    return String((code != null ? map[code] : undefined) ?? map['*'] ?? code ?? '');
  }

  /**
   * One key of a map parameter with no fallback to the key itself (T199): its entry, else `*`'s,
   * else undefined — what a sparse map (`R2g.to`, `R2g.status`…) is read with.
   */
  entry(rule: string, key: string, code: string | null | undefined): CodeEntry | undefined {
    const map = this.get(rule, key) as Record<string, CodeEntry>;
    return (code != null ? map[code] : undefined) ?? map['*'];
  }

  /** One code of a `bool_by_code` parameter: its entry, else `*`, else off. */
  flagCode(rule: string, key: string, code: string | null | undefined): boolean {
    const map = this.get(rule, key) as Record<string, CodeEntry>;
    return ((code != null ? map[code] : undefined) ?? map['*']) === true;
  }

  /** A ref's resolved value (one code's entry for a per-code ref with a code). */
  ref(r: ParamRef): ParamValue {
    const [rule, key, code] = r;
    const spec = paramSpec(rule, key);
    if (spec && isByCode(spec.kind) && code !== undefined) {
      if (spec.sparse) return this.entry(rule, key, code) ?? '';
      return spec.kind === 'bool_by_code' ? this.flagCode(rule, key, code) : this.code(rule, key, code);
    }
    return this.get(rule, key);
  }

  /**
   * The refs whose value differs from the built-in default, as `{"R3a.run.owner[X]": value}`:
   * what a proposal's `inputs_hash` adds (D211), so a project on the defaults hashes as before
   * and a changed parameter re-offers the rejected drafts it words differently.
   */
  overrides(refs: readonly ParamRef[]): Record<string, ParamValue> {
    const out: Record<string, ParamValue> = {};
    const defaults = DEFAULT_PARAMS;
    for (const r of refs) {
      const now = this.ref(r);
      if (stableStringify(now) === stableStringify(defaults.ref(r))) continue;
      out[`${r[0]}.${r[1]}${r[2] !== undefined ? `[${r[2] ?? ''}]` : ''}`] = now;
    }
    return out;
  }

  /** Is anything set away from the defaults? */
  get customised(): boolean {
    return this.values.size > 0;
  }
}

/** The built-in defaults (no rows). */
export const DEFAULT_PARAMS = new RuleParams();

/** Typed reads the rules use. */
export function ownerParam(p: RuleParams, rule: string, key: string, code?: string | null): Owner {
  return (code !== undefined ? p.code(rule, key, code) : p.get(rule, key)) as Owner;
}

export function textParam(p: RuleParams, rule: string, key: string, code?: string | null): string {
  return code !== undefined ? p.code(rule, key, code) : (p.get(rule, key) as string);
}

/** A status parameter: null for "no status" (`Unsurveyed`). */
export function statusParam(p: RuleParams, rule: string, key: string): ConnectionStatus | null {
  const v = p.get(rule, key) as string;
  return v === NO_STATUS ? null : (v as ConnectionStatus);
}

export function flagParam(p: RuleParams, rule: string, key: string): boolean {
  return p.get(rule, key) === true;
}

// ------------------------------------------------------------------ templates

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Fill a template's `<name>` placeholders. One with nothing to fill it (null / empty) drops out
 * together with the joining word or mark before it: "Run <signal> to <far end>" without a far
 * end is "Run DMX", "Spot check: <found>" without a finding is "Spot check".
 */
export function fillTemplate(template: string, vars: Readonly<Record<string, string | null | undefined>>): string {
  let out = template;
  for (const [name, raw] of Object.entries(vars)) {
    const value = raw == null ? '' : String(raw).trim();
    const token = `<${name}>`;
    if (value) out = out.split(token).join(value);
    else out = out.replace(new RegExp(`(?:\\s*(?:\\bto|\\bfrom|[:;,-])?\\s*)${esc(token)}`, 'g'), '');
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

/**
 * A pattern matching texts the template made, capturing what `capture` was filled with
 * (`Terminate DMX to <far end>` → /^Terminate DMX to (.+)$/i). Other placeholders match anything.
 */
export function templatePattern(template: string, capture: string): RegExp {
  const token = `<${capture}>`;
  const parts = template.split(/(<[^<>]+>)/);
  let captured = false;
  const body = parts
    .map((p) => {
      if (p === token && !captured) {
        captured = true;
        return '(.+)';
      }
      return /^<[^<>]+>$/.test(p) ? '.+?' : esc(p);
    })
    .join('');
  return new RegExp(`^${body}$`, 'i');
}
