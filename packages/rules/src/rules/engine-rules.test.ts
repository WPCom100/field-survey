/**
 * The real rules over a store (T34): idempotent runs, R3c's upkeep as ops (D170), a cable draft
 * accepted into a cable with two ends (D173), a status draft accepted without copying anything
 * (D171), and the E6 / E7 / E9 quick actions.
 */

import { Editor, LIBRARY_STREAM, Store, uuidv7, type EditContext } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { describe, expect, it } from 'vitest';

import { RuleEngine } from '../engine';
import type { FindingRow, ProposalRow } from '../snapshot';
import { RULES } from './index';
import { runQuickAction } from './quick';

const PROJECT = uuidv7();
const ME = uuidv7();
const CTX: EditContext = { change_type: 'Field survey', reason: 'test' };
let clock = 1_760_500_000_000;
const tsNext = () => new Date((clock += 1000)).toISOString();

type Row = Record<string, unknown>;

async function project() {
  const store = await Store.open(new BetterSqliteDriver(), { installId: uuidv7(), search: 'like' });
  const editor = new Editor(store, { projectId: PROJECT, userId: ME, now: tsNext });
  const ids = { l06: uuidv7(), l06m: uuidv7(), group: uuidv7(), panel: uuidv7(), rack: uuidv7(), station: uuidv7(), sensor: uuidv7(), bus: uuidv7(), fixtures: uuidv7() };
  await editor.group({ change_type: 'Master edit', reason: 'seed' }, async (g) => {
    await g.create('project', { id: PROJECT, name: 'Tower' });
    await g.create('level', { id: ids.l06, project_id: PROJECT, level: '06', floor_order: 7, numbering_group_id: ids.group, in_scope: true, surveyed: '2026-10-13' });
    await g.create('level', { id: ids.l06m, project_id: PROJECT, level: '06M', floor_order: 8, numbering_group_id: ids.group, in_scope: true, surveyed: '2026-10-13' });
    await g.create('device', { id: ids.panel, level_id: ids.l06m, display_id: '06M-01', category: 'Relay panel', device: 'CT06LCPA', panel_name: 'CT06LCPA', status: 'Installed, untested', room_location: 'XX06M-1E05 Elec Rm' });
    await g.create('device', { id: ids.rack, level_id: ids.l06, display_id: '06-01', category: 'Equipment rack', device: 'Equipment rack' });
    await g.create('device', { id: ids.station, level_id: ids.l06m, display_id: '06M-S1', category: 'Station', device: 'PI1002', room_location: 'Corridor XX06M-C006' });
    await g.create('device', { id: ids.sensor, level_id: ids.l06m, display_id: '06M-D1', category: 'Sensor', device: 'UHCI-WM' });
    await g.create('placeholder', { id: ids.bus, project_id: PROJECT, label: 'Stations & Sensors', kind: 'station_bus' });
    await g.create('placeholder', { id: ids.fixtures, project_id: PROJECT, label: 'Fixtures', kind: 'fixtures' });
  });
  // what a device takes comes from the one library (T199, D290): the panel's and the rack's types,
  // matched by their Device text, with the runs their first-use answer made required
  const lib = editor.forStream(LIBRARY_STREAM);
  const seed: EditContext = { change_type: 'Master edit', reason: 'seed' };
  await lib.create('library_type', { project_id: null, model: 'CT06LCPA', category: 'Relay panel', state: 'accepted', default_cables: [{ code: '0-10V', single_row: true, qty: 1 }, { code: 'P', single_row: true, qty: 1 }] }, seed);
  const rackType = await lib.create('library_type', { project_id: null, model: 'Equipment rack', category: 'Equipment rack', state: 'accepted', default_cables: [{ code: '120V', single_row: true, qty: 1 }] }, seed);
  const engine = new RuleEngine(store, { projectId: PROJECT, userId: ME, rules: RULES, now: tsNext });
  return { store, editor, engine, ids: { ...ids, rackType: rackType.id } };
}

const open = async (store: Store) => store.list<ProposalRow>('proposal', { where: `project_id = ? AND state = 'proposed'`, params: [PROJECT], orderBy: 'rule_id, discriminator, id' });

describe('RULES over a store', () => {
  it('writes the drafts and findings once; a second run writes nothing', async () => {
    const { store, engine, ids } = await project();
    const r1 = await engine.run();
    expect(r1.problems).toBe(0);
    expect(r1.ops).toBeGreaterThan(0);
    const rows = await open(store);
    // library drafts for the panel (0-10V, P) and the rack (120V) from their types (R2g) and the
    // Neuron ID item; no Unison yet: 06M's station and sensor have no host (no riser landing, no
    // answer), so the level is asked once (T208)
    expect(rows.map((p) => `${p.rule_id}:${p.discriminator ?? ''}`).sort()).toEqual(['R2g:0-10V', 'R2g:P', 'R2g:120V', 'R3c:'].sort());
    const asked = await store.list<FindingRow>('finding', { where: `project_id = ? AND lint_id = 'lint.unison_host' AND state = 'open'`, params: [PROJECT] });
    expect(asked.map((f) => [f.level_id, f.message])).toEqual([[ids.l06m, 'Level 06M: no Unison host for its stations and sensors: pick the device their Unison lands on']]);
    expect((await engine.run()).ops).toBe(0);
  });

  it('R3c: Accept makes the item; afterwards the engine keeps its Notes and its all / some wording, closes and reopens it as "Rule engine R3c" ops (D170, D258)', async () => {
    const { store, editor, engine, ids } = await project();
    await engine.run();
    const neuron = (await open(store)).find((p) => p.rule_id === 'R3c')!;
    // the station and the sensor on 06M ride the Unison bus (D245) and neither has its ID: "all"; the relay panel has no Unison wire, the rack on 06 hosts it
    expect(neuron.subject).toMatchObject({ entity_kind: 'level', entity_id: ids.l06m });
    expect(neuron.payload).toMatchObject({ level_id: ids.l06m, item: 'Missing all Device Neuron IDs', notes: 'All devices on this floor', sort_last: true, device_text: 'All devices' });
    const res = await engine.decide(neuron.id, { kind: 'accept' });
    const itemId = res.recordIds[0]!;
    expect(await store.get<Row>('punch_item', itemId)).toMatchObject({ level_id: ids.l06m, item: 'Missing all Device Neuron IDs', type: 'Information', owner: 'EC', tracking_status: 'Open', sort_last: true, rule_id: 'R3c', proposal_id: neuron.id, notes: 'All devices on this floor' });
    // the lint "no Missing all Device Neuron IDs item" (T36) resolves: one op, then nothing
    expect((await engine.run()).ops).toBe(1);
    expect((await engine.run()).ops).toBe(0);
    // a Neuron ID on the panel changes nothing: it needs none (no Unison wire, D246)
    await editor.setField('device', ids.panel, 'neuron_id', '00A1B2C3D4E5', CTX);
    expect((await engine.run()).ops).toBe(0);
    // a capture → "some": Notes list the one still missing, Item and Device reworded, by the engine, naming the rule, carrying the proposal
    await editor.setField('device', ids.sensor, 'neuron_id', '00A1B2C3D4E6', CTX);
    const r = await engine.run();
    expect(r).toMatchObject({ upkeep: 1, ops: 3 });
    const item = (await store.get<Row>('punch_item', itemId))!;
    expect(item).toMatchObject({ notes: '06M-S1', item: 'Missing some Device Neuron IDs', device_text: 'See notes' });
    const ops = await store.opsFor(itemId);
    expect(ops.slice(-3).map((o) => [o.field, o.now])).toEqual([['notes', '06M-S1'], ['item', 'Missing some Device Neuron IDs'], ['device_text', 'See notes']]);
    for (const o of ops.slice(-3)) expect(o).toMatchObject({ kind: 'set', change_type: 'Field survey', reason: 'Rule engine R3c', proposal_id: neuron.id, user_id: ME });
    // the rewrite is not a person's Edit: the row stays accepted and the next run is quiet
    expect((await engine.run()).ops).toBe(0);
    expect(await store.get<ProposalRow>('proposal', neuron.id)).toMatchObject({ state: 'accepted' });
    // every ID captured → Closed with today's date (the rack needs none, T68 / D185); the wording stays
    await editor.setField('device', ids.station, 'neuron_id', '00A1B2C3D4E7', CTX);
    await engine.run();
    const closed = (await store.get<Row>('punch_item', itemId))!;
    expect(closed).toMatchObject({ notes: null, tracking_status: 'Closed', item: 'Missing some Device Neuron IDs' });
    expect(closed.date_closed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // a new device without an ID → reopened, still "some" (two of the three have theirs)
    await editor.create('device', { level_id: ids.l06m, category: 'Sensor', device: 'UHCI-WM' }, CTX);
    await engine.run();
    expect(await store.get<Row>('punch_item', itemId)).toMatchObject({ notes: '06M-?', tracking_status: 'Open', date_closed: null });
    // the proposal row stays accepted throughout (no second item)
    expect(await store.get<ProposalRow>('proposal', neuron.id)).toMatchObject({ state: 'accepted' });
    expect((await store.list('punch_item', { where: 'level_id IN (?, ?)', params: [ids.l06, ids.l06m] })).length).toBe(1);
  });

  it('R3c reads library_type.needs_neuron_id from the store (T68, D185): a rack type that needs one makes 06 its own item', async () => {
    const { store, engine, ids } = await project();
    // the one library (T196): an app-library type, on the library stream
    const library = new Editor(store, { projectId: LIBRARY_STREAM, userId: ME });
    await library.setField('library_type', ids.rackType, 'needs_neuron_id', true, CTX);
    await engine.run();
    const neuron = (await open(store)).filter((p) => p.rule_id === 'R3c' && p.discriminator == null);
    expect(neuron.map((p) => [p.payload!.level_id === ids.l06 ? '06' : '06M', p.payload!.notes]).sort()).toEqual([
      ['06', 'All devices on this floor'],
      ['06M', 'All devices on this floor'],
    ]);
  });

  it('R3c reads the wires from the store (T146, D245): a network run on the panel makes the IP item, a DMX run the DMX one, per floor', async () => {
    const { store, editor, engine, ids } = await project();
    await editor.group(CTX, async (g) => {
      const n = await g.create('cable', { project_id: PROJECT, cable: 'N', qty: 1 });
      await g.create('cable_end', { cable_id: n.id, side: 'A', level_id: ids.l06m, device_id: ids.panel, status: 'Not installed' });
      const x = await g.create('cable', { project_id: PROJECT, cable: 'X', qty: 1 });
      await g.create('cable_end', { cable_id: x.id, side: 'A', level_id: ids.l06m, device_id: ids.panel });
      await g.create('cable_end', { cable_id: x.id, side: 'B', level_id: ids.l06, device_id: ids.rack });
    });
    await engine.run();
    const r3c = (await open(store)).filter((p) => p.rule_id === 'R3c');
    const floor = (p: ProposalRow) => (p.payload!.level_id === ids.l06 ? '06' : '06M');
    expect(r3c.map((p) => [floor(p), p.discriminator, p.payload!.item, p.payload!.owner, p.payload!.notes]).sort()).toEqual([
      ['06', 'dmx', 'Missing all Device DMX addresses', 'EC', 'All devices on this floor'],
      ['06M', null, 'Missing all Device Neuron IDs', 'EC', 'All devices on this floor'],
      ['06M', 'dmx', 'Missing all Device DMX addresses', 'EC', 'All devices on this floor'],
      ['06M', 'ip', 'Missing all Device IP addresses', 'ETC', 'All devices on this floor'],
    ]);
    // an address typed on the card: the next run drops 06M's IP draft
    await editor.setField('device', ids.panel, 'ip_address', '10.101.4.23', CTX);
    await engine.run();
    expect((await open(store)).filter((p) => p.rule_id === 'R3c').map((p) => `${floor(p)}:${p.discriminator ?? ''}`).sort()).toEqual(['06:dmx', '06M:', '06M:dmx']);
  });

  it('an open draft of a retired by-role rule (R2c, R2d) is superseded by the next run; a decided one keeps its decision (T199)', async () => {
    const { store, editor, engine, ids } = await project();
    const old = async (rule: string, code: string, state: string) =>
      (await editor.create('proposal', { project_id: PROJECT, rule_id: rule, kind: 'cable', subject: { entity_kind: 'device', entity_id: ids.panel, level_id: ids.l06m }, discriminator: code, payload: { cable: { cable: code } }, inputs_hash: 'before-t199', state }, CTX)).id;
    const open = await old('R2c', 'P', 'proposed');
    const feed = await old('R2d', '120V', 'proposed');
    const taken = await old('R2c', '0-10V', 'accepted');
    await engine.run();
    expect(await store.get<ProposalRow>('proposal', open)).toMatchObject({ state: 'superseded' });
    expect(await store.get<ProposalRow>('proposal', feed)).toMatchObject({ state: 'superseded' });
    expect(await store.get<ProposalRow>('proposal', taken)).toMatchObject({ state: 'accepted' });
    expect(await engine.explain(open)).toMatch(/^R2c — Relay panel library cables \(retired\): Retired \(D289, D290\)/);
    expect((await engine.run()).ops).toBe(0);
  });

  it('a retired lint (R1.complete, T210): its open and dismissed findings resolve on the next run and Complete raises nothing', async () => {
    const { store, editor, engine, ids } = await project();
    await editor.setField('device', ids.station, 'status', 'Complete', CTX);
    await editor.setField('device', ids.sensor, 'status', 'Complete', CTX);
    // what a store holds from before T210 (D300 (1)): one finding open, one dismissed with a reason
    const before = async (deviceId: string, state: string, reason: string | null) =>
      (
        await editor.create(
          'finding',
          { project_id: PROJECT, level_id: ids.l06m, lint_id: 'R1.complete', subject: { entity_kind: 'device', entity_id: deviceId, level_id: ids.l06m }, message: 'Complete used before the completion phase', state, dismissed_reason: reason },
          CTX,
        )
      ).id;
    const openOne = await before(ids.station, 'open', null);
    const dismissedOne = await before(ids.sensor, 'dismissed', 'Commissioned early');
    await engine.run();
    expect(await store.get<FindingRow>('finding', openOne)).toMatchObject({ state: 'resolved' });
    expect(await store.get<FindingRow>('finding', dismissedOne)).toMatchObject({ state: 'resolved' });
    const listed = await store.list<FindingRow>('finding', { where: `project_id = ? AND state IN ('open', 'dismissed')`, params: [PROJECT] });
    expect(listed.filter((f) => f.lint_id.startsWith('R1'))).toEqual([]);
    expect((await engine.run()).ops).toBe(0);
  });

  it('accepting a library draft (R2g) makes the cable with both ends; the device then has the code and the draft stays accepted', async () => {
    const { store, engine, ids } = await project();
    await engine.run();
    const p = (await open(store)).find((x) => x.rule_id === 'R2g' && x.discriminator === '0-10V')!;
    const res = await engine.decide(p.id, { kind: 'accept' });
    expect(res.recordIds).toHaveLength(3);
    const cable = (await store.get<Row>('cable', res.recordIds[0]!))!;
    expect(cable).toMatchObject({ cable: '0-10V', qty: 1, single_row: true, origin: 'library', project_id: PROJECT, end_a_id: res.recordIds[1], end_b_id: res.recordIds[2] });
    expect(await store.get<Row>('cable_end', res.recordIds[1]!)).toMatchObject({ side: 'A', device_id: ids.panel, from_text: 'CT06LCPA', to_text: 'Fixtures', status: null });
    expect(await store.get<Row>('cable_end', res.recordIds[2]!)).toMatchObject({ side: 'B', endpoint_kind: 'placeholder', placeholder_id: ids.fixtures });
    await engine.run();
    expect(await store.get<ProposalRow>('proposal', p.id)).toMatchObject({ state: 'accepted' });
    expect((await open(store)).some((x) => x.rule_id === 'R2g' && x.discriminator === '0-10V')).toBe(false);
    // the new unsurveyed 0-10V end has no status and gets none from anywhere (D171); the Issue
    // panel-side rules say nothing about it until someone surveys it
    expect((await open(store)).filter((x) => x.subject?.entity_id === res.recordIds[1])).toEqual([]);
  });

  it('a deleted cable (T138) is absent: its open drafts are superseded, the library draft it was accepted from stays accepted and is not offered again', async () => {
    const { store, editor, engine, ids } = await project();
    await engine.run();
    const lib = (await open(store)).find((x) => x.rule_id === 'R2g' && x.discriminator === '0-10V')!;
    const made = (await engine.decide(lib.id, { kind: 'accept' })).recordIds[0]!;
    const l09 = uuidv7();
    const net = uuidv7();
    const endA = uuidv7();
    await editor.group({ change_type: 'Master edit', reason: 'seed' }, async (g) => {
      await g.create('level', { id: l09, project_id: PROJECT, level: '09', floor_order: 9, numbering_group_id: uuidv7(), in_scope: false });
      const far = uuidv7();
      const endB = uuidv7();
      await g.create('device', { id: far, level_id: l09, display_id: '09-01', category: 'Equipment rack' });
      await g.create('cable', { id: net, project_id: PROJECT, cable: 'N', end_a_id: endA, end_b_id: endB });
      await g.create('cable_end', { id: endA, cable_id: net, side: 'A', endpoint_kind: 'device', device_id: ids.panel, level_id: ids.l06m, to_text: 'Network to Level 09', status: 'Issue', note: 'Run, not terminated', status_source: 'surveyed', surveyed_at: tsNext() });
      await g.create('cable_end', { id: endB, cable_id: net, side: 'B', endpoint_kind: 'device', device_id: far, level_id: l09 });
    });
    await engine.run();
    const onNet = async () => (await open(store)).filter((p) => p.subject?.entity_id === endA).map((p) => p.payload?.item ?? p.rule_id);
    expect(await onNet()).toContain('Terminate network to Level 09');

    const fix: EditContext = { change_type: 'Correction', reason: 'Added in error' };
    await editor.delete('cable', net, fix);
    await editor.delete('cable', made, fix);
    await engine.run();
    expect(await onNet()).toEqual([]);
    expect(await store.get<ProposalRow>('proposal', lib.id)).toMatchObject({ state: 'accepted' });
    expect((await open(store)).some((x) => x.rule_id === 'R2g' && x.discriminator === '0-10V')).toBe(false);
    expect((await engine.run()).ops).toBe(0);
    // restored, it is read again
    await editor.restore('cable', net, { change_type: 'Correction', reason: 'Was right after all' });
    await engine.run();
    expect(await onNet()).toContain('Terminate network to Level 09');
  });

  it('a status draft (R2f) accepted sets the end derived, never copying the other end', async () => {
    const { store, editor, engine, ids } = await project();
    const l09 = uuidv7();
    const far = uuidv7();
    const endA = uuidv7();
    const endB = uuidv7();
    await editor.group({ change_type: 'Master edit', reason: 'seed' }, async (g) => {
      await g.create('level', { id: l09, project_id: PROJECT, level: '09', floor_order: 9, numbering_group_id: uuidv7(), in_scope: false });
      await g.create('device', { id: far, level_id: l09, display_id: '09-01', category: 'Equipment rack' });
      const cable = uuidv7();
      await g.create('cable', { id: cable, project_id: PROJECT, cable: 'N', end_a_id: endA, end_b_id: endB });
      await g.create('cable_end', { id: endA, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: ids.panel, level_id: ids.l06m, to_text: 'Network to Level 09', status: 'Issue', note: 'Run, not terminated', status_source: 'surveyed', surveyed_at: tsNext() });
      await g.create('cable_end', { id: endB, cable_id: cable, side: 'B', endpoint_kind: 'device', device_id: far, level_id: l09 });
    });
    await engine.run();
    const rows = await open(store);
    const r2f = rows.filter((p) => p.rule_id === 'R2f');
    expect(r2f.map((p) => p.subject?.entity_id)).toEqual([endB]); // the surveyed near end is left alone
    const res = await engine.decide(r2f[0]!.id, { kind: 'accept' });
    expect(res.recordIds).toEqual([]);
    expect(await store.get<Row>('cable_end', endB)).toMatchObject({ status: 'Not started', status_source: 'derived', note: null, surveyed_by_id: null });
    await engine.run();
    expect(await store.get<ProposalRow>('proposal', r2f[0]!.id)).toMatchObject({ state: 'accepted' });
    // the near end's Issue produced its Termination draft, nothing was copied to or from it
    expect(rows.map((p) => p.payload?.item).filter(Boolean)).toContain('Terminate network to Level 09');
  });
});

describe('quick actions E6 / E7 / E9 / Not found on site', () => {
  it('E6 writes a Closed Information item for ETC with the master\'s note; E7 marks the device Not installed and asks to confirm; E9 appends the move', async () => {
    const { store, editor, ids } = await project();
    const e6 = await runQuickAction(editor, ids.station, { kind: 'E6', found: 'Wagos used like wire nuts' }, () => '2026-10-15T14:00:00.000Z');
    expect(await store.get<Row>('punch_item', e6.punchItemId!)).toMatchObject({
      level_id: ids.l06m, device_id: ids.station, item: 'Spot check: Wagos used like wire nuts', type: 'Information', owner: 'ETC', tracking_status: 'Closed', date_closed: '2026-10-15', notes: 'Reterminated - all good', rule_id: 'E6',
    });
    expect(e6.ops.every((o) => o.reason === 'Quick action E6: Spot-check fixed' && o.change_type === 'Field survey')).toBe(true);
    expect((await store.get<Row>('device', ids.station))!.notes).toBeNull(); // device Notes untouched

    const sensor = (await editor.create('device', { level_id: ids.l06m, category: 'Sensor', device: 'P-DOC-C-LR', notes: 'Ceiling open' }, CTX)).id;
    const e7 = await runQuickAction(editor, sensor, { kind: 'E7', make: 'Wattstopper' });
    expect(await store.get<Row>('device', sensor)).toMatchObject({ status: 'Not installed', notes: 'Ceiling open; Not Installed; installed sensor at location appears to be a Wattstopper, confirm.' });
    expect(await store.get<Row>('punch_item', e7.punchItemId!)).toMatchObject({ item: 'Confirm existing sensor at location is a Wattstopper, not a P-DOC-C-LR', type: 'Information', owner: 'EC', tracking_status: 'Open', rule_id: 'E7', device_id: sensor });
    expect(new Set(e7.ops.map((o) => o.group_id)).size).toBe(1);
    await expect(runQuickAction(editor, sensor, { kind: 'E7', make: '  ' })).rejects.toThrow(/what make/);

    const e9 = await runQuickAction(editor, ids.station, { kind: 'E9', room: 'Corridor XX06M-C007' });
    expect(e9.punchItemId).toBeNull();
    expect((await store.get<Row>('device', ids.station))!.room_location).toBe('Corridor XX06M-C007; moved from Corridor XX06M-C006');
    await expect(runQuickAction(editor, uuidv7(), { kind: 'E9', room: 'x' })).rejects.toThrow(/not on this iPad/);
  });

  it('Not found on site marks the device not found and Not installed with "Not Installed.", makes no item, keeps it in the baseline, and is idempotent', async () => {
    const { store, editor, ids } = await project();
    await editor.setField('device', ids.station, 'notes', 'Empty box on wall.', CTX);
    const before = (await store.list<Row>('punch_item')).length;
    const r = await runQuickAction(editor, ids.station, { kind: 'not_found' });
    expect(r.punchItemId).toBeNull();
    expect(await store.get<Row>('device', ids.station)).toMatchObject({ status: 'Not installed', notes: 'Empty box on wall.; Not Installed.', deleted_at: null });
    expect([0, false]).toContain((await store.get<Row>('device', ids.station))!.found_on_site);
    expect((await store.list<Row>('punch_item')).length).toBe(before);
    expect(new Set(r.ops.map((o) => o.group_id)).size).toBe(1);
    expect(r.ops.every((o) => o.reason === 'Quick action not_found: Not found on site' && o.change_type === 'Field survey')).toBe(true);
    await runQuickAction(editor, ids.station, { kind: 'not_found' });
    expect((await store.get<Row>('device', ids.station))!.notes).toBe('Empty box on wall.; Not Installed.');
  });
});

describe('R2e over a store (T208, D314)', () => {
  const CTX: EditContext = { change_type: 'Master edit', reason: 'T208' };

  it('a level\'s answer is one op; its station and sensor get their drafts, the host its generic row; Accept makes one single-row cable; the old per-level draft is superseded', async () => {
    const { store, editor, engine, ids } = await project();
    // a draft the engine before T208 raised for the level's bus pair: its subject was the level
    const old = await editor.create('proposal', { project_id: PROJECT, rule_id: 'R2e', subject: { entity_kind: 'level', entity_id: ids.l06, level_id: ids.l06 }, discriminator: 'U', kind: 'cable', payload: {}, inputs_hash: 'x', state: 'proposed' }, CTX);
    await engine.run();
    expect(await store.get<ProposalRow>('proposal', old.id)).toMatchObject({ state: 'superseded' });
    // the answer: 06M's stations and sensors run to 06's rack
    const answer = await editor.setField('level', ids.l06m, 'unison_host_id', ids.rack, CTX);
    expect(answer).toMatchObject({ entity_kind: 'level', field: 'unison_host_id', now: ids.rack });
    await engine.run();
    const unison = (await open(store)).filter((p) => p.rule_id === 'R2e');
    expect(unison.map((p) => `${p.discriminator}:${p.subject?.entity_id}`).sort()).toEqual([`U:${ids.station}`, `U:${ids.sensor}`, `bus:${ids.rack}`].sort());
    expect(await store.list<FindingRow>('finding', { where: `project_id = ? AND lint_id = 'lint.unison_host' AND state = 'open'`, params: [PROJECT] })).toEqual([]);
    // Accept on the station's card: one cable, the station's end its row, the rack's end the far end
    const own = unison.find((p) => p.subject?.entity_id === ids.station)!;
    const res = await engine.decide(own.id, { kind: 'accept' });
    expect(res.recordIds).toHaveLength(3);
    expect(await store.get<Row>('cable', res.recordIds[0]!)).toMatchObject({ cable: 'U', qty: null, single_row: true, origin: 'library', end_a_id: res.recordIds[1], end_b_id: res.recordIds[2] });
    expect(await store.get<Row>('cable_end', res.recordIds[1]!)).toMatchObject({ side: 'A', device_id: ids.station, level_id: ids.l06m, from_text: 'PI1002 S1 - Corridor XX06M-C006', to_text: 'Level 06 Equipment rack', status: null });
    expect(await store.get<Row>('cable_end', res.recordIds[2]!)).toMatchObject({ side: 'B', endpoint_kind: 'device', device_id: ids.rack, level_id: ids.l06, from_text: 'Equipment rack', status: null });
    // the generic row, accepted on the rack's card
    const generic = await engine.decide(unison.find((p) => p.discriminator === 'bus')!.id, { kind: 'accept' });
    expect(await store.get<Row>('cable_end', generic.recordIds[1]!)).toMatchObject({ side: 'A', device_id: ids.rack, from_text: 'Equipment rack', to_text: 'Stations & Sensors' });
    expect(await store.get<Row>('cable_end', generic.recordIds[2]!)).toMatchObject({ side: 'B', endpoint_kind: 'placeholder', placeholder_id: ids.bus, level_id: null, from_text: 'Stations & Sensors' });
    await engine.run();
    expect((await open(store)).filter((p) => p.rule_id === 'R2e').map((p) => [p.subject?.entity_id, p.discriminator])).toEqual([[ids.sensor, 'U']]);
    // unpulled at the station: its own Run item, named by the row's To
    await editor.setField('cable_end', res.recordIds[1]!, 'status', 'Not installed', { change_type: 'Field survey', reason: 'survey' });
    await engine.run();
    expect((await open(store)).filter((p) => p.rule_id === 'R3a').map((p) => [p.payload?.device_id, p.payload?.item])).toEqual([[ids.station, 'Run Unison to Level 06 Equipment rack']]);
    expect((await engine.run()).ops).toBe(0);
  });

  it('with no answer the host is the device placed from the riser\'s host draft (source_ref.unison, T211)', async () => {
    const { store, editor, engine, ids } = await project();
    const draft = uuidv7();
    await editor.create('draft_device', {
      id: draft, project_id: PROJECT, level_id: ids.l06, model: 'Equipment rack', category: 'Equipment Rack', role: 'equipment_rack', qty: 1, state: 'accepted',
      source_ref: { kind: 'riser_symbol', page: 1, unison: [{ level_code: '06M', level_id: ids.l06m, chips: 2, lines: [] }, { level_code: '14', level_id: null }] },
    }, CTX);
    const snap = await engine.loadSnapshot();
    expect(snap.unisonLandings).toEqual([
      { draft_id: draft, level_id: ids.l06m, level_code: '06M', cell: null, host: { level_id: ids.l06, name: null, category: 'Equipment Rack', qty: 1, role: 'equipment_rack', state: 'accepted' } },
      { draft_id: draft, level_id: null, level_code: '14', cell: null, host: { level_id: ids.l06, name: null, category: 'Equipment Rack', qty: 1, role: 'equipment_rack', state: 'accepted' } },
    ]);
    // the seeded rack is the only rack on the draft's level: plainly the same device (D30)
    await engine.run();
    const unison = (await open(store)).filter((p) => p.rule_id === 'R2e');
    expect(unison.map((p) => p.discriminator).sort()).toEqual(['U', 'U', 'bus']);
    expect(unison.filter((p) => p.discriminator === 'U').every((p) => (p.payload!.ends as Row[])[1]!.device_id === ids.rack)).toBe(true);
    // a rack placed from the draft itself wins over the look-alike
    const placed = await editor.create('device', { level_id: ids.l06, display_id: '06-02', category: 'Equipment rack', device: 'Equipment rack', baseline_ref_id: draft }, CTX);
    await engine.run();
    const now = (await open(store)).filter((p) => p.rule_id === 'R2e');
    expect(now.filter((p) => p.discriminator === 'U').every((p) => (p.payload!.ends as Row[])[1]!.device_id === placed.id)).toBe(true);
    expect(now.find((p) => p.discriminator === 'bus')!.subject?.entity_id).toBe(placed.id);
  });
});
