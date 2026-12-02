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
