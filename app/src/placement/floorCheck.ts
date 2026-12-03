/**
 * Floor check (T236, D334): what Place devices can see is wrong on a placed level, each with the
 * fix it would write — nothing is written until a person taps Fix. Three checks, the three
 * corrections Levels 01 and 02 of IAH needed by hand (`docs/ops.md` §5.4, 2026-12-02):
 *
 * - **area** — a unit stands in another plan area than the riser draft it was placed from (T235's
 *   areas and counts, over the pins): it takes its own area's draft (`baseline_ref_id`; a named
 *   panel takes that draft's name with it).
 * - **names** — a unit of a symbol the riser names (a Foundry panel's `B9-B13`) takes the name
 *   the plan prints at its pin, and that name's symbol when it was tied to another (T239).
 * - **pairs** — units of one model in one area, which the areas cannot tell apart, are tied to
 *   the riser symbol whose lines run to the devices each stands beside (an EBDK to the symbol
 *   drawn at the relay panel next to it); unnamed symbols only.
 * - **ends** — a cable end the app linked by itself sits on another device than the one placed
 *   from the draft device it names (its own `draft_device_id`, or its cable draft's From / To):
 *   moved, with the texts the app wrote from the wrong device's name. An end a person moved is
 *   left alone.
 * - **symbols** — a riser symbol that counts several Foundry panels gave its one feed, load
 *   circuit and DMX in / out to the first unit placed: every unit gets the feed and load of its
 *   own, and the DMX is chained through them in the shortest order between where it comes in and
 *   goes out. The order is a guess, so the new DMX runs are not `endpoint_confirmed`.
 *
 * And one that only says: **counts** — the plan prints another number of a model than the riser.
 *
 * `checkFloor` is pure (plain data in, findings and writes out); `loadFloorInput` reads the store;
 * `applyFloorFixes` applies area, then pairs, then ends, then symbols, re-reading between (each
 * needs the ones before). No React or Expo imports: tested in Node.
 */

import { parseSheetFeatures, type EditContext, type Editor, type Role, type SheetTag, type Store } from '@field-survey/core';

import { toText } from '../drafts/actions';
import { draftRole, loadDraftReview, type Endpoint } from '../drafts/model';
import { NAME_TAG_PT, areaDistance, areaFor, areaOfCell, cellTail, sheetAreas, TAG_SAME_WORD_PT, unitNames, type Point, type SheetArea } from './model';

export type FloorFix = 'area' | 'names' | 'pairs' | 'ends' | 'symbols';
export type FloorFinding = { id: FloorFix | 'counts'; title: string; lines: string[]; fixes: number };

export type FloorWrite =
  | { kind: 'set'; entity: 'device' | 'cable_end' | 'cable'; id: string; fields: Record<string, unknown> }
  | { kind: 'create'; entity: 'cable' | 'cable_end'; payload: Record<string, unknown> };

export type FloorCheck = { findings: FloorFinding[]; writes: Record<FloorFix, FloorWrite[]> };

export type FloorUnit = { id: string; label: string; model: string; panelName: string | null; role: Role; x: number; y: number; draftId: string | null };
export type FloorDraft = { id: string; model: string; name: string | null; qty: number; cell: string | null; role: Role; tag?: string | null };
export type FloorEnd = {
  id: string;
  side: 'A' | 'B';
  deviceId: string | null;
  draftDeviceId: string | null;
  placeholderId: string | null;
  levelId: string | null;
  fromText: string | null;
  toText: string | null;
  /** The app linked this end to its device (a Draft review or Floor check op), not a person. */
  auto: boolean;
  /** Its From / To was edited after the cable was made. */
  edited: { from: boolean; to: boolean };
};
export type FloorCable = {
  id: string;
  code: string;
  singleRow: boolean;
  origin: string | null;
  vertical: string | null;
  /** The riser cable draft it was made from, as its two ends resolve. */
  draft: { from: Endpoint | null; to: Endpoint | null } | null;
  ends: FloorEnd[];
};
export type FloorInput = {
  projectId: string;
  levelId: string;
  /** Level id → code, for a To that names another floor. */
  levelCodes: ReadonlyMap<string, string>;
  areas: SheetArea[];
  tags: SheetTag[];
  /** The level's devices with a pin on the sheet. */
  units: FloorUnit[];
  /** The level's accepted drafts. */
  drafts: FloorDraft[];
  placeholders: ReadonlyMap<string, string>;
  /** Devices of other levels a cable here reaches: their text and level. */
  others: ReadonlyMap<string, { text: string; levelId: string }>;
  cables: FloorCable[];
  /** The riser's lines between two draft devices (accepted cable drafts), by draft id. */
  links: { a: string; b: string }[];
  newId: () => string;
};

const loose = (s: string | null | undefined): string => (s ?? '').replace(/[\s-]/g, '').toUpperCase();
const byLabel = (a: FloorUnit, b: FloorUnit) => a.label.localeCompare(b.label, 'en', { numeric: true });
const unitText = (u: Pick<FloorUnit, 'panelName' | 'role' | 'model'>): string => u.panelName ?? (u.role === 'equipment_rack' ? 'Equipment rack' : u.model);
const MAX_EXACT_CHAIN = 8;

/** Rows to columns at the least total cost (rows ≤ columns). */
function assign(cost: readonly (readonly number[])[]): number[] {
  const n = cost.length;
  const m = cost[0]?.length ?? 0;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0);
  const way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(Infinity);
    const used = new Array<boolean>(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]!] = u[p[j]!]! + delta;
          v[j] = v[j]! - delta;
        } else minv[j] = minv[j]! - delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0 !== 0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) out[p[j]! - 1] = j - 1;
  return out;
}

// ------------------------------------------------------------------ area

/** Each unit's draft by area: unit id → the draft it should be tied to (only where it differs). */
function areaPlan(input: FloorInput): { lines: string[]; writes: FloorWrite[]; refs: Map<string, string | null> } {
  const lines: string[] = [];
  const writes: FloorWrite[] = [];
  const refs = new Map(input.units.map((u) => [u.id, u.draftId]));
  const byId = new Map(input.drafts.map((d) => [d.id, d]));
  for (const model of [...new Set(input.drafts.map((d) => loose(d.model)))].sort()) {
    const drafts = input.drafts.filter((d) => loose(d.model) === model).sort((a, b) => a.id.localeCompare(b.id));
    const units = input.units.filter((u) => loose(u.model) === model).sort(byLabel);
    const slots = drafts.flatMap((d) => Array.from({ length: d.qty }, () => ({ draft: d, area: areaFor(input.areas, areaOfCell(d.cell)) })));
    if (!units.length || slots.length < units.length || slots.some((s) => !s.area)) continue;
    const pick = assign(units.map((u) => slots.map((s) => areaDistance(s.area!, u) + (s.draft.id === u.draftId ? 0 : 0.001))));
    units.forEach((u, i) => {
      const to = slots[pick[i]!]?.draft;
      if (!to || to.id === u.draftId) return;
      const was = u.draftId ? byId.get(u.draftId) : undefined;
      const fields: Record<string, unknown> = { baseline_ref_id: to.id };
      // a named panel is the draft's panel: the name goes with it
      const renamed = !!was?.name && u.panelName === was.name && !!to.name && to.name !== was.name;
      if (renamed) fields.panel_name = to.name;
      refs.set(u.id, to.id);
      writes.push({ kind: 'set', entity: 'device', id: u.id, fields });
      lines.push(`${u.label} ${u.model}: placed from ${cellTail(was?.cell) ?? 'another draft'}, stands in ${cellTail(to.cell) ?? '?'}${renamed ? ` — it is ${to.name}` : ''}`);
    });
  }
  return { lines, writes, refs };
}

// ------------------------------------------------------------------ names

/**
 * A unit of a symbol the riser names (`unitNames`: a Foundry panel's `B9-B13`) is the unit whose
 * name the plan prints at its pin: it takes that name as its panel tag, and the symbol the name
 * belongs to when it was tied to another (IAH Level 02: `02-28` stands at `B11`, a unit of the
 * `B9-B13` symbol, and was tied to `B5-B6,B8`). A symbol of one unit names it whatever the plan
 * prints. Each printed name goes to one unit, the nearest.
 */
function namesPlan(input: FloorInput): { lines: string[]; writes: FloorWrite[]; refs: Map<string, string | null> } {
  const lines: string[] = [];
  const writes: FloorWrite[] = [];
  const refs = new Map(input.units.map((u) => [u.id, u.draftId]));
  const named = input.drafts.map((d) => ({ draft: d, names: unitNames(d.tag) })).filter((x) => x.names.length);
  if (!named.length) return { lines, writes, refs };
  const owner = new Map<string, FloorDraft>();
  for (const x of named) for (const n of x.names) owner.set(`${loose(x.draft.model)}|${n}`, x.draft);
  const byId = new Map(input.drafts.map((d) => [d.id, d]));
  // every (unit, printed name of its model) pair within reach, the nearest first; one name per unit
  const pairs: { unit: FloorUnit; name: string; draft: FloorDraft; d: number }[] = [];
  for (const u of input.units) {
    for (const t of input.tags) {
      const draft = owner.get(`${loose(u.model)}|${loose(t.text)}`);
      const d = Math.hypot(t.x - u.x, t.y - u.y);
      if (draft && d <= NAME_TAG_PT) pairs.push({ unit: u, name: loose(t.text), draft, d });
    }
  }
  pairs.sort((a, b) => a.d - b.d || a.unit.label.localeCompare(b.unit.label, 'en', { numeric: true }));
  const got = new Map<string, { name: string; draft: FloorDraft }>();
  const taken = new Set<string>();
  for (const p of pairs) {
    const key = `${p.draft.id}|${p.name}`;
    if (got.has(p.unit.id) || taken.has(key)) continue;
    got.set(p.unit.id, { name: p.name, draft: p.draft });
    taken.add(key);
  }
  for (const u of [...input.units].sort(byLabel)) {
    const mine = u.draftId ? byId.get(u.draftId) : undefined;
    const single = mine && unitNames(mine.tag).length === 1 && mine.qty === 1 ? { name: unitNames(mine.tag)[0]!, draft: mine } : null;
    const hit = got.get(u.id) ?? single;
    if (!hit) continue;
    const fields: Record<string, unknown> = {};
    if (hit.draft.id !== u.draftId) {
      fields.baseline_ref_id = hit.draft.id;
      refs.set(u.id, hit.draft.id);
    }
    if (u.panelName !== hit.name) fields.panel_name = hit.name;
    if (!Object.keys(fields).length) continue;
    writes.push({ kind: 'set', entity: 'device', id: u.id, fields });
    const retied = fields.baseline_ref_id ? ` — a unit of the ${hit.draft.tag} symbol, not ${mine?.tag ?? 'the one it is tied to'}` : '';
    lines.push(`${u.label} ${u.model}: ${got.has(u.id) ? 'the plan prints' : 'the riser names it'} ${hit.name}${retied}`);
  }
  return { lines, writes, refs };
}

// ------------------------------------------------------------------ pairs

/** A re-tie of one area's units must shorten their riser lines by this much (sheet pt) to be offered. */
export const PAIR_MIN_GAIN_PT = 50;
const MAX_PAIR_GROUP = 6;

/**
 * Units of one model in one area — the areas cannot tell them apart — tied to the riser symbol
 * whose lines run to the devices each stands beside: IAH Level 05's two EBDKs, each drawn at its
 * own relay panel with the panic run to it, were placed the other way round (2026-12-02). The
 * unnamed symbols only: a named panel is the device a person placed as that name.
 */
function pairsPlan(input: FloorInput): { lines: string[]; writes: FloorWrite[]; refs: Map<string, string | null> } {
  const lines: string[] = [];
  const writes: FloorWrite[] = [];
  const refs = new Map(input.units.map((u) => [u.id, u.draftId]));
  const placedAs = new Map<string, FloorUnit[]>();
  for (const u of input.units) if (u.draftId) placedAs.set(u.draftId, [...(placedAs.get(u.draftId) ?? []), u]);
  const only = (draftId: string): FloorUnit | null => ((placedAs.get(draftId) ?? []).length === 1 ? placedAs.get(draftId)![0]! : null);
  const linked = new Map<string, string[]>();
  for (const l of input.links) {
    linked.set(l.a, [...(linked.get(l.a) ?? []), l.b]);
    linked.set(l.b, [...(linked.get(l.b) ?? []), l.a]);
  }
  const groups = new Map<string, FloorDraft[]>();
  for (const d of input.drafts) {
    const area = areaOfCell(d.cell);
    if (d.qty !== 1 || d.name || !area || !only(d.id)) continue;
    const k = `${loose(d.model)}|${area}`;
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  for (const drafts of [...groups.values()].map((g) => g.sort((a, b) => a.id.localeCompare(b.id)))) {
    if (drafts.length < 2 || drafts.length > MAX_PAIR_GROUP) continue;
    const mine = new Set(drafts.map((d) => d.id));
    const units = drafts.map((d) => only(d.id)!);
    const far = (d: FloorDraft) => (linked.get(d.id) ?? []).filter((o) => !mine.has(o)).flatMap((o) => only(o) ?? []);
    const cost = (order: FloorUnit[]) => drafts.reduce((n, d, i) => n + far(d).reduce((m, f) => m + dist(order[i]!, f), 0), 0);
    let best = units;
    let bestCost = cost(units);
    const walk = (done: FloorUnit[], left: FloorUnit[]) => {
      if (!left.length) {
        const n = cost(done);
        if (n < bestCost - 1e-6) [best, bestCost] = [done, n];
        return;
      }
      left.forEach((u, i) => walk([...done, u], [...left.slice(0, i), ...left.slice(i + 1)]));
    };
    walk([], units);
    if (cost(units) - bestCost < PAIR_MIN_GAIN_PT) continue;
    drafts.forEach((d, i) => {
      const u = best[i]!;
      if (u.id === units[i]!.id) return;
      refs.set(u.id, d.id);
      writes.push({ kind: 'set', entity: 'device', id: u.id, fields: { baseline_ref_id: d.id } });
      const beside = [...new Set(far(d).map((f) => `${f.panelName ?? f.model} ${f.label}`))].join(', ');
      lines.push(`${u.label} ${u.model}: it stands beside ${beside}, where the riser draws the ${d.model} now tied to ${units[i]!.label}`);
    });
  }
  return { lines, writes, refs };
}

// ------------------------------------------------------------------ ends

function endsPlan(input: FloorInput): { lines: string[]; writes: FloorWrite[] } {
  const lines: string[] = [];
  const writes: FloorWrite[] = [];
  const units = new Map(input.units.map((u) => [u.id, u]));
  const drafts = new Map(input.drafts.map((d) => [d.id, d]));
  const placedAs = new Map<string, FloorUnit[]>();
  for (const u of input.units) if (u.draftId) placedAs.set(u.draftId, [...(placedAs.get(u.draftId) ?? []), u].sort(byLabel));
  // a run's kind, for "this device holds two of them": its code and its far end — the very
  // placeholder or device (`exact`), and a placeholder or any device (`kind`: a unit that has a
  // DMX run to some device lacks none)
  const kindOf = (c: FloorCable, e: FloorEnd): { exact: string; kind: string } | null => {
    const o = c.ends.find((x) => x.id !== e.id);
    if (o?.placeholderId) return { exact: `${c.code}|p:${o.placeholderId}`, kind: `${c.code}|p:${o.placeholderId}` };
    if (o?.deviceId) return { exact: `${c.code}|d:${o.deviceId}`, kind: `${c.code}|d` };
    return null;
  };
  const held = new Map<string, number>();
  for (const c of input.cables) {
    for (const e of c.ends) {
      const k = e.deviceId ? kindOf(c, e) : null;
      if (k) for (const key of new Set([k.exact, k.kind])) held.set(`${e.deviceId}|${key}`, (held.get(`${e.deviceId}|${key}`) ?? 0) + 1);
    }
  }

  for (const c of input.cables) {
    const A = c.ends.find((e) => e.side === 'A');
    const B = c.ends.find((e) => e.side === 'B');
    if (!A || !B) continue;
    const ends = { A, B };
    const want: Partial<Record<'A' | 'B', string>> = {};
    for (const e of [A, B]) if (e.draftDeviceId) want[e.side] = e.draftDeviceId;
    // what the riser's cable draft says of the ends nobody named: From is side A, To side B —
    // a panic run's EBDK end is side A (T206); a library row (device and placeholder) names its own
    const d = c.draft;
    if (d && (!c.singleRow || c.code === 'P')) {
      const isEbdk = (e: Endpoint | null) => e?.kind === 'draft_device' && drafts.get(e.id)?.role === 'ebdk';
      let pairs: ['A' | 'B', Endpoint | null][] = [['A', d.from], ['B', d.to]];
      if (c.code === 'P') pairs = isEbdk(d.to) && !isEbdk(d.from) ? [['A', d.to], ['B', d.from]] : isEbdk(d.from) && !isEbdk(d.to) ? pairs : [];
      for (const [side, e] of pairs) if (e?.kind === 'draft_device' && !want[side]) want[side] = e.id;
    }
    const plan: Partial<Record<'A' | 'B', FloorUnit>> = {};
    for (const side of ['A', 'B'] as const) {
      const y = want[side];
      const dd = y ? drafts.get(y) : undefined;
      if (!y || !dd) continue;
      const e = ends[side];
      let here = placedAs.get(y) ?? [];
      if (dd.qty !== 1) {
        // a symbol of several units: its run is linked to the first unit while it is on none. Once
        // on a device it moves only where that is plainly wrong — the device is none of the
        // symbol's units, holds a second run of the same kind, and one of the symbol's units has
        // none. `symbols` gives every unit a run of its own, so moving the symbol's to "its" group
        // on the draft alone doubled one unit's and emptied another's (IAH Level 02, after a unit
        // was re-tied to another symbol by its name). A doubled run with no unit to take it is
        // listed and left to a person.
        if (here.length !== dd.qty) continue;
        if (!e.deviceId) here = here.slice(0, 1);
        else {
          const k = kindOf(c, e);
          if (!k || here.some((u) => u.id === e.deviceId) || (held.get(`${e.deviceId}|${k.exact}`) ?? 0) < 2) continue;
          const lacking = here.find((u) => !held.get(`${u.id}|${k.kind}`));
          if (!lacking) {
            lines.push(`${c.code} ${e.fromText ?? ''} → ${e.toText ?? ''}: two on ${units.get(e.deviceId)?.label ?? 'another floor'}, one of them drawn for another riser symbol (check by hand)`);
            continue;
          }
          if (!e.auto) continue; // a person put it there
          for (const key of new Set([k.exact, k.kind])) {
            held.set(`${e.deviceId}|${key}`, (held.get(`${e.deviceId}|${key}`) ?? 1) - 1);
            held.set(`${lacking.id}|${key}`, (held.get(`${lacking.id}|${key}`) ?? 0) + 1);
          }
          here = [lacking];
        }
      }
      if (here.length !== 1 || here[0]!.id === e.deviceId) continue;
      if (e.deviceId && !e.auto) continue; // a person put it there
      plan[side] = here[0]!;
    }
    if (!plan.A && !plan.B) continue;

    const text = (side: 'A' | 'B', after: boolean): string | null => {
      const e = ends[side];
      const u = after && plan[side] ? plan[side]! : e.deviceId ? units.get(e.deviceId) : undefined;
      if (u) return unitText(u);
      if (e.deviceId) return input.others.get(e.deviceId)?.text ?? null;
      if (e.placeholderId) return input.placeholders.get(e.placeholderId) ?? null;
      const dd = e.draftDeviceId ? drafts.get(e.draftDeviceId) : undefined;
      return dd ? (dd.name ?? dd.model) : null;
    };
    const levelOf = (side: 'A' | 'B', after: boolean): string | null => {
      const e = ends[side];
      if (after && plan[side]) return input.levelId;
      if (e.deviceId && units.has(e.deviceId)) return input.levelId;
      return (e.deviceId ? input.others.get(e.deviceId)?.levelId : null) ?? e.levelId;
    };
    for (const side of ['A', 'B'] as const) {
      const e = ends[side];
      const other = side === 'A' ? 'B' : 'A';
      const fields: Record<string, unknown> = {};
      const to = plan[side];
      if (to) {
        fields.device_id = to.id;
        if (e.levelId !== input.levelId) fields.level_id = input.levelId;
        const was = e.deviceId ? (units.get(e.deviceId)?.label ?? 'another floor') : 'no device';
        lines.push(`${c.code} ${e.fromText ?? ''} → ${e.toText ?? ''}: on ${was}, belongs on ${to.label}`);
      }
      // the texts the app wrote from the wrong device's name, where nobody edited them
      if (c.singleRow) {
        const tw = text(side, false);
        const tr = text(side, true);
        if (tw && tr && tw !== tr) {
          if (e.fromText === tw && !e.edited.from) fields.from_text = tr;
          if (e.toText === tw && !e.edited.to) fields.to_text = tr;
        }
      } else if (e.deviceId || to) {
        const far = (after: boolean) => {
          const me = levelOf(side, true);
          const lv = levelOf(other, true);
          return toText(c.code, lv && lv !== me ? (input.levelCodes.get(lv) ?? null) : null, text(other, after) ?? '');
        };
        if (!e.edited.from && e.fromText === text(side, false) && text(side, true) && text(side, true) !== e.fromText) fields.from_text = text(side, true);
        if (!e.edited.to && e.toText === far(false) && far(true) !== far(false)) fields.to_text = far(true);
      }
      if (Object.keys(fields).length) writes.push({ kind: 'set', entity: 'cable_end', id: e.id, fields });
    }
    if (plan.A && c.vertical && A.deviceId && units.has(A.deviceId)) {
      const was = `${text('A', false)} ${c.code}`;
      const now = `${text('A', true)} ${c.code}`;
      if (c.vertical === was && now !== was) writes.push({ kind: 'set', entity: 'cable', id: c.id, fields: { vertical: now } });
    }
  }
  return { lines, writes };
}

// ------------------------------------------------------------------ symbols

function shortest(units: FloorUnit[], start: Point | null, end: Point | null): FloorUnit[] {
  const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const length = (order: FloorUnit[]) => {
    const pts: Point[] = [...(start ? [start] : []), ...order, ...(end ? [end] : [])];
    let n = 0;
    for (let i = 1; i < pts.length; i++) n += dist(pts[i - 1]!, pts[i]!);
    return n;
  };
  if (units.length > MAX_EXACT_CHAIN) {
    // too many to try every order: the nearest unit next, from where the run comes in
    const left = [...units].sort(byLabel);
    const out: FloorUnit[] = [];
    let at: Point = start ?? left[0]!;
    while (left.length) {
      let k = 0;
      for (let i = 1; i < left.length; i++) if (dist(at, left[i]!) < dist(at, left[k]!)) k = i;
      at = left[k]!;
      out.push(...left.splice(k, 1));
    }
    return out;
  }
  let best: FloorUnit[] = [];
  let bestLength = Infinity;
  const walk = (done: FloorUnit[], left: FloorUnit[]) => {
    if (!left.length) {
      const n = length(done);
      if (n < bestLength) [best, bestLength] = [done, n];
      return;
    }
    left.forEach((u, i) => walk([...done, u], [...left.slice(0, i), ...left.slice(i + 1)]));
  };
  walk([], [...units].sort(byLabel));
  return best;
}

function symbolsPlan(input: FloorInput): { lines: string[]; writes: FloorWrite[] } {
  const lines: string[] = [];
  const writes: FloorWrite[] = [];
  const units = new Map(input.units.map((u) => [u.id, u]));
  const groups = input.drafts
    .filter((d) => d.qty > 1 && d.role === 'foundry_panel')
    .map((d) => ({ draft: d, units: input.units.filter((u) => u.draftId === d.id).sort(byLabel) }))
    .filter((g) => g.units.length === g.draft.qty)
    .sort((a, b) => a.draft.id.localeCompare(b.draft.id));
  const groupOf = new Map(groups.flatMap((g) => g.units.map((u) => [u.id, g] as const)));
  const centre = (g: (typeof groups)[number]): Point => ({ x: g.units.reduce((n, u) => n + u.x, 0) / g.units.length, y: g.units.reduce((n, u) => n + u.y, 0) / g.units.length });
  const endsOn = new Map<string, { end: FloorEnd; other: FloorEnd | undefined; cable: FloorCable }[]>();
  for (const c of input.cables) {
    for (const e of c.ends) {
      if (!e.deviceId) continue;
      endsOn.set(e.deviceId, [...(endsOn.get(e.deviceId) ?? []), { end: e, other: c.ends.find((o) => o.id !== e.id), cable: c }]);
    }
  }
  for (const g of groups) {
    const ids = new Set(g.units.map((u) => u.id));
    const mine = g.units.flatMap((u) => endsOn.get(u.id) ?? []);
    const name = `${g.draft.model} ×${g.draft.qty}${cellTail(g.draft.cell) ? ` ${cellTail(g.draft.cell)}` : ''}`;
    // chained already: a DMX run between two of its own units
    const chained = mine.some((m) => m.cable.code === 'X' && !!m.other?.deviceId && ids.has(m.other.deviceId));
    let made = 0;
    if (!chained) {
      const ext = mine.filter((m) => m.cable.code === 'X' && !(m.other?.deviceId && ids.has(m.other.deviceId)));
      const where = (m: (typeof ext)[number]): Point | null => {
        const far = m.other?.deviceId;
        if (!far) return null;
        const og = groupOf.get(far);
        return og ? centre(og) : (units.get(far) ?? null);
      };
      const placed = ext.map((m) => ({ m, at: where(m) })).filter((x): x is { m: (typeof ext)[number]; at: Point } => !!x.at);
      const order = shortest(g.units, placed[0]?.at ?? null, placed[1]?.at ?? null);
      placed.slice(0, 2).forEach((x, k) => {
        const to = k === 0 ? order[0]! : order[order.length - 1]!;
        if (x.m.end.deviceId !== to.id) writes.push({ kind: 'set', entity: 'cable_end', id: x.m.end.id, fields: { device_id: to.id } });
      });
      for (let i = 1; i < order.length; i++) {
        const [a, b] = [order[i - 1]!, order[i]!];
        const [cable, ea, eb] = [input.newId(), input.newId(), input.newId()];
        writes.push({ kind: 'create', entity: 'cable', payload: { id: cable, project_id: input.projectId, cable: 'X', qty: 1, origin: 'manual', single_row: false, riser_ref: null, vertical: null, endpoint_confirmed: false, end_a_id: ea, end_b_id: eb } });
        writes.push({ kind: 'create', entity: 'cable_end', payload: { id: ea, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: a.id, level_id: input.levelId, from_text: a.model, to_text: toText('X', null, b.model) } });
        writes.push({ kind: 'create', entity: 'cable_end', payload: { id: eb, cable_id: cable, side: 'B', endpoint_kind: 'device', device_id: b.id, level_id: input.levelId, from_text: b.model, to_text: toText('X', null, a.model) } });
        made++;
      }
      if (made) lines.push(`${name}: DMX ${order.map((u) => u.label).join(' → ')} (the order is a guess)`);
    }
    // the symbol's rows to a placeholder (its feed, its load circuit): one per unit
    const rows = new Map<string, (typeof mine)[number]>();
    for (const m of mine) if (m.cable.singleRow && m.other?.placeholderId) rows.set(`${m.cable.code}|${m.other.placeholderId}`, m);
    let copies = 0;
    for (const [key, t] of [...rows].sort(([a], [b]) => a.localeCompare(b))) {
      const holders = new Set(mine.filter((m) => m.cable.singleRow && `${m.cable.code}|${m.other?.placeholderId}` === key).map((m) => m.end.deviceId));
      for (const u of g.units) {
        if (holders.has(u.id)) continue;
        const [cable, ea, eb] = [input.newId(), input.newId(), input.newId()];
        writes.push({ kind: 'create', entity: 'cable', payload: { id: cable, project_id: input.projectId, cable: t.cable.code, qty: 1, origin: 'manual', single_row: true, riser_ref: null, vertical: null, endpoint_confirmed: true, end_a_id: ea, end_b_id: eb } });
        writes.push({ kind: 'create', entity: 'cable_end', payload: { id: ea, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: u.id, level_id: input.levelId, from_text: t.end.fromText, to_text: t.end.toText } });
        writes.push({ kind: 'create', entity: 'cable_end', payload: { id: eb, cable_id: cable, side: 'B', endpoint_kind: 'placeholder', placeholder_id: t.other!.placeholderId, level_id: input.levelId, from_text: t.other!.fromText, to_text: null } });
        copies++;
      }
    }
    if (copies) lines.push(`${name}: ${copies} feed / load row${copies === 1 ? '' : 's'} for the units that have none`);
  }
  return { lines, writes };
}

// ------------------------------------------------------------------ counts

function countLines(input: FloorInput): string[] {
  const out: string[] = [];
  const units = new Map<string, { model: string; n: number }>();
  for (const d of input.drafts) units.set(loose(d.model), { model: d.model, n: (units.get(loose(d.model))?.n ?? 0) + d.qty });
  for (const [key, { model, n }] of [...units].sort()) {
    const tags: SheetTag[] = [];
    for (const t of input.tags) if (loose(t.text) === key && !tags.some((o) => Math.hypot(o.x - t.x, o.y - t.y) <= TAG_SAME_WORD_PT)) tags.push(t);
    if (tags.length && tags.length !== n) out.push(`${model}: the plan prints ${tags.length}, the riser counts ${n}`);
  }
  return out;
}

/** The level's findings and what each fix would write. Later fixes assume the earlier ones are applied. */
export function checkFloor(input: FloorInput): FloorCheck {
  const area = areaPlan(input);
  // the ends and the symbols are read as they will be once the units are tied to their areas
  const byArea: FloorInput = { ...input, units: input.units.map((u) => ({ ...u, draftId: area.refs.get(u.id) ?? null })) };
  const names = namesPlan(byArea);
  const byName: FloorInput = { ...byArea, units: byArea.units.map((u) => ({ ...u, draftId: names.refs.get(u.id) ?? null })) };
  const pairs = pairsPlan(byName);
  const after: FloorInput = { ...byName, units: byName.units.map((u) => ({ ...u, draftId: pairs.refs.get(u.id) ?? null })) };
  const ends = endsPlan(after);
  const symbols = area.writes.length || names.writes.some((w) => w.kind === 'set' && 'baseline_ref_id' in w.fields) || pairs.writes.length || ends.writes.length ? { lines: [], writes: [] } : symbolsPlan(after);
  const counts = countLines(input);
  const findings: FloorFinding[] = [];
  if (area.lines.length) findings.push({ id: 'area', title: `${area.lines.length} unit${area.lines.length === 1 ? '' : 's'} placed from another area's draft`, lines: area.lines, fixes: area.writes.length });
  if (names.lines.length) findings.push({ id: 'names', title: `${names.lines.length} unit${names.lines.length === 1 ? '' : 's'} named by the riser and the plan`, lines: names.lines, fixes: names.writes.length });
  if (pairs.lines.length) findings.push({ id: 'pairs', title: `${pairs.lines.length} unit${pairs.lines.length === 1 ? '' : 's'} tied to the riser symbol of the one beside it`, lines: pairs.lines, fixes: pairs.writes.length });
  if (ends.lines.length) findings.push({ id: 'ends', title: `${ends.lines.length} connection${ends.lines.length === 1 ? '' : 's'} on another device than the riser names`, lines: ends.lines, fixes: ends.writes.length });
  if (symbols.lines.length) findings.push({ id: 'symbols', title: 'One riser symbol for several units: cables for each', lines: symbols.lines, fixes: symbols.writes.length });
  if (counts.length) findings.push({ id: 'counts', title: 'The plan and the riser count differently', lines: counts, fixes: 0 });
  return { findings, writes: { area: area.writes, names: names.writes, pairs: pairs.writes, ends: ends.writes, symbols: symbols.writes } };
}

// ------------------------------------------------------------------ the store

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
function json<T>(v: unknown): T | null {
  if (v == null) return null;
  if (typeof v !== 'string') return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
}

const AUTO_REASONS = ['Draft review', 'Floor check'];
export const FLOOR_REASON = 'Floor check';

/** What `checkFloor` reads, from the store: the level's sheet, its pinned devices, its drafts and the cables that touch them. */
export async function loadFloorInput(store: Store, projectId: string, levelId: string, sheetId: string, newId: () => string): Promise<FloorInput> {
  const data = await loadDraftReview(store, projectId);
  const sheet = await store.get<Row>('sheet', sheetId);
  const features = parseSheetFeatures(sheet?.features);
  const live = new Map(data.devicesLive.map((d) => [d.id, d]));
  const pins = await store.db.query<{ id: string; pin: unknown }>(`SELECT id, pin FROM device WHERE level_id = ? AND deleted_at IS NULL`, [levelId]);
  const units: FloorUnit[] = pins.flatMap((r) => {
    const pin = json<{ x?: number; y?: number; sheet?: string }>(r.pin);
    const d = live.get(String(r.id));
    if (!d || !d.device || typeof pin?.x !== 'number' || typeof pin?.y !== 'number' || pin.sheet !== sheetId) return [];
    return [{ id: d.id, label: d.displayId ?? d.label, model: d.device, panelName: d.panelName, role: d.role, x: pin.x, y: pin.y, draftId: d.baselineRef }];
  });
  const drafts: FloorDraft[] = data.devices
    .filter((d) => d.levelId === levelId && (d.state === 'accepted' || d.state === 'edited') && !!d.model)
    .map((d) => ({ id: d.id, model: d.model!, name: d.name, qty: Math.max(1, d.qty ?? 1), cell: str(d.sourceRef?.cell), role: draftRole(d), tag: str(d.sourceRef?.tag) }));
  const unitIds = new Set(units.map((u) => u.id));
  const draftIds = new Set(drafts.map((d) => d.id));
  const rows = await store.db.query<Row>(
    `SELECT e.id, e.cable_id, e.side, e.device_id, e.draft_device_id, e.placeholder_id, e.level_id, e.from_text, e.to_text,
            c.cable AS code, c.single_row, c.origin, c.vertical, c.riser_ref
       FROM cable_end e JOIN cable c ON c.id = e.cable_id
      WHERE c.project_id = ? AND c.deleted_at IS NULL AND e.deleted_at IS NULL ORDER BY e.cable_id, e.side`,
    [projectId],
  );
  const byCable = new Map<string, Row[]>();
  for (const r of rows) byCable.set(String(r.cable_id), [...(byCable.get(String(r.cable_id)) ?? []), r]);
  const draftCables = new Map(data.cables.map((c) => [c.id, c]));
  const touching = [...byCable.entries()].filter(([, es]) => es.some((e) => unitIds.has(String(e.device_id)) || draftIds.has(String(e.draft_device_id))));
  const endIds = touching.flatMap(([, es]) => es.map((e) => String(e.id)));
  const heads = new Map<string, { kind: string; reason: string | null }>();
  for (let i = 0; i < endIds.length; i += 400) {
    const part = endIds.slice(i, i + 400);
    const hs = await store.db.query<{ entity_id: string; field: string; kind: string; reason: string | null }>(
      `SELECT h.entity_id, h.field, o.kind, o.reason FROM field_head h JOIN op o ON o.op_id = h.op_id
        WHERE h.field IN ('device_id', 'from_text', 'to_text') AND h.entity_id IN (${part.map(() => '?').join(', ')})`,
      part,
    );
    for (const h of hs) heads.set(`${h.entity_id}|${h.field}`, { kind: h.kind, reason: h.reason });
  }
  const others = new Map<string, { text: string; levelId: string }>();
  const cables: FloorCable[] = touching.map(([id, es]) => {
    const first = es[0]!;
    const ref = json<{ draft?: string }>(first.riser_ref);
    const dc = ref?.draft ? draftCables.get(ref.draft) : undefined;
    return {
      id,
      code: String(first.code ?? ''),
      singleRow: first.single_row === 1 || first.single_row === true,
      origin: str(first.origin),
      vertical: str(first.vertical),
      draft: dc ? { from: dc.ends.from, to: dc.ends.to } : null,
      ends: es.map((e): FloorEnd => {
        const eid = String(e.id);
        const dev = str(e.device_id);
        if (dev && !unitIds.has(dev)) {
          const d = live.get(dev);
          if (d) others.set(dev, { text: unitText({ panelName: d.panelName, role: d.role, model: d.device ?? d.category ?? 'device' }), levelId: d.levelId });
        }
        const link = heads.get(`${eid}|device_id`);
        const edited = (f: string) => {
          const h = heads.get(`${eid}|${f}`);
          return !!h && h.kind !== 'create' && !AUTO_REASONS.some((r) => (h.reason ?? '').startsWith(r));
        };
        return {
          id: eid,
          side: e.side === 'B' ? 'B' : 'A',
          deviceId: dev,
          draftDeviceId: str(e.draft_device_id),
          placeholderId: str(e.placeholder_id),
          levelId: str(e.level_id),
          fromText: str(e.from_text),
          toText: str(e.to_text),
          auto: !link || AUTO_REASONS.some((r) => (link.reason ?? '').startsWith(r)),
          edited: { from: edited('from_text'), to: edited('to_text') },
        };
      }),
    };
  });
  return {
    projectId,
    levelId,
    levelCodes: new Map(data.levels.flatMap((l) => (l.levelId ? [[l.levelId, l.code] as const] : []))),
    areas: sheetAreas(features),
    tags: features.tags,
    units,
    drafts,
    placeholders: new Map(data.placeholders.map((p) => [p.id, p.label])),
    others,
    cables,
    links: data.cables.flatMap((c) => {
      const { from, to } = c.ends;
      const live = c.state === 'accepted' || c.state === 'edited';
      return live && from?.kind === 'draft_device' && to?.kind === 'draft_device' && (draftIds.has(from.id) || draftIds.has(to.id)) ? [{ a: from.id, b: to.id }] : [];
    }),
    newId,
  };
}

const TITLES: Record<FloorFix, string> = {
  area: 'units to the draft of their area',
  names: 'units named, and tied to their symbol, by the name printed at them',
  pairs: 'units to the riser symbol drawn beside what they stand by',
  ends: 'connections to the device the riser names',
  symbols: 'cables for each unit of a riser symbol',
};

/**
 * Apply the level's fixes in their order — area, then ends, then symbols — each one group
 * (`Master edit`, `Floor check: …`), re-reading the level between: the ends are read by the
 * drafts the units are tied to, the symbols by where the ends are. Returns the ops written.
 */
export async function applyFloorFixes(editor: Editor, store: Store, projectId: string, levelId: string, sheetId: string, newId: () => string): Promise<number> {
  let ops = 0;
  for (const fix of ['area', 'names', 'pairs', 'ends', 'symbols'] as const) {
    const check = checkFloor(await loadFloorInput(store, projectId, levelId, sheetId, newId));
    const writes = check.writes[fix];
    if (!writes.length) continue;
    const ctx: EditContext = { change_type: 'Master edit', reason: `${FLOOR_REASON}: ${TITLES[fix]}` };
    const done = await editor.group(ctx, async (g) => {
      for (const w of writes) {
        if (w.kind === 'set') await g.setFields(w.entity, w.id, w.fields);
        else await g.create(w.entity, w.payload);
      }
    });
    ops += done.length;
  }
  return ops;
}
