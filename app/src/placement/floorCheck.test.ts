/**
 * Floor check (T236, D334): the three corrections IAH's Levels 01 and 02 needed by hand, found
 * and fixed by the app — units tied to another area's draft, connections on the wrong device, a
 * riser symbol of several units with one set of cables — through the store, as the panel runs it.
 */

import { Editor, Store, uuidv7 } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { describe, expect, it } from 'vitest';

import { applyFloorFixes, checkFloor, loadFloorInput } from './floorCheck';

const PROJECT = uuidv7();
const ME = uuidv7();
let clock = 1_761_000_000_000;
const now = () => new Date((clock += 1000)).toISOString();
const SETUP = { change_type: 'Master edit', reason: 'seed' } as const;
/** What the app's own linking writes (`commitWaitingCables`). */
const LINKED = { change_type: 'Master edit', reason: 'Draft review: cables of accepted drafts, endpoints now placed' } as const;
const BY_HAND = { change_type: 'Field survey', reason: 'Field survey' } as const;

// four source sheets of IAH's Level 01, as the text pass labels them
const LABELS = [
  { text: 'BP-EL3.144', x: 2652.6, y: 2867.5 },
  { text: 'BP-EL3.145', x: 4292.4, y: 2773.1 },
  { text: 'BP-EL3.154', x: 2650.4, y: 4588.5 },
  { text: 'BP-EL3.155', x: 4278.0, y: 4586.5 },
];

async function setup() {
  const store = await Store.open(new BetterSqliteDriver(), { installId: uuidv7(), search: 'like' });
  const editor = new Editor(store, { projectId: PROJECT, userId: ME, now });
  const make = async (kind: Parameters<Editor['create']>[0], payload: Record<string, unknown>, ctx: { change_type: string; reason: string } = SETUP) => (await editor.create(kind, payload, ctx as never)).id;
  await make('project', { id: PROJECT, name: 'IAH' });
  const level = await make('level', { project_id: PROJECT, level: '01', floor_order: 1, numbering_group_id: uuidv7(), in_scope: true });
  const sheet = await make('sheet', {
    level_id: level,
    kind: 'display',
    features: { rooms: [], bubbles: [], boundaries: [], boundary_labels: LABELS, tags: [{ text: 'EBDK', x: 2000, y: 3000 }, { text: 'EBDK', x: 4000, y: 3000 }, { text: 'EBDK', x: 4100, y: 3000 }] },
  });
  const power = await make('placeholder', { project_id: PROJECT, label: '277v Power', kind: 'power' });
  const fixtures = await make('placeholder', { project_id: PROJECT, label: 'Fixtures', kind: 'fixtures' });
  const draft = (model: string, area: string, f: Record<string, unknown> = {}) =>
    make('draft_device', { project_id: PROJECT, level_id: level, model, qty: 1, state: 'accepted', level_basis: 'riser_band', source_ref: { kind: 'riser_symbol', cell: `TICKETING LVL - AREA ${area}` }, ...f });
  const device = (model: string, category: string, at: [number, number], ref: string | null, n: string, f: Record<string, unknown> = {}) =>
    make('device', { level_id: level, display_id: n, category, device: model, pin: { sheet, x: at[0], y: at[1] }, origin: 'baseline', baseline_ref_id: ref, ...f });
  /** A row to a placeholder (a feed, a load circuit): the device's end names the draft it was made for. */
  const row = async (code: string, placeholder: string, label: string, to: string, on: string | null, draftId: string, ctx: { change_type: string; reason: string } = LINKED) => {
    const [a, b] = [uuidv7(), uuidv7()];
    const cable = await make('cable', { project_id: PROJECT, cable: code, qty: 1, origin: 'riser', single_row: true, endpoint_confirmed: true, end_a_id: a, end_b_id: b });
    await make('cable_end', { id: a, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: null, draft_device_id: draftId, level_id: level, from_text: label, to_text: to });
    await make('cable_end', { id: b, cable_id: cable, side: 'B', endpoint_kind: 'placeholder', placeholder_id: placeholder, level_id: level, from_text: label });
    if (on) await editor.setField('cable_end', a, 'device_id', on, ctx as never);
    return { cable, end: a };
  };
  return { store, editor, level, sheet, power, fixtures, draft, device, row, make };
}

const onDevice = async (store: Store, device: string) =>
  (
    await store.db.query<Record<string, unknown>>(
      `SELECT c.cable, e.from_text, e.to_text, c.endpoint_confirmed FROM cable_end e JOIN cable c ON c.id = e.cable_id
        WHERE e.device_id = ? AND e.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY c.cable, e.from_text, e.to_text`,
      [device],
    )
  ).map((r) => `${r.cable} ${r.from_text} > ${r.to_text}`);

describe('floor check (T236, D334)', () => {
  it('ties each unit to its own area’s draft, moves the connections the app put on the wrong device, and leaves a hand-moved one', async () => {
    const s = await setup();
    const { store, editor, level, sheet } = s;
    // the riser: an EBDK in Area 44 and one in Area 45; each was placed from the other's draft
    const d44 = await s.draft('EBDK', '44', { role: 'ebdk' });
    const d45 = await s.draft('EBDK', '45', { role: 'ebdk' });
    const west = await s.device('EBDK', 'Emergency Equipment', [2000, 3000], d45, '01-01');
    const east = await s.device('EBDK', 'Emergency Equipment', [4000, 3000], d44, '01-02');
    // the first one placed took both feeds (the look-alike, T234); a person moved a third run to it
    const f44 = await s.row('277V', s.power, '277v Power', 'EBDK', west, d44);
    const f45 = await s.row('277V', s.power, '277v Power', 'EBDK', west, d45);
    const hand = await s.row('120V', s.power, '120v Power', 'EBDK', east, d45, BY_HAND);

    const before = checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7));
    expect(before.findings.map((f) => [f.id, f.lines.length])).toEqual([
      ['area', 2],
      ['ends', 1],
      ['counts', 1],
    ]);
    expect(before.findings[0]!.lines[0]).toBe('01-01 EBDK: placed from AREA 45, stands in AREA 44');
    expect(before.findings[2]!.lines).toEqual(['EBDK: the plan prints 3, the riser counts 2']);

    expect(await applyFloorFixes(editor, store, PROJECT, level, sheet, uuidv7)).toBeGreaterThan(0);
    expect((await store.get<Record<string, unknown>>('device', west))!.baseline_ref_id).toBe(d44);
    expect((await store.get<Record<string, unknown>>('device', east))!.baseline_ref_id).toBe(d45);
    // Area 45's feed went to the EBDK in Area 45; Area 44's stays; the hand-moved run is where the person put it
    expect((await store.get<Record<string, unknown>>('cable_end', f44.end))!.device_id).toBe(west);
    expect((await store.get<Record<string, unknown>>('cable_end', f45.end))!.device_id).toBe(east);
    expect((await store.get<Record<string, unknown>>('cable_end', hand.end))!.device_id).toBe(east);
    // nothing left to fix; the count still says what it says
    const after = checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7));
    expect(after.findings.map((f) => f.id)).toEqual(['counts']);
    expect(await applyFloorFixes(editor, store, PROJECT, level, sheet, uuidv7)).toBe(0);
    // the fix is the app's own link: a second check does not take it for a person's
    const ops = await store.opsFor(f45.end);
    expect(ops[ops.length - 1]).toMatchObject({ change_type: 'Master edit', reason: 'Floor check: connections to the device the riser names' });
  });

  it('a riser symbol of three Foundry panels: a feed and a load each, the DMX chained by position and left unconfirmed', async () => {
    const s = await setup();
    const { store, editor, level, sheet } = s;
    const pool = await s.draft('UFMP8', '55', { qty: 3, role: 'foundry_panel', category: 'Power Distribution' });
    const rackDraft = await s.draft('DIN28', '54', { role: 'equipment_rack', name: 'DIN28 Area 54' });
    const next = await s.draft('UFMP4', '55', { role: 'foundry_panel' });
    // three in a row across Area 55, placed out of order; the DMX comes in from the west and goes on east
    const mid = await s.device('UFMP8', 'Power Distribution', [4300, 4500], pool, '01-04');
    const west = await s.device('UFMP8', 'Power Distribution', [3900, 4500], pool, '01-05');
    const east = await s.device('UFMP8', 'Power Distribution', [4700, 4500], pool, '01-06');
    const rack = await s.device('DIN28', 'Equipment Rack', [3000, 4500], rackDraft, '01-26');
    const after4 = await s.device('UFMP4', 'Power Distribution', [5000, 4500], next, '01-08');
    // the symbol's one feed, one load and its DMX in and out all sit on the first unit placed
    await s.row('277V', s.power, '277v Power', 'UFMP8', mid, pool);
    await s.row('277V', s.fixtures, 'UFMP8', 'Fixtures', mid, pool);
    const dmx = async (a: string, b: string, at: string, bt: string) => {
      const [ea, eb] = [uuidv7(), uuidv7()];
      const cable = await s.make('cable', { project_id: PROJECT, cable: 'X', qty: 1, origin: 'riser', single_row: false, endpoint_confirmed: false, end_a_id: ea, end_b_id: eb }, LINKED);
      await s.make('cable_end', { id: ea, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: a, level_id: level, from_text: at, to_text: `DMX to ${bt}` }, LINKED);
      await s.make('cable_end', { id: eb, cable_id: cable, side: 'B', endpoint_kind: 'device', device_id: b, level_id: level, from_text: bt, to_text: `DMX to ${at}` }, LINKED);
      return { ea, eb };
    };
    const inRun = await dmx(rack, mid, 'Equipment rack', 'UFMP8');
    const outRun = await dmx(mid, after4, 'UFMP8', 'UFMP4');

    const check = checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7));
    expect(check.findings.map((f) => f.id)).toEqual(['symbols']);
    expect(check.findings[0]!.lines).toEqual(['UFMP8 ×3 AREA 55: DMX 01-05 → 01-04 → 01-06 (the order is a guess)', 'UFMP8 ×3 AREA 55: 4 feed / load rows for the units that have none']);

    await applyFloorFixes(editor, store, PROJECT, level, sheet, uuidv7);
    // in on the west unit, out from the east one, the middle one between them
    expect((await store.get<Record<string, unknown>>('cable_end', inRun.eb))!.device_id).toBe(west);
    expect((await store.get<Record<string, unknown>>('cable_end', outRun.ea))!.device_id).toBe(east);
    for (const u of [west, mid, east]) {
      const runs = await onDevice(store, u);
      expect(runs.filter((r) => r.startsWith('277V'))).toEqual(['277V 277v Power > UFMP8', '277V UFMP8 > Fixtures']);
      expect(runs.filter((r) => r.startsWith('X'))).toHaveLength(2);
    }
    const made = await store.list<Record<string, unknown>>('cable', { where: "origin = 'manual'" });
    expect(made.filter((c) => c.cable === 'X').map((c) => !!c.endpoint_confirmed)).toEqual([false, false]);
    expect(made.filter((c) => c.cable === '277V')).toHaveLength(4);
    // once chained and fed, nothing more
    expect(checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7)).findings).toEqual([]);
    expect(await applyFloorFixes(editor, store, PROJECT, level, sheet, uuidv7)).toBe(0);
  });

  it('a level with no areas, or placed right, has nothing to say', async () => {
    const s = await setup();
    const d44 = await s.draft('EBDK', '44', { role: 'ebdk' });
    const d45 = await s.draft('EBDK', '45', { role: 'ebdk' });
    const west = await s.device('EBDK', 'Emergency Equipment', [2000, 3000], d44, '01-01');
    await s.device('EBDK', 'Emergency Equipment', [4000, 3000], d45, '01-02');
    await s.row('277V', s.power, '277v Power', 'EBDK', west, d44);
    const input = await loadFloorInput(s.store, PROJECT, s.level, s.sheet, uuidv7);
    expect(checkFloor(input).findings.map((f) => f.id)).toEqual(['counts']);
    // the Tower: no source-sheet labels, drafts with no cell
    expect(checkFloor({ ...input, areas: [], tags: [] }).findings).toEqual([]);
  });
});

describe('floor check: units of one model in one area (T236)', () => {
  it('ties each EBDK to the riser symbol drawn at the relay panel it stands beside, and its panic run follows', async () => {
    const s = await setup();
    const { store, editor, level, sheet } = s;
    // IAH Level 05: two EBDKs in one area, each drawn at its own relay panel; placed the other way round
    const eA = await s.draft('EBDK', '45', { role: 'ebdk' });
    const eB = await s.draft('EBDK', '45', { role: 'ebdk' });
    const pA = await s.draft('ERP48-FT-481P', '45', { role: 'relay_panel', name: 'HN5A-RP1' });
    const pB = await s.draft('ERP48-FT-481P', '45', { role: 'relay_panel', name: 'HN5B-RP1' });
    const north = await s.device('EBDK', 'Emergency Equipment', [4357, 2153], eA, '05-05');
    const south = await s.device('EBDK', 'Emergency Equipment', [4350, 3645], eB, '05-03');
    const panelA = await s.device('ERP48-FT-481P', 'Power Distribution', [4379, 3655], pA, '05-08', { panel_name: 'HN5A-RP1' });
    const panelB = await s.device('ERP48-FT-481P', 'Power Distribution', [4384, 2164], pB, '05-07', { panel_name: 'HN5B-RP1' });
    const panic = async (ebdkDraft: string, panelDraft: string, ebdk: string, panel: string, name: string) => {
      const dc = await s.make('draft_cable', {
        project_id: PROJECT, level_id: level, code: 'P', qty: 1, origin: 'riser', state: 'accepted', placed: true, level_basis: 'riser_band', from_label: 'EBDK', to_label: name,
        candidates: [{ side: 'from', kind: 'draft_device', id: ebdkDraft, label: 'EBDK', chosen: true }, { side: 'to', kind: 'draft_device', id: panelDraft, label: name, chosen: true }],
      });
      const [a, b] = [uuidv7(), uuidv7()];
      const cable = await s.make('cable', { project_id: PROJECT, cable: 'P', qty: 1, origin: 'riser', single_row: true, endpoint_confirmed: false, riser_ref: { file: 'riser.pdf', page: 1, bbox: [1, 2, 3, 4], draft: dc }, end_a_id: a, end_b_id: b }, LINKED);
      await s.make('cable_end', { id: a, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: ebdk, level_id: level, from_text: 'EBDK', to_text: `Panic to ${name}` }, LINKED);
      await s.make('cable_end', { id: b, cable_id: cable, side: 'B', endpoint_kind: 'device', device_id: panel, level_id: level, from_text: name, to_text: 'Panic to EBDK' }, LINKED);
      return a;
    };
    const runA = await panic(eA, pA, north, panelA, 'HN5A-RP1');
    const runB = await panic(eB, pB, south, panelB, 'HN5B-RP1');

    const check = checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7));
    expect(check.findings.filter((f) => f.fixes).map((f) => [f.id, f.lines.length])).toEqual([['pairs', 2], ['ends', 2]]);
    expect(check.findings[0]!.lines).toContain('05-03 EBDK: it stands beside HN5A-RP1 05-08, where the riser draws the EBDK now tied to 05-05');

    await applyFloorFixes(editor, store, PROJECT, level, sheet, uuidv7);
    expect((await store.get<Record<string, unknown>>('device', south))!.baseline_ref_id).toBe(eA);
    expect((await store.get<Record<string, unknown>>('device', north))!.baseline_ref_id).toBe(eB);
    // each panic run now starts at the EBDK beside its panel; the named panels are untouched
    expect((await store.get<Record<string, unknown>>('cable_end', runA))!.device_id).toBe(south);
    expect((await store.get<Record<string, unknown>>('cable_end', runB))!.device_id).toBe(north);
    expect((await store.get<Record<string, unknown>>('device', panelA))!.baseline_ref_id).toBe(pA);
    expect(checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7)).findings.filter((f) => f.fixes)).toEqual([]);
    expect(await applyFloorFixes(editor, store, PROJECT, level, sheet, uuidv7)).toBe(0);
  });
});

describe('floor check: a symbol’s unit names (T239, D338)', () => {
  it('names each Foundry unit by what the plan prints at it, and ties it to the symbol that name belongs to', async () => {
    const s = await setup();
    const { store, editor, level, sheet } = s;
    // IAH Level 02, Area 55: the riser draws B5-B6,B8 (three UFMP8) and B9-B13 (five); one more symbol of one unit
    const a = await s.draft('UFMP8', '55', { qty: 3, role: 'foundry_panel', source_ref: { kind: 'riser_symbol', cell: 'TICKETING LVL - AREA 55', tag: 'B5-B6,B8' } });
    const b = await s.draft('UFMP8', '55', { qty: 2, role: 'foundry_panel', source_ref: { kind: 'riser_symbol', cell: 'TICKETING LVL - AREA 55', tag: 'B9-B10' } });
    const one = await s.draft('UFMP4', '55', { role: 'foundry_panel', source_ref: { kind: 'riser_symbol', cell: 'TICKETING LVL - AREA 55', tag: 'B7' } });
    const tags = [['B5', 4000, 4400], ['B6', 4100, 4400], ['B8', 4200, 4400], ['B9', 4300, 4400], ['B10', 4400, 4400], ['B10', 3000, 3000]].map(([text, x, y]) => ({ text, x, y }));
    await editor.setField('sheet', sheet, 'features', { rooms: [], bubbles: [], boundaries: [], boundary_labels: LABELS, tags }, SETUP as never);
    // the unit standing at B9 was placed from the B5-B6,B8 symbol, the one at B8 from B9-B10
    const u5 = await s.device('UFMP8', 'Power Distribution', [4010, 4410], a, '02-35');
    const u6 = await s.device('UFMP8', 'Power Distribution', [4110, 4410], a, '02-34');
    const u9 = await s.device('UFMP8', 'Power Distribution', [4310, 4410], a, '02-28');
    const u8 = await s.device('UFMP8', 'Power Distribution', [4210, 4410], b, '02-31');
    const u10 = await s.device('UFMP8', 'Power Distribution', [4410, 4410], b, '02-27');
    const u7 = await s.device('UFMP4', 'Power Distribution', [4700, 4700], one, '02-33');

    const check = checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7));
    const names = check.findings.find((f) => f.id === 'names')!;
    expect(names.lines).toEqual([
      '02-27 UFMP8: the plan prints B10',
      '02-28 UFMP8: the plan prints B9 — a unit of the B9-B10 symbol, not B5-B6,B8',
      '02-31 UFMP8: the plan prints B8 — a unit of the B5-B6,B8 symbol, not B9-B10',
      '02-33 UFMP4: the riser names it B7',
      '02-34 UFMP8: the plan prints B6',
      '02-35 UFMP8: the plan prints B5',
    ]);
    await applyFloorFixes(editor, store, PROJECT, level, sheet, uuidv7);
    const dev = async (id: string) => {
      const d = (await store.get<Record<string, unknown>>('device', id))!;
      return [d.panel_name, d.baseline_ref_id];
    };
    expect(await dev(u5)).toEqual(['B5', a]);
    expect(await dev(u6)).toEqual(['B6', a]);
    expect(await dev(u8)).toEqual(['B8', a]);
    expect(await dev(u9)).toEqual(['B9', b]);
    expect(await dev(u10)).toEqual(['B10', b]);
    expect(await dev(u7)).toEqual(['B7', one]);
    expect(checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7)).findings.filter((f) => f.id === 'names')).toEqual([]);
  });
});

describe('floor check: a several-unit symbol’s own runs (IAH Level 02, 2026-12-02)', () => {
  it('stay on the unit they are on once every unit has its own: nothing is moved, nothing doubled', async () => {
    const s = await setup();
    const { store, editor, level, sheet } = s;
    const ref = (tag: string) => ({ kind: 'riser_symbol', cell: 'TICKETING LVL - AREA 55', tag });
    const a = await s.draft('UFMP8', '55', { qty: 2, role: 'foundry_panel', source_ref: ref('B5-B6') });
    const b = await s.draft('UFMP8', '55', { qty: 2, role: 'foundry_panel', source_ref: ref('B9-B10') });
    // four units, each with a feed and a load; B9's are symbol A's own (it was placed from A, then re-tied by its name)
    const units: string[] = [];
    for (const [no, x, draft, name] of [['02-35', 3900, a, 'B5'], ['02-34', 4000, a, 'B6'], ['02-28', 4300, b, 'B9'], ['02-27', 4400, b, 'B10']] as const) {
      units.push(await s.device('UFMP8', 'Power Distribution', [x, 4500], draft, no, { panel_name: name }));
    }
    for (const [i, u] of units.entries()) {
      const of = i === 2 ? a : i < 2 ? a : b; // the feed on B9 still names symbol A
      await s.row('277V', s.power, '277v Power', 'UFMP8', u, of);
      await s.row('277V', s.fixtures, 'UFMP8', 'Fixtures', u, of);
    }
    const check = checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7));
    expect(check.findings.filter((f) => f.id === 'ends')).toEqual([]);
    expect(check.writes.ends).toEqual([]);
    // the DMX chains are still offered; no feed or load is added or moved
    await applyFloorFixes(editor, store, PROJECT, level, sheet, uuidv7);
    for (const u of units) expect((await onDevice(store, u)).filter((r) => r.startsWith('277V'))).toHaveLength(2);
  });

  it('moves one only where it is plainly misplaced: two on a unit of another symbol, none on one of its own', async () => {
    const s = await setup();
    const { store, editor, level, sheet } = s;
    const ref = (tag: string) => ({ kind: 'riser_symbol', cell: 'TICKETING LVL - AREA 55', tag });
    const a = await s.draft('UFMP8', '55', { qty: 2, role: 'foundry_panel', source_ref: ref('B5-B6') });
    const b = await s.draft('UFMP8', '55', { qty: 2, role: 'foundry_panel', source_ref: ref('B9-B10') });
    const b5 = await s.device('UFMP8', 'Power Distribution', [3900, 4500], a, '02-35', { panel_name: 'B5' });
    const b6 = await s.device('UFMP8', 'Power Distribution', [4000, 4500], a, '02-34', { panel_name: 'B6' });
    const b9 = await s.device('UFMP8', 'Power Distribution', [4300, 4500], b, '02-28', { panel_name: 'B9' });
    const b10 = await s.device('UFMP8', 'Power Distribution', [4400, 4500], b, '02-27', { panel_name: 'B10' });
    // B9 holds its own feed and symbol A's; B6 has none. The loads are one each.
    await s.row('277V', s.power, '277v Power', 'UFMP8', b5, a);
    const stray = await s.row('277V', s.power, '277v Power', 'UFMP8', b9, a);
    await s.row('277V', s.power, '277v Power', 'UFMP8', b9, b);
    await s.row('277V', s.power, '277v Power', 'UFMP8', b10, b);
    for (const [u, of] of [[b5, a], [b6, a], [b9, b], [b10, b]] as const) await s.row('277V', s.fixtures, 'UFMP8', 'Fixtures', u, of);

    const check = checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7));
    const ends = check.findings.find((f) => f.id === 'ends')!;
    expect(ends.lines).toEqual(['277V 277v Power → UFMP8: on 02-28, belongs on 02-34']);
    expect(ends.fixes).toBe(1);
    await applyFloorFixes(editor, store, PROJECT, level, sheet, uuidv7);
    expect((await store.get<Record<string, unknown>>('cable_end', stray.end))!.device_id).toBe(b6);
    for (const u of [b5, b6, b9, b10]) expect((await onDevice(store, u)).filter((r) => r.startsWith('277V'))).toHaveLength(2);
    expect(checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7)).findings.filter((f) => f.id === 'ends')).toEqual([]);
  });

  it('lists a doubled one that no unit of its symbol lacks, and writes nothing', async () => {
    const s = await setup();
    const { store, level, sheet } = s;
    const ref = (tag: string) => ({ kind: 'riser_symbol', cell: 'TICKETING LVL - AREA 55', tag });
    const a = await s.draft('UFMP8', '55', { qty: 2, role: 'foundry_panel', source_ref: ref('B5-B6') });
    const b = await s.draft('UFMP8', '55', { qty: 2, role: 'foundry_panel', source_ref: ref('B9-B10') });
    const b5 = await s.device('UFMP8', 'Power Distribution', [3900, 4500], a, '02-35', { panel_name: 'B5' });
    const b6 = await s.device('UFMP8', 'Power Distribution', [4000, 4500], a, '02-34', { panel_name: 'B6' });
    const b9 = await s.device('UFMP8', 'Power Distribution', [4300, 4500], b, '02-28', { panel_name: 'B9' });
    const b10 = await s.device('UFMP8', 'Power Distribution', [4400, 4500], b, '02-27', { panel_name: 'B10' });
    for (const [u, of] of [[b5, a], [b6, a], [b9, b], [b10, b], [b9, a]] as const) await s.row('277V', s.power, '277v Power', 'UFMP8', u, of);
    for (const [u, of] of [[b5, a], [b6, a], [b9, b], [b10, b]] as const) await s.row('277V', s.fixtures, 'UFMP8', 'Fixtures', u, of);

    const check = checkFloor(await loadFloorInput(store, PROJECT, level, sheet, uuidv7));
    const ends = check.findings.find((f) => f.id === 'ends')!;
    expect(ends.lines).toEqual(['277V 277v Power → UFMP8: two on 02-28, one of them drawn for another riser symbol (check by hand)']);
    expect(ends.fixes).toBe(0);
    expect(check.writes.ends).toEqual([]);
  });
});
