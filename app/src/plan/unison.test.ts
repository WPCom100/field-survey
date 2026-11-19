/**
 * Unison on the screens (T208, D314): one connection per station and sensor, listed at the
 * station; the source device shows its one generic row To `Stations & Sensors`, never every
 * station that lands on it — on its card, in its level's list and in the cable view. Built
 * through the real engine: the level's host is picked, R2e's drafts are accepted.
 */

import { Editor, Store, uuidv7 } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { describe, expect, it } from 'vitest';

import { groupCables, loadCables } from '../cables/model';
import { loadDeviceCard } from '../card/model';
import { setUnisonHost } from '../drafts/actions';
import { loadCableEnds } from '../ends/model';
import { engineFor } from '../rules/engine';
import { loadLevelPlan } from './data';
import { loadLevelLists } from './lists';

const PROJECT = uuidv7();
const ME = uuidv7();
let clock = 1_763_000_000_000;
const now = () => new Date((clock += 1000)).toISOString();
const MASTER = { change_type: 'Master edit', reason: 'seed' } as const;

async function tower() {
  const store = await Store.open(new BetterSqliteDriver(), { installId: uuidv7(), search: 'like' });
  const editor = new Editor(store, { projectId: PROJECT, userId: ME, now });
  const ids = { b2: uuidv7(), b1: uuidv7(), nsps: uuidv7(), s1: uuidv7(), d1: uuidv7(), s2: uuidv7(), bus: uuidv7() };
  await editor.group(MASTER, async (g) => {
    await g.create('project', { id: PROJECT, name: 'Tower' });
    await g.create('level', { id: ids.b2, project_id: PROJECT, level: 'B2', floor_order: 1, numbering_group_id: uuidv7(), in_scope: true });
    await g.create('level', { id: ids.b1, project_id: PROJECT, level: 'B1', floor_order: 2, numbering_group_id: uuidv7(), in_scope: true });
    await g.create('device', { id: ids.nsps, level_id: ids.b2, display_id: 'B2-03', category: 'NSPS', device: 'P-NSPS-D' });
    await g.create('device', { id: ids.s1, level_id: ids.b2, display_id: 'B2-S1', category: 'Station', device: 'PI1002', room_location: 'Elevator Lobby B' });
    await g.create('device', { id: ids.d1, level_id: ids.b2, display_id: 'B2-D1', category: 'Sensor', device: 'P-DOC-C-LR', room_location: 'Elevator Lobby B' });
    await g.create('device', { id: ids.s2, level_id: ids.b1, display_id: 'B1-S1', category: 'Station', device: 'PI1104', room_location: 'Corridor' });
    await g.create('placeholder', { id: ids.bus, project_id: PROJECT, label: 'Stations & Sensors', kind: 'station_bus' });
  });
  // B2's NSPS takes B2's stations and B1's (the riser's landing on the Tower; picked here)
  await setUnisonHost(editor, store, ids.b2, ids.nsps);
  await setUnisonHost(editor, store, ids.b1, ids.nsps);
  const engine = engineFor(store, PROJECT, ME);
  await engine.run();
  const drafts = await store.list<Record<string, unknown>>('proposal', { where: `project_id = ? AND rule_id = 'R2e' AND state = 'proposed'`, params: [PROJECT] });
  for (const p of drafts) await engine.decide(String(p.id), { kind: 'accept' });
  await engine.run();
  return { store, editor, engine, ids, drafted: drafts.length };
}

describe('Unison on the screens (T208, D314)', () => {
  it('a station\'s card lists its own run; the host\'s card its one generic row, not the stations landing on it', async () => {
    const { store, ids, drafted } = await tower();
    expect(drafted).toBe(4); // three stations and sensors, one generic row for the one host
    const station = (await loadDeviceCard(store, ids.s1))!;
    expect(station.connections.map((c) => [c.cable, c.to, c.singleRow, c.jump?.label ?? null])).toEqual([['U', 'P-NSPS-D', true, 'B2-03']]);
    expect(station.drafts.filter((d) => d.ruleId === 'R2e')).toEqual([]);
    const far = (await loadDeviceCard(store, ids.s2))!;
    expect(far.connections.map((c) => [c.cable, c.to])).toEqual([['U', 'Level B2 P-NSPS-D']]);
    // the host holds four U ends in the data (three far ends and its own row); its card lists one
    const ends = await store.list<Record<string, unknown>>('cable_end', { where: 'device_id = ?', params: [ids.nsps] });
    expect(ends.map((e) => e.side).sort()).toEqual(['A', 'B', 'B', 'B']);
    const host = (await loadDeviceCard(store, ids.nsps))!;
    expect(host.connections.map((c) => [c.cable, c.to, c.singleRow, c.jump])).toEqual([['U', 'Stations & Sensors', true, null]]);
    // the connection opens from the station with both ends, the far one the host
    const own = (await loadCableEnds(store, station.connections[0]!.id))!;
    expect(own).toMatchObject({ code: 'U', singleRow: true });
    expect(own.ends.map((e) => e?.fromText)).toEqual(['PI1002 S1 - Elevator Lobby B', 'P-NSPS-D']);
  });

  it('the level\'s list and the cable view: one row per station, sensor and host', async () => {
    const { store, ids } = await tower();
    const plan = (await loadLevelPlan(store, ids.b2))!;
    const lists = await loadLevelLists(store, PROJECT, ids.b2, plan.level.code, plan.devices, {});
    // B2: its station, its sensor and the NSPS's generic row; B1's station lands here but is B1's row
    expect(lists.connections.map((c) => c.title).sort()).toEqual([
      'U · P-DOC-C-LR D1 - Elevator Lobby B → P-NSPS-D',
      'U · P-NSPS-D → Stations & Sensors',
      'U · PI1002 S1 - Elevator Lobby B → P-NSPS-D',
    ]);
    const b1 = (await loadLevelPlan(store, ids.b1))!;
    const onB1 = await loadLevelLists(store, PROJECT, ids.b1, b1.level.code, b1.devices, {});
    expect(onB1.connections.map((c) => [c.title, c.farDeviceId])).toEqual([['U · PI1104 S1 - Corridor → Level B2 P-NSPS-D', ids.nsps]]);
    // the cable view: Unison is its own group, one row per cable
    const groups = groupCables(await loadCables(store, PROJECT), 'vertical');
    expect(groups.map((g) => [g.title, g.rows.length])).toEqual([['Unison: stations, sensors and their hosts', 4]]);
  });
});
