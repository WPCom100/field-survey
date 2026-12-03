/**
 * Place devices (T46, Phase 3 §3.4, D205): the unplaced list (pinless devices, draft units left
 * after the master's devices that stand for them, the pool), the dashed proposals from the
 * sheet's text tags, placing a device / a draft unit / a pooled unit (type, role, accessories,
 * the waiting cable), the not-on-this-sheet flag, and the progress per level.
 */

import { Editor, LIBRARY_STREAM, OpError, Store, uuidv7, type Op } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { describe, expect, it } from 'vitest';

import { loadLockTable, lockQuestion, lockWarnings } from '../setup/lock';
import { loadDeviceCard } from '../card/model';
import { POOL, levelKeyOf, loadDraftReview } from '../drafts/model';
import { UNPLACE_REASON, flagNotOnSheet, moveDraft, perUnit, placeItem, unplaceDevice } from './actions';
import { typeOfPrinted, type DeviceType, type DeviceTypes } from '../library/neuron';
import { areaDistance, areaFor, areaOfCell, assignToAreas, cellTail, itemForSpot, itemLine, itemsIn, loadPlacementProgress, loadUnplaced, nameForSpot, rolesIn, sheetAreas, tagProposals, tagRoles, typeNameOf, unitNames, type UnplacedDevice, type UnplacedDraft, type UnplacedItem } from './model';

const PROJECT = uuidv7();
const ME = uuidv7();
let clock = 1_760_900_000_000;
const now = () => new Date((clock += 1000)).toISOString();

async function setup() {
  const store = await Store.open(new BetterSqliteDriver(), { installId: uuidv7(), search: 'like' });
  const editor = new Editor(store, { projectId: PROJECT, userId: ME, now });
  const ids = {
    l02: uuidv7(), l06m: uuidv7(), l09: uuidv7(), s06m: uuidv7(), s02: uuidv7(),
    panel: uuidv7(), rack: uuidv7(), sensor: uuidv7(), pinned: uuidv7(), tPI: uuidv7(),
    dPanel: uuidv7(), dRack: uuidv7(), dSensor: uuidv7(), dUfmp: uuidv7(), dPool: uuidv7(), dOpen: uuidv7(), d09: uuidv7(), dNew: uuidv7(),
    cable: uuidv7(),
  };
  const ops: Op[] = [];
  let seq = 0;
  const create = (entity_kind: Op['entity_kind'], payload: Record<string, unknown>) => {
    const { id, ...rest } = payload;
    const ts = now();
    ops.push({ op_id: uuidv7(), project_id: PROJECT, user_id: ME, install_id: 'server', client_ts: ts, server_seq: ++seq, server_ts: ts, entity_kind, entity_id: String(id), kind: 'create', payload: rest, change_type: 'Master edit', reason: 'seed', state: 'applied' } as Op);
  };
  create('project', { id: PROJECT, name: 'Tower' });
  create('level', { id: ids.l02, project_id: PROJECT, level: '02', floor_order: 1, numbering_group_id: uuidv7(), in_scope: true });
  create('level', { id: ids.l06m, project_id: PROJECT, level: '06M', floor_order: 2, numbering_group_id: uuidv7(), in_scope: true });
  create('level', { id: ids.l09, project_id: PROJECT, level: '09', floor_order: 3, numbering_group_id: uuidv7(), in_scope: false });
  // the app library has the station; the project nothing
  create('library_type', { id: ids.tPI, project_id: null, model: 'PI1002', category: 'Station', role: 'station', state: 'accepted' });
  // the master's 06M devices, none pinned but one
  create('device', { id: ids.panel, level_id: ids.l06m, display_id: '06M-04', category: 'Relay panel', device: 'ERP48', panel_name: 'CT06LCPA', drawing_position: 'Grid C / 9' });
  create('device', { id: ids.rack, level_id: ids.l06m, display_id: '06M-01', category: 'Equipment rack', device: 'Equipment Rack 18U' });
  create('device', { id: ids.sensor, level_id: ids.l06m, display_id: '06M-D1', category: 'Sensor', device: 'P-DOC-C-LR' });
  create('device', { id: ids.pinned, level_id: ids.l06m, display_id: '06M-S1', category: 'Station', device: 'PI1004', pin: { sheet: ids.s06m, x: 100, y: 100 } });

  const dd = (id: string, f: Record<string, unknown>) => create('draft_device', { id, project_id: PROJECT, state: 'accepted', confidence: 0.9, ...f });
  // stands for the master's panel by its tag, the rack as the only rack of the level
  dd(ids.dPanel, { level_id: ids.l06m, model: 'ERP48-FT-481P', name: 'CT06LCPA', category: 'Power Distribution', role: 'relay_panel', qty: 1 });
  dd(ids.dRack, { level_id: ids.l06m, model: 'ERN4-RM-120', name: 'Equipment Rack 18U', category: 'Equipment Panels', role: 'equipment_rack', qty: 1 });
  // three sensors where the master has one: two to place
  dd(ids.dSensor, { level_id: ids.l06m, model: 'P-DOC-C-LR', category: 'Sensor', role: 'sensor', qty: 3 });
  // a Foundry panel on 02, an end of a waiting cable
  dd(ids.dUfmp, { level_id: ids.l02, model: 'UFMP4', category: 'Power Distribution', role: 'foundry_panel', qty: 1, accessories: [{ model: 'ERM VDK', qty: 1, role: 'accessory' }] });
  // the pool: stations with their faceplates, three of them
  dd(ids.dPool, { level_id: null, model: 'PI1002', category: 'Station', qty: 3, accessories: [{ model: '1IFP', qty: 3, role: 'accessory' }, { model: 'X-ODD', qty: 2, role: 'accessory' }] });
  // not placed: still proposed; a floor the project lacks
  dd(ids.dOpen, { level_id: ids.l06m, model: 'UFMP8', category: 'Power Distribution', qty: 1, state: 'proposed' });
  dd(ids.d09, { level_id: null, model: 'PI1002', category: 'Station', qty: 8, source_ref: { kind: 'riser_symbol', level_code: '09', page: 1 } });
  // NSPS the library lacks
  dd(ids.dNew, { level_id: ids.l02, model: 'P-NSPS-D', category: 'Equipment', role: 'nsps', qty: 2 });
  // accepted cable 06M panel → 02 UFMP4, waiting for the UFMP4
  create('draft_cable', {
    id: ids.cable, project_id: PROJECT, level_id: ids.l06m, to_level_id: ids.l02, code: 'X', qty: 1, origin: 'riser', state: 'accepted', from_label: 'CT06LCPA', to_label: 'UFMP4',
    candidates: [{ side: 'from', kind: 'draft_device', id: ids.dPanel, label: 'CT06LCPA' }, { side: 'to', kind: 'draft_device', id: ids.dUfmp, label: 'UFMP4' }],
  });
  for (const r of await store.applyRemoteMany(ops)) if (r.outcome !== 'applied') throw new Error(`seed op ${r.outcome}`);
  return { store, editor, ids };
}

const keyOf = (items: readonly UnplacedItem[]) => items.map((i) => i.key);
const draftOf = (items: readonly UnplacedItem[], id: string) => items.find((i) => i.kind === 'draft' && i.draftId === id) as UnplacedDraft;

describe('unplaced list (T46)', () => {
  it('lists pinless devices, the draft units the master does not stand for, then the pool', async () => {
    const { store, ids } = await setup();
    const u = (await loadUnplaced(store, PROJECT, ids.l06m))!;
    // the panel, rack and sensor have no pin; the station is pinned
    expect(keyOf(u.items.filter((i) => i.kind === 'device'))).toEqual([`device:${ids.rack}`, `device:${ids.panel}`, `device:${ids.sensor}`]);
    // the panel and rack drafts are the master's devices; the sensor draft has 2 left; the pool 3; nothing proposed or for 09
    expect(keyOf(u.items.filter((i) => i.kind === 'draft'))).toEqual([`draft:${ids.dSensor}`, `draft:${ids.dPool}`]);
    const sensor = draftOf(u.items, ids.dSensor);
    expect(sensor).toMatchObject({ qty: 3, covered: 1, placed: 0, remaining: 2, pool: false, role: 'sensor', deviceCategory: 'Sensor' });
    const pool = draftOf(u.items, ids.dPool);
    expect(pool).toMatchObject({ pool: true, remaining: 3, role: 'station', libraryTypeId: ids.tPI });
    expect(itemLine(pool)).toBe('PI1002 · pool ×3');
    expect(itemLine(u.items[1]!)).toBe('06M-04 · CT06LCPA');
    expect(u.progress).toMatchObject({ code: '06M', devices: 4, placed: 1, unplacedDevices: 3, draftUnits: 2, flagged: 0 });
    // filters
    expect(keyOf(itemsIn(u, 'pool'))).toEqual([`draft:${ids.dPool}`]);
    expect(itemsIn(u, 'level').length).toBe(4);
    expect(keyOf(itemsIn(u, 'level', 'sensor'))).toEqual([`device:${ids.sensor}`, `draft:${ids.dSensor}`]);
    expect(rolesIn(u)).toEqual(['equipment_rack', 'relay_panel', 'sensor', 'station']);
    // an out-of-scope level is not offered the pool
    expect((await loadUnplaced(store, PROJECT, ids.l09))!.items).toEqual([]);
  });

  it('never offers a draft whose model is an accessory-only type (T126)', async () => {
    const { store, editor, ids } = await setup();
    const before = (await loadPlacementProgress(store, PROJECT)).levels.find((l) => l.levelId === ids.l06m)!;
    const tAcc = uuidv7();
    // the catalogue's 8 Outlet Strip, matched by alias; accepted as a device before T126
    await editor.create('library_type', { id: tAcc, project_id: null, model: 'SGE1552', aliases: ['8 Outlet Strip'], accessory_only: true, state: 'draft' }, { change_type: 'Master edit', reason: 'test' });
    const dAcc = (await editor.create('draft_device', { project_id: PROJECT, level_id: ids.l06m, model: '8 Outlet Strip', category: 'Equipment', qty: 2, state: 'accepted' }, { change_type: 'Master edit', reason: 'test' })).id;
    const u = (await loadUnplaced(store, PROJECT, ids.l06m))!;
    expect(u.items.some((i) => i.key === `draft:${dAcc}`)).toBe(false);
    expect(u.flagged.some((i) => i.key === `draft:${dAcc}`)).toBe(false);
    const after = (await loadPlacementProgress(store, PROJECT)).levels.find((l) => l.levelId === ids.l06m)!;
    expect(after.draftUnits).toBe(before.draftUnits);
  });

  it("every row shows the type's name after the model (T127, D197)", async () => {
    const { store, editor, ids } = await setup();
    const tERP = uuidv7();
    const opts = { change_type: 'Master edit' as const, reason: 'test' };
    await editor.create('library_type', { id: tERP, project_id: null, model: 'ERP24-FT-241P', aliases: ['Echo Relay Panel 24'], description: 'Echo Relay Panel, 24 relays\nFeed-through', source_ref: { kind: 'davinci', display_name: 'Echo Relay Panel 24' }, category: 'Power Distribution', role: 'relay_panel', state: 'accepted' }, opts);
    const dERP = (await editor.create('draft_device', { project_id: PROJECT, level_id: ids.l02, model: 'ERP24-FT-241P', category: 'Power Distribution', role: 'relay_panel', qty: 1, state: 'accepted' }, opts)).id;
    // a master panel given its type on the card
    await editor.setField('device', ids.panel, 'library_type_id', tERP, opts);
    const l02 = (await loadUnplaced(store, PROJECT, ids.l02))!;
    const erp = draftOf(l02.items, dERP);
    expect(erp.typeName).toBe('Echo Relay Panel 24');
    expect(itemLine(erp)).toBe('ERP24-FT-241P · Echo Relay Panel 24 · ×1');
    const l06m = (await loadUnplaced(store, PROJECT, ids.l06m))!;
    expect(itemLine(l06m.items.find((i) => i.key === `device:${ids.panel}`)!)).toBe('06M-04 · CT06LCPA · Echo Relay Panel 24');
    // no type, or a type that says nothing more: the line as before
    expect(itemLine(draftOf(l02.items, ids.dUfmp))).toBe('UFMP4 · ×1');
    expect(typeNameOf({ model: 'P-NSPS-D-KIT', aliases: ['NSPS-KIT', '7186A1001'], description: 'P-NSPS-D Kit with DIN8 Enclosure', source_ref: { display_name: 'NSPS-KIT' } }, 'P-NSPS-D-KIT')).toBe('P-NSPS-D Kit with DIN8 Enclosure');
    expect(typeNameOf({ model: 'UFMP4', aliases: ['Foundry 4-circuit panel'], description: null, source_ref: null }, 'UFMP4')).toBe('Foundry 4-circuit panel');
    expect(typeNameOf({ model: 'PI1002', aliases: null, description: null, source_ref: null }, 'PI1002')).toBeNull();
  });

  it('places a device of the baseline: its pin and the fields that change, then it leaves the list', async () => {
    const { store, editor, ids } = await setup();
    const u = (await loadUnplaced(store, PROJECT, ids.l06m))!;
    const panel = u.items.find((i) => i.key === `device:${ids.panel}`)!;
    const r = await placeItem(editor, store, panel, { levelId: ids.l06m, sheetId: ids.s06m, at: { x: 512.34, y: 300.06 }, drawingPosition: 'Grid C / 9', room: 'Elec Rm XX06M-1E05', panelName: 'CT06LCPA' });
    expect(r).toMatchObject({ deviceId: ids.panel, created: false });
    // pin and room written; the Drawing Position and tag were unchanged
    expect(r.ops.map((o) => o.field).sort()).toEqual(['pin', 'room_location']);
    expect(r.ops.every((o) => o.change_type === 'Master edit' && o.reason === 'Place devices: 06M-04' && o.group_id === r.ops[0]!.group_id)).toBe(true);
    const dev = await store.get<Record<string, unknown>>('device', ids.panel);
    expect(dev).toMatchObject({ pin: { sheet: ids.s06m, x: 512.3, y: 300.1 }, room_location: 'Elec Rm XX06M-1E05', drawing_position: 'Grid C / 9' });
    const after = (await loadUnplaced(store, PROJECT, ids.l06m))!;
    expect(after.items.some((i) => i.key === panel.key)).toBe(false);
    expect(after.progress).toMatchObject({ placed: 2, unplacedDevices: 2 });
  });

  it('places a draft unit: a device from the draft, its type and role, no ID, the waiting cable made', async () => {
    const { store, editor, ids } = await setup();
    const u = (await loadUnplaced(store, PROJECT, ids.l02))!;
    const ufmp = draftOf(u.items, ids.dUfmp);
    expect(ufmp).toMatchObject({ remaining: 1, role: 'foundry_panel', libraryTypeId: null });
    const r = await placeItem(editor, store, ufmp, { levelId: ids.l02, sheetId: ids.s02, at: { x: 40, y: 50 }, drawingPosition: 'Grid A / 1', room: null, panelName: null });
    expect(r.created).toBe(true);
    const dev = await store.get<Record<string, unknown>>('device', r.deviceId);
    expect(dev).toMatchObject({ level_id: ids.l02, baseline_ref_id: ids.dUfmp, device: 'UFMP4', category: 'Power Distribution', origin: 'baseline', drawing_position: 'Grid A / 1', pin: { sheet: ids.s02, x: 40, y: 50 } });
    expect(dev!.display_id ?? null).toBeNull();
    // no library type for UFMP4: a draft type in the one library carrying the draft's role (T196, D292 (2))
    const type = await store.get<Record<string, unknown>>('library_type', String(dev!.library_type_id));
    expect(type).toMatchObject({ project_id: null, model: 'UFMP4', role: 'foundry_panel', state: 'draft' });
    expect((await store.opsFor(String(dev!.library_type_id))).map((o) => o.project_id)).toEqual([LIBRARY_STREAM]);
    const acc = await store.list<Record<string, unknown>>('accessory', { where: 'device_id = ?', params: [r.deviceId] });
    expect(acc.map((a) => [a.model, a.expected_qty])).toEqual([['ERM VDK', 1]]);
    // the cable waiting on it is made (its other end is the master's panel, by its tag)
    expect(r.cablesMade).toBe(1);
    const cables = await store.list<Record<string, unknown>>('cable', { where: 'project_id = ?', params: [PROJECT] });
    expect(cables).toHaveLength(1);
    expect((await loadUnplaced(store, PROJECT, ids.l02))!.items.some((i) => i.key === ufmp.key)).toBe(false);
    // placing it again is refused before anything is written
    await expect(placeItem(editor, store, { ...ufmp, remaining: 0 }, { levelId: ids.l02, sheetId: ids.s02, at: { x: 1, y: 1 } })).rejects.toThrow(OpError);
    // a level's draft goes on its own level's plan only
    const sensor = draftOf((await loadUnplaced(store, PROJECT, ids.l06m))!.items, ids.dSensor);
    await expect(placeItem(editor, store, sensor, { levelId: ids.l02, sheetId: ids.s02, at: { x: 1, y: 1 } })).rejects.toThrow(/another level/);
  });

  it('undo a draft unit (T139): the device deleted, the unit back in the list, its cable end waiting for the draft again', async () => {
    const { store, editor, ids } = await setup();
    const ufmp = draftOf((await loadUnplaced(store, PROJECT, ids.l02))!.items, ids.dUfmp);
    const r = await placeItem(editor, store, ufmp, { levelId: ids.l02, sheetId: ids.s02, at: { x: 40, y: 50 } });
    expect(r.cablesMade).toBe(1);
    expect((await loadDeviceCard(store, r.deviceId))!.device.placedFromDraft).toBe(true);
    const end = (await store.list<Record<string, unknown>>('cable_end', { where: 'device_id = ?', params: [r.deviceId] }))[0]!;
    // the end gets surveyed before the mistake is seen
    await editor.setField('cable_end', String(end.id), 'status', 'Not installed', { change_type: 'Field survey', reason: 'Field survey' });

    const u = await unplaceDevice(editor, store, r.deviceId);
    expect(u).toMatchObject({ deleted: true, endsBack: 1 });
    expect(u.ops.every((o) => o.change_type === 'Correction' && o.reason === UNPLACE_REASON && o.group_id === u.ops[0]!.group_id)).toBe(true);
    expect(await store.get('device', r.deviceId)).toMatchObject({ delete_reason: UNPLACE_REASON });
    expect(await store.get('cable_end', String(end.id))).toMatchObject({ device_id: null, draft_device_id: ids.dUfmp, status: 'Not installed', deleted_at: null });
    const back = draftOf((await loadUnplaced(store, PROJECT, ids.l02))!.items, ids.dUfmp);
    expect(back.remaining).toBe(1);

    // placed again: the same cable end is linked, no second cable
    const again = await placeItem(editor, store, back, { levelId: ids.l02, sheetId: ids.s02, at: { x: 60, y: 70 } });
    expect(again.cablesMade).toBe(1);
    expect(await store.get('cable_end', String(end.id))).toMatchObject({ device_id: again.deviceId, status: 'Not installed' });
    expect(await store.list('cable', { where: 'project_id = ?', params: [PROJECT] })).toHaveLength(1);
    // a deleted device or a blank reason is refused before anything is written
    await expect(unplaceDevice(editor, store, r.deviceId)).rejects.toThrow(OpError);
    await expect(unplaceDevice(editor, store, again.deviceId, ' ')).rejects.toThrow(OpError);
  });

  it('undo a master device (T139): only its pin is cleared and it is back in the list', async () => {
    const { store, editor, ids } = await setup();
    const panel = (await loadUnplaced(store, PROJECT, ids.l06m))!.items.find((i) => i.key === `device:${ids.panel}`)!;
    await placeItem(editor, store, panel, { levelId: ids.l06m, sheetId: ids.s06m, at: { x: 5, y: 5 }, room: 'Elec Rm' });
    expect((await loadDeviceCard(store, ids.panel))!.device.placedFromDraft).toBe(false);
    const u = await unplaceDevice(editor, store, ids.panel, 'Wrong panel');
    expect(u).toMatchObject({ deleted: false, endsBack: 0 });
    expect(u.ops.map((o) => [o.field, o.change_type, o.reason])).toEqual([['pin', 'Correction', 'Wrong panel']]);
    expect(await store.get('device', ids.panel)).toMatchObject({ pin: null, deleted_at: null, room_location: 'Elec Rm' });
    expect((await loadUnplaced(store, PROJECT, ids.l06m))!.items.some((i) => i.key === panel.key)).toBe(true);
    // nothing to take back now
    await expect(unplaceDevice(editor, store, ids.panel)).rejects.toThrow(/no pin/);
  });

  it('a pooled unit takes the level of the sheet and counts the pool down on every level', async () => {
    const { store, editor, ids } = await setup();
    const place = async (levelId: string, sheetId: string) => {
      const pool = draftOf((await loadUnplaced(store, PROJECT, levelId))!.items, ids.dPool);
      return placeItem(editor, store, pool, { levelId, sheetId, at: { x: 10, y: 10 } });
    };
    const a = await place(ids.l06m, ids.s06m);
    const dev = await store.get<Record<string, unknown>>('device', a.deviceId);
    expect(dev).toMatchObject({ level_id: ids.l06m, baseline_ref_id: ids.dPool, library_type_id: ids.tPI, category: 'Station', device: 'PI1002' });
    // faceplates 3 for 3 stations → 1 each; 2 for 3 does not divide → left to count
    const acc = await store.list<Record<string, unknown>>('accessory', { where: 'device_id = ?', params: [a.deviceId], orderBy: 'model' });
    expect(acc.map((x) => [x.model, x.expected_qty ?? null])).toEqual([['1IFP', 1], ['X-ODD', null]]);
    expect(draftOf((await loadUnplaced(store, PROJECT, ids.l02))!.items, ids.dPool).remaining).toBe(2);
    await place(ids.l02, ids.s02);
    await place(ids.l02, ids.s02);
    expect(draftOf((await loadUnplaced(store, PROJECT, ids.l06m))!.items, ids.dPool)).toBeUndefined();
    expect((await loadPlacementProgress(store, PROJECT)).pool).toEqual({ draftUnits: 0, flagged: 0 });
    expect(perUnit({ qty: 4 }, 1)).toBe(4);
    expect(perUnit({ qty: null }, 2)).toBeNull();
  });

  it('a model the library lacks becomes a draft type with the role; the second unit reuses it', async () => {
    const { store, editor, ids } = await setup();
    const nsps = draftOf((await loadUnplaced(store, PROJECT, ids.l02))!.items, ids.dNew);
    expect(nsps.role).toBe('nsps');
    const r = await placeItem(editor, store, nsps, { levelId: ids.l02, sheetId: ids.s02, at: { x: 5, y: 5 } });
    const dev = await store.get<Record<string, unknown>>('device', r.deviceId);
    const again = draftOf((await loadUnplaced(store, PROJECT, ids.l02))!.items, ids.dNew);
    expect(again).toMatchObject({ remaining: 1, libraryTypeId: dev!.library_type_id, role: 'nsps' });
    const r2 = await placeItem(editor, store, again, { levelId: ids.l02, sheetId: ids.s02, at: { x: 50, y: 5 } });
    expect((await store.get<Record<string, unknown>>('device', r2.deviceId))!.library_type_id).toBe(dev!.library_type_id);
    const types = await store.list<Record<string, unknown>>('library_type', { where: `model = 'P-NSPS-D'` });
    expect(types).toHaveLength(1);
    expect(types[0]).toMatchObject({ id: dev!.library_type_id, role: 'nsps', category: 'Equipment', state: 'draft' });
  });

  it('flag not on this sheet: out of the list into Flagged, counted, and back', async () => {
    const { store, editor, ids } = await setup();
    const sensor = draftOf((await loadUnplaced(store, PROJECT, ids.l06m))!.items, ids.dSensor);
    const op = await flagNotOnSheet(editor, sensor, true);
    expect(op).toMatchObject({ entity_kind: 'draft_device', field: 'not_on_sheet', change_type: 'Master edit' });
    const u = (await loadUnplaced(store, PROJECT, ids.l06m))!;
    expect(u.items.some((i) => i.key === sensor.key)).toBe(false);
    expect(keyOf(itemsIn(u, 'flagged'))).toEqual([sensor.key]);
    expect(u.progress).toMatchObject({ draftUnits: 0, flagged: 1 });
    await flagNotOnSheet(editor, draftOf(u.flagged, ids.dSensor), false);
    expect((await loadUnplaced(store, PROJECT, ids.l06m))!.items.some((i) => i.key === sensor.key)).toBe(true);
  });

  it('Move to… another level: one group that moves the draft and clears the flag (T143)', async () => {
    const { store, editor, ids } = await setup();
    await flagNotOnSheet(editor, draftOf((await loadUnplaced(store, PROJECT, ids.l06m))!.items, ids.dSensor), true);
    const u = (await loadUnplaced(store, PROJECT, ids.l06m))!;
    expect(u.levels.map((l) => l.code)).toEqual(['02', '06M']);
    const flagged = draftOf(u.flagged, ids.dSensor);
    const ops = await moveDraft(editor, flagged, { levelId: ids.l02, code: '02' });
    expect(ops.map((o) => [o.field, o.change_type])).toEqual([['level_id', 'Master edit'], ['level_basis', 'Master edit'], ['not_on_sheet', 'Master edit']]);
    expect(new Set(ops.map((o) => o.group_id)).size).toBe(1);
    expect(ops[0]!.reason).toBe('Place devices: moved to 02: P-DOC-C-LR');
    expect(await store.get<Record<string, unknown>>('draft_device', ids.dSensor)).toMatchObject({ level_id: ids.l02, level_basis: 'manual', not_on_sheet: false });
    const l06m = (await loadUnplaced(store, PROJECT, ids.l06m))!;
    expect([...l06m.items, ...l06m.flagged].some((i) => i.key === flagged.key)).toBe(false);
    // the master's 06M sensor stood for one unit there; on 02 nothing does
    expect(draftOf((await loadUnplaced(store, PROJECT, ids.l02))!.items, ids.dSensor)).toMatchObject({ levelId: ids.l02, pool: false, remaining: 3, notOnSheet: false });
    // refused: where it already is, nothing left
    await expect(moveDraft(editor, { ...flagged, levelId: ids.l02 }, { levelId: ids.l02, code: '02' })).rejects.toThrow(OpError);
    await expect(moveDraft(editor, { ...flagged, remaining: 0 }, { levelId: null, code: null })).rejects.toThrow('No units');
  });

  it('Move to… the pool after a unit was placed: the placed one keeps its level, the rest go to every level (T143)', async () => {
    const { store, editor, ids } = await setup();
    const placed = await placeItem(editor, store, draftOf((await loadUnplaced(store, PROJECT, ids.l06m))!.items, ids.dSensor), { levelId: ids.l06m, sheetId: ids.s06m, at: { x: 300, y: 300 } });
    await flagNotOnSheet(editor, draftOf((await loadUnplaced(store, PROJECT, ids.l06m))!.items, ids.dSensor), true);
    const flagged = draftOf((await loadUnplaced(store, PROJECT, ids.l06m))!.flagged, ids.dSensor);
    expect(flagged).toMatchObject({ placed: 1, remaining: 1 });
    await moveDraft(editor, flagged, { levelId: null, code: null });
    expect(await store.get<Record<string, unknown>>('device', placed.deviceId)).toMatchObject({ level_id: ids.l06m, baseline_ref_id: ids.dSensor });
    // in the pool nothing of a level stands for it: qty 3 − 1 placed
    const l02 = (await loadUnplaced(store, PROJECT, ids.l02))!;
    expect(draftOf(itemsIn(l02, 'pool'), ids.dSensor)).toMatchObject({ pool: true, placed: 1, remaining: 2 });
    expect((await loadPlacementProgress(store, PROJECT)).pool).toEqual({ draftUnits: 5, flagged: 0 });
  });

  it('a draft the extraction read for a level, moved to the pool, is in the pool — here and in Review drafts (T143)', async () => {
    const { store, editor, ids } = await setup();
    const opts = { change_type: 'Master edit' as const, reason: 'test' };
    const id = (await editor.create('draft_device', { project_id: PROJECT, level_id: ids.l02, model: 'PI1004', category: 'Station', qty: 1, state: 'accepted', level_basis: 'riser_band', source_ref: { kind: 'riser_symbol', level_code: '02', page: 1 } }, opts)).id;
    await flagNotOnSheet(editor, draftOf((await loadUnplaced(store, PROJECT, ids.l02))!.items, id), true);
    await moveDraft(editor, draftOf((await loadUnplaced(store, PROJECT, ids.l02))!.flagged, id), { levelId: null, code: null });
    expect(draftOf(itemsIn((await loadUnplaced(store, PROJECT, ids.l06m))!, 'pool'), id)).toMatchObject({ pool: true, remaining: 1 });
    const review = await loadDraftReview(store, PROJECT);
    const row = review.devices.find((d) => d.id === id)!;
    expect(row).toMatchObject({ levelId: null, levelCode: null, levelBasis: 'project_pool' });
    expect(levelKeyOf(row.levelId, row.sourceRef, row.levelBasis)).toBe(POOL);
    // the extraction's own pool reading still keys by its code (a floor the project lacks)
    expect(levelKeyOf(null, { level_code: '09' }, 'riser_band')).toBe('code:09');
  });

  it('the Lock table counts drafts, flags and unconfirmed cables, and warns of unreviewed drafts', async () => {
    const { store, editor, ids } = await setup();
    await flagNotOnSheet(editor, draftOf((await loadUnplaced(store, PROJECT, ids.l06m))!.items, ids.dSensor), true);
    const ufmp = draftOf((await loadUnplaced(store, PROJECT, ids.l02))!.items, ids.dUfmp);
    await placeItem(editor, store, ufmp, { levelId: ids.l02, sheetId: ids.s02, at: { x: 40, y: 50 } });
    const t = await loadLockTable(store, PROJECT);
    const l06m = t.find((l) => l.id === ids.l06m)!;
    // one proposed draft (UFMP8), the flagged sensors, the cable made unconfirmed with an end here
    expect(l06m).toMatchObject({ drafts: 1, flagged: 1, cablesUnconfirmed: 1, toPlace: 0 });
    expect(lockWarnings(l06m)).toEqual(['3 devices not placed', '1 unreviewed draft']);
    const l02 = t.find((l) => l.id === ids.l02)!;
    expect(l02).toMatchObject({ drafts: 0, flagged: 0, cablesUnconfirmed: 1, toPlace: 2 });
    expect(lockQuestion(l02)).toBe('Lock 02 with 2 draft devices to place?');
  });
});

describe('proposals from the sheet text tags (T46)', () => {
  const item = (key: string, f: Partial<UnplacedDraft>): UnplacedItem =>
    ({ kind: 'draft', key, draftId: key, levelId: 'L', pool: false, title: key, model: null, name: null, category: null, role: 'relay_panel', panelName: null, typeName: null, qty: 1, placed: 0, covered: 0, remaining: 1, notOnSheet: false, libraryTypeId: null, deviceCategory: null, accessories: [], ...f }) as UnplacedDraft;

  it('proposes a panel at its tag, a station at its printed model, merges repeated tags, skips taken tags', () => {
    const items = [
      item('a', { panelName: 'CT06LCPA', model: 'ERP48-FT-481P' }),
      item('b', { model: 'EBDK', role: 'ebdk', remaining: 2 }),
      item('c', { model: 'P-NSPS-D', role: 'nsps' }),
      item('d', { model: 'UFMP8', role: 'foundry_panel' }),
      item('s', { model: 'PI1002', role: 'station' }),
    ];
    const tags = [
      { text: 'CT06LCPA', x: 100, y: 100 },
      { text: 'CT06LCPA', x: 101, y: 102 }, // the composite prints it twice
      { text: 'EBDK', x: 300, y: 100 },
      { text: 'EBDK', x: 900, y: 100 },
      { text: 'EBDK', x: 1500, y: 100 },
      { text: 'NSPS', x: 50, y: 400 },
      { text: 'UFMP8', x: 700, y: 700 }, // next to a pin already on the sheet
      { text: 'PI1002', x: 10, y: 10 },
    ];
    const p = tagProposals({ tags }, items, [{ x: 710, y: 705 }]);
    // the printed model first (stations too, T140), then the panel tag, then a model part
    expect(p.map((x) => [x.itemKey, x.tag, x.at.x])).toEqual([
      ['b', 'EBDK', 300],
      ['b', 'EBDK', 900],
      ['s', 'PI1002', 10],
      ['a', 'CT06LCPA', 100],
      ['c', 'NSPS', 50],
    ]);
    expect(p.some((x) => x.guess)).toBe(false);
    // the exact tag goes before a model part: ERP48 is a part of a's model, but a is already proposed
    const q = tagProposals({ tags: [{ text: 'ERP48', x: 5, y: 5 }] }, [item('a', { model: 'ERP48-FT-481P' })], []);
    expect(q.map((x) => x.itemKey)).toEqual(['a']);
  });
  it('a master panel whose category names no role is proposed at its printed tag (T127, D201 (2))', () => {
    // after the rename ruling 06M-02 / 06M-04 are `Power Distribution` with no type: role `other`
    const dev = (key: string, panelName: string): UnplacedItem =>
      ({ kind: 'device', key, deviceId: key, levelId: 'L', label: key, isNew: false, title: key, model: panelName, category: 'Power Distribution', role: 'other', panelName, typeName: null, room: null, drawingPosition: null }) as UnplacedDevice;
    const items = [dev('06M-02', 'CT06LCPB'), dev('06M-04', 'CT06LCPA'), item('e', { model: 'EBDK', role: 'ebdk' }), dev('rack', 'Equipment Rack 18U')];
    const tags = [
      { text: 'CT06LCPA', x: 100, y: 100 },
      { text: 'CT06LCPB', x: 400, y: 100 },
      { text: 'EBDK', x: 300, y: 100 },
      { text: 'P-ACP', x: 50, y: 50 },
    ];
    expect(tagProposals({ tags }, items, []).map((x) => [x.itemKey, x.tag])).toEqual([
      ['06M-02', 'CT06LCPB'],
      ['06M-04', 'CT06LCPA'],
      ['e', 'EBDK'],
    ]);
  });

  it('a panel tag left over is a guess for an item of its role on the level with none yet, one each (T127, D234)', () => {
    expect(tagRoles('CT06LCPA')).toEqual(['relay_panel', 'foundry_panel']);
    // a printed model is matched by its text and type, never by role (D234 (3))
    expect(tagRoles('ufmp8')).toEqual([]);
    expect(tagRoles('P-ACP')).toEqual([]);
    const items = [
      // a BOM relay panel with no tag yet, two of them; a Foundry panel of another model
      item('r', { model: 'ERP24-FT-241P', remaining: 2 }),
      item('f', { model: 'UFMP4', role: 'foundry_panel' }),
      // named: its own tag, not a UFMP8 printed away from it
      item('a', { panelName: 'CT06LCPA', model: 'UFMP8', role: 'foundry_panel' }),
      // the pool is not the level's
      item('p', { model: 'UFMP4', role: 'foundry_panel', pool: true, levelId: null }),
      item('s', { model: 'PI1002', role: 'station' }),
    ];
    const tags = [
      { text: 'CT06LCPA', x: 100, y: 100 },
      { text: 'CT06LCPB', x: 400, y: 100 },
      { text: 'CT06LCPC', x: 600, y: 100 },
      { text: 'UFMP8', x: 700, y: 700 },
      { text: 'UFMP8', x: 900, y: 900 },
    ];
    // UFMP4 never on a UFMP8 (T140); CT06LCPC is no tag pattern
    expect(tagProposals({ tags }, items, []).map((x) => [x.itemKey, x.tag, x.at.x, x.guess])).toEqual([
      ['a', 'CT06LCPA', 100, false],
      ['r', 'CT06LCPB', 400, true],
    ]);
  });

  // the app library's rows for what the 03 composite prints (T111 import, trimmed)
  const type = (id: string, model: string, role: string, aliases: string[] = []): DeviceType => ({ id, model, aliases, state: 'accepted', category: null, needs_neuron_id: null, role });
  const TYPES: DeviceTypes = new Map(
    [
      type('t-pi', 'PI1104', 'station', ['Inspire Station - 4 Btn Fader', 'PI1104-X']),
      type('t-doc', 'P-DOC-C', 'sensor', ['7184A1416-5', 'P-DOC-C-SR-5', 'P-DOC-C-LR-5', 'P-DOC-C-LR-X', 'P-DOC-C-SR-X']),
      type('t-erp', 'ERP Feedthrough 24', 'relay_panel', ['7123A1123', 'ERP24-FT241P']),
      type('t-u4', 'UFMP4', 'foundry_panel', ['UFMP4-F']),
      type('t-u8', 'UFMP8', 'foundry_panel', ['UFMP8-F']),
    ].map((t) => [t.id, t] as const),
  );

  it('reads a printed type by its model, an alias or a variant cut short (T140)', () => {
    expect(typeOfPrinted(TYPES, 'P-DOC-C-LR')?.id).toBe('t-doc');
    expect(typeOfPrinted(TYPES, 'p-doc-c')?.id).toBe('t-doc');
    expect(typeOfPrinted(TYPES, 'ERP24-FT241P')?.id).toBe('t-erp');
    expect(typeOfPrinted(TYPES, 'P-DOC')).toBeNull();
    expect(typeOfPrinted(TYPES, 'UFMP4-F-X')).toBeNull();
  });

  it('stations and sensors go to the type printed beside them, one word each, never another variant (T140, D234)', () => {
    const dev = (key: string, model: string, libraryTypeId: string | null): UnplacedItem =>
      ({ kind: 'device', key, deviceId: key, levelId: 'L', label: key, isNew: false, title: key, model, category: 'Station', role: 'station', panelName: null, typeName: null, libraryTypeId, room: null, drawingPosition: null }) as UnplacedDevice;
    const items = [
      dev('03-S1', 'PI1104', 't-pi'),
      item('st', { model: 'PI1104', role: 'station', libraryTypeId: 't-pi', remaining: 3 }),
      item('lr', { model: 'P-DOC-C-LR-X', role: 'sensor', libraryTypeId: 't-doc', remaining: 3 }),
      item('sr', { model: 'P-DOC-C-SR-X', role: 'sensor', libraryTypeId: 't-doc' }),
      // a BOM model the library spells without the dash
      item('erp', { model: 'ERP24-FT-241P', remaining: 1 }),
    ];
    const tags = [
      { text: 'PI1104', x: 100, y: 0 },
      { text: 'PI1104', x: 300, y: 0 },
      { text: 'P-DOC-C-LR', x: 700, y: 0 },
      { text: 'P-DOC-C-LR', x: 900, y: 0 },
      { text: 'P-DOC-C-SR', x: 1100, y: 0 },
      { text: 'P-DOC-C', x: 1300, y: 0 },
      { text: 'ERP24-FT241P', x: 1500, y: 0 },
    ];
    const p = tagProposals({ tags }, items, [], TYPES);
    expect(p.map((x) => [x.itemKey, x.tag, x.at.x])).toEqual([
      ['03-S1', 'PI1104', 100],
      ['st', 'PI1104', 300],
      ['erp', 'ERP24-FT241P', 1500],
      ['lr', 'P-DOC-C-LR', 700],
      ['lr', 'P-DOC-C-LR', 900],
      ['lr', 'P-DOC-C', 1300],
      ['sr', 'P-DOC-C-SR', 1100],
    ]);
    // never two items on one word, and a ×3 draft has only the words there are
    expect(new Set(p.map((x) => x.at.x)).size).toBe(p.length);
    expect(p.filter((x) => x.itemKey === 'st')).toHaveLength(1);
  });

  it('a guess stays within the family printed beside the tag and never doubles a panel (T140, D234 (3))', () => {
    const items = [
      item('r1', { model: 'ERP24-FT-241P' }),
      item('r2', { model: 'ERP24-FT-241P' }),
      item('f', { model: 'UFMP4', role: 'foundry_panel', libraryTypeId: 't-u4' }),
    ];
    const tags = [
      // CT03LCPA over UFMP8: a Foundry panel of another model, so neither a UFMP4 nor a relay panel
      { text: 'CT03LCPA', x: 100, y: 100 },
      { text: 'UFMP8', x: 100, y: 110 },
      // CT03LCPB over the relay panel's model: r1 takes the model, so nobody guesses the tag
      { text: 'CT03LCPB', x: 400, y: 100 },
      { text: 'ERP24-FT241P', x: 400, y: 111 },
      // with nothing printed beside it, a guess
      { text: 'CT04LCPA', x: 800, y: 100 },
    ];
    expect(tagProposals({ tags }, items, [], TYPES).map((x) => [x.itemKey, x.tag, x.at.x, x.guess])).toEqual([
      ['r1', 'ERP24-FT241P', 400, false],
      ['r2', 'CT04LCPA', 800, true],
    ]);
  });
});

describe('a unit takes the draft of the area it is placed in (T235, D333)', () => {
  const draft = (key: string, f: Partial<UnplacedDraft>): UnplacedDraft =>
    ({ kind: 'draft', key, draftId: key, levelId: 'L', pool: false, title: key, model: null, name: null, category: null, role: 'station', panelName: null, typeName: null, qty: 1, placed: 0, covered: 0, remaining: 1, notOnSheet: false, libraryTypeId: null, deviceCategory: null, accessories: [], ...f }) as UnplacedDraft;
  const inArea = (key: string, model: string, n: string, units = 1, f: Partial<UnplacedDraft> = {}) => draft(key, { model, cell: `TICKETING LVL - AREA ${n}`, area: n, qty: units, remaining: units, ...f });
  // the source-sheet labels of IAH's Level 01 composite, as the text pass stored them
  const L1 = [
    ['BP-EL3.133', 1014.7, 1051.5], ['BP-EL3.134', 2838.0, 1076.9], ['BP-EL3.143', 934.6, 2868.0], ['BP-EL3.144', 2652.6, 2867.5], ['BP-EL3.145', 4292.4, 2773.1],
    ['BP-EL3.146', 5961.2, 2765.3], ['BP-EL3.147', 7649.3, 2775.5], ['BP-EL3.148', 9302.2, 2784.7], ['BP-EL3.153', 933.6, 4597.4], ['BP-EL3.154', 2650.4, 4588.5],
    ['BP-EL3.155', 4278.0, 4586.5], ['BP-EL3.156', 5891.3, 4615.2], ['BP-EL3.157', 7510.1, 4585.9], ['BP-EL3.158', 9221.0, 4585.9], ['BP-EL3.163', 899.9, 6259.8],
    ['BP-EL3.164', 2641.6, 6257.8], ['BP-EL3.165', 4272.7, 6257.3], ['BP-EL3.166', 5894.9, 6283.4], ['BP-EL3.167', 7506.0, 6268.2], ['BP-EL3.168', 9242.1, 6262.8],
  ].map(([text, x, y]) => ({ text: text as string, x: x as number, y: y as number }));

  it('reads a cell’s number and the sheet’s areas from its source-sheet labels', () => {
    expect(areaOfCell('TICKETING LVL - AREA 44')).toBe('44');
    expect(areaOfCell('PARKING L5 LVL - AREA 56')).toBe('56');
    expect(areaOfCell('LOCATION TBD')).toBeNull();
    expect(areaOfCell(null)).toBeNull();
    expect(cellTail('TICKETING LVL - AREA 44')).toBe('AREA 44');
    const areas = sheetAreas({ boundary_labels: L1 });
    expect(areas).toHaveLength(20);
    // six columns and four rows of sheets; an area reaches halfway to the next label
    const a44 = areaFor(areas, '44')!;
    expect(a44.label).toBe('BP-EL3.144');
    expect([a44.x0, a44.x1, a44.y0, a44.y1].map(Math.round)).toEqual([1821, 3488, 1935, 3699]);
    expect(areaDistance(a44, { x: 2161, y: 3422 })).toBe(0);
    expect(Math.round(areaDistance(a44, { x: 1800, y: 3800 }))).toBe(103);
    expect(areaFor(areas, '63')!.x0).toBe(-Infinity);
    // a cell number no sheet ends with, or one too short to name a sheet, is no area
    expect(areaFor(areas, '99')).toBeNull();
    expect(areaFor(areas, '4')).toBeNull();
    // a sheet of one source, and the Tower's (no labels), have none
    expect(sheetAreas({ boundary_labels: [L1[0]!] })).toEqual([]);
    expect(sheetAreas({})).toEqual([]);
  });

  it('IAH Level 01: the 13 printed UFMP8 go to the riser’s six drafts by area, as the repair by the match lines put them', () => {
    // where the plan prints each UFMP8 (the pins of 2026-12-02), keyed by the device the repair tied to each area
    const printed: [string, number, number, string][] = [
      ['01-04', 5006, 5326, '55'], ['01-05', 5058, 5328, '55'], ['01-06', 4752, 4827, '55'], ['01-07', 4714, 4826, '55'], ['01-09', 4659, 5329, '55'],
      ['01-11', 4626, 5507, '65'], ['01-15', 5296, 4923, '56'], ['01-17', 5019, 3843, '55'], ['01-18', 5053, 3841, '55'], ['01-20', 4715, 3621, '45'],
      ['01-22', 1996, 5793, '64'], ['01-23', 2161, 3422, '44'], ['01-24', 4745, 3843, '55'],
    ];
    const items = [inArea('a44', 'UFMP8', '44'), inArea('a45', 'UFMP8', '45'), inArea('a55', 'UFMP8', '55', 8), inArea('a56', 'UFMP8', '56'), inArea('a64', 'UFMP8', '64'), inArea('a65', 'UFMP8', '65')];
    const features = { tags: printed.map(([, x, y]) => ({ text: 'UFMP8', x, y })), boundary_labels: L1 };
    const got = new Map(tagProposals(features, items, []).map((p) => [`${p.at.x},${p.at.y}`, p.itemKey]));
    expect(got.size).toBe(13);
    for (const [device, x, y, area] of printed) expect([device, got.get(`${x},${y}`)]).toEqual([device, `a${area}`]);
    // without the labels (a sheet with no areas) the first draft takes the first word it meets, as before: Area 44's lands in Area 55
    const before = tagProposals({ tags: features.tags }, items, []);
    expect(before.find((p) => p.itemKey === 'a44')!.at).toEqual({ x: 5006, y: 5326 });
    expect(before.find((p) => p.itemKey === 'a45')!.at).toEqual({ x: 5058, y: 5328 });
  });

  it('counts decide at a line: a word just across the rough line stays with its own area when the neighbour’s units are spoken for', () => {
    // 01-22 stands at x 1996; the labels put the line between Areas 63 and 64 at x 1821, the drawing at 1958
    const areas = sheetAreas({ boundary_labels: L1 });
    const slots = [areaFor(areas, '44')!, areaFor(areas, '43')!];
    // two units, one area each: the one 20 pt inside Area 43's rough rectangle is still Area 44's when 43 has its own
    expect(assignToAreas([{ x: 1801, y: 3000 }, { x: 900, y: 3000 }], slots)).toEqual([0, 1]);
    // more printed than the riser counts: the farthest is left without a draft
    expect(assignToAreas([{ x: 2500, y: 3000 }, { x: 900, y: 3000 }, { x: 2600, y: 3000 }], slots)).toEqual([0, 1, -1]);
    expect(assignToAreas([], slots)).toEqual([]);
    expect(assignToAreas([{ x: 1, y: 1 }], [])).toEqual([-1]);
  });

  it('a spot chosen by hand takes the draft of its area; another model, a draft with no cell and a sheet with no areas stay as selected', () => {
    const s44 = inArea('s44', 'PI1002', '44');
    const s55 = inArea('s55', 'PI1002', '55', 7);
    const s56 = inArea('s56', 'PI1002', '56', 3);
    const spent = inArea('s45', 'PI1002', '45', 1, { remaining: 0 });
    const other = inArea('u55', 'UFMP8', '55');
    const loose = draft('pool', { model: 'PI1002', pool: true, levelId: null });
    const items: UnplacedItem[] = [s44, s55, s56, spent, other, loose];
    const features = { tags: [], boundary_labels: L1 };
    expect(itemForSpot(features, items, s44, { x: 5360, y: 4264 }).key).toBe('s56');
    expect(itemForSpot(features, items, s56, { x: 4700, y: 4800 }).key).toBe('s55');
    expect(itemForSpot(features, items, s55, { x: 4700, y: 4800 }).key).toBe('s55');
    // Area 45 has no unit left: the nearest area that has
    expect(itemForSpot(features, items, s44, { x: 4700, y: 3600 }).key).toBe('s55');
    expect(itemForSpot(features, items, other, { x: 2161, y: 3422 }).key).toBe('u55');
    expect(itemForSpot(features, items, loose, { x: 2161, y: 3422 }).key).toBe('pool');
    expect(itemForSpot({ tags: [] }, items, s44, { x: 5360, y: 4264 }).key).toBe('s44');
    // on a word the proposals gave to a draft, that draft
    const given = [{ key: 's55@0', itemKey: 's55', at: { x: 5210, y: 4264 }, tag: 'PI1002', guess: false }];
    expect(itemForSpot(features, items, s44, { x: 5215, y: 4270 }, given).key).toBe('s55');
    // the row says the cell
    expect(itemLine(s55)).toBe('s55 · AREA 55 · ×7');
  });
});

describe('stations printed side by side (T235)', () => {
  const st = (key: string, units: number): UnplacedItem =>
    ({ kind: 'draft', key, draftId: key, levelId: 'L', pool: false, title: key, model: 'PI1002', name: null, category: null, role: 'station', panelName: null, typeName: null, qty: units, placed: 0, covered: 0, remaining: units, notOnSheet: false, libraryTypeId: null, deviceCategory: null, accessories: [] }) as UnplacedDraft;
  const tags = [
    { text: 'PI1002', x: 100, y: 100 },
    { text: 'PI1002', x: 115, y: 100 }, // its neighbour, 15 pt off
    { text: 'PI1002', x: 101, y: 101 }, // the first again, printed by an overlapping sheet
    { text: 'PI1002', x: 900, y: 100 },
  ];

  it('each gets its pin while units are left; the same print twice, and a draft of one unit, stay one', () => {
    expect(tagProposals({ tags }, [st('s', 3)], []).map((p) => p.at.x).sort((a, b) => a - b)).toEqual([100, 115, 900]);
    // two units: the two merged stay one, as before
    expect(tagProposals({ tags }, [st('s', 2)], []).map((p) => p.at.x)).toEqual([100, 900]);
    expect(tagProposals({ tags: tags.slice(0, 3) }, [st('s', 1)], []).map((p) => p.at.x)).toEqual([100]);
  });

  it('a pin takes one word of a text, the nearest: the neighbour is still proposed', () => {
    const left = tagProposals({ tags }, [st('s', 2)], [{ x: 100, y: 100 }]);
    expect(left.map((p) => p.at.x)).toEqual([115, 900]);
    // both placed: only the far one is left
    expect(tagProposals({ tags }, [st('s', 1)], [{ x: 100, y: 100 }, { x: 115, y: 100 }]).map((p) => p.at.x)).toEqual([900]);
  });
});

describe('a symbol’s unit names (T239, D338)', () => {
  it('expands a list and a range, and names a unit by what the plan prints at the spot', () => {
    expect(unitNames('A15')).toEqual(['A15']);
    expect(unitNames('B9-B13')).toEqual(['B9', 'B10', 'B11', 'B12', 'B13']);
    expect(unitNames('B5-B6,B8')).toEqual(['B5', 'B6', 'B8']);
    expect(unitNames('A4.5,A9.5,A12')).toEqual(['A4.5', 'A9.5', 'A12']);
    expect(unitNames(null)).toEqual([]);
    const item = (tag: string | null): UnplacedItem =>
      ({ kind: 'draft', key: 'k', draftId: 'k', levelId: 'L', pool: false, title: 'UFMP8', model: 'UFMP8', name: null, category: null, role: 'foundry_panel', panelName: null, typeName: null, qty: 5, placed: 0, covered: 0, remaining: 5, notOnSheet: false, libraryTypeId: null, deviceCategory: null, accessories: [], tag }) as UnplacedDraft;
    const tags = [{ text: 'B11', x: 100, y: 100 }, { text: 'B12', x: 140, y: 100 }, { text: 'B3', x: 105, y: 100 }];
    expect(nameForSpot({ tags }, item('B9-B13'), { x: 110, y: 104 })).toBe('B11');
    expect(nameForSpot({ tags }, item('B9-B13'), { x: 150, y: 100 })).toBe('B12');
    expect(nameForSpot({ tags }, item('B9-B13'), { x: 900, y: 900 })).toBeNull();
    // a symbol of one unit names it wherever it is placed; one with no tag names nothing
    expect(nameForSpot({ tags }, item('A15'), { x: 900, y: 900 })).toBe('A15');
    expect(nameForSpot({ tags }, item(null), { x: 100, y: 100 })).toBeNull();
  });
});
