import { Editor, LIBRARY_STREAM, OpError, Store, uuidv7, type Op } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { describe, expect, it } from 'vitest';

import { cablesOfDevice, libraryCablePayload } from '@field-survey/rules';

import { acceptType, createType, rejectType, updateType } from '../library/model';
import { loadLevelPlan } from '../plan/data';
import { DEMO_LEVEL_ID, ensureDemoCardExtras, ensureDemoLevel } from '../plan/demo';
import {
  FIELD_SURVEY,
  addOptionalAccessory,
  addOptionalCable,
  appendPhrase,
  checkDmxAddress,
  checkIpAddress,
  checkNeuronId,
  correction,
  deleteCable,
  deleteDevice,
  endsToCascade,
  ipDuplicates,
  movePin,
  neuronDuplicates,
  normalizeNeuronId,
  restoreCable,
  restoreDevice,
  saveDmxAddress,
  saveIpAddress,
  saveNeuronId,
  setFound,
  setNotes,
  setStatus,
  setType,
} from './actions';
import { STANDARD_PHRASES, accessoryGroupLine, cableDraftTitle, carriesAccessories, formatValue, loadDeviceCard, optionalCableOffers } from './model';
import { NOT_WIRED } from './proposals';
import { engineFor } from '../rules/engine';

const ME = uuidv7();
let ts = 1_760_000_000_000;
let seq = 10_000;

/** A pulled op (as the server would send it), for setting up records the card reads. */
function pulled(entity_kind: Op['entity_kind'], entity_id: string, project_id: string, payload: Record<string, unknown>): Op {
  const t = new Date((ts += 1000)).toISOString();
  return {
    op_id: uuidv7(), project_id, user_id: ME, install_id: 'server', client_ts: t, server_seq: ++seq, server_ts: t,
    change_type: 'Master edit', entity_kind, entity_id, kind: 'create', payload, state: 'applied',
  };
}

async function setup() {
  const store = await Store.open(new BetterSqliteDriver(), { installId: 'i', search: 'like' });
  await ensureDemoLevel(store);
  const plan = (await loadLevelPlan(store, DEMO_LEVEL_ID))!;
  const pid = plan.level.projectId;
  let clock = 1_760_100_000_000;
  const editor = new Editor(store, { projectId: pid, userId: ME, now: () => new Date((clock += 1000)).toISOString() });
  const byLabel = (l: string) => plan.devices.find((d) => d.label === l)!;
  return { store, plan, pid, editor, byLabel };
}

describe('device card read model', () => {
  it('loads the device with its punch items, parts, photos and history', async () => {
    const { store, byLabel } = await setup();
    const dev = byLabel('06M-01'); // i = 0: one open punch item, photos none
    const card = (await loadDeviceCard(store, dev.id))!;
    expect(card.device).toMatchObject({ label: '06M-01', levelCode: '06M', isNew: false, deleted: false });
    expect(card.punch.map((p) => p.item)).toEqual(['Run, not terminated']);
    expect(card.punch[0]).toMatchObject({ open: true, tracking: 'Open' });
    expect(card.history).toHaveLength(1);
    expect(card.history[0]).toMatchObject({ what: '(row added)', changeType: 'Master edit', pending: false });
    expect(card.phrases).toEqual(STANDARD_PHRASES);
    expect(card.pending.size).toBe(0);

    const withPhotos = byLabel('06M-03'); // i = 2: one photo
    const c2 = (await loadDeviceCard(store, withPhotos.id))!;
    expect(c2.photos.length).toBe(withPhotos.photos);
    expect(c2.photosWaiting).toBe(0);

    const withPart = byLabel('06M-02'); // i = 1: a missing part
    expect((await loadDeviceCard(store, withPart.id))!.parts[0]).toMatchObject({ part: 'DMX termination kit', partStatus: 'Needed', qty: 1 });
  });

  it('shows NEW for a field addition the server has not numbered (D93)', async () => {
    const { store, plan } = await setup();
    const fresh = plan.devices.find((d) => d.isNew)!;
    const card = (await loadDeviceCard(store, fresh.id))!;
    expect(card.device).toMatchObject({ label: '06M-?', isNew: true, fieldAddition: true });
    expect(await loadDeviceCard(store, uuidv7())).toBeNull();
  });

  it('lists connections with the far end to jump to, on this level, another level, or a placeholder', async () => {
    const { store, pid, byLabel } = await setup();
    const a = byLabel('06M-01');
    const b = byLabel('06M-02');
    // Another level with one device.
    const lv03 = uuidv7();
    const far = uuidv7();
    const fixtures = uuidv7();
    const cDmx = uuidv7(), cDmxA = uuidv7(), cDmxB = uuidv7();
    const cUp = uuidv7(), cUpA = uuidv7(), cUpB = uuidv7();
    const c010 = uuidv7(), c010A = uuidv7(), c010B = uuidv7();
    await store.applyRemoteMany([
      pulled('level', lv03, pid, { project_id: pid, level: '03', floor_order: 3, numbering_group_id: uuidv7(), in_scope: true, state: 'baseline_locked' }),
      pulled('device', far, pid, { level_id: lv03, display_id: '03-05', category: 'Foundry panel', device: 'UFMP4' }),
      pulled('placeholder', fixtures, pid, { project_id: pid, label: 'Fixtures', kind: 'fixtures' }),
      pulled('cable', cDmx, pid, { project_id: pid, cable: 'X', qty: 1, end_a_id: cDmxA, end_b_id: cDmxB }),
      pulled('cable_end', cDmxA, pid, { cable_id: cDmx, side: 'A', endpoint_kind: 'device', device_id: a.id, level_id: DEMO_LEVEL_ID, display_id: 'C-03', status: 'Issue', note: 'Run, not terminated; no term kit' }),
      pulled('cable_end', cDmxB, pid, { cable_id: cDmx, side: 'B', endpoint_kind: 'device', device_id: b.id, level_id: DEMO_LEVEL_ID, display_id: 'C-04' }),
      pulled('cable', cUp, pid, { project_id: pid, cable: 'N', end_a_id: cUpA, end_b_id: cUpB }),
      pulled('cable_end', cUpA, pid, { cable_id: cUp, side: 'A', endpoint_kind: 'device', device_id: a.id, level_id: DEMO_LEVEL_ID, to_text: 'Network to Level 03 UFMP4s' }),
      pulled('cable_end', cUpB, pid, { cable_id: cUp, side: 'B', endpoint_kind: 'device', device_id: far, level_id: lv03, display_id: 'C-01' }),
      pulled('cable', c010, pid, { project_id: pid, cable: '0-10V', single_row: true, end_a_id: c010A, end_b_id: c010B }),
      pulled('cable_end', c010A, pid, { cable_id: c010, side: 'A', endpoint_kind: 'device', device_id: a.id, level_id: DEMO_LEVEL_ID, display_id: 'C-10', status: 'Installed, untested' }),
      pulled('cable_end', c010B, pid, { cable_id: c010, side: 'B', endpoint_kind: 'placeholder', placeholder_id: fixtures }),
    ]);

    const card = (await loadDeviceCard(store, a.id))!;
    expect(card.connections.map((c) => [c.label, c.cable, c.to, c.status])).toEqual([
      ['C-03', 'X', '06M-02', 'Issue'],
      ['C-10', '0-10V', 'Fixtures', 'Installed, untested'],
      ['NEW', 'N', 'Network to Level 03 UFMP4s', null],
    ]);
    const [dmx, ten, net] = card.connections;
    expect(dmx!.jump).toEqual({ deviceId: b.id, levelId: DEMO_LEVEL_ID, label: '06M-02', sameLevel: true });
    expect(dmx!.note).toBe('Run, not terminated; no term kit');
    expect(ten!).toMatchObject({ jump: null, singleRow: true });
    expect(net!.jump).toEqual({ deviceId: far, levelId: lv03, label: '03-05', sameLevel: false });
    // The far device sees the same cable from its side.
    const back = (await loadDeviceCard(store, far))!;
    expect(back.connections[0]).toMatchObject({ label: 'C-01', cable: 'N', to: '06M-01' });
  });

  it('shows rule drafts, open findings, part sources and the project vocabulary', async () => {
    const { store, pid, byLabel } = await setup();
    const dev = byLabel('06M-01');
    const card0 = (await loadDeviceCard(store, dev.id))!;
    const punchId = card0.punch[0]!.id;
    const part = uuidv7();
    await store.applyRemoteMany([
      pulled('missing_part', part, pid, { level_id: DEMO_LEVEL_ID, number: 77, device_id: dev.id, part: 'ERP-FT-LVD', qty: 1, owner: 'EC', part_status: 'Needed' }),
      pulled('proposal', uuidv7(), pid, {
        project_id: pid, rule_id: 'R3a', kind: 'punch', subject: { entity: 'device', entity_id: dev.id }, discriminator: 'x',
        payload: { item: 'Run DMX to Level 03 UFMP4s', type: 'Cable not run', owner: 'EC', why: 'End not installed' },
      }),
      pulled('proposal', uuidv7(), pid, {
        project_id: pid, rule_id: 'R3b', kind: 'punch', subject: { entity: 'device', entity_id: dev.id }, discriminator: 'y', state: 'rejected',
        payload: { item: 'Rejected stays out' },
      }),
      pulled('finding', uuidv7(), pid, { project_id: pid, lint_id: 'R1', subject: { entity: 'device', entity_id: dev.id }, message: '1 open item → Issue (suggested)' }),
      pulled('vocab', uuidv7(), pid, { project_id: pid, list: 'device_note', value: 'Missing ERP-FT-LVD card' }),
      pulled('vocab', uuidv7(), pid, { project_id: pid, list: 'punch_item', value: 'Not for notes' }),
    ]);
    await store.applyRemote({ ...pulled('missing_part', part, pid, {}), kind: 'link_add', entity_kind: 'part_source', payload: { target_kind: 'punch', target_id: punchId } });

    const card = (await loadDeviceCard(store, dev.id))!;
    expect(card.drafts).toEqual([
      expect.objectContaining({ ruleId: 'R3a', title: 'Run DMX to Level 03 UFMP4s', sub: 'Cable not run · EC', why: 'End not installed' }),
    ]);
    expect(card.findings).toEqual([expect.objectContaining({ lintId: 'R1', message: '1 open item → Issue (suggested)' })]);
    expect(card.parts.find((p) => p.part === 'ERP-FT-LVD')!.sources).toEqual([`#${card0.punch[0]!.label}`]);
    expect(card.phrases).toEqual(['Missing ERP-FT-LVD card']);
    expect(NOT_WIRED.wired).toBe(false);
    await expect(NOT_WIRED.decide('x', { kind: 'accept' })).rejects.toThrow(/Read-only/);
  });

  it('demo card samples fill every section on 06M-01, once', async () => {
    const { store, byLabel } = await setup();
    await ensureDemoCardExtras(store);
    const ops = await store.db.query<{ n: number }>('SELECT count(*) AS n FROM op');
    await ensureDemoCardExtras(store);
    expect((await store.db.query<{ n: number }>('SELECT count(*) AS n FROM op'))[0]!.n).toBe(ops[0]!.n);
    expect(await store.outboxCount()).toBe(0);

    const card = (await loadDeviceCard(store, byLabel('06M-01').id))!;
    expect(card.accessories.map((a) => [a.model, a.short])).toEqual([['ERP-FT-LVD', true], ['ERP-RTO', false]]);
    expect(card.connections.map((c) => [c.label, c.cable, c.jump?.label ?? null])).toEqual([
      ['C-03', 'X', '06M-03'],
      ['C-08', '0-10V', null],
      ['NEW', 'U', null],
    ]);
    // drafts and findings come from the rule engine (T34, `src/rules/rules.test.ts`), not the seed
    expect(card.drafts).toEqual([]);
    expect(card.findings).toEqual([]);
    // The far end sees the cable too.
    expect((await loadDeviceCard(store, byLabel('06M-03').id))!.connections[0]).toMatchObject({ label: 'C-04', to: '06M-01' });
  });

  it('counts photos whose image has not reached the server', async () => {
    const { store, pid, byLabel } = await setup();
    const dev = byLabel('06M-01');
    const sha = 'a'.repeat(64);
    await store.applyRemote(pulled('photo', uuidv7(), pid, { level_id: DEMO_LEVEL_ID, device_id: dev.id, image_blob: sha, thumb_blob: 'b'.repeat(64) }));
    await store.db.exec(`INSERT INTO blob (sha256, size, mime, upload_state, chunks_received) VALUES (?, 10, 'image/jpeg', 'local', '[]')`, [sha]);
    const card = (await loadDeviceCard(store, dev.id))!;
    expect(card.photos).toEqual([expect.objectContaining({ label: 'NEW', waiting: true, thumb: 'b'.repeat(64) })]);
    expect(card.photosWaiting).toBe(1);
  });
});

describe('device card edits', () => {
  it("Type (T104): the project's type vocabulary as chips; Save is one Field survey op", async () => {
    const { store, pid, editor, byLabel } = await setup();
    const dev = byLabel('06M-01');
    await store.applyRemoteMany([
      pulled('vocab', uuidv7(), pid, { project_id: pid, list: 'type', value: 'Echo relay panel' }),
      pulled('vocab', uuidv7(), LIBRARY_STREAM, { project_id: null, list: 'type', value: 'App only' }),
    ]);
    expect((await loadDeviceCard(store, dev.id))!.typeChips).toEqual(['Echo relay panel']);
    const op = (await setType(editor, dev.id, '  Echo   relay panel '))!;
    expect(op).toMatchObject({ field: 'type', now: 'Echo relay panel', change_type: 'Field survey' });
    expect(await setType(editor, dev.id, 'Echo relay panel')).toBeNull();
    expect((await loadDeviceCard(store, dev.id))!.device.type).toBe('Echo relay panel');
    expect((await setType(editor, dev.id, ' '))!.now).toBeNull();
  });

  it('a status tap is one Field survey op; the same status again writes nothing', async () => {
    const { store, editor, byLabel } = await setup();
    const dev = byLabel('06M-01');
    const op = (await setStatus(editor, dev.id, 'Issue'))!;
    expect(op).toMatchObject({ kind: 'set', field: 'status', was: dev.status, now: 'Issue', change_type: 'Field survey', reason: 'Field survey', group_id: null });
    expect(await setStatus(editor, dev.id, 'Issue')).toBeNull();
    expect(await store.outboxCount()).toBe(1);

    const card = (await loadDeviceCard(store, dev.id))!;
    expect(card.device.status).toBe('Issue');
    expect(card.pending.has('status')).toBe(true);
    expect(card.history[0]).toMatchObject({ what: 'Status', was: dev.status ?? '(blank)', now: 'Issue', pending: true, reason: 'Field survey' });
    // The plan (pin colour) reads the same row.
    expect((await loadLevelPlan(store, DEMO_LEVEL_ID))!.devices.find((d) => d.id === dev.id)!.status).toBe('Issue');
  });

  it('notes: chips append with "; ", commits are trimmed, empty clears', async () => {
    expect(appendPhrase(null, 'Not run')).toBe('Not run');
    expect(appendPhrase('  ', 'Not run')).toBe('Not run');
    expect(appendPhrase('LVD card missing', 'Not run')).toBe('LVD card missing; Not run');
    expect(appendPhrase('LVD card missing;', 'Not run')).toBe('LVD card missing; Not run');
    expect(appendPhrase('LVD card missing; Not run', 'Not run')).toBe('LVD card missing; Not run');
    expect(appendPhrase('Not run', 'Not run')).toBe('Not run');

    const { store, editor, byLabel } = await setup();
    const dev = byLabel('06M-01');
    expect(await setNotes(editor, dev.id, '  Missing ERP-FT-LVD card ')).toMatchObject({ now: 'Missing ERP-FT-LVD card', change_type: 'Field survey' });
    expect(await setNotes(editor, dev.id, 'Missing ERP-FT-LVD card')).toBeNull();
    expect(await setNotes(editor, dev.id, '   ')).toMatchObject({ was: 'Missing ERP-FT-LVD card', now: null });
    expect((await loadDeviceCard(store, dev.id))!.device.notes).toBeNull();
  });

  it('accessory found quantity is one op; found < expected is flagged', async () => {
    const { store, pid, editor, byLabel } = await setup();
    const dev = byLabel('06M-01');
    const acc = uuidv7();
    await store.applyRemote(pulled('accessory', acc, pid, { device_id: dev.id, model: 'ERP-FT-LVD', expected_qty: 2 }));
    expect((await loadDeviceCard(store, dev.id))!.accessories[0]).toMatchObject({ model: 'ERP-FT-LVD', expected: 2, found: null, short: false });
    expect(await setFound(editor, acc, 1)).toMatchObject({ entity_kind: 'accessory', field: 'found_qty', now: 1, reason: 'Field survey' });
    expect((await loadDeviceCard(store, dev.id))!.accessories[0]).toMatchObject({ found: 1, short: true });
    await setFound(editor, acc, 2);
    expect((await loadDeviceCard(store, dev.id))!.accessories[0]!.short).toBe(false);
    expect(() => setFound(editor, acc, -1)).toThrow(OpError);
  });

  it('IP and DMX addresses (T146, D246): format checks, one Field survey op each, Clear, duplicate IPs reported; the card needs them by the wires', async () => {
    expect(checkIpAddress(' 10.101.004.23 ')).toEqual({ value: '10.101.4.23', error: null });
    expect(checkIpAddress('10.101.4.23/24').error).toMatch(/No subnet/);
    expect(checkIpAddress('10.101.4').error).toMatch(/four numbers/);
    expect(checkIpAddress('10.101.4.256').error).toMatch(/0–255/);
    expect(checkIpAddress('').error).toMatch(/Type the IP address/);
    expect(checkDmxAddress('1/1')).toEqual({ value: '1/001', error: null });
    expect(checkDmxAddress(' 12 / 512 ')).toEqual({ value: '12/512', error: null });
    expect(checkDmxAddress('1/513').error).toMatch(/1–512/);
    expect(checkDmxAddress('0/1').error).toMatch(/universe is 1 or more/);
    expect(checkDmxAddress('1-001').error).toMatch(/<universe>\/<address>/);

    const { store, pid, editor, byLabel } = await setup();
    await ensureDemoCardExtras(store); // the panel's X, 0-10V and U runs
    const panel = byLabel('06M-01'); // X, 0-10V and U runs: Neuron ID and DMX address, no IP
    const far = byLabel('06M-03'); // the DMX run's far end
    let card = (await loadDeviceCard(store, panel.id))!;
    expect([card.device.needsNeuronId, card.device.needsIpAddress, card.device.needsDmxAddress]).toEqual([true, false, true]);
    expect([card.device.ipAddress, card.device.dmxAddress]).toEqual([null, null]);
    card = (await loadDeviceCard(store, far.id))!;
    expect([card.device.needsNeuronId, card.device.needsIpAddress, card.device.needsDmxAddress]).toEqual([false, false, true]);

    expect(() => saveIpAddress(editor, panel.id, '10.1.2')).toThrow(OpError);
    expect(() => saveDmxAddress(editor, panel.id, '1/999')).toThrow(OpError);
    expect(await saveDmxAddress(editor, panel.id, '1/1')).toMatchObject({ entity_kind: 'device', field: 'dmx_address', now: '1/001', change_type: 'Field survey', reason: 'Field survey' });
    expect(await saveIpAddress(editor, panel.id, '10.101.4.23')).toMatchObject({ field: 'ip_address', now: '10.101.4.23' });
    card = (await loadDeviceCard(store, panel.id))!;
    expect([card.device.ipAddress, card.device.dmxAddress]).toEqual(['10.101.4.23', '1/001']);
    await saveIpAddress(editor, far.id, '10.101.4.23');
    expect(await ipDuplicates(store, pid, '10.101.4.23', far.id)).toEqual([{ id: panel.id, label: '06M-01' }]);
    expect(await ipDuplicates(store, pid, '10.101.4.24', far.id)).toEqual([]);
    // Clear
    expect(await saveIpAddress(editor, panel.id, '  ')).toMatchObject({ field: 'ip_address', now: null });
    expect((await loadDeviceCard(store, panel.id))!.device.ipAddress).toBeNull();
  });

  it('Neuron ID: normalised, 12 hex digits, duplicates reported, saved as one group', async () => {
    expect(normalizeNeuronId(' 00:a1-b2.c3 d4e5 ')).toBe('00A1B2C3D4E5');
    expect(checkNeuronId('00a1b2c3d4e5')).toEqual({ value: '00A1B2C3D4E5', error: null });
    expect(checkNeuronId('00A1B2C3D4E').error).toMatch(/12 hex digits; this has 11/);
    expect(checkNeuronId('O0A1B2C3D4E5').error).toMatch(/Not hex: O \(0\?\)/);

    const { store, pid, editor, byLabel } = await setup();
    const a = byLabel('06M-01');
    const b = byLabel('06M-02');
    expect(() => saveNeuronId(editor, a.id, '12345')).toThrow(OpError);
    expect(await store.outboxCount()).toBe(0);

    const ops = await saveNeuronId(editor, a.id, '00a1b2c3d4e5');
    expect(ops.map((o) => [o.field, o.now])).toEqual([['neuron_id', '00A1B2C3D4E5'], ['neuron_method', 'typed']]);
    expect(ops[0]!.group_id).toBeTruthy();
    expect(ops[1]!.group_id).toBe(ops[0]!.group_id);

    expect(await neuronDuplicates(store, pid, '00A1B2C3D4E5', b.id)).toEqual([{ id: a.id, label: '06M-01' }]);
    expect(await neuronDuplicates(store, pid, '00A1B2C3D4E5', a.id)).toEqual([]);
    // A duplicate is a warning (D76): saving it still works.
    await saveNeuronId(editor, b.id, '00A1B2C3D4E5');
    expect((await loadDeviceCard(store, b.id))!.device).toMatchObject({ neuronId: '00A1B2C3D4E5', neuronMethod: 'typed' });
  });

  it('[⋯] delete, restore and move pin are Corrections with the typed reason', async () => {
    const { store, editor, plan, byLabel } = await setup();
    const dev = byLabel('06M-01');
    expect(() => correction('  ')).toThrow(OpError);
    expect(() => deleteDevice(editor, dev.id, '')).toThrow(OpError);

    const del = await deleteDevice(editor, dev.id, 'Duplicate of 06M-02');
    expect(del).toMatchObject({ kind: 'delete', change_type: 'Correction', reason: 'Duplicate of 06M-02' });
    let card = (await loadDeviceCard(store, dev.id))!;
    expect(card.device).toMatchObject({ deleted: true, deleteReason: 'Duplicate of 06M-02' });
    expect(card.history[0]).toMatchObject({ what: 'Deleted', reason: 'Duplicate of 06M-02', changeType: 'Correction' });

    await restoreDevice(editor, dev.id, 'Not a duplicate');
    card = (await loadDeviceCard(store, dev.id))!;
    expect(card.device.deleted).toBe(false);

    const sheet = plan.sheet!.id;
    const mv = (await movePin(editor, dev.id, { sheet, x: 100.04, y: 200.06 }, 'Wrong room'))!;
    expect(mv).toMatchObject({ field: 'pin', now: { sheet, x: 100, y: 200.1 }, change_type: 'Correction', reason: 'Wrong room' });
    card = (await loadDeviceCard(store, dev.id))!;
    expect(card.device.pin).toEqual({ sheet, x: 100, y: 200.1 });
    expect(card.history[0]).toMatchObject({ what: 'Pin', now: '(100, 200)' });
    expect(card.history.map((h) => h.what)).toEqual(['Pin', 'Restored', 'Deleted', '(row added)']);
  });

  it("a connection row's ⋯ → Delete… (T138): one Correction on the cable, gone from both devices, History offers Restore", async () => {
    const { store, pid, editor, byLabel } = await setup();
    const a = byLabel('06M-01');
    const b = byLabel('06M-02');
    const cable = uuidv7(), endA = uuidv7(), endB = uuidv7();
    await store.applyRemoteMany([
      pulled('cable', cable, pid, { project_id: pid, cable: 'X', qty: 1, end_a_id: endA, end_b_id: endB }),
      pulled('cable_end', endA, pid, { cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: a.id, level_id: DEMO_LEVEL_ID, display_id: 'C-30', status: 'Issue' }),
      pulled('cable_end', endB, pid, { cable_id: cable, side: 'B', endpoint_kind: 'device', device_id: b.id, level_id: DEMO_LEVEL_ID, display_id: 'C-31' }),
    ]);
    const before = (await loadDeviceCard(store, a.id))!;
    const row = before.connections.find((c) => c.label === 'C-30')!;
    expect(row.cableId).toBe(cable);
    expect(before.history.some((h) => h.cable)).toBe(false);

    expect(() => deleteCable(editor, row.cableId, '')).toThrow(OpError);
    const del = await deleteCable(editor, row.cableId, 'Added from the punch list in error');
    expect(del).toMatchObject({ entity_kind: 'cable', kind: 'delete', change_type: 'Correction', reason: 'Added from the punch list in error' });
    for (const dev of [a, b]) {
      const card = (await loadDeviceCard(store, dev.id))!;
      expect(card.connections.some((c) => c.cableId === cable)).toBe(false);
      expect(card.history.find((h) => h.cable)).toMatchObject({ what: 'Connection deleted', reason: 'Added from the punch list in error', changeType: 'Correction', pending: true, cable: { id: cable, restorable: true } });
    }
    expect((await loadDeviceCard(store, a.id))!.history.find((h) => h.cable)!.now).toBe('X C-30 → 06M-02');
    expect((await loadDeviceCard(store, b.id))!.history.find((h) => h.cable)!.now).toBe('X C-31 → 06M-01');

    await restoreCable(editor, cable, 'Was right');
    const after = (await loadDeviceCard(store, a.id))!;
    expect(after.connections.find((c) => c.cableId === cable)).toMatchObject({ label: 'C-30', status: 'Issue' });
    expect(after.history.filter((h) => h.cable).map((h) => [h.what, h.cable!.restorable])).toEqual([
      ['Connection restored', false],
      ['Connection deleted', false],
    ]);
  });

  it('formats history values', () => {
    expect(formatValue('notes', null)).toBe('(blank)');
    expect(formatValue('notes', '')).toBe('(blank)');
    expect(formatValue('found_on_site', true)).toBe('yes');
    expect(formatValue('pin', { sheet: 's', x: 1.4, y: 2.6 })).toBe('(1, 3)');
    expect(FIELD_SURVEY).toEqual({ change_type: 'Field survey', reason: 'Field survey' });
  });
});

describe('status cascades from a device to its ends (T242, D343)', () => {
  type Row = Record<string, unknown>;
  const AT = '2026-12-03T10:00:00.000Z';

  /** Every live end of the project: id → status, to prove nothing else moved. */
  async function statuses(store: Store): Promise<Map<string, string | null>> {
    const rows = await store.list<Row>('cable_end', { where: 'deleted_at IS NULL' });
    return new Map(rows.map((r) => [String(r.id), (r.status as string | null) ?? null]));
  }
  const diff = (a: Map<string, string | null>, b: Map<string, string | null>) => [...b].filter(([id, st]) => a.get(id) !== st).map(([id]) => id);

  /** A cable from `deviceId` (side A, `status` on it) to a far end: another device, or a placeholder. */
  async function wire(store: Store, pid: string, deviceId: string, code: string, status: string | null, far: { device?: string; placeholder?: string }, farStatus: string | null = null) {
    const cable = uuidv7();
    const a = uuidv7();
    const b = uuidv7();
    await store.applyRemoteMany([
      pulled('cable', cable, pid, { project_id: pid, cable: code, qty: 1, origin: 'riser', end_a_id: a, end_b_id: b, single_row: code === '0-10V' || code === 'U' }),
      pulled('cable_end', a, pid, { cable_id: cable, side: 'A', level_id: DEMO_LEVEL_ID, endpoint_kind: 'device', device_id: deviceId, status, status_source: status ? 'surveyed' : null }),
      pulled('cable_end', b, pid, {
        cable_id: cable,
        side: 'B',
        level_id: DEMO_LEVEL_ID,
        endpoint_kind: far.device ? 'device' : 'placeholder',
        device_id: far.device ?? null,
        placeholder_id: far.placeholder ?? null,
        status: farStatus,
        status_source: farStatus ? 'surveyed' : null,
      }),
    ]);
    return { cable, a, b };
  }

  it('endsToCascade: No access fills empty ends on any device; Complete / Installed, untested follow on stations and sensors only', () => {
    const ends = [
      { id: 'empty', status: null },
      { id: 'issue', status: 'Issue' },
      { id: 'ns', status: 'Not started' },
    ];
    expect(endsToCascade('No access', 'relay_panel', ends)).toEqual(['empty']);
    expect(endsToCascade('No access', 'station', ends)).toEqual(['empty']);
    expect(endsToCascade('Complete', 'station', ends)).toEqual(['empty', 'issue', 'ns']);
    expect(endsToCascade('Installed, untested', 'sensor', ends)).toEqual(['empty', 'issue', 'ns']);
    for (const role of ['relay_panel', 'foundry_panel', 'ebdk', 'equipment_rack', 'nsps', 'touchscreen', 'other']) {
      expect(endsToCascade('Complete', role, ends)).toEqual([]);
      expect(endsToCascade('Installed, untested', role, ends)).toEqual([]);
    }
    expect(endsToCascade('Issue', 'station', ends)).toEqual([]);
    expect(endsToCascade('Not installed', 'station', ends)).toEqual([]);
  });

  it('No access on a panel: its unsurveyed ends become No access (derived, by the surveyor), surveyed ends and every far end stay', async () => {
    const { store, pid, editor, byLabel } = await setup();
    await ensureDemoCardExtras(store); // 06M-01: X C-03 (Issue) → 06M-03 C-04 (empty), 0-10V C-08 (Issue) → Fixtures (empty), U (Not installed) → bus
    const panel = byLabel('06M-01');
    const fixtures = (await store.list<Row>('placeholder', { where: "kind = 'fixtures'" }))[0]!;
    // two more on the panel: an empty feed to its source, an empty run to a fixture far end that is itself empty
    const feed = await wire(store, pid, panel.id, '120V', null, { placeholder: String((await store.list<Row>('placeholder', { where: "kind = 'station_bus'" }))[0]!.id) });
    const load = await wire(store, pid, panel.id, '0-10V', null, { placeholder: String(fixtures.id) });
    const before = await statuses(store);

    const op = (await setStatus(editor, panel.id, 'No access', AT))!;
    expect(op).toMatchObject({ entity_kind: 'device', field: 'status', now: 'No access', change_type: 'Field survey' });
    expect(op.group_id).not.toBeNull();
    const after = await statuses(store);
    expect(diff(before, after).sort()).toEqual([feed.a, load.a].sort());
    const a = await store.get<Row>('cable_end', load.a);
    expect(a).toMatchObject({ status: 'No access', status_source: 'derived', surveyed_by_id: ME, surveyed_at: AT });
    // the far ends: the fixture end stays empty (never written by a device cascade), the panel's surveyed ends keep theirs
    expect((await store.get<Row>('cable_end', load.b))!.status).toBeNull();
    const card = (await loadDeviceCard(store, panel.id))!;
    expect(card.connections.find((c) => c.label === 'C-03')).toMatchObject({ status: 'Issue', statusSource: 'surveyed' });
    expect(card.connections.find((c) => c.label === 'C-08')).toMatchObject({ status: 'Issue', statusSource: 'surveyed' });
    // every op of the tap shares one group
    const ops = await store.db.query<Row>('SELECT group_id FROM op WHERE group_id = ?', [String(op.group_id)]);
    expect(ops.length).toBe(1 + 2 * 4);
    // the same status again writes nothing
    expect(await setStatus(editor, panel.id, 'No access', AT)).toBeNull();
  });

  it('Complete on a panel cascades nothing; a plain tap stays one ungrouped op', async () => {
    const { store, pid, editor, byLabel } = await setup();
    await ensureDemoCardExtras(store);
    const panel = byLabel('06M-01');
    await wire(store, pid, panel.id, '120V', null, { placeholder: String((await store.list<Row>('placeholder', { where: "kind = 'fixtures'" }))[0]!.id) });
    const before = await statuses(store);
    const op = (await setStatus(editor, panel.id, 'Complete', AT))!;
    expect(op).toMatchObject({ field: 'status', now: 'Complete', group_id: null });
    expect(diff(before, await statuses(store))).toEqual([]);
    expect((await setStatus(editor, panel.id, 'Installed, untested', AT))!.group_id).toBeNull();
    expect(diff(before, await statuses(store))).toEqual([]);
  });

  it('Complete / Installed, untested on a station: every end on it follows, surveyed or not; far ends — a device and a fixture — stay', async () => {
    const { store, pid, editor, byLabel } = await setup();
    await ensureDemoCardExtras(store);
    const station = byLabel('06M-S1');
    const panel = byLabel('06M-01');
    const fixtures = (await store.list<Row>('placeholder', { where: "kind = 'fixtures'" }))[0]!;
    const u = await wire(store, pid, station.id, 'U', 'Issue', { device: panel.id }); // the host's hidden far end (T208)
    const p = await wire(store, pid, station.id, 'P', null, { device: panel.id }, 'Not installed');
    const f = await wire(store, pid, station.id, '0-10V', 'Not started', { placeholder: String(fixtures.id) });
    const before = await statuses(store);

    const op = (await setStatus(editor, station.id, 'Complete', AT))!;
    expect(op.group_id).not.toBeNull();
    let after = await statuses(store);
    expect(diff(before, after).sort()).toEqual([u.a, p.a, f.a].sort());
    for (const id of [u.a, p.a, f.a]) expect(await store.get<Row>('cable_end', id)).toMatchObject({ status: 'Complete', status_source: 'derived', surveyed_by_id: ME, surveyed_at: AT });
    expect((await store.get<Row>('cable_end', p.b))!.status).toBe('Not installed'); // the far device end keeps its own
    expect((await store.get<Row>('cable_end', f.b))!.status).toBeNull(); // the fixture end: the device cascade never copies (that is the end editor's rule alone)
    expect((await store.get<Row>('cable_end', u.b))!.status).toBeNull();

    await setStatus(editor, station.id, 'Installed, untested', AT);
    after = await statuses(store);
    for (const id of [u.a, p.a, f.a]) expect(after.get(id)).toBe('Installed, untested');
    expect(diff(before, after).sort()).toEqual([u.a, p.a, f.a].sort());

    // No access on the same station: nothing is empty any more, so nothing follows
    const held = await statuses(store);
    expect((await setStatus(editor, station.id, 'No access', AT))!.group_id).toBeNull();
    expect(diff(held, await statuses(store))).toEqual([]);
  });

  it('a sensor follows like a station; Issue and Not installed cascade nothing; a deleted cable is left alone', async () => {
    const { store, pid, editor, byLabel } = await setup();
    await ensureDemoCardExtras(store);
    const sensor = byLabel('06M-D1');
    const panel = byLabel('06M-01');
    const live = await wire(store, pid, sensor.id, 'UV', null, { device: panel.id });
    const gone = await wire(store, pid, sensor.id, 'U', null, { device: panel.id });
    await deleteCable(editor, gone.cable, 'added twice');
    const before = await statuses(store);
    // the demo sensor may hold either already: tap the other one first
    const first = sensor.status === 'Issue' ? 'Not installed' : 'Issue';
    expect((await setStatus(editor, sensor.id, first, AT))!.group_id).toBeNull();
    expect((await setStatus(editor, sensor.id, first === 'Issue' ? 'Not installed' : 'Issue', AT))!.group_id).toBeNull();
    expect(diff(before, await statuses(store))).toEqual([]);
    await setStatus(editor, sensor.id, 'Installed, untested', AT);
    expect(diff(before, await statuses(store))).toEqual([live.a]);
    expect((await store.get<Row>('cable_end', gone.a))!.status).toBeNull();
  });
});

describe('optional cables and accessories of the type (T105)', () => {
  const run = (code: string, to: string | null, far: string | null) => ({ code, from: null, to, far, single_row: false, qty: null, status: null });

  /** A fresh NSPS on 06M of a test type: default 120V, optional 120V + N, optional Back box. */
  async function withType() {
    const t = await setup();
    const { store, editor, pid } = t;
    await store.applyRemote(pulled('placeholder', uuidv7(), pid, { project_id: pid, label: 'Network switch', kind: 'external', level_id: DEMO_LEVEL_ID }));
    const lib = editor.forStream(LIBRARY_STREAM); // the one library (T196)
    const typeId = await createType(lib, store, { model: 'T105-NSPS', category: 'NSPS' });
    await updateType(lib, store, typeId, {
      defaultCables: [run('120V', 'P-NSPS-D Power Supply', null)],
      optionalCables: [run('120V', 'Second supply', null), run('N', 'switch', 'network switch')],
      optionalAccessories: [{ model: 'Back box', expected_qty: 1 }],
    });
    await acceptType(lib, typeId);
    const { id } = await editor.create('device', { level_id: DEMO_LEVEL_ID, category: 'NSPS', device: 'T105-NSPS', library_type_id: typeId, origin: 'field_addition' }, FIELD_SURVEY);
    return { ...t, typeId, deviceId: id, lib };
  }

  it('offers the optional runs the device lacks (defaults of a code come first) and the accessories it has no row for', async () => {
    const { store, deviceId } = await withType();
    const card = (await loadDeviceCard(store, deviceId))!;
    expect(card.cableOffers.map((o) => [o.key, o.title])).toEqual([['N#1', 'N → switch']]);
    expect(card.accessoryOffers).toEqual([{ model: 'Back box', expected: 1, group: null }]);
    // pure: the default 120V comes first, then the optional ones one at a time
    const type = { id: 't', model: 'T', aliases: null, state: 'accepted' as 'accepted' | 'draft' | 'rejected', default_cables: [run('120V', 'A', null)], optional_cables: [run('120V', 'B', null), run('120V', 'C', null)] };
    const plan = (t: typeof type, rows: Parameters<typeof cablesOfDevice>[2] = [], more: (typeof type)[] = []) => cablesOfDevice(new Map([t, ...more].map((x) => [x.id, x] as const)), { library_type_id: t.id, device: null }, rows);
    expect(optionalCableOffers(plan(type), []).length).toBe(0);
    expect(optionalCableOffers(plan(type), ['120V']).map((o) => o.title)).toEqual(['120V → B']);
    expect(optionalCableOffers(plan(type), ['120V', '120V']).map((o) => o.title)).toEqual(['120V → C']);
    expect(optionalCableOffers(plan(type), ['120V', '120V', '120V'])).toEqual([]);
    // a draft type requires nothing (D183): its rows are offered, never drafted, the default ones first (D288 (2))
    expect(optionalCableOffers(plan({ ...type, state: 'draft' }), []).map((o) => o.title)).toEqual(['120V → A']);
    expect(optionalCableOffers(plan({ ...type, state: 'draft' }), ['120V']).map((o) => o.title)).toEqual(['120V → B']);
    expect(optionalCableOffers(plan({ ...type, state: 'rejected' }), ['120V'])).toEqual([]);
    expect(optionalCableOffers(null, [])).toEqual([]);
  });

  it("an accessory the device carries adds its cables to the card's offers, with the per-code texts; one it does not carry adds none (T199, D288)", async () => {
    const { store, editor, deviceId, lib, typeId } = await withType();
    // a network module of the library, allowed on the type; its N run is optional
    const mod = await createType(lib, store, { model: 'T199-NET', category: null });
    await updateType(lib, store, mod, { optionalCables: [run('N', null, null)], defaultCables: [{ ...run('0-10V', null, null), single_row: true, qty: 24 }] });
    await acceptType(lib, mod);
    await updateType(lib, store, typeId, { optionalAccessories: [{ model: 'Back box', expected_qty: 1 }, { model: 'T199-NET', expected_qty: null }] });
    // not carried: the card offers the accessory, none of its cables
    let card = (await loadDeviceCard(store, deviceId))!;
    expect(card.cableOffers.map((o) => [o.key, o.title, o.via])).toEqual([['N#1', 'N → switch', null]]);
    expect(card.accessoryOffers.map((a) => a.model)).toEqual(['Back box', 'T199-NET']);
    // carried ×2: its optional N runs join the offers one at a time, after the type's own
    await editor.create('accessory', { device_id: deviceId, model: 'T199-NET', expected_qty: 2 }, FIELD_SURVEY);
    card = (await loadDeviceCard(store, deviceId))!;
    expect(card.cableOffers.map((o) => [o.key, o.title, o.via])).toEqual([['N#1', 'N → switch', null]]);
    await addOptionalCable(editor, store, deviceId, card.cableOffers[0]!.cable);
    card = (await loadDeviceCard(store, deviceId))!;
    expect(card.cableOffers.map((o) => [o.key, o.title, o.via])).toEqual([['N#2', 'N → its far end', 'T199-NET']]);
    // its required 0-10V run is R2g's draft on the card, 2 × 24, with the code's To (Fixtures)
    await engineFor(store, card.device.projectId, ME).run();
    card = (await loadDeviceCard(store, deviceId))!;
    const draft = card.drafts.find((d) => d.title.startsWith('0-10V'))!;
    expect([draft.ruleId, draft.title, (draft.payload.cable as { qty: number }).qty, draft.why]).toEqual(['R2g', '0-10V → Fixtures', 48, expect.stringContaining('carries T199-NET (library: 0-10V → Fixtures).')]);
    // a required run of a pure plan is never among the offers; an optional 120V on an NSPS reads its To by role
    const feed = { id: 'f', model: 'F', aliases: null, state: 'accepted' as const, default_cables: null, optional_cables: [{ ...run('120V', null, null), single_row: true }] };
    const offers = optionalCableOffers(cablesOfDevice(new Map([[feed.id, feed]]), { library_type_id: 'f', device: null }, []), [], 'nsps');
    expect(offers.map((o) => [o.title, o.cable.from, o.cable.far])).toEqual([['120V → P-NSPS-D Power Supply', '120v Power', '120v Power']]);
  });

  it('the Accessories section starts folded when the device carries none, open when it carries one (T201, D300 (11))', async () => {
    const { store, editor, deviceId, lib, typeId } = await withType();
    // a slot with its own expected quantity counts with no row (D288): Back box, expected 1
    expect(carriesAccessories((await loadDeviceCard(store, deviceId))!)).toBe(true);
    // slots with no expected quantity only: carries none until a row exists
    await updateType(lib, store, typeId, { optionalAccessories: [{ model: 'Back box', expected_qty: null }, { model: 'Lens kit', expected_qty: 0 }] });
    let card = (await loadDeviceCard(store, deviceId))!;
    expect(card.accessoryOffers.map((o) => o.model)).toEqual(['Back box', 'Lens kit']);
    expect(carriesAccessories(card)).toBe(false);
    await addOptionalAccessory(editor, deviceId, 'Back box', null);
    card = (await loadDeviceCard(store, deviceId))!;
    expect(carriesAccessories(card)).toBe(true);
    // no slots, no rows
    expect(carriesAccessories({ accessories: [], accessoryOffers: [] })).toBe(false);
  });

  it('"+ add N → switch" creates the run with both ends in one Field survey group; the offer goes', async () => {
    const { store, editor, deviceId, pid } = await withType();
    const offer = (await loadDeviceCard(store, deviceId))!.cableOffers[0]!;
    const ops = await addOptionalCable(editor, store, deviceId, offer.cable);
    expect(ops.map((o) => [o.entity_kind, o.kind])).toEqual([['cable', 'create'], ['cable_end', 'create'], ['cable_end', 'create']]);
    expect(new Set(ops.map((o) => o.group_id)).size).toBe(1);
    expect(ops.every((o) => o.change_type === 'Field survey' && o.reason === 'Field survey')).toBe(true);
    const cable = (await store.get<Record<string, unknown>>('cable', ops[0]!.entity_id))!;
    expect(cable).toMatchObject({ project_id: pid, cable: 'N', origin: 'library', end_a_id: ops[1]!.entity_id, end_b_id: ops[2]!.entity_id });
    const ph = (await store.list<{ id: string }>('placeholder', { where: 'label = ?', params: ['Network switch'] }))[0]!;
    expect(await store.get('cable_end', ops[1]!.entity_id)).toMatchObject({ side: 'A', device_id: deviceId, from_text: 'T105-NSPS', to_text: 'switch' });
    expect(await store.get('cable_end', ops[2]!.entity_id)).toMatchObject({ side: 'B', endpoint_kind: 'placeholder', placeholder_id: ph.id, from_text: 'network switch' });
    const card = (await loadDeviceCard(store, deviceId))!;
    expect(card.connections.map((c) => [c.label, c.cable, c.to])).toEqual([['NEW', 'N', 'switch']]);
    expect(card.cableOffers).toEqual([]);
  });

  it('"+ add Back box" creates the accessory with the expected quantity; a rejected type or deleted device offers nothing', async () => {
    const { store, editor, deviceId, typeId, lib } = await withType();
    const op = await addOptionalAccessory(editor, deviceId, 'Back box', 1);
    expect(op).toMatchObject({ entity_kind: 'accessory', kind: 'create', change_type: 'Field survey' });
    let card = (await loadDeviceCard(store, deviceId))!;
    expect(card.accessories.map((a) => [a.model, a.expected, a.found])).toEqual([['Back box', 1, null]]);
    expect(card.accessoryOffers).toEqual([]);
    await rejectType(lib, typeId);
    card = (await loadDeviceCard(store, deviceId))!;
    expect([card.cableOffers, card.accessoryOffers]).toEqual([[], []]);
    await acceptType(lib, typeId);
    await deleteDevice(editor, deviceId, 'test');
    card = (await loadDeviceCard(store, deviceId))!;
    expect(card.cableOffers).toEqual([]);
  });

  it('offers the type\'s accessories by model in blocks by group (T113); the NSPS kit power supply keeps its own row', async () => {
    const t = await setup();
    const { store, editor } = t;
    const modules = { label: 'ERn Modules', min: 2, max: 2 };
    const lib = editor.forStream(LIBRARY_STREAM); // the one library (T196)
    const typeId = await createType(lib, store, { model: 'T113-KIT', category: 'NSPS' });
    await updateType(lib, store, typeId, {
      optionalAccessories: [
        { model: 'P-NSPS-D Power Supply', expected_qty: 1 },
        { model: 'P-ACP-E Mk2', expected_qty: 1, max_quantity: 1, group: modules },
        { model: 'URTO Mk2', expected_qty: null, max_quantity: 1 },
        { model: 'ERn-BM', expected_qty: null, max_quantity: 2, group: modules },
        { model: 'ERn-Net', expected_qty: null, max_quantity: 1, group: { label: 'ERn Accessories', min: 0, max: 1 } },
      ],
    });
    // the library editor's save keeps the catalogue's max quantity and group
    const stored = (await store.get<Record<string, unknown>>('library_type', typeId))!.optional_accessories as Record<string, unknown>[];
    expect(stored[1]).toEqual({ model: 'P-ACP-E Mk2', expected_qty: 1, max_quantity: 1, group: modules });
    await acceptType(lib, typeId);
    const { id: deviceId } = await editor.create('device', { level_id: DEMO_LEVEL_ID, category: 'NSPS', device: 'T113-KIT', library_type_id: typeId, origin: 'field_addition' }, FIELD_SURVEY);
    let card = (await loadDeviceCard(store, deviceId))!;
    const blocks = () => card.accessoryOfferGroups.map((b) => [accessoryGroupLine(b), b.members, b.offers.map((o) => o.model)]);
    expect(blocks()).toEqual([
      [null, ['P-NSPS-D Power Supply'], ['P-NSPS-D Power Supply']],
      ['ERn Modules · needs 2', ['P-ACP-E Mk2', 'ERn-BM'], ['P-ACP-E Mk2', 'ERn-BM']],
      [null, ['URTO Mk2'], ['URTO Mk2']],
      ['ERn Accessories · needs 0 to 1', ['ERn-Net'], ['ERn-Net']],
    ]);
    expect(card.accessoryOffers[0]).toEqual({ model: 'P-NSPS-D Power Supply', expected: 1, group: null });
    // adding and counting one module: the block stays with the member still to add and counts what was found
    const op = await addOptionalAccessory(editor, deviceId, 'P-ACP-E Mk2', 1);
    await setFound(editor, op.entity_id, 1);
    card = (await loadDeviceCard(store, deviceId))!;
    expect(blocks()[1]).toEqual(['ERn Modules · needs 2 · found 1', ['P-ACP-E Mk2', 'ERn-BM'], ['ERn-BM']]);
    expect(accessoryGroupLine({ group: { label: 'Wagos', min: 2, max: null }, found: null })).toBe('Wagos · needs at least 2');
  });

  it('a cable draft is titled by its code and To, not "cable"', () => {
    const d = { id: 'd', level_id: 'l', panel_name: null, device: 'P-NSPS-D', display_id: null };
    expect(cableDraftTitle(libraryCablePayload(d, run('120V', 'P-NSPS-D Power Supply', '120v Power'), []))).toBe('120V → P-NSPS-D Power Supply');
    expect(cableDraftTitle(libraryCablePayload(d, run('P', null, 'EBDK panic wire'), []))).toBe('P → EBDK panic wire');
    expect(cableDraftTitle({})).toBe('cable → its far end');
  });
});
