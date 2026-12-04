import { Editor, Store, uuidv7 } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { describe, expect, it } from 'vitest';

import { loadDeviceCard } from '../card/model';
import { loadLevelPlan } from '../plan/data';
import { DEMO_LEVEL_07_ID, DEMO_LEVEL_ID, ensureDemoCardExtras, ensureDemoJumpExtras, ensureDemoLevel } from '../plan/demo';
import { setRuleParam } from '@field-survey/rules';

import { setCableFedFrom, setCableTermKit, setConnectionCode, setEndNote, setEndStatus, setEndText, setPanicSource } from './actions';
import { CONNECTION_PHRASES, connectionCodeChoices, loadCableEnds, riserCheck } from './model';

const ME = uuidv7();

async function setup() {
  const store = await Store.open(new BetterSqliteDriver(), { installId: 'i', search: 'like' });
  await ensureDemoLevel(store);
  await ensureDemoCardExtras(store);
  await ensureDemoJumpExtras(store);
  await ensureDemoJumpExtras(store); // idempotent
  const plan = (await loadLevelPlan(store, DEMO_LEVEL_ID))!;
  let clock = 1_760_300_000_000;
  const editor = new Editor(store, { projectId: plan.level.projectId, userId: ME, now: () => new Date((clock += 1000)).toISOString() });
  const panel = plan.devices.find((d) => d.label === '06M-01')!;
  const card = (await loadDeviceCard(store, panel.id))!;
  const end = (label: string) => card.connections.find((c) => c.label === label)!;
  return { store, editor, panel, card, end };
}

describe('riser label check (T22)', () => {
  it('matches leniently but needs every riser word in order', () => {
    expect(riserCheck('DMX TO LEVEL 03 UFMP', 'DMX to Level 3 UFMP4s')).toEqual({ state: 'match', riser: 'DMX TO LEVEL 03 UFMP' });
    expect(riserCheck('DMX TO 06M-03', 'DMX to 06M-03')).toMatchObject({ state: 'match' });
    expect(riserCheck('UNISON TO 06M STATIONS', 'Stations & Sensors')).toMatchObject({ state: 'differs', to: 'Stations & Sensors' });
    expect(riserCheck('DMX TO LEVEL 03', 'Level 03 DMX')).toMatchObject({ state: 'differs' }); // order matters
    expect(riserCheck('DMX TO LEVEL 03', null)).toMatchObject({ state: 'differs', to: null });
    expect(riserCheck(null, 'x')).toEqual({ state: 'none' });
    expect(riserCheck('  ', 'x')).toEqual({ state: 'none' });
  });
});

describe('connection end editor (T22)', () => {
  it('stacks this end first, then the far end on another level with a jump to it', async () => {
    const { store, end } = await setup();
    const v = (await loadCableEnds(store, end('C-11').id))!;
    expect(v).toMatchObject({ code: 'N', vertical: 'V1', riserToLabel: 'NETWORK TO LEVEL 07 RACK', riser: { state: 'match' }, phrases: CONNECTION_PHRASES });
    const [mine, other] = v.ends;
    expect(mine).toMatchObject({ label: 'C-11', side: 'A', levelCode: '06M', toText: 'Network to Level 07 rack', status: 'Installed, untested', endpoint: { kind: 'device', label: '06M-01' } });
    expect(other).toMatchObject({ label: 'C-01', side: 'B', levelCode: '07', fromText: 'Network from Level 06M 06M-01', status: null });
    expect(other!.endpoint).toMatchObject({ kind: 'device', label: '07-01', levelCode: '07' });
    expect(other!.jump).toMatchObject({ levelId: DEMO_LEVEL_07_ID, label: '07-01', sameLevel: false });
    // opened from the far end, the 06M end is "other" and its jump stays on… 06M, i.e. another level
    const back = (await loadCableEnds(store, other!.id))!;
    expect(back.ends[0].label).toBe('C-01');
    expect(back.ends[1]!.jump).toMatchObject({ levelId: DEMO_LEVEL_ID, label: '06M-01', sameLevel: false });
  });

  it('shows a same-level far end, a placeholder end, and a riser label that differs', async () => {
    const { store, end } = await setup();
    const dmx = (await loadCableEnds(store, end('C-03').id))!;
    expect(dmx.riser).toMatchObject({ state: 'match', riser: 'DMX TO 06M-03' });
    expect(dmx.ends[1]!.jump).toMatchObject({ label: '06M-03', sameLevel: true });
    const tenV = (await loadCableEnds(store, end('C-08').id))!;
    expect(tenV.singleRow).toBe(true);
    expect(tenV.ends[1]!.endpoint).toEqual({ kind: 'placeholder', label: 'Fixtures' });
    expect(tenV.ends[1]!.jump).toBeNull();
    const uni = (await loadCableEnds(store, end('NEW').id))!;
    expect(uni.riser).toMatchObject({ state: 'differs', riser: 'UNISON TO 06M STATIONS', to: 'Stations & Sensors' });
  });

  it('termination kits (T103, D213): the code\'s setting, a per-cable Yes / No over it, and back', async () => {
    const { store, editor, end } = await setup();
    const kits = async (label: string) => (await loadCableEnds(store, end(label).id))!.termKit;
    expect(await kits('C-03')).toEqual({ own: null, code: true, takes: true }); // X takes kits by default
    expect(await kits('C-08')).toEqual({ own: null, code: false, takes: false }); // 0-10V does not
    const id = (await loadCableEnds(store, end('C-03').id))!.id;
    expect(await setCableTermKit(editor, id, false)).toMatchObject({ entity_kind: 'cable', field: 'term_kit', now: false, change_type: 'Field survey' });
    expect(await kits('C-03')).toEqual({ own: false, code: true, takes: false });
    expect(await setCableTermKit(editor, id, false)).toBeNull(); // unchanged: nothing written
    await setCableTermKit(editor, id, null);
    expect(await kits('C-03')).toEqual({ own: null, code: true, takes: true });
    // the project's Rules setting moves every cable of the code that has no setting of its own
    await setRuleParam(editor, 'R4b', 'kit', { X: false });
    expect(await kits('C-03')).toEqual({ own: null, code: false, takes: false });
  });

  it('a status tap writes status, surveyor, time and source as one group; repeating it writes nothing', async () => {
    const { store, editor, end } = await setup();
    const far = (await loadCableEnds(store, end('C-11').id))!.ends[1]!;
    const ops = await setEndStatus(editor, far.id, 'Issue', '2026-10-10T15:00:00.000Z');
    expect(ops.map((o) => o.field).sort()).toEqual(['status', 'status_source', 'surveyed_at', 'surveyed_by_id']);
    expect(new Set(ops.map((o) => o.group_id)).size).toBe(1);
    expect(ops[0]).toMatchObject({ change_type: 'Field survey', reason: 'Field survey' });
    const after = (await loadCableEnds(store, end('C-11').id))!.ends[1]!;
    expect(after).toMatchObject({ status: 'Issue', statusSource: 'surveyed', surveyedBy: ME, surveyedAt: '2026-10-10T15:00:00.000Z' });
    expect(after.pending.has('status')).toBe(true);
    expect(await setEndStatus(editor, far.id, 'Issue')).toEqual([]);
    await expect(setEndStatus(editor, far.id, 'Bogus' as never)).rejects.toThrow(/Not a connection status/);
  });

  it('edits note and From/To text (D32) one op each, trimmed, empty clears', async () => {
    const { store, editor, end } = await setup();
    const id = end('C-03').id;
    expect(await setEndNote(editor, id, '  Reterminated - all good ')).toMatchObject({ field: 'note', now: 'Reterminated - all good' });
    expect(await setEndNote(editor, id, 'Reterminated - all good')).toBeNull();
    expect(await setEndText(editor, id, 'to_text', 'DMX to 06M-03 EBDK')).toMatchObject({ field: 'to_text', was: 'DMX to 06M-03' });
    expect(await setEndText(editor, id, 'from_text', '')).toBeNull(); // was empty already
    const v = (await loadCableEnds(store, id))!;
    expect(v.ends[0]).toMatchObject({ note: 'Reterminated - all good', toText: 'DMX to 06M-03 EBDK' });
    expect(v.riser.state).toBe('match'); // riser words still all there, in order
    await setEndText(editor, id, 'to_text', '   ');
    expect((await loadCableEnds(store, id))!.ends[0].toText).toBeNull();
  });

  it('level 07 has a display sheet whose bytes are not on the iPad, and its devices load', async () => {
    const { store } = await setup();
    const p07 = (await loadLevelPlan(store, DEMO_LEVEL_07_ID))!;
    expect(p07.level.code).toBe('07');
    expect(p07.sheet?.blob).toMatch(/^f{64}$/);
    expect(p07.devices.map((d) => d.label)).toEqual(['07-01', '07-02', '07-S1']);
  });
});

describe('a device end’s status is copied to a fixture far end (T242, D343 (3))', () => {
  type Row = Record<string, unknown>;
  const AT = '2026-12-03T11:00:00.000Z';
  const all = async (store: Store) => new Map((await store.list<Row>('cable_end', { where: 'deleted_at IS NULL' })).map((r) => [String(r.id), (r.status as string | null) ?? null]));

  it('the 0-10V run to Fixtures: the fixture end takes the status as "copied"; set on its own afterwards it keeps that and copies nothing back', async () => {
    const { store, editor, end } = await setup();
    const v = (await loadCableEnds(store, end('C-08').id))!;
    const [mine, fixture] = v.ends;
    expect(fixture!.endpoint).toEqual({ kind: 'placeholder', label: 'Fixtures' });
    expect(fixture!.status).toBeNull();
    const before = await all(store);

    const ops = await setEndStatus(editor, mine.id, 'Complete', AT);
    expect(new Set(ops.map((o) => o.group_id)).size).toBe(1);
    expect(ops.filter((o) => o.entity_id === fixture!.id).map((o) => o.field).sort()).toEqual(['status', 'status_source', 'surveyed_at', 'surveyed_by_id']);
    let after = (await loadCableEnds(store, mine.id))!;
    expect(after.ends[0]).toMatchObject({ status: 'Complete', statusSource: 'surveyed', surveyedBy: ME, surveyedAt: AT });
    expect(after.ends[1]).toMatchObject({ status: 'Complete', statusSource: 'copied', surveyedBy: ME, surveyedAt: AT });
    const moved = [...(await all(store))].filter(([id, st]) => before.get(id) !== st).map(([id]) => id);
    expect(moved.sort()).toEqual([mine.id, fixture!.id].sort());

    // the fixture end stays editable: its own tap writes it alone, and the device end does not follow
    await setEndStatus(editor, fixture!.id, 'Issue', AT);
    after = (await loadCableEnds(store, mine.id))!;
    expect(after.ends[0]).toMatchObject({ status: 'Complete', statusSource: 'surveyed' });
    expect(after.ends[1]).toMatchObject({ status: 'Issue', statusSource: 'surveyed' });
    // the device end changes again: copied again (the copy follows every device-end change)
    await setEndStatus(editor, mine.id, 'Installed, untested', AT);
    after = (await loadCableEnds(store, mine.id))!;
    expect(after.ends[1]).toMatchObject({ status: 'Installed, untested', statusSource: 'copied' });
  });

  it('a far end that is a device or a non-fixture placeholder is never copied to', async () => {
    const { store, editor, end } = await setup();
    const before = await all(store);
    // C-03: X to the device 06M-03 (C-04, empty)
    const dmx = (await loadCableEnds(store, end('C-03').id))!;
    await setEndStatus(editor, dmx.ends[0].id, 'Complete', AT);
    expect((await loadCableEnds(store, dmx.ends[0].id))!.ends[1]!.status).toBeNull();
    // the U run to the Stations & Sensors bus placeholder
    const bus = (await loadCableEnds(store, end('NEW').id))!;
    expect(bus.ends[1]!.endpoint).toEqual({ kind: 'placeholder', label: 'Stations & Sensors' });
    await setEndStatus(editor, bus.ends[0].id, 'Complete', AT);
    expect((await loadCableEnds(store, bus.ends[0].id))!.ends[1]!.status).toBeNull();
    const moved = [...(await all(store))].filter(([id, st]) => before.get(id) !== st).map(([id]) => id);
    expect(moved.sort()).toEqual([dmx.ends[0].id, bus.ends[0].id].sort());
  });
});

describe('photos on the end editor (T65, D128)', () => {
  it('shows a photo on the end it is linked to, not on the other end', async () => {
    const { store, editor, panel, end } = await setup();
    const dmx = end('C-03');
    const { id } = await editor.group({ change_type: 'Field survey', reason: 'Field survey' }, async (g) => {
      const made = await g.create('photo', { level_id: DEMO_LEVEL_ID, device_id: panel.id, thumb_blob: '0'.repeat(64) });
      await g.link('photo_link', made.id, { target_kind: 'cable_end', target_id: dmx.id });
    }).then((ops) => ({ id: ops[0]!.entity_id }));
    const view = (await loadCableEnds(store, dmx.id))!;
    const [mine, other] = view.ends;
    expect(mine.photos).toMatchObject([{ id, label: 'NEW' }]);
    expect(mine.photos[0]).not.toHaveProperty('links'); // no linked-items line (D134)
    expect(other?.photos ?? []).toEqual([]);
  });
});

const CTX = { change_type: 'Master edit', reason: 'test' } as const;

/** A project with a rack on 06M fed 120V from the `120v Power` placeholder (T204, T205). */
async function withFeed() {
  const store = await Store.open(new BetterSqliteDriver(), { installId: 'i', search: 'like' });
  const project = uuidv7();
  let clock = 1_760_300_000_000;
  const editor = new Editor(store, { projectId: project, userId: ME, now: () => new Date((clock += 1000)).toISOString() });
  const level = (await editor.create('level', { project_id: project, level: '06M', floor_order: 1, numbering_group_id: uuidv7(), in_scope: true }, CTX)).id;
  const rack = (await editor.create('device', { level_id: level, category: 'Equipment Panels', device: 'Equipment Rack 18U', display_id: '06M-01' }, CTX)).id;
  const p120 = (await editor.create('placeholder', { project_id: project, label: '120v Power', kind: 'power' }, CTX)).id;
  const cable = uuidv7();
  const [a, b] = [uuidv7(), uuidv7()];
  await editor.create('cable', { id: cable, project_id: project, cable: '120V', qty: 1, single_row: true, origin: 'library', end_a_id: a, end_b_id: b }, CTX);
  await editor.create('cable_end', { id: a, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: rack, level_id: level, from_text: '120v Power', to_text: 'Equipment rack' }, CTX);
  await editor.create('cable_end', { id: b, cable_id: cable, side: 'B', endpoint_kind: 'placeholder', placeholder_id: p120, from_text: '120v Power' }, CTX);
  const ends = async () => (await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [cable], orderBy: 'side' })).map((e) => [e.from_text, e.to_text ?? null, e.placeholder_id ?? e.device_id]);
  const placeholder = async (label: string) => (await store.list<Record<string, unknown>>('placeholder', { where: 'project_id = ? AND label = ?', params: [project, label] }))[0];
  return { store, editor, project, level, rack, p120, cable, a, b, ends, placeholder };
}

describe('changing a connection’s code (T204, D300 (4))', () => {
  it('a feed changes among the feeds: the texts its old code wrote follow, a typed one stays, the source placeholder moves', async () => {
    const { store, editor, rack, p120, cable, a, ends, placeholder } = await withFeed();
    // the chips: the single-row codes only, so one Connections row stays one
    // (Unison among them since T208: a station's own run and a host's generic row are one row each)
    expect((await loadCableEnds(store, a))!.codeChoices).toEqual(['U', 'P', '0-10V', '120V', '277V', '208V']);
    await expect(setConnectionCode(editor, cable, 'X')).rejects.toThrow(/can be one of: U · P · 0-10V · 120V · 277V · 208V/);
    const ops = await setConnectionCode(editor, cable, '277V');
    expect(ops[0]).toMatchObject({ change_type: 'Correction', reason: 'Cable code 120V → 277V' });
    const p277 = await placeholder('277v Power');
    expect(p277).toMatchObject({ kind: 'power' }); // made in the project: it had none
    expect(await ends()).toEqual([
      ['277v Power', 'Equipment rack', rack],
      ['277v Power', null, p277!.id],
    ]);
    expect((await store.get<Record<string, unknown>>('cable', cable))!.cable).toBe('277V');
    // a From the surveyor typed stays; the far end still follows (onto the existing placeholder)
    await setEndText(editor, a, 'from_text', 'LP-2A / 14');
    await setConnectionCode(editor, cable, '120V');
    expect(await ends()).toEqual([
      ['LP-2A / 14', 'Equipment rack', rack],
      ['120v Power', null, p120],
    ]);
    expect(await setConnectionCode(editor, cable, '120V')).toEqual([]);
  });

  it('a two-ended run changes among the two-ended codes; the "<word> to …" To of both device ends follows, a typed one stays', async () => {
    const { store, editor, project } = await withFeed();
    const level = (await store.list<Record<string, unknown>>('level', { where: 'project_id = ?', params: [project] }))[0]!.id as string;
    const panel = (await editor.create('device', { level_id: level, category: 'Power Distribution', device: 'ERP48', panel_name: 'CT06LCPA', display_id: '06M-04' }, CTX)).id;
    const ufmp = (await editor.create('device', { level_id: level, category: 'Power Distribution', device: 'UFMP4', display_id: '06M-02' }, CTX)).id;
    const cable = uuidv7();
    const [a, b] = [uuidv7(), uuidv7()];
    await editor.create('cable', { id: cable, project_id: project, cable: 'X', qty: 1, single_row: false, origin: 'riser', end_a_id: a, end_b_id: b }, CTX);
    await editor.create('cable_end', { id: a, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: panel, level_id: level, from_text: 'CT06LCPA', to_text: 'DMX to 06M-02' }, CTX);
    await editor.create('cable_end', { id: b, cable_id: cable, side: 'B', endpoint_kind: 'device', device_id: ufmp, level_id: level, from_text: 'UFMP4', to_text: 'DMX to CT06LCPA' }, CTX);
    expect((await loadCableEnds(store, a))!.codeChoices).toEqual(['X', 'N', 'NG', 'F', 'UV', 'D']);
    // a two-row U pair stored before T208 (the master's bus rows, D302) still lists its own code
    expect(connectionCodeChoices(['X', 'N', 'U', 'P'], false, 'U')).toEqual(['X', 'N', 'U']);
    expect(connectionCodeChoices(['X', 'N', 'U', 'P'], true)).toEqual(['U', 'P']);
    await setConnectionCode(editor, cable, 'N');
    const texts = async () => (await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [cable], orderBy: 'side' })).map((e) => [e.from_text, e.to_text]);
    expect(await texts()).toEqual([
      ['CT06LCPA', 'Network to 06M-02'],
      ['UFMP4', 'Network to CT06LCPA'],
    ]);
    // the template's word follows the code and the rest stays as written; a To in no template is kept
    await setEndText(editor, a, 'to_text', 'Network to 06M-02 port 2');
    await setEndText(editor, b, 'to_text', 'Spare pair, panel side');
    await setConnectionCode(editor, cable, 'NG');
    expect(await texts()).toEqual([
      ['CT06LCPA', 'Network & ground to 06M-02 port 2'],
      ['UFMP4', 'Spare pair, panel side'],
    ]);
  });

  it("the project's own nomenclature is what its old code generated", async () => {
    const { editor, rack, cable, ends, placeholder } = await withFeed();
    await setRuleParam(editor, 'R2g', 'from', { '208V': '208V Normal' });
    await setRuleParam(editor, 'R2g', 'far', { '208V': '208V Normal' });
    await setRuleParam(editor, 'R2g', 'to_120v', { equipment_rack: 'Rack PDU' });
    await setConnectionCode(editor, cable, '208V');
    const own = await placeholder('208V Normal');
    // "Equipment rack" was the default's To, not this project's ("Rack PDU"): typed, so it stays
    expect(await ends()).toEqual([
      ['208V Normal', 'Equipment rack', rack],
      ['208V Normal', null, own!.id],
    ]);
    await setConnectionCode(editor, cable, '277V');
    expect((await ends())[0]).toEqual(['277v Power', 'Equipment rack', rack]);
  });
});

describe('Fed from on a power feed (T205, D300 (5), D307)', () => {
  /** Another single-row feed (or load circuit) on `levelId`, from a new device to `placeholderId`. */
  async function feed(editor: Editor, project: string, levelId: string, placeholderId: string, code: string, fedFrom: string | null) {
    const device = (await editor.create('device', { level_id: levelId, category: 'NSPS', device: 'P-NSPS-D' }, CTX)).id;
    const cable = uuidv7();
    const [a, b] = [uuidv7(), uuidv7()];
    await editor.create('cable', { id: cable, project_id: project, cable: code, qty: 1, single_row: true, origin: 'library', end_a_id: a, end_b_id: b, fed_from: fedFrom }, CTX);
    await editor.create('cable_end', { id: a, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: device, level_id: levelId }, CTX);
    await editor.create('cable_end', { id: b, cable_id: cable, side: 'B', endpoint_kind: 'placeholder', placeholder_id: placeholderId }, CTX);
    return { cable, a };
  }

  it('shows under the device end, from either end; one op on the cable, trimmed, empty clears', async () => {
    const { store, editor, cable, a, b } = await withFeed();
    expect((await loadCableEnds(store, a))!.fedFrom).toEqual({ value: null, applies: true, endId: a, inReview: false, pending: false, chips: [] });
    expect((await loadCableEnds(store, b))!.fedFrom.endId).toBe(a); // opened from the 120v Power end: still the device end's
    expect(await setCableFedFrom(editor, cable, '  LP-2A / 14 ')).toMatchObject({ entity_kind: 'cable', entity_id: cable, field: 'fed_from', was: null, now: 'LP-2A / 14', change_type: 'Field survey' });
    expect(await setCableFedFrom(editor, cable, 'LP-2A / 14')).toBeNull(); // unchanged: nothing written
    expect((await loadCableEnds(store, a))!.fedFrom).toMatchObject({ value: 'LP-2A / 14', pending: true });
    // the stored From is untouched: Fed from is its own field (its own export column)
    expect((await loadCableEnds(store, a))!.ends[0].fromText).toBe('120v Power');
    expect(await setCableFedFrom(editor, cable, '   ')).toMatchObject({ field: 'fed_from', now: null });
    expect((await store.get<Record<string, unknown>>('cable', cable))!.fed_from).toBeNull();
  });

  it('chips: the values on the project\'s other feeds, this level first, then the most used', async () => {
    const { store, editor, project, level, p120, a } = await withFeed();
    const l04 = (await editor.create('level', { project_id: project, level: '04', floor_order: 0, numbering_group_id: uuidv7(), in_scope: true }, CTX)).id;
    await feed(editor, project, l04, p120, '120V', 'LP-4B / 3');
    await feed(editor, project, l04, p120, '277V', 'LP-4B / 3');
    await feed(editor, project, l04, p120, '120V', 'HP-4 / 7');
    await feed(editor, project, level, p120, '120V', 'LP-2A / 16');
    await feed(editor, project, level, p120, '120V', null);
    expect((await loadCableEnds(store, a))!.fedFrom.chips).toEqual(['LP-2A / 16', 'LP-4B / 3', 'HP-4 / 7']);
  });

  it('a panel\'s load circuit to Fixtures carries none, nor does a two-ended run; leaving the feeds clears it, feed to feed keeps it', async () => {
    const { store, editor, project, level, cable, a } = await withFeed();
    const fixtures = (await editor.create('placeholder', { project_id: project, label: 'Fixtures', kind: 'fixtures' }, CTX)).id;
    const load = await feed(editor, project, level, fixtures, '120V', null);
    expect((await loadCableEnds(store, load.a))!.fedFrom).toMatchObject({ applies: false, value: null });
    await setCableFedFrom(editor, cable, 'LP-2A / 14');
    await setConnectionCode(editor, cable, '277V');
    expect((await store.get<Record<string, unknown>>('cable', cable))!.fed_from).toBe('LP-2A / 14');
    const ops = await setConnectionCode(editor, cable, 'P');
    expect(ops.find((o) => o.field === 'fed_from')).toMatchObject({ entity_kind: 'cable', now: null, was: 'LP-2A / 14', change_type: 'Correction' });
    expect(new Set(ops.map((o) => o.group_id)).size).toBe(1);
    expect((await loadCableEnds(store, a))!.fedFrom).toMatchObject({ applies: false, value: null });
  });
});

describe('the source of a panic input (T206, D300 (6))', () => {
  /** A relay panel on 06M receiving panic from the project's source placeholder (an R2g input, accepted), and an EBDK on 06M and on 07. */
  async function withPanic() {
    const store = await Store.open(new BetterSqliteDriver(), { installId: 'i', search: 'like' });
    const project = uuidv7();
    let clock = 1_760_300_000_000;
    const editor = new Editor(store, { projectId: project, userId: ME, now: () => new Date((clock += 1000)).toISOString() });
    const level = (await editor.create('level', { project_id: project, level: '06M', floor_order: 1, numbering_group_id: uuidv7(), in_scope: true }, CTX)).id;
    const l07 = (await editor.create('level', { project_id: project, level: '07', floor_order: 2, numbering_group_id: uuidv7(), in_scope: true }, CTX)).id;
    const panel = (await editor.create('device', { level_id: level, category: 'Power Distribution', device: 'ERP48', panel_name: 'CT06LCPA', display_id: '06M-04' }, CTX)).id;
    const ebdk07 = (await editor.create('device', { level_id: l07, category: 'Emergency Equipment', device: 'EBDK', display_id: '07-02' }, CTX)).id;
    const ebdk = (await editor.create('device', { level_id: level, category: 'Emergency Equipment', device: 'EBDK', display_id: '06M-03' }, CTX)).id;
    const source = (await editor.create('placeholder', { project_id: project, label: 'Panic source (by others)', kind: 'external' }, CTX)).id;
    const cable = uuidv7();
    const [a, b] = [uuidv7(), uuidv7()];
    await editor.create('cable', { id: cable, project_id: project, cable: 'P', qty: 1, single_row: true, origin: 'library', end_a_id: a, end_b_id: b }, CTX);
    await editor.create('cable_end', { id: a, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: panel, level_id: level, from_text: 'Panic source (by others)', to_text: 'CT06LCPA', status: 'Installed, untested' }, CTX);
    await editor.create('cable_end', { id: b, cable_id: cable, side: 'B', endpoint_kind: 'placeholder', placeholder_id: source, level_id: level, from_text: 'Panic source (by others)' }, CTX);
    const ends = async () =>
      (await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [cable], orderBy: 'side' })).map((e) => [e.endpoint_kind, e.device_id ?? e.placeholder_id, e.level_id, e.from_text, e.to_text ?? null]);
    return { store, editor, project, level, l07, panel, ebdk, ebdk07, source, cable, a, b, ends };
  }

  it("the source end offers the project's EBDKs, this level first; picking one makes the run that EBDK's — one cable, one group, the From follows", async () => {
    const { store, editor, level, l07, panel, ebdk, ebdk07, source, a, b, ends } = await withPanic();
    expect((await loadCableEnds(store, a))!.panicSource).toEqual({
      endId: b,
      ebdks: [
        { id: ebdk, label: '06M-03 EBDK', levelCode: '06M', current: false },
        { id: ebdk07, label: '07-02 EBDK', levelCode: '07', current: false },
      ],
    });
    expect((await loadCableEnds(store, b))!.panicSource!.endId).toBe(b); // opened from the source end: the same
    const ops = await setPanicSource(editor, b, { kind: 'device', id: ebdk });
    expect(new Set(ops.map((o) => o.group_id)).size).toBe(1);
    expect(ops.every((o) => o.change_type === 'Field survey')).toBe(true);
    expect(await ends()).toEqual([
      ['device', panel, level, 'EBDK', 'CT06LCPA'],
      ['device', ebdk, level, 'EBDK', 'Panic to CT06LCPA'],
    ]);
    expect(await store.list('cable', { where: "cable = 'P' AND deleted_at IS NULL" })).toHaveLength(1);
    // still the panel's input: the source end now names the EBDK, and the picker shows it current
    expect((await loadCableEnds(store, a))!.panicSource).toMatchObject({ endId: b, ebdks: [{ id: ebdk, current: true }, { id: ebdk07, current: false }] });
    // an EBDK on another floor: its level, and its To names the panel's
    await setPanicSource(editor, b, { kind: 'device', id: ebdk07 });
    expect((await ends())[1]).toEqual(['device', ebdk07, l07, 'EBDK', 'Panic to Level 06M CT06LCPA']);
    // back to a placeholder: the From that named the EBDK follows; picking the same again writes nothing
    await setPanicSource(editor, b, { kind: 'placeholder', id: source });
    expect(await ends()).toEqual([
      ['device', panel, level, 'Panic source (by others)', 'CT06LCPA'],
      ['placeholder', source, l07, 'Panic source (by others)', null],
    ]);
    expect(await setPanicSource(editor, b, { kind: 'placeholder', id: source })).toEqual([]);
    // a From a person typed stays
    await setEndText(editor, a, 'from_text', 'FACP relay 3');
    await setPanicSource(editor, b, { kind: 'device', id: ebdk });
    expect((await ends())[0]).toEqual(['device', panel, level, 'FACP relay 3', 'CT06LCPA']);
  });

  it("refuses a device that is no EBDK and an end that is not the source; an EBDK's own run and other codes have no source to pick", async () => {
    const { store, editor, project, level, panel, ebdk, a, b } = await withPanic();
    await expect(setPanicSource(editor, b, { kind: 'device', id: panel })).rejects.toThrow(/Only an EBDK creates a panic output/);
    await expect(setPanicSource(editor, a, { kind: 'device', id: ebdk })).rejects.toThrow(/not the source/);
    // the EBDK's own run, its far end still to pick: no input, so no source
    const run = uuidv7();
    const [x, y] = [uuidv7(), uuidv7()];
    await editor.create('cable', { id: run, project_id: project, cable: 'P', qty: 3, single_row: true, origin: 'library', end_a_id: x, end_b_id: y }, CTX);
    await editor.create('cable_end', { id: x, cable_id: run, side: 'A', endpoint_kind: 'device', device_id: ebdk, level_id: level, from_text: 'EBDK' }, CTX);
    await editor.create('cable_end', { id: y, cable_id: run, side: 'B', endpoint_kind: null, level_id: level }, CTX);
    expect((await loadCableEnds(store, x))!.panicSource).toBeNull();
    await expect(setPanicSource(editor, y, { kind: 'device', id: ebdk })).rejects.toThrow(/not the source/);
    // a power feed is no panic input
    const feed = await withFeed();
    expect((await loadCableEnds(feed.store, feed.a))!.panicSource).toBeNull();
  });

  it("a code change to panic on a rack reads its input's texts and makes the source placeholder (kind external)", async () => {
    const { store, editor, rack, cable, a, ends, placeholder } = await withFeed();
    await setConnectionCode(editor, cable, 'P');
    const src = await placeholder('Panic source (by others)');
    expect(src).toMatchObject({ kind: 'external' });
    expect(await ends()).toEqual([
      ['Panic source (by others)', 'Equipment Rack 18U', rack],
      ['Panic source (by others)', null, src!.id],
    ]);
    expect((await loadCableEnds(store, a))!.panicSource).toMatchObject({ endId: expect.any(String), ebdks: [] });
  });
});
