/**
 * Power feeds (T204, D300 (3), (4)): the one notion of a **voltage feed** that replaced every
 * `code === '120V'` test. A feed code is a voltage written `<n>V` — the standard `120V`, `277V`
 * and `208V`, and any such code a project adds (`R3.signal`) — never `0-10V`, which is control
 * wiring. A feed always reads **From the source To the device**: its device end's From is the
 * source placeholder (`<n>v Power`, the code's `R2g.from`), its To what it feeds (`R2g.to_120v` by
 * the device's role, else `R2g.to`, else the device's own name), its far end the source
 * placeholder (`R2g.far`). A feed is one Connections row (single-row, as `P` and `0-10V`).
 *
 * `refillEndTexts` is what a code change does to texts (D300 (4), D32): a text the old code
 * generated follows the new code's settings; a text a person typed is kept.
 *
 * Pure: no store, no React.
 */

import type { Role } from '@field-survey/core';

import { DEFAULT_PARAMS, type RuleParams } from '../params';
import { isPanicInput, panicSource } from './panic';

/** The standard feed codes (CLAUDE.md §3), in the order the code lists show them. */
export const FEED_CODES: readonly string[] = ['120V', '277V', '208V'];

const FEED_RE = /^(\d{2,3})V$/i;

/** A voltage feed code: `120V`, `277V`, `208V` or any `<n>V` a project adds; never `0-10V`. */
export function isFeedCode(code: string | null | undefined): boolean {
  return !!code && FEED_RE.test(code.trim());
}

/** The source placeholder a feed code names when no setting does: `277V` → `277v Power`. */
export function feedSource(code: string): string | null {
  const m = FEED_RE.exec(code.trim());
  return m ? `${m[1]}v Power` : null;
}

/** The placeholder kinds a panel's load circuit ends on (D221: From the panel To `Fixtures`). */
const LOAD_KINDS: ReadonlySet<string> = new Set(['fixtures', 'fixture_run']);

/**
 * Is a placeholder a fixture end (D221; the status cascade of D343)? The `fixtures` and
 * `fixture_run` kinds: a panel's load output, which has no surveyor of its own, so a status tapped
 * on the device end is copied to it (`app/src/ends/actions.ts`, `setEndStatus`).
 */
export function isFixtureKind(kind: string | null | undefined): boolean {
  return !!kind && LOAD_KINDS.has(kind);
}

/**
 * Does the cable carry "Fed from" (T205, D300 (5), D307)? A feed code whose run is not a panel's
 * load circuit: a run with an end on a `fixtures` / `fixture_run` placeholder is the panel's own
 * output to its fixtures (D221), fed from nowhere a surveyor reads. `placeholderKinds` are the
 * kinds of the cable's placeholder ends.
 */
export function takesFedFrom(code: string | null | undefined, placeholderKinds: Iterable<string | null | undefined> = []): boolean {
  if (!isFeedCode(code)) return false;
  for (const k of placeholderKinds) if (k && LOAD_KINDS.has(k)) return false;
  return true;
}

/**
 * The end a feed's Fed from is read at (T205): its device end (side A first when both are
 * devices), else side A. The editor shows the field under that end's From; `lint.fed_from` is
 * raised on it.
 */
export function fedFromEnd<E extends { side: string; device_id?: unknown }>(ends: readonly E[]): E | null {
  const live = ends.filter(Boolean);
  return (
    live.find((e) => e.side === 'A' && !!e.device_id) ??
    live.find((e) => !!e.device_id) ??
    live.find((e) => e.side === 'A') ??
    live[0] ??
    null
  );
}

/**
 * The codes whose cable is one Connections row (PLAN §6 R2): `P`, `0-10V`, every feed, and
 * Unison (`U`, T208 / D314: a station's or sensor's own run reads once, at the device, and a
 * host's generic row once, at the host).
 */
export function isSingleRowCode(code: string | null | undefined): boolean {
  return code === 'P' || code === '0-10V' || code === 'U' || isFeedCode(code);
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/**
 * The placeholder a code's run ends on (`R2g.far`, the project's own nomenclature included): a
 * feed's source (`120v Power`), a 0-10V run's `Fixtures`; null when the code names none (an EBDK's
 * panic run goes to a device a person picks, D294; a panic input's source is by role, not by code:
 * `panicSource`, T206). A feed code with no setting reads `<n>v Power`.
 */
export function codePlaceholder(params: RuleParams, code: string | null | undefined): string | null {
  if (!code) return null;
  return text(params.entry('R2g', 'far', code)) ?? (isFeedCode(code) ? feedSource(code) : null);
}

/** Every label `codePlaceholder` gives for one of `codes`, lower-cased: the placeholders that follow a code. */
export function codePlaceholderLabels(params: RuleParams, codes: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const c of codes) {
    const l = codePlaceholder(params, c);
    if (l) out.add(l.toLowerCase());
  }
  return out;
}

/**
 * A feed's To by what it feeds (`R2g.to_120v` by role — the key kept from before T204, now read for
 * every feed code — else `R2g.to` for the code); null when neither names one (the device's own
 * name is used then).
 */
export function feedTo(params: RuleParams, code: string, role: Role | null | undefined): string | null {
  return (role ? text(params.entry('R2g', 'to_120v', role)) : null) ?? text(params.entry('R2g', 'to', code));
}

/**
 * The device end's From / To and the far end a code generates on a device (the per-code settings,
 * `fillLibraryCable`'s defaults, a row's own texts aside): a feed `<n>v Power` → what it feeds; a
 * panic input (a `P` run on anything but an EBDK, T206) its source `R2g.panic_source` → the
 * device, the far end on that source; any other run its device's name → `R2g.to`. `deviceText` is
 * the end's device as From names it.
 */
export function codeTexts(params: RuleParams, code: string, role: Role | null | undefined, deviceText: string | null): { from: string | null; to: string | null; far: string | null } {
  if (isPanicInput(code, role)) {
    const source = panicSource(params);
    return { from: source, to: deviceText, far: source };
  }
  const feed = isFeedCode(code);
  const from = text(params.entry('R2g', 'from', code)) ?? (feed ? feedSource(code) : null) ?? deviceText;
  const to = feed ? (feedTo(params, code, role) ?? deviceText) : text(params.entry('R2g', 'to', code));
  return { from, to, far: codePlaceholder(params, code) };
}

export interface RefillInput {
  /** The code the texts were generated for, and the new one. */
  was: string | null;
  now: string;
  role: Role | null | undefined;
  /** The device end's device as From names it (its panel tag, else its Device text). */
  deviceText: string | null;
  /** The stored texts: the device end's From / To and the far end's label. */
  from: string | null;
  to: string | null;
  far: string | null;
  /**
   * The words the `<word> to <far end>` To template spells a code with (the draft accept's — `DMX`,
   * `Network`, `120V` …); `R3.signal`'s are read too.
   */
  words?: Readonly<Record<string, string>>;
}

export interface Refill {
  from: string | null;
  to: string | null;
  far: string | null;
  /** The fields that change. */
  changed: ('from' | 'to' | 'far')[];
}

const same = (a: string | null, b: string | null) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/**
 * What a code change does to an end's texts (T204, D300 (4); D32): each of From, To and the far
 * end that is still what the old code generated (`codeTexts`, the project's settings) becomes what
 * the new code generates; a To written by the `<word> to <far end>` template keeps its far end and
 * takes the new code's word; any other text — one a person typed — is kept. A text the new code
 * leaves empty is kept as it is rather than cleared (a far end the old code named and the new
 * names none stays for a person to change).
 */
export function refillEndTexts(input: RefillInput, params: RuleParams = DEFAULT_PARAMS): Refill {
  const { was, now } = input;
  const out: Refill = { from: input.from, to: input.to, far: input.far, changed: [] };
  if (!was || was === now) return out;
  const old = codeTexts(params, was, input.role, input.deviceText);
  const next = codeTexts(params, now, input.role, input.deviceText);
  const set = (k: 'from' | 'to' | 'far', v: string | null) => {
    if (v == null || same(v, out[k])) return;
    out[k] = v;
    out.changed.push(k);
  };
  if (input.from != null && same(input.from, old.from)) set('from', next.from);
  if (input.far != null && same(input.far, old.far)) set('far', next.far);
  if (input.to != null && same(input.to, old.to)) set('to', next.to);
  else if (input.to != null) {
    // the template a draft's accept writes: "<word> to [Level nn ]<far end>"
    const word = (code: string): string[] => [input.words?.[code], text(params.entry('R3', 'signal', code)), code].filter((w): w is string => !!w);
    for (const w of word(was)) {
      const head = `${w} to `;
      if (input.to.toLowerCase().startsWith(head.toLowerCase())) {
        const rest = input.to.slice(head.length);
        // the far end follows the code too when the template named the old code's placeholder
        const far = old.far && same(rest, old.far) && next.far ? next.far : rest;
        set('to', `${word(now)[0]} to ${far}`);
        break;
      }
    }
  }
  return out;
}
