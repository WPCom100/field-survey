import { Editor, LIBRARY_STREAM, OpError, Store, uuidv7, vocab } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { describe, expect, it } from 'vitest';

import { setNotes } from '../card/actions';
import { loadDeviceCard } from '../card/model';
import { setEndNote } from '../ends/actions';
import { loadLevelPlan } from '../plan/data';
import { DEMO_LEVEL_07_ID, DEMO_LEVEL_ID, ensureDemoCardExtras, ensureDemoJumpExtras, ensureDemoLevel } from '../plan/demo';
import { acceptSuggestion, addSuggestion } from '../suggestions/model';
import { SEED_VOCAB } from '../vocab/seed';
import { localDate, setItemNotes, setItemOwner, setPartStatus, setTrackingStatus } from './actions';
import { loadPunchForm, makePunchFromNote, punchFormMissing } from './fromNote';
import { loadItem } from './model';

const ME = uuidv7();
const FS = { change_type: 'Field survey', reason: 'Field survey' } as const;

type Row = Record<string, unknown>;

async function setup() {
  const store = await Store.open(new BetterSqliteDriver(), { installId: 'i', search: 'like' });
  await ensureDemoLevel(store);
  await ensureDemoJumpExtras(store);
  const plan = (await loadLevelPlan(store, DEMO_LEVEL_ID))!;
  let clock = 1_760_300_000_000;
  const editor = new Editor(store, { projectId: plan.level.projectId, userId: ME, now: () => new Date((clock += 1000)).toISOString() });
  const openPunch = (await store.list<Row>('punch_item', { where: `level_id = ? AND tracking_status = 'Open' AND device_id IS NOT NULL`, params: [DEMO_LEVEL_ID], orderBy: 'number' }))[0]!;
  const part = (await store.list<Row>('missing_part', { where: 'level_id = ?', params: [DEMO_LEVEL_ID], orderBy: 'number' }))[0]!;
  return { store, editor, plan, openPunch, part };
}

describe('punch item / part editor read model (T162)', () => {
  it('reads a punch item with its device, status, owner, the punch_note chips and an empty history', async () => {
    const { store, plan, openPunch } = await setup();
    const v = (await loadItem(store, 'punch', String(openPunch.id), DEMO_LEVEL_ID))!;
    const device = plan.devices.find((d) => d.id === openPunch.device_id)!;
    expect(v).toMatchObject({
      kind: 'punch',
      label: String(openPunch.number),
      title: 'Run, not terminated',
      sub: 'Termination',
      levelCode: '06M',
      status: 'Open',
      dateClosed: null,
      owner: openPunch.owner,
      deleted: false,
      rule: null,
      phrases: SEED_VOCAB.punch_note,
      device: { id: device.id, label: device.label, deleted: false, jump: { deviceId: device.id, label: device.label, sameLevel: true } },
    });
    // opened from another level's plan, the device jump opens 06M
    expect((await loadItem(store, 'punch', String(openPunch.id), DEMO_LEVEL_07_ID))!.device!.jump!.sameLevel).toBe(false);
    expect(await loadItem(store, 'punch', uuidv7(), DEMO_LEVEL_ID)).toBeNull();
  });

  it('reads a part: Part status (none reads Needed), part_note chips, project vocabulary first', async () => {
    const { store, editor, part } = await setup();
    const v = (await loadItem(store, 'part', String(part.id), DEMO_LEVEL_ID))!;
    expect(v).toMatchObject({ kind: 'part', title: 'DMX termination kit ×1', status: 'Needed', dateClosed: null, notes: 'Need to be ordered', deviceText: null, phrases: SEED_VOCAB.part_note });
    await editor.create('vocab', { project_id: editor.projectId, list: 'part_note', value: 'Left in the gang box' }, { change_type: 'Master edit', reason: 'test' });
    expect((await loadItem(store, 'part', String(part.id), DEMO_LEVEL_ID))!.phrases).toEqual(['Left in the gang box']);
  });
});

describe('punch item / part edits (T162)', () => {
  it('Closed stamps Date closed in the same group; reopening clears it; the same tap writes nothing', async () => {
    const { store, editor, openPunch } = await setup();
    const id = String(openPunch.id);
    const closed = await setTrackingStatus(editor, id, 'Closed', '2026-11-07');
    expect(closed).toHaveLength(2);
    expect(closed.map((o) => [o.field, o.was, o.now])).toEqual([
      ['tracking_status', 'Open', 'Closed'],
      ['date_closed', null, '2026-11-07'],
    ]);
    expect(closed[0]!.group_id).toBe(closed[1]!.group_id);
    expect(closed[0]).toMatchObject(FS);
    expect(await store.get<Row>('punch_item', id)).toMatchObject({ tracking_status: 'Closed', date_closed: '2026-11-07' });
    expect(await setTrackingStatus(editor, id, 'Closed', '2026-11-08')).toEqual([]); // already Closed: the date stands

    const progress = await setTrackingStatus(editor, id, 'In progress');
    expect(progress.map((o) => [o.field, o.now])).toEqual([
      ['tracking_status', 'In progress'],
      ['date_closed', null],
    ]);
    const v = (await loadItem(store, 'punch', id, DEMO_LEVEL_ID))!;
    expect(v).toMatchObject({ status: 'In progress', dateClosed: null });
    expect(v.pending).toEqual(new Set(['tracking_status', 'date_closed']));
    // History, newest first, in the item's own words
    expect(v.history.map((h) => [h.what, h.was, h.now])).toEqual([
      ['Date closed', '2026-11-07', '(blank)'],
      ['Tracking status', 'Closed', 'In progress'],
      ['Date closed', '(blank)', '2026-11-07'],
      ['Tracking status', 'Open', 'Closed'],
      ['(row added)', null, null],
    ]);
    expect(v.history[0]).toMatchObject({ changeType: 'Field survey', userId: ME, pending: true });
  });

  it('an item with no status reads Open: tapping Open writes nothing, Closed writes both fields', async () => {
    const { store, editor } = await setup();
    const { id } = await editor.create('punch_item', { level_id: DEMO_LEVEL_ID, item: 'Install cover', type: 'Information', owner: 'EC' }, FS);
    expect(await setTrackingStatus(editor, id, 'Open')).toEqual([]);
    expect((await setTrackingStatus(editor, id, 'Closed', '2026-11-07')).map((o) => [o.field, o.was])).toEqual([
      ['tracking_status', null],
      ['date_closed', null],
    ]);
    expect((await loadItem(store, 'punch', id, DEMO_LEVEL_ID))!).toMatchObject({ device: null, deviceText: null, status: 'Closed', dateClosed: '2026-11-07' });
  });

  it('Part status, Owner and Notes: one op each, none when unchanged; bad values and deleted items refused', async () => {
    const { store, editor, part, openPunch } = await setup();
    const id = String(part.id);
    expect(await setPartStatus(editor, id, 'Needed')).toBeNull(); // already Needed
    expect(await setPartStatus(editor, id, 'Ordered')).toMatchObject({ entity_kind: 'missing_part', field: 'part_status', was: 'Needed', now: 'Ordered', ...FS });
    expect(await setPartStatus(editor, id, 'Ordered')).toBeNull();
    expect(await setItemOwner(editor, 'part', id, 'EC/ETC')).toMatchObject({ field: 'owner', was: 'EC', now: 'EC/ETC' });
    expect(await setItemOwner(editor, 'part', id, 'EC/ETC')).toBeNull();
    expect(await setItemNotes(editor, 'part', id, '  Need to be ordered  ')).toBeNull(); // trimmed: unchanged
    expect(await setItemNotes(editor, 'part', id, '')).toMatchObject({ field: 'notes', was: 'Need to be ordered', now: null });
    expect(await setItemNotes(editor, 'punch', String(openPunch.id), 'Waiting on DMX Termination Kits')).toMatchObject({ entity_kind: 'punch_item', field: 'notes' });
    expect(await store.get<Row>('missing_part', id)).toMatchObject({ part_status: 'Ordered', owner: 'EC/ETC', notes: null });

    await expect(setPartStatus(editor, id, 'Lost' as never)).rejects.toThrow(OpError);
    await expect(setTrackingStatus(editor, String(openPunch.id), 'Done' as never)).rejects.toThrow(OpError);
    await expect(setItemOwner(editor, 'punch', String(openPunch.id), 'ETC/EC' as never)).rejects.toThrow(OpError);
    await editor.delete('punch_item', String(openPunch.id), { change_type: 'Correction', reason: 'test' });
    await expect(setTrackingStatus(editor, String(openPunch.id), 'Closed')).rejects.toThrow('deleted');
    expect((await loadItem(store, 'punch', String(openPunch.id), DEMO_LEVEL_ID))!.deleted).toBe(true);
  });

  it('localDate is the iPad calendar date', () => {
    expect(localDate(new Date(2026, 10, 7, 20, 30))).toBe('2026-11-07');
    expect(localDate(new Date(2026, 0, 3))).toBe('2026-01-03');
  });
});

describe('R3c address items in the editor (T162, D254)', () => {
  it('are recognised by text, kind and rule; the devices their Notes name are links per floor', async () => {
    const { store, editor, plan } = await setup();
    const [a, b] = plan.devices.filter((d) => /^06M-\d\d$/.test(d.label)).slice(0, 2).map((d) => d.label);
    const { id } = await editor.create(
      'punch_item',
      { level_id: DEMO_LEVEL_ID, item: 'Missing all Device Neuron IDs', type: 'Information', owner: 'EC', tracking_status: 'Open', sort_last: true, notes: `${a}, 07-S1, ${b}, 06M-?` },
      FS,
    );
    const v = (await loadItem(store, 'punch', id, DEMO_LEVEL_ID))!;
    expect(v.rule).toMatchObject({ kind: 'neuron', label: 'Neuron ID' });
    expect(v.rule!.missing.map((g) => [g.levelCode, g.devices.map((d) => [d.label, d.jump?.sameLevel ?? null])])).toEqual([
      ['06M', [[a, true], [b, true]]],
      ['07', [['07-S1', false]]],
      [null, [['06M-?', null]]],
    ]);

    const ip = await editor.create('punch_item', { level_id: DEMO_LEVEL_ID, item: 'Missing all Device IP addresses', type: 'Information', owner: 'ETC' }, FS);
    expect((await loadItem(store, 'punch', ip.id, DEMO_LEVEL_ID))!.rule).toMatchObject({ kind: 'ip', label: 'IP address', missing: [] });
    // an R3c item reworded by hand stays the Neuron item; an ordinary item is no rule's
    const reworded = await editor.create('punch_item', { level_id: DEMO_LEVEL_ID, item: 'Neuron IDs to collect', rule_id: 'R3c' }, FS);
    expect((await loadItem(store, 'punch', reworded.id, DEMO_LEVEL_ID))!.rule?.kind).toBe('neuron');
    const plain = await editor.create('punch_item', { level_id: DEMO_LEVEL_ID, item: 'Install cover' }, FS);
    expect((await loadItem(store, 'punch', plain.id, DEMO_LEVEL_ID))!.rule).toBeNull();
  });

  it('T169: a "some" item lists its floor\'s devices; an "all" item, whose Notes are the phrase, lists none', async () => {
    const { store, editor, plan } = await setup();
    const [a] = plan.devices.filter((d) => /^06M-\d\d$/.test(d.label)).map((d) => d.label);
    const some = await editor.create(
      'punch_item',
      { level_id: DEMO_LEVEL_ID, item: 'Missing some Device DMX addresses', type: 'Information', owner: 'EC', sort_last: true, device_text: 'See notes', notes: a },
      FS,
    );
    expect((await loadItem(store, 'punch', some.id, DEMO_LEVEL_ID))!.rule).toMatchObject({ kind: 'dmx', all: false, missing: [{ levelCode: '06M', devices: [{ label: a }] }] });
    const all = await editor.create(
      'punch_item',
      { level_id: DEMO_LEVEL_ID, item: 'Missing all Device Neuron IDs', type: 'Information', owner: 'EC', sort_last: true, device_text: 'All devices', notes: 'All devices on this floor' },
      FS,
    );
    expect((await loadItem(store, 'punch', all.id, DEMO_LEVEL_ID))!.rule).toEqual({ kind: 'neuron', label: 'Neuron ID', all: true, missing: [] });
  });
});

describe('a punch item made from a note (T209, D300 (9), D311)', () => {
  async function withEnds() {
    const s = await setup();
    await ensureDemoCardExtras(s.store);
    const panel = s.plan.devices.find((d) => d.label === '06M-01')!;
    const card = (await loadDeviceCard(s.store, panel.id))!;
    const conn = (label: string) => card.connections.find((c) => c.label === label)!;
    return { ...s, panel, conn };
  }

  it("a device's Notes: the form names the device, Type and Owner offered with none picked; Save is one op group, an ordinary Open item; the note stays", async () => {
    const { store, editor, panel } = await withEnds();
    await setNotes(editor, panel.id, 'Missing cover on a wall switch');
    await editor.create('vocab', { project_id: editor.projectId, list: 'punch_item', value: 'Replace wall plate' }, { change_type: 'Master edit', reason: 'test' });
    const form = await loadPunchForm(store, { kind: 'device', id: panel.id });
    expect(form).toMatchObject({ linkLabel: '06M-01', note: 'Missing cover on a wall switch', types: vocab.PUNCH_TYPE, owners: vocab.OWNER });
    expect(form.itemChips).toEqual(['Replace wall plate']); // the project's punch_item list, as the draft Edit form's

    // nothing guessed: Save waits for a Type and an Owner
    expect(punchFormMissing({ item: 'Missing cover on a wall switch', type: null, owner: null })).toBe('Needs a Type and an Owner.');
    expect(punchFormMissing({ item: ' ', type: 'Missing part', owner: null })).toBe('Needs an Item and an Owner.');
    expect(punchFormMissing({ item: ' ', type: null, owner: null })).toBe('Needs an Item, a Type and an Owner.');
    expect(punchFormMissing({ item: 'x', type: 'Missing part', owner: 'EC' })).toBeNull();

    const before = (await loadDeviceCard(store, panel.id))!.punch.length;
    const { id, ops } = await makePunchFromNote(editor, { kind: 'device', id: panel.id }, { item: '  Missing cover on a wall switch ', type: 'Missing part', owner: 'EC' });
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ entity_kind: 'punch_item', entity_id: id, kind: 'create', change_type: 'Field survey', user_id: ME, state: 'pending' });
    expect(ops[0]!.group_id).toBeTruthy();
    expect(ops[0]!.payload).toEqual({
      id,
      level_id: DEMO_LEVEL_ID,
      device_id: panel.id,
      cable_end_id: null,
      item: 'Missing cover on a wall switch',
      type: 'Missing part',
      owner: 'EC',
      tracking_status: 'Open',
    });
    const row = (await store.get<Row>('punch_item', id))!;
    expect(row).toMatchObject({ number: null, rule_id: null, proposal_id: null, date_closed: null, notes: null });
    expect(!!row.sort_last).toBe(false);
    // on the card like any item, NEW until the server numbers it; the device's note untouched
    const card = (await loadDeviceCard(store, panel.id))!;
    expect(card.punch).toHaveLength(before + 1);
    expect(card.punch.find((p) => p.id === id)).toMatchObject({ label: 'NEW', item: 'Missing cover on a wall switch', type: 'Missing part', owner: 'EC', tracking: 'Open', open: true });
    expect(card.device.notes).toBe('Missing cover on a wall switch');
    expect((await store.opsFor(panel.id)).filter((o) => o.field === 'notes')).toHaveLength(1); // only the note's own edit
    // the item editor opens it as an ordinary item (no rule keeps it)
    expect((await loadItem(store, 'punch', id, DEMO_LEVEL_ID))!).toMatchObject({ label: 'NEW', title: 'Missing cover on a wall switch', sub: 'Missing part', status: 'Open', owner: 'EC', rule: null });
  });

  it("an end's Note: the item links the end and its device on the end's level; the cable code's chips first; the Item as edited", async () => {
    const { store, editor, panel, conn } = await withEnds();
    const lib = editor.forStream(LIBRARY_STREAM);
    await acceptSuggestion(lib, await addSuggestion(lib, store, { scope: 'code', ref: 'X', target: 'punch_item', text: 'Missing DMX termination kit' }));
    const end = conn('C-03'); // X to 06M-03, its note "Run, not terminated; no term kit"
    const form = await loadPunchForm(store, { kind: 'end', id: end.id });
    expect(form).toMatchObject({ linkLabel: 'C-03 · 06M-01', note: 'Run, not terminated; no term kit', itemChips: ['Missing DMX termination kit'] });

    const { id, ops } = await makePunchFromNote(editor, { kind: 'end', id: end.id }, { item: 'Cover plate missing at the gutter', type: 'Termination', owner: 'EC/ETC' });
    expect(ops).toHaveLength(1);
    expect(ops[0]!.payload).toMatchObject({ level_id: DEMO_LEVEL_ID, device_id: panel.id, cable_end_id: end.id, item: 'Cover plate missing at the gutter', type: 'Termination', owner: 'EC/ETC', tracking_status: 'Open' });
    expect((await store.get<Row>('cable_end', end.id))!.note).toBe('Run, not terminated; no term kit'); // the note stays
    expect((await loadDeviceCard(store, panel.id))!.punch.some((p) => p.id === id)).toBe(true);
  });

  it("an end on a placeholder links the end alone, on its cable's level; a far end on another level gives that level", async () => {
    const { store, editor, conn } = await withEnds();
    const fixturesEnd = (await store.list<Row>('cable_end', { where: `cable_id = (SELECT cable_id FROM cable_end WHERE id = ?) AND side = 'B'`, params: [conn('C-08').id] }))[0]!;
    expect(fixturesEnd.level_id ?? null).toBeNull(); // the demo's placeholder end carries no level
    await setEndNote(editor, String(fixturesEnd.id), 'Fixture whip cut short');
    const form = await loadPunchForm(store, { kind: 'end', id: String(fixturesEnd.id) });
    expect(form.linkLabel).toMatch(/ · Fixtures$/);
    expect(form.note).toBe('Fixture whip cut short');
    const made = await makePunchFromNote(editor, { kind: 'end', id: String(fixturesEnd.id) }, { item: 'Fixture whip cut short', type: 'Wiring', owner: 'EC' });
    expect(made.ops[0]!.payload).toMatchObject({ level_id: DEMO_LEVEL_ID, device_id: null, cable_end_id: fixturesEnd.id });

    // C-11's far end C-01 sits on Level 07 with its device there: the item is 07's
    const far = (await store.list<Row>('cable_end', { where: `level_id = ? AND display_id = 'C-01'`, params: [DEMO_LEVEL_07_ID] }))[0]!;
    const onFar = await makePunchFromNote(editor, { kind: 'end', id: String(far.id) }, { item: 'Rack door missing', type: 'Missing part', owner: 'ETC' });
    expect(onFar.ops[0]!.payload).toMatchObject({ level_id: DEMO_LEVEL_07_ID, device_id: far.device_id, cable_end_id: far.id });
  });

  it('refuses an empty Item, a missing or unknown Type or Owner, a deleted device or connection, and writes nothing then', async () => {
    const { store, editor, panel, conn } = await withEnds();
    const source = { kind: 'device', id: panel.id } as const;
    const count = async () => (await store.list<Row>('punch_item', { includeDeleted: true })).length;
    const n = await count();
    await expect(makePunchFromNote(editor, source, { item: '   ', type: 'Missing part', owner: 'EC' })).rejects.toThrow('needs an Item');
    await expect(makePunchFromNote(editor, source, { item: 'x', type: null, owner: 'EC' })).rejects.toThrow('Pick a Type');
    await expect(makePunchFromNote(editor, source, { item: 'x', type: 'Missing', owner: 'EC' })).rejects.toThrow(OpError);
    await expect(makePunchFromNote(editor, source, { item: 'x', type: 'Missing part', owner: null })).rejects.toThrow('Pick an Owner');
    await expect(makePunchFromNote(editor, source, { item: 'x', type: 'Missing part', owner: 'ETC/EC' })).rejects.toThrow(OpError);
    await expect(makePunchFromNote(editor, { kind: 'device', id: uuidv7() }, { item: 'x', type: 'Missing part', owner: 'EC' })).rejects.toThrow('not on this iPad');
    await expect(loadPunchForm(store, { kind: 'end', id: uuidv7() })).rejects.toThrow('not on this iPad');

    const c03 = conn('C-03');
    const cableId = String((await store.get<Row>('cable_end', c03.id))!.cable_id);
    await editor.delete('cable', cableId, { change_type: 'Correction', reason: 'test' });
    await expect(makePunchFromNote(editor, { kind: 'end', id: c03.id }, { item: 'x', type: 'Missing part', owner: 'EC' })).rejects.toThrow('deleted');
    await editor.delete('device', panel.id, { change_type: 'Correction', reason: 'test' });
    await expect(makePunchFromNote(editor, source, { item: 'x', type: 'Missing part', owner: 'EC' })).rejects.toThrow('deleted');
    await expect(loadPunchForm(store, source)).rejects.toThrow('deleted');
    expect(await count()).toBe(n);
  });
});
