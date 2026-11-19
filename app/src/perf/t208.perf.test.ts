/**
 * T208 — the rules run at tower scale with one Unison connection per station and sensor
 * (D314). A synthetic tower over better-sqlite3 (the JS-side floor: `docs/perf/t131.md` says
 * what the iPad adds): `T208_LEVELS` levels (default 40), on each an NSPS that hosts the level
 * (its riser landing: the NSPS is placed from the host draft that carries `source_ref.unison`)
 * and `T208_PER_LEVEL` stations and sensors (default 45), beside the catalogue-size library
 * (1,132 types, T131). Measured:
 *
 *   1. the rules run that first sees the tower: one `U` draft per station and sensor, one
 *      generic row per host (proposal rows written);
 *   2. a quiet run with every draft open;
 *   3. a quiet run once every draft is accepted — a cable and two ends per station;
 *   4. R2e alone and the whole rule set over that snapshot (pure `evaluate`, nothing written),
 *      and the rule set without R2e, for what the rule itself costs.
 *
 * The ceilings are loose and only catch an order-of-magnitude regression; the printed table is
 * the measurement (`docs/perf/t208.md`).
 */

import { LIBRARY_STREAM, Store, uuidv7, type Op } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { R2e, RULES, RuleEngine, evaluate, indexSnapshot } from '@field-survey/rules';
import { describe, expect, it } from 'vitest';

const ME = '0199e000-0000-7000-8000-00000000c0de';
const SERVER_INSTALL = '00000000-0000-5000-8000-00000000f1e1';
const NOW = '2026-11-18T12:00:00.000Z';
const PROJECT = uuidv7();
const LEVELS = Number(process.env.T208_LEVELS ?? 40);
const PER_LEVEL = Number(process.env.T208_PER_LEVEL ?? 45);
const LIBRARY_SIZE = Number(process.env.T208_LIBRARY ?? 1132);

let seq = 0;
const op = (project_id: string, entity_kind: Op['entity_kind'], entity_id: string, payload: Record<string, unknown>): Op => ({
  op_id: uuidv7(), project_id, user_id: ME, install_id: SERVER_INSTALL, client_ts: NOW, server_seq: ++seq, server_ts: NOW,
  entity_kind, entity_id, kind: 'create', payload, change_type: 'Master edit', reason: 'T208 perf', state: 'applied',
});

/** A library of the catalogue's size (T131), with the station, sensor and NSPS types the tower's devices name. */
function libraryOps(): Op[] {
  const ops: Op[] = [];
  const type = (model: string, category: string, extra: Record<string, unknown> = {}) =>
    ops.push(op(LIBRARY_STREAM, 'library_type', uuidv7(), { project_id: null, model, aliases: [`${model}-A`, `${model}-B`], category, state: 'accepted', default_cables: [], optional_cables: [], optional_accessories: [], ...extra }));
  type('PI1002', 'Station', { default_cables: [{ code: 'U' }] });
  type('P-DOC-C-LR', 'Sensor', { default_cables: [{ code: 'U' }] });
  type('P-NSPS-D-KIT', 'Equipment', { role: 'nsps', default_cables: [{ code: '120V', single_row: true, qty: 1 }] });
  for (let i = ops.length; i < LIBRARY_SIZE; i++) type(`T208-${i.toString(36).toUpperCase()}`, i % 3 ? 'Equipment' : 'Power Distribution', { default_cables: i % 2 ? [{ code: 'X' }, { code: 'N' }] : [] });
  return ops;
}

function towerOps(): Op[] {
  const ops: Op[] = [op(PROJECT, 'project', PROJECT, { name: 'T208 tower' })];
  ops.push(op(PROJECT, 'placeholder', uuidv7(), { project_id: PROJECT, label: 'Stations & Sensors', kind: 'station_bus' }));
  ops.push(op(PROJECT, 'placeholder', uuidv7(), { project_id: PROJECT, label: '120v Power', kind: 'power' }));
  for (let l = 0; l < LEVELS; l++) {
    const level = uuidv7();
    const code = String(l + 1).padStart(2, '0');
    ops.push(op(PROJECT, 'numbering_group', `${level.slice(0, -1)}0`, { project_id: PROJECT, label: code }));
    ops.push(op(PROJECT, 'level', level, { project_id: PROJECT, level: code, floor_order: l + 1, numbering_group_id: `${level.slice(0, -1)}0`, in_scope: true, surveyed: '2026-11-17' }));
    // the riser's host draft with the level's landing (T211), and the NSPS placed from it
    const draft = uuidv7();
    ops.push(op(PROJECT, 'draft_device', draft, { project_id: PROJECT, level_id: level, model: 'P-NSPS-D-KIT', category: 'Equipment', role: 'nsps', qty: 1, state: 'accepted', placed: true, source_ref: { kind: 'riser_symbol', page: 1, bbox: [10, 10 + l, 20, 10], unison: [{ kind: 'riser_unison', level_code: code, level_id: level, chips: 1, lines: [] }] } }));
    ops.push(op(PROJECT, 'device', uuidv7(), { level_id: level, display_id: `${code}-01`, category: 'Equipment', device: 'P-NSPS-D-KIT', baseline_ref_id: draft, origin: 'baseline' }));
    for (let i = 0; i < PER_LEVEL; i++) {
      const station = i % 2 === 0;
      ops.push(op(PROJECT, 'device', uuidv7(), {
        level_id: level, display_id: `${code}-${station ? 'S' : 'D'}${Math.floor(i / 2) + 1}`, category: station ? 'Station' : 'Sensor', device: station ? 'PI1002' : 'P-DOC-C-LR',
        room_location: `Corridor XX${code}-C0${i % 9}`, origin: 'baseline', neuron_id: null,
      }));
    }
  }
  return ops;
}

async function timed<T>(fn: () => T | Promise<T>): Promise<{ ms: number; value: T }> {
  const t = performance.now();
  const value = await fn();
  return { ms: performance.now() - t, value };
}

describe('T208 — the rules run with one Unison connection per station and sensor', () => {
  it('a tower of stations and sensors: the first run, quiet runs before and after accepting, and what R2e costs', async () => {
    const store = await Store.open(new BetterSqliteDriver(), { installId: '0199e000-0000-7000-8000-000000000208', search: 'like' });
    const apply = async (ops: Op[]) => {
      for (let i = 0; i < ops.length; i += 500) await store.applyRemoteMany(ops.slice(i, i + 500));
    };
    await apply(libraryOps());
    const tower = towerOps();
    await apply(tower);
    const stations = LEVELS * PER_LEVEL;
    const engine = new RuleEngine(store, { projectId: PROJECT, userId: ME, rules: RULES, now: () => NOW });

    const first = await timed(() => engine.run());
    expect(first.value.problems).toBe(0);
    const open = async () => store.list<Record<string, unknown>>('proposal', { where: `project_id = ? AND rule_id = 'R2e' AND state = 'proposed'`, params: [PROJECT] });
    const drafts = await open();
    expect(drafts.filter((p) => p.discriminator === 'U')).toHaveLength(stations);
    expect(drafts.filter((p) => p.discriminator === 'bus')).toHaveLength(LEVELS);
    expect(await store.list('finding', { where: `project_id = ? AND lint_id = 'lint.unison_host'`, params: [PROJECT] })).toEqual([]);
    const quietOpen = await timed(() => engine.run());
    expect(quietOpen.value.ops).toBe(0);

    // every draft accepted: a cable and two ends per station and sensor, one generic row per host
    const accept = await timed(async () => {
      for (const p of drafts) await engine.decide(String(p.id), { kind: 'accept' });
    });
    const after = await timed(() => engine.run());
    expect(await open()).toEqual([]);
    const cables = await store.db.query<{ n: number }>(`SELECT count(*) AS n FROM cable WHERE project_id = ? AND cable = 'U' AND single_row = 1`, [PROJECT]);
    expect(cables[0]!.n).toBe(stations + LEVELS);
    const quietAccepted = await timed(() => engine.run());
    expect(quietAccepted.value.ops).toBe(0);

    // the pure half over the accepted tower: the snapshot, R2e alone, the rule set with and without it
    const load = await timed(() => engine.loadSnapshot());
    const snap = load.value;
    const best = async (rules: typeof RULES) => {
      let ms = Infinity;
      for (let i = 0; i < 5; i++) ms = Math.min(ms, (await timed(() => evaluate(snap, rules, indexSnapshot(snap), { now: NOW }))).ms);
      return ms;
    };
    const only = await best([R2e]);
    const all = await best(RULES);
    const without = await best(RULES.filter((r) => r.id !== 'R2e'));

    const row = (label: string, ms: number, note = '') => `| ${label} | ${ms.toFixed(0)} ms | ${note} |`;
    console.log(
      [
        `T208 tower: ${LEVELS} levels × ${PER_LEVEL} stations and sensors = ${stations} devices + ${LEVELS} hosts; library ${LIBRARY_SIZE} types; ${tower.length} ops`,
        '| Step | Time | Note |',
        '|---|---|---|',
        row('First rules run', first.ms, `${first.value.ops} ops: ${drafts.length} Unison drafts among them`),
        row('Quiet run, every draft open', quietOpen.ms),
        row(`Accept all ${drafts.length} drafts (one by one)`, accept.ms, `${(accept.ms / drafts.length).toFixed(1)} ms each`),
        row('Rules run after the accepts', after.ms, `${after.value.ops} ops`),
        row('Quiet run, every connection made', quietAccepted.ms),
        row('loadSnapshot', load.ms, `${snap.devices.length} devices, ${snap.cables.length} cables, ${snap.cableEnds.length} ends, ${snap.proposals.length} proposals`),
        row('evaluate: R2e alone', only),
        row('evaluate: every rule', all),
        row('evaluate: every rule but R2e', without),
      ].join('\n'),
    );
    // order-of-magnitude ceilings only
    expect(only).toBeLessThan(500);
    expect(quietAccepted.ms).toBeLessThan(5000);
  }, 120_000);
});
