/**
 * Draft review (T44, Phase 3 §3.3, D193): the read model over BOM / riser / hand-entered drafts
 * (levels incl. the pool and floors the project lacks, sources and crop boxes, the choices Accept
 * needs, the mismatch list, filters, bulk) and the edits (Accept / Edit / Reject / Reopen, Accept
 * all ≥ 0.9, Promote, hand drafts, cable endpoints, Confirm endpoint, the cable made with one
 * placed end and its draft end linked on placement (D235), the link to a cable the baseline already has).
 */

import { Editor, LIBRARY_STREAM, Store, uuidv7, type Op } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { CABLE_CODES, setRuleParam } from '@field-survey/rules';
import { describe, expect, it } from 'vitest';

import {
  acceptAll,
  acceptCable,
  acceptDevice,
  addCableDraft,
  addDeviceDraft,
  cableBlockers,
  cableDraftFields,
  cablePayload,
  commitWaitingCables,
  deviceBlockers,
  editDevice,
  endInputLabel,
  endOrDraft,
  excludedKey,
  foldAccessory,
  foldBlockers,
  libraryRow,
  panicOrder,
  makeEnds,
  promoteExcluded,
  readyCables,
  realEnd,
  rejectDraft,
  reopenDraft,
  setCableCode,
  setEndpoint,
  setUnisonHost,
  DraftError,
} from './actions';
import { draftEndLabel } from '../cables/draftEnds';
import { loadCables } from '../cables/model';
import { setEndPlaceholder, setEndStatus } from '../ends/actions';
import { loadCableEnds } from '../ends/model';
import { loadLevelLists } from '../plan/lists';
import { typeForDraft, type DeviceType } from '../library/neuron';
import { setDeviceUnisonHost } from '../card/actions';
import { loadDeviceCard } from '../card/model';
import { loadLockTable } from '../setup/lock';
import { loadDashboard } from '../dashboard/model';
import { engineFor } from '../rules/engine';
import { batchFor, cropUrl, excludedLines, extractionLine, promotedKeys, riserBlobFor, type Batch } from './api';
import {
  POOL,
  bulkCables,
  bulkDevices,
  cableEnds,
  cablesOn,
  cropBox,
  deviceForDraft,
  deviceNeeds,
  devicesOn,
  draftRole,
  endpointChoices,
  endpointOptions,
  flaggedDraftCounts,
  hostOn,
  hostSuggestions,
  hostText,
  isChoiceConflict,
  landingText,
  landingsOn,
  levelCounts,
  levelKeyOf,
  loadDraftReview,
  matchChoices,
  mismatchList,
  openDraftLike,
  otherLevelText,
  sourcesOf,
  splitLevelCodes,
  srcBadge,
  withChosen,
} from './model';

const PROJECT = uuidv7();
const ME = uuidv7();
let clock = 1_760_800_000_000;
const now = () => new Date((clock += 1000)).toISOString();

/** `unjoined`: 06M on its own numbering group and not a split of 06 (New project with no picks, T172). */
async function setup(opts: { unjoined?: boolean } = {}) {
  const store = await Store.open(new BetterSqliteDriver(), { installId: uuidv7(), search: 'like' });
  const editor = new Editor(store, { projectId: PROJECT, userId: ME, now });
  const ids = {
    l01: uuidv7(), l02: uuidv7(), l06: uuidv7(), l06m: uuidv7(),
    panel: uuidv7(), rack: uuidv7(), canyon: uuidv7(), lvl9: uuidv7(),
    bom: uuidv7(), riser: uuidv7(),
    dA: uuidv7(), dB: uuidv7(), dC: uuidv7(), dD: uuidv7(), dE: uuidv7(), dF: uuidv7(), dG: uuidv7(), dH: uuidv7(), dRack: uuidv7(),
    c1: uuidv7(), c2: uuidv7(), c3: uuidv7(), c4: uuidv7(), fiber: uuidv7(), review: uuidv7(),
  };
  const ops: Op[] = [];
  let seq = 0;
  const create = (entity_kind: Op['entity_kind'], payload: Record<string, unknown>) => {
    const { id, ...rest } = payload;
    const ts = now();
    ops.push({ op_id: uuidv7(), project_id: PROJECT, user_id: ME, install_id: 'server', client_ts: ts, server_seq: ++seq, server_ts: ts, entity_kind, entity_id: String(id), kind: 'create', payload: rest, change_type: 'Master edit', reason: 'seed', state: 'applied' } as Op);
  };
  const g06 = uuidv7();
  create('project', { id: PROJECT, name: 'Tower' });
  create('level', { id: ids.l01, project_id: PROJECT, level: '01', floor_order: 1, numbering_group_id: uuidv7(), in_scope: true });
  create('level', { id: ids.l02, project_id: PROJECT, level: '02', floor_order: 2, numbering_group_id: uuidv7(), in_scope: true });
  create('level', { id: ids.l06, project_id: PROJECT, level: '06', floor_order: 3, numbering_group_id: g06, in_scope: true });
  create('level', { id: ids.l06m, project_id: PROJECT, level: '06M', floor_order: 4, numbering_group_id: opts.unjoined ? uuidv7() : g06, in_scope: true, split_of_id: opts.unjoined ? null : ids.l06 });
  // the master's devices on 06M (D30)
  create('device', { id: ids.panel, level_id: ids.l06m, display_id: '06M-04', category: 'Relay panel', device: 'ERP48', panel_name: 'CT06LCPA' });
  create('device', { id: ids.rack, level_id: ids.l06m, display_id: '06M-01', category: 'Equipment rack', device: 'Equipment Rack 18U' });
  create('placeholder', { id: ids.canyon, project_id: PROJECT, label: 'B3A Canyon', kind: 'fixture_run' });
  create('placeholder', { id: ids.lvl9, project_id: PROJECT, label: 'Level 09', kind: 'level_not_in_scope' });
  // and a fibre cable the baseline already has, rack ↔ panel
  const fe = [uuidv7(), uuidv7()];
  create('cable', { id: ids.fiber, project_id: PROJECT, cable: 'F', qty: 1, origin: 'import', end_a_id: fe[0], end_b_id: fe[1] });
  create('cable_end', { id: fe[0], cable_id: ids.fiber, side: 'A', endpoint_kind: 'device', device_id: ids.rack, level_id: ids.l06m });
  create('cable_end', { id: fe[1], cable_id: ids.fiber, side: 'B', endpoint_kind: 'device', device_id: ids.panel, level_id: ids.l06m });

  const bomRef = (page: number, line: number, extra: Record<string, unknown> = {}) => ({ kind: 'bom_line', file: 'BOM.pdf', job: '15076538', page, line, bbox: [10, 20, 300, 32], venue: 'Level 1', ...extra });
  const riserRef = (bbox: number[], extra: Record<string, unknown> = {}) => ({ kind: 'riser_symbol', file: 'riser.pdf', page: 1, sheet: '001', band: 'p1c0b3', bbox, ...extra });
  const dd = (id: string, f: Record<string, unknown>) => create('draft_device', { id, project_id: PROJECT, state: 'proposed', ...f });
  dd(ids.dA, { import_batch_id: ids.bom, level_id: ids.l01, model: 'PI1002', category: 'Station', qty: 12, confidence: 0.95, level_basis: 'venue', extraction: 'text', source_ref: bomRef(1, 12, { level_code: '01' }) });
  dd(ids.dB, { import_batch_id: ids.bom, level_id: ids.l01, model: 'P-DOC-C-SR', candidates: ['P-DOC-C-SR', 'P-DOC-C-LR'], category: 'Sensor', qty: 13, confidence: 0.95, conflicts: ['model:SR/LR'], level_basis: 'venue', source_ref: bomRef(1, 14) });
  dd(ids.dC, { import_batch_id: ids.bom, level_id: ids.l01, model: 'PI1004', category: 'Station', qty: 1, confidence: 0.95, conflicts: ['qty:bom≠riser'], level_basis: 'venue', source_ref: bomRef(1, 15, { riser: riserRef([100, 200, 30, 20], { qty: 2, level_code: '01' }) }) });
  dd(ids.dD, { import_batch_id: ids.riser, level_id: ids.l06m, model: 'ERP48-FT-481P', name: 'CT06LCPA', category: 'Relay panel', qty: 1, confidence: 0.9, level_basis: 'riser_band', extraction: 'text', source_ref: riserRef([50, 60, 40, 30], { level_code: '06M' }) });
  dd(ids.dRack, { import_batch_id: ids.riser, level_id: ids.l06m, model: 'ERN4-RM-120', name: 'Equipment Rack 18U', category: 'Equipment rack', qty: 1, confidence: 0.9, level_basis: 'riser_band', source_ref: riserRef([150, 60, 40, 30]) });
  dd(ids.dE, { import_batch_id: ids.riser, level_id: ids.l02, model: 'UFMP4', category: 'Foundry panel', qty: 1, confidence: 0.9, level_basis: 'riser_band', source_ref: riserRef([50, 300, 30, 20]) });
  dd(ids.dF, { import_batch_id: ids.bom, level_id: null, model: 'EBDK', category: 'EBDK', qty: 15, confidence: 0.475, level_basis: 'pooled_venue', source_ref: bomRef(2, 3, { venue: 'Level B2 - 12' }) });
  dd(ids.dG, { import_batch_id: ids.riser, level_id: null, model: 'PI1002', category: 'Station', qty: 8, confidence: 0.85, level_basis: 'level_not_in_project', source_ref: riserRef([50, 900, 30, 20], { level_code: '09' }) });
  dd(ids.dH, { import_batch_id: ids.bom, level_id: ids.l06, model: 'ERP24-FT-241P', category: 'Relay panel', qty: 1, confidence: 0.95, conflicts: ['level:06/06M'], level_basis: 'venue', source_ref: bomRef(3, 4, { venue: 'FLOOR 6' }) });
  create('review_item', { id: ids.review, project_id: PROJECT, level_id: ids.l01, kind: 'source_conflict', subject: { entity_kind: 'draft_device', entity_id: ids.dC, field: 'qty' }, candidates: [{ side: 'riser', value: 2 }, { side: 'bom', value: 1 }, { side: 'master', value: 1 }], state: 'open' });

  const bubble = (bbox: number[]) => ({ kind: 'riser_bubble', file: 'riser.pdf', page: 1, sheet: '001', band: 'p1c0b3', bbox, bubble: 'X', level_code: '06M' });
  const dc = (id: string, f: Record<string, unknown>) => create('draft_cable', { id, project_id: PROJECT, import_batch_id: ids.riser, qty: 1, origin: 'riser', state: 'proposed', level_basis: 'riser_band', ...f });
  // 06M panel → 02 UFMP4 (both draft devices; the UFMP4 is not placed yet)
  dc(ids.c1, { level_id: ids.l06m, to_level_id: ids.l02, code: 'X', from_label: 'CT06LCPA', to_label: 'UFMP4 Level 02', confidence: 0.85, source_ref: bubble([80, 90, 12, 12]),
    candidates: [{ side: 'from', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.9 }, { side: 'to', kind: 'draft_device', id: ids.dE, label: 'UFMP4', confidence: 0.85 }] });
  // rack output to a fixture run (labelled beside the bubble: 0.9)
  dc(ids.c2, { level_id: ids.l06m, code: 'X', from_label: 'Equipment Rack 18U', to_label: 'DMX TO B3A CANYON', confidence: 0.9, source_ref: bubble([170, 95, 12, 12]),
    candidates: [{ side: 'from', kind: 'draft_device', id: ids.dRack, label: 'Equipment Rack 18U', confidence: 0.9 }, { side: 'to', kind: 'placeholder', id: ids.canyon, label: 'B3A Canyon', confidence: 0.9 }] });
  // network from the panel, far end unresolved
  dc(ids.c3, { level_id: ids.l06m, code: 'N', from_label: 'CT06LCPA', to_label: null, confidence: 0.4, conflicts: ['endpoint:unresolved'], source_ref: bubble([80, 120, 12, 12]),
    candidates: [{ side: 'from', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.9 }] });
  // the fibre run the baseline already has
  dc(ids.c4, { level_id: ids.l06m, code: 'F', from_label: 'Equipment Rack 18U', to_label: 'CT06LCPA', confidence: 0.8, source_ref: bubble([160, 120, 12, 12]),
    candidates: [{ side: 'from', kind: 'draft_device', id: ids.dRack, label: 'Equipment Rack 18U', confidence: 0.9 }, { side: 'to', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.8 }] });
  for (const r of await store.applyRemoteMany(ops)) if (r.outcome !== 'applied') throw new Error(`seed op ${r.outcome}`);
  return { store, editor, ids };
}

const row = <T extends { id: string }>(rows: T[], id: string): T => {
  const r = rows.find((x) => x.id === id);
  if (!r) throw new Error(`no row ${id}`);
  return r;
};

describe('draft review read model (T44)', () => {
  it('lists drafts per level, the pool and floors the project lacks, with counts', async () => {
    const { store, ids } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    expect(data.levels.map((l) => [l.code, l.devices, l.cables])).toEqual([
      ['01', 3, 0],
      ['02', 1, 1], // c1, 06M → 02's UFMP4, is listed on its far end's level too (T211)
      ['06', 1, 0],
      ['06M', 2, 4],
      ['Pool', 1, 0],
      ['09', 1, 0],
    ]);
    expect(data.levels.find((l) => l.key === POOL)!.title).toBe('Pool (no level)');
    expect(data.levels.find((l) => l.key === 'code:09')!.title).toBe('09 (not in the project)');
    expect(levelCounts(data, ids.l01)).toEqual({ devices: 3, cables: 0, review: 2, bulk: 1 });
    expect(levelCounts(data, ids.l06m)).toMatchObject({ devices: 2, cables: 4, review: 1 });
  });

  it('reads sources, crop boxes and the Src badge', async () => {
    const { store, ids } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    const c = row(data.devices, ids.dC);
    expect(c.src).toBe('R+B');
    expect(c.sources.map((s) => [s.kind, s.label, s.page, s.bbox, s.batchId])).toEqual([
      ['bom', 'BOM p.1 line 15 (job 15076538)', 1, [10, 20, 290, 12], ids.bom],
      ['riser', 'Riser 001 · level 01', 1, [100, 200, 30, 20], null],
    ]);
    expect(row(data.devices, ids.dA).src).toBe('B');
    expect(row(data.devices, ids.dD).src).toBe('R');
    expect(cropBox({ kind: 'bom_line', bbox: [10, 20, 5, 32] })).toBeNull();
    expect(cropBox({ kind: 'riser_bubble', bbox: [1, 2, 3, 4] })).toEqual([1, 2, 3, 4]);
    expect(srcBadge(null, 'manual')).toBe('hand');
    expect(srcBadge({ kind: 'bom_line', promoted: true }, 'manual')).toBe('BOM↑');
    // a riser draft drawing down a pooled BOM line shows that line's crop too
    const pooled = sourcesOf({ kind: 'riser_symbol', file: 'riser.pdf', page: 1, bbox: [1, 1, 2, 2], bom: { draft_id: ids.dF, page: 2, line: 3, venue: 'Level B2 - 12', qty: 15 } }, ids.riser, new Map([[ids.dF, { kind: 'bom_line', file: 'BOM.pdf', page: 2, line: 3, bbox: [5, 5, 50, 15] }]]));
    expect(pooled.map((s) => s.label)).toEqual(['Riser p.1', 'BOM p.2 line 3 · Level B2 - 12 (pooled)']);
  });

  it('works out the choices Accept needs (D28) and the mismatch list', async () => {
    const { store, ids } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    expect(row(data.devices, ids.dB).needs).toEqual({ model: { options: ['P-DOC-C-SR', 'P-DOC-C-LR'] } });
    expect(row(data.devices, ids.dC).needs).toEqual({ qty: { bom: 1, riser: 2 } });
    expect(row(data.devices, ids.dC).reviewItemId).toBe(ids.review);
    expect(row(data.devices, ids.dH).needs).toEqual({ level: { options: [{ id: ids.l06, code: '06' }, { id: ids.l06m, code: '06M' }] } });
    expect(row(data.devices, ids.dA).needs).toEqual({});
    expect(row(data.devices, ids.dF).flagged).toBe(true);
    expect(row(data.devices, ids.dD).onLevel).toBe(0); // the master's panel is "ERP48", the draft's model its full name
    expect(mismatchList(data, ids.l01).map((m) => m.text)).toEqual(['SR or LR? P-DOC-C-SR / P-DOC-C-LR — pick one', 'BOM qty 1 ≠ riser 2 (PI1004)']);
    expect(mismatchList(data, ids.l06).map((m) => m.text)).toEqual(['ERP24-FT-241P: on 06 or 06M? — pick the level']);
    expect(mismatchList(data, ids.l06m).map((m) => m.text)).toEqual(['N from CT06LCPA: far end not found — pick it']);
  });

  it('offers 06 or 06M by the codes the server flags, when 06M is not a split of 06 (T172)', async () => {
    const { store, editor, ids } = await setup({ unjoined: true });
    let data = await loadDraftReview(store, PROJECT);
    expect(row(data.devices, ids.dH).needs).toEqual({ level: { options: [{ id: ids.l06, code: '06' }, { id: ids.l06m, code: '06M' }] } });
    expect(mismatchList(data, ids.l06).map((m) => m.text)).toEqual(['ERP24-FT-241P: on 06 or 06M? — pick the level']);
    expect(deviceBlockers(row(data.devices, ids.dH))).toEqual(['Pick the level: 06 or 06M.']);
    await acceptDevice(editor, row(data.devices, ids.dH), { levelId: ids.l06m });
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.devices, ids.dH)).toMatchObject({ levelId: ids.l06m, state: 'edited' });
  });

  it('reads any split-floor flag, not only 06/06M (T172)', () => {
    expect(splitLevelCodes('level:06/06M')).toEqual(['06', '06M']);
    expect(splitLevelCodes('level:02/02M')).toEqual(['02', '02M']);
    expect(splitLevelCodes('level:none')).toBeNull();
    expect(splitLevelCodes('qty:bom≠riser')).toBeNull();
    expect(isChoiceConflict('level:02/02M')).toBe(true);
    expect(isChoiceConflict('qty:bom≠riser')).toBe(true);
    expect(isChoiceConflict('source:riser_only')).toBe(false);
    const levels = [
      { id: 'a', code: '01', splitOfId: null },
      { id: 'b', code: '02', splitOfId: null },
      { id: 'c', code: '02M', splitOfId: null },
      { id: 'd', code: '03', splitOfId: null },
    ];
    const d = { candidates: [], conflicts: ['level:02/02M'], qty: 1, category: 'Power Distribution', sourceRef: null, levelId: 'b' };
    expect(deviceNeeds(d, levels)).toEqual({ level: { options: [{ id: 'b', code: '02' }, { id: 'c', code: '02M' }] } });
    // joined by Split of and flagged: the same two, once each
    const joined = levels.map((l) => (l.id === 'c' ? { ...l, splitOfId: 'b' } : l));
    expect(deviceNeeds(d, joined)).toEqual({ level: { options: [{ id: 'b', code: '02' }, { id: 'c', code: '02M' }] } });
    // a flag naming a level the project no longer has: nothing to pick
    expect(deviceNeeds({ ...d, conflicts: ['level:03/03M'], levelId: 'd' }, levels)).toEqual({});
  });

  it('drops a device mismatch once the draft is settled, and the N line once an N cable draft reaches it (T133)', async () => {
    const { store, editor, ids } = await setup();
    const MASTER = { change_type: 'Master edit', reason: 'test' } as const;
    const texts = async (key: string) => mismatchList(await loadDraftReview(store, PROJECT), key).map((m) => m.text);
    // accepted with its SR/LR pick, edited with its quantity: neither asks again
    const data = await loadDraftReview(store, PROJECT);
    await acceptDevice(editor, row(data.devices, ids.dB), { model: 'P-DOC-C-LR' });
    await editDevice(editor, row(data.devices, ids.dC), { qty: 2 });
    expect(await texts(ids.l01)).toEqual([]);
    expect(row((await loadDraftReview(store, PROJECT)).devices, ids.dB).conflicts).toEqual(['model:SR/LR']); // kept on the draft
    // reopened, it asks again
    await reopenDraft(editor, 'device', row((await loadDraftReview(store, PROJECT)).devices, ids.dB));
    expect(await texts(ids.l01)).toEqual(['SR or LR? P-DOC-C-SR / P-DOC-C-LR — pick one']);

    // an NSPS the riser draws no network run to
    const nsps = (await editor.create('draft_device', { project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l02, model: 'P-NSPS-D', category: 'Equipment', qty: 1, confidence: 0.9, conflicts: ['network:no_N_run'], level_basis: 'riser_band', state: 'proposed' }, MASTER)).id;
    expect(await texts(ids.l02)).toEqual(['No network (N) run drawn to P-NSPS-D on the riser']);
    // an X cable to it does not answer it
    const toNsps = (code: string, state = 'proposed') =>
      editor.create('draft_cable', { project_id: PROJECT, level_id: ids.l02, code, qty: 1, origin: 'manual', state, candidates: [{ side: 'from', kind: 'draft_device', id: ids.dE, label: 'UFMP4' }, { side: 'to', kind: 'draft_device', id: nsps, label: 'P-NSPS-D' }] }, MASTER);
    await toNsps('X');
    expect(await texts(ids.l02)).toEqual(['No network (N) run drawn to P-NSPS-D on the riser']);
    // a rejected N cable does not either; one proposed (or accepted) does
    await toNsps('N', 'rejected');
    expect(await texts(ids.l02)).toEqual(['No network (N) run drawn to P-NSPS-D on the riser']);
    const n = (await toNsps('N')).id;
    expect(await texts(ids.l02)).toEqual([]);
    await editor.setField('draft_cable', n, 'state', 'accepted', MASTER);
    expect(await texts(ids.l02)).toEqual([]);
    // and comes back when that N line is rejected
    await editor.setField('draft_cable', n, 'state', 'rejected', MASTER);
    expect(await texts(ids.l02)).toEqual(['No network (N) run drawn to P-NSPS-D on the riser']);
  });

  it('filters and sorts rows, and picks what Accept all takes', async () => {
    const { store, ids } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    // equal confidence → by model
    expect(devicesOn(data, ids.l01, 'open').map((d) => d.model)).toEqual(['P-DOC-C-SR', 'PI1002', 'PI1004']);
    expect(devicesOn(data, ids.l01, 'review').map((d) => d.model).sort()).toEqual(['P-DOC-C-SR', 'PI1004']);
    expect(devicesOn(data, ids.l01, 'conflict')).toHaveLength(2);
    expect(devicesOn(data, POOL, 'all').map((d) => d.model)).toEqual(['EBDK']);
    expect(devicesOn(data, 'code:09', 'all').map((d) => d.levelCode)).toEqual(['09']);
    expect(bulkDevices(data, ids.l01).map((d) => d.id)).toEqual([ids.dA]);
    expect(bulkCables(data, ids.l06m).map((c) => c.id)).toEqual([ids.c2]);
    // cables: lowest confidence first
    expect(cablesOn(data, ids.l06m, 'all').map((c) => c.code)).toEqual(['N', 'F', 'X', 'X']);
  });

  it('resolves endpoints: candidates, the device a draft has become, options best first', async () => {
    const { store, ids } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    const c1 = row(data.cables, ids.c1);
    expect(c1.ends.from).toMatchObject({ kind: 'draft_device', id: ids.dD });
    expect(c1.chosen).toEqual({ from: false, to: false });
    expect(deviceForDraft(data, row(data.devices, ids.dD))?.id).toBe(ids.panel); // same panel tag
    expect(deviceForDraft(data, row(data.devices, ids.dRack))?.id).toBe(ids.rack); // the only rack, qty 1
    expect(deviceForDraft(data, row(data.devices, ids.dE))).toBeNull(); // nothing on 02 yet
    const opts = endpointOptions(data, c1, 'from');
    expect(opts[0]).toMatchObject({ kind: 'device', id: ids.panel, label: '06M-04 CT06LCPA (in the baseline)' });
    expect(opts[1]).toMatchObject({ kind: 'draft_device', id: ids.dD });
    expect(opts.some((o) => o.kind === 'placeholder' && o.label === 'B3A Canyon')).toBe(true);
    expect(endpointOptions(data, c1, 'to', 'canyon').map((o) => o.label)).toEqual(['B3A Canyon']);
    const c3 = row(data.cables, ids.c3);
    expect(c3.ends.to).toBeNull();
    expect(cableBlockers(c3)).toEqual(['Pick the To end.']);
    // choosing keeps the other candidates, adds a hand pick, and clears it again
    const picked = withChosen([{ side: 'to', kind: 'placeholder', id: 'p1', label: 'A' }, { side: 'to', kind: 'placeholder', id: 'p2', label: 'B' }], 'to', { kind: 'device', id: 'd9', label: 'X', levelId: null });
    expect(cableEnds(picked)).toMatchObject({ ends: { to: { id: 'd9' } }, chosen: { to: true }, handPicked: { to: true } });
    expect(cableEnds(picked).candidates.to.map((e) => e.id)).toEqual(['p1', 'p2']);
    expect(cableEnds(withChosen(picked, 'to', null)).ends.to).toBeNull();
  });

  it('labels an endpoint by what it is now, the riser’s text a note (T137)', async () => {
    const { store, editor, ids } = await setup();
    const MASTER = { change_type: 'Master edit', reason: 'test' } as const;
    const nsps = (await editor.create('draft_device', { project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l02, model: 'P-NSPS-D', category: 'Equipment', role: 'nsps', qty: 1, confidence: 0.9, level_basis: 'riser_band', state: 'proposed' }, MASTER)).id;
    const n = (await editor.create('draft_cable', {
      project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l02, code: 'N', qty: 1, origin: 'riser', state: 'proposed', from_label: 'UFMP4', to_label: 'PARADIGM P-NSPS-DIN',
      candidates: [{ side: 'from', kind: 'draft_device', id: ids.dE, label: 'UFMP4', confidence: 0.9 }, { side: 'to', kind: 'draft_device', id: nsps, label: 'PARADIGM P-NSPS-DIN', confidence: 0.8 }],
    }, MASTER)).id;
    let data = await loadDraftReview(store, PROJECT);
    const c = row(data.cables, n);
    // the draft by its model and level, the riser's text a note; one that says it already has none
    expect(c.ends.to).toMatchObject({ id: nsps, label: 'P-NSPS-D (draft, 02)', riser: 'PARADIGM P-NSPS-DIN' });
    expect(c.ends.from).toMatchObject({ label: 'UFMP4 (draft, 02)', riser: null });
    // a placed device by its ID and text, a placeholder by its label
    expect(row(data.cables, ids.c1).ends.from).toMatchObject({ label: 'ERP48-FT-481P CT06LCPA (draft, 06M)' });
    expect(endpointOptions(data, row(data.cables, ids.c1), 'from')[0]).toMatchObject({ label: '06M-04 CT06LCPA (in the baseline)' });
    expect(row(data.cables, ids.c2).ends.to).toMatchObject({ label: 'B3A Canyon', riser: null });
    // searching the model finds the candidate once, as the draft reads, and so does the riser's text
    for (const q of ['P-NSPS-D', 'NSPS-DIN']) expect(endpointOptions(data, c, 'to', q).filter((o) => o.id === nsps)).toEqual([expect.objectContaining({ kind: 'draft_device', label: 'P-NSPS-D (draft, 02)' })]);
    // picking it and confirming says the draft's label; the stored candidate keeps the riser's text
    const pick = endpointOptions(data, c, 'to', 'P-NSPS-D').find((o) => o.id === nsps)!;
    await setEndpoint(editor, store, n, 'to', pick);
    data = await loadDraftReview(store, PROJECT);
    const res = await acceptCable(editor, store, data, row(data.cables, n), { confirm: true });
    expect(res.ops.at(-1)).toMatchObject({ reason: 'Draft review: endpoint confirmed N UFMP4 (draft, 02) → P-NSPS-D (draft, 02)' });
    const stored = (await store.get<Record<string, unknown>>('draft_cable', n))!.candidates as Record<string, unknown>[];
    expect(stored.filter((v) => v.side === 'to')).toEqual([expect.objectContaining({ id: nsps, label: 'PARADIGM P-NSPS-DIN', chosen: true, confirmed: true })]);
  });
});

describe('draft review edits (T44)', () => {
  it('Accept waits for the choices, then records them and resolves the source conflict', async () => {
    const { store, editor, ids } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    expect(deviceBlockers(row(data.devices, ids.dB))).toEqual(['Pick the model: P-DOC-C-SR or P-DOC-C-LR.']);
    await expect(acceptDevice(editor, row(data.devices, ids.dB))).rejects.toThrow(DraftError);
    await acceptDevice(editor, row(data.devices, ids.dB), { model: 'P-DOC-C-LR' });
    await acceptDevice(editor, row(data.devices, ids.dC), { qty: 2 });
    await acceptDevice(editor, row(data.devices, ids.dH), { levelId: ids.l06m });
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.devices, ids.dB)).toMatchObject({ model: 'P-DOC-C-LR', state: 'edited' });
    expect(row(data.devices, ids.dC)).toMatchObject({ qty: 2, state: 'edited', reviewItemId: null });
    expect(row(data.devices, ids.dH)).toMatchObject({ levelId: ids.l06m, state: 'edited' });
    const item = await store.get<Record<string, unknown>>('review_item', ids.review);
    expect(item).toMatchObject({ state: 'resolved', resolved_by_id: ME });
    expect(item!.resolution).toMatchObject({ choice: 'drafts', value: 2 });
    // an accept with nothing to choose is plain `accepted`
    await acceptDevice(editor, row(data.devices, ids.dD));
    expect(row((await loadDraftReview(store, PROJECT)).devices, ids.dD).state).toBe('accepted');
    // every op is a reviewed setup edit
    const ops = await store.opsFor(ids.dB);
    expect(ops.at(-1)).toMatchObject({ change_type: 'Master edit', reason: 'Draft review: accepted P-DOC-C-LR ×13' });
  });

  it('Accept all ≥ 0.9 takes only the clean drafts, each with its own state op', async () => {
    const { store, editor, ids } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    expect(await acceptAll(editor, store, data, ids.l01, 'devices')).toBe(1);
    const after = await loadDraftReview(store, PROJECT);
    expect(row(after.devices, ids.dA).state).toBe('accepted');
    expect(row(after.devices, ids.dB).state).toBe('proposed');
    const op = (await store.opsFor(ids.dA)).at(-1)!;
    expect(op).toMatchObject({ kind: 'set', field: 'state', now: 'accepted', reason: 'Draft review: Accept all ≥ 0.9', user_id: ME });
    expect(await acceptAll(editor, store, after, ids.l01, 'devices')).toBe(0);
  });

  it('Edit saves and accepts, Reject needs a reason, Reopen undoes either', async () => {
    const { store, editor, ids } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    await expect(editDevice(editor, row(data.devices, ids.dF), { category: 'Lamp' })).rejects.toThrow(/Category must be one of/);
    await expect(editDevice(editor, row(data.devices, ids.dF), { qty: 0 })).rejects.toThrow(/whole number/);
    await editDevice(editor, row(data.devices, ids.dF), { levelId: ids.l02, qty: 3 });
    await expect(rejectDraft(editor, 'device', row(data.devices, ids.dG), ' ')).rejects.toThrow(/why/);
    await rejectDraft(editor, 'device', row(data.devices, ids.dG), 'Out of scope floor');
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.devices, ids.dF)).toMatchObject({ levelId: ids.l02, qty: 3, state: 'edited', levelBasis: 'manual' });
    // to the pool by hand (T143): keyed as the pool whatever level code it was read with
    await editDevice(editor, row(data.devices, ids.dF), { levelId: null });
    const pooled = row((await loadDraftReview(store, PROJECT)).devices, ids.dF);
    expect(pooled).toMatchObject({ levelId: null, levelBasis: 'project_pool' });
    expect(levelKeyOf(pooled.levelId, { ...pooled.sourceRef, level_code: '02' }, pooled.levelBasis)).toBe(POOL);
    expect(row(data.devices, ids.dG).state).toBe('rejected');
    expect((await store.opsFor(ids.dG)).at(-1)!.reason).toBe('Draft review: rejected — Out of scope floor');
    await reopenDraft(editor, 'device', row(data.devices, ids.dG));
    expect(row((await loadDraftReview(store, PROJECT)).devices, ids.dG).state).toBe('proposed');
  });

  it('hand-entered drafts (K12) and a promoted excluded line review like extracted ones', async () => {
    const { store, editor, ids } = await setup();
    const hand = await addDeviceDraft(editor, PROJECT, { levelId: ids.l02, model: 'P-TS7-E', category: 'Touchscreen', qty: 1 });
    await expect(addDeviceDraft(editor, PROJECT, { levelId: ids.l02, model: ' ', category: 'Station', qty: 1 })).rejects.toThrow(/Model/);
    const line = { reason: 'not a lighting-control device', model: 'ETC-BRKT', part_number: '7100A1234', description: 'Bracket', qty: 4, source_ref: { kind: 'bom_line', job: '15076538', page: 5, line: 210, bbox: [10, 400, 300, 412], venue: 'Level 2' }, extraction: 'text' };
    const promoted = await promoteExcluded(editor, PROJECT, { id: ids.bom, file: 'BOM.pdf' }, line, ids.l02);
    const before = await loadDraftReview(store, PROJECT);
    const cable = (await addCableDraft(editor, PROJECT, before, { levelId: ids.l02, code: 'NG', from: { text: 'Equipment rack' }, to: { text: 'P-TS7-E' } })).id;
    await expect(addCableDraft(editor, PROJECT, before, { levelId: ids.l02, code: 'Q', from: { text: 'a' }, to: { text: 'b' } })).rejects.toThrow(/Cable code/);
    const data = await loadDraftReview(store, PROJECT);
    expect(row(data.devices, hand)).toMatchObject({ src: 'hand', confidence: null, flagged: false, needs: {}, levelCode: '02' });
    const p = row(data.devices, promoted);
    expect(p).toMatchObject({ src: 'BOM↑', model: 'ETC-BRKT', qty: 4, category: null, needs: { category: true } });
    expect(p.sources[0]).toMatchObject({ kind: 'bom', page: 5, bbox: [10, 400, 290, 12], batchId: ids.bom, file: 'BOM.pdf' });
    expect(excludedKey(ids.bom, p.sourceRef!)).toBe(excludedKey(ids.bom, line.source_ref));
    expect(deviceBlockers(p)).toEqual(['Pick a category.']);
    await acceptDevice(editor, p, { category: 'Touchscreen' });
    expect(row((await loadDraftReview(store, PROJECT)).devices, promoted)).toMatchObject({ category: 'Touchscreen', state: 'edited' });
    const c = row(data.cables, cable);
    expect(c).toMatchObject({ src: 'hand', code: 'NG', ends: { from: null, to: null } });
    expect(cableBlockers(c)).toEqual(['Pick the From end.', 'Pick the To end.']);
  });
});

describe('cable drafts (T44, D6, D191)', () => {
  it('Confirm endpoint makes the cable with both ends, the master texts and the riser crop', async () => {
    const { store, editor, ids } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    await setEndpoint(editor, store, ids.c3, 'to', { kind: 'device', id: ids.rack, label: '06M-01 Equipment Rack 18U', levelId: ids.l06m });
    data = await loadDraftReview(store, PROJECT);
    const c3 = row(data.cables, ids.c3);
    expect(c3.handPicked.to).toBe(true);
    const res = await acceptCable(editor, store, data, c3, { confirm: true, riserBlob: 'ab'.repeat(32) });
    expect(res).toMatchObject({ waiting: false, linked: false });
    const cable = await store.get<Record<string, unknown>>('cable', res.cableId!);
    expect(cable).toMatchObject({ cable: 'N', qty: 1, origin: 'riser', endpoint_confirmed: true, vertical: 'CT06LCPA N', single_row: false });
    expect(cable!.riser_ref).toEqual({ blob: 'ab'.repeat(32), file: 'riser.pdf', page: 1, bbox: [80, 120, 12, 12], draft: ids.c3 });
    // the cable view's riser crop reads it (T106)
    const inView = (await loadCables(store, PROJECT)).rows.find((r) => r.id === res.cableId)!;
    expect(inView.riserRef).toEqual({ kind: 'blob', blob: 'ab'.repeat(32), file: 'riser.pdf', page: 1, bbox: { x: 80, y: 120, width: 12, height: 12 }, draftId: ids.c3 });
    const ends = await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [res.cableId], orderBy: 'side' });
    expect(ends.map((e) => [e.side, e.device_id, e.from_text, e.to_text])).toEqual([
      ['A', ids.panel, 'CT06LCPA', 'Network to Equipment rack'],
      ['B', ids.rack, 'Equipment rack', 'Network to CT06LCPA'],
    ]);
    expect([cable!.end_a_id, cable!.end_b_id]).toEqual(ends.map((e) => e.id));
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, ids.c3)).toMatchObject({ state: 'edited', committed: true, waiting: false, confirmed: true });
    await expect(reopenDraft(editor, 'cable', row(data.cables, ids.c3))).rejects.toThrow(/cable exists/);
  });

  it('one placed end makes the cable at once; placing the draft links its end, never a second cable (D235)', async () => {
    const { store, editor, ids } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    // 06M panel (in the baseline by its tag) → the 02 UFMP4 draft, not placed yet
    const res = await acceptCable(editor, store, data, row(data.cables, ids.c1), { confirm: true });
    expect(res).toMatchObject({ waiting: false, pending: true, linked: false });
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, ids.c1)).toMatchObject({ state: 'accepted', waiting: false, committed: true });
    const endsOf = () => store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [res.cableId], orderBy: 'side' });
    expect((await endsOf()).map((e) => [e.side, e.endpoint_kind, e.device_id, e.draft_device_id, e.level_id, e.from_text, e.to_text])).toEqual([
      ['A', 'device', ids.panel, null, ids.l06m, 'CT06LCPA', 'DMX to Level 02 UFMP4'],
      ['B', 'device', null, ids.dE, ids.l02, 'UFMP4', 'DMX to Level 06M CT06LCPA'],
    ]);
    const farEnd = (await endsOf())[1]!;

    // the placed device's card, the plan's Conns, the end editor and the cable view show it
    const waiting = 'UFMP4 (draft on 02, not placed yet)';
    const conn = (await loadDeviceCard(store, ids.panel))!.connections.find((c) => c.cable === 'X' && c.to === 'DMX to Level 02 UFMP4')!;
    expect(conn).toMatchObject({ farDraft: waiting, jump: null });
    const conns = (await loadLevelLists(store, PROJECT, ids.l06m, '06M', [])).connections.find((r) => r.title === 'X · CT06LCPA → DMX to Level 02 UFMP4')!;
    expect(conns.sub).toBe(`06M-04 ↔ ${waiting} · Not started`);
    const view = (await loadCableEnds(store, conn.id))!;
    expect(view.ends[1]!.endpoint).toEqual({ kind: 'draft', draftId: ids.dE, label: waiting });
    await expect(setEndPlaceholder(editor, farEnd.id as string, ids.canyon)).rejects.toThrow(/waits for its draft/);
    const inView = (await loadCables(store, PROJECT)).rows.find((r) => r.id === res.cableId)!;
    expect(inView.b).toMatchObject({ endpoint: waiting, deviceId: null, status: null, levelId: ids.l02 });
    expect(inView.checks.map((k) => k.id)).not.toContain('far_end');

    // its placed end is surveyed: the R3a Run item on that end; no far-end finding, no far-end item (R5)
    await setEndStatus(editor, conn.id, 'Not installed');
    const engine = engineFor(store, PROJECT, ME);
    await engine.run();
    const card = (await loadDeviceCard(store, ids.panel))!;
    expect(card.drafts.filter((d) => d.ruleId === 'R3a').map((d) => d.payload.item)).toEqual(['Run DMX to Level 02 UFMP4']);
    const farFindings = await store.list<Record<string, unknown>>('finding', { where: `project_id = ? AND lint_id = 'lint.far_end'`, params: [PROJECT] });
    expect(farFindings.map((f) => (f.subject as { entity_id: string }).entity_id)).not.toContain(conn.id);
    const farDrafts = await store.db.query<Record<string, unknown>>(`SELECT rule_id FROM proposal WHERE state = 'proposed' AND (subject LIKE ? OR payload LIKE ?)`, [`%${farEnd.id as string}%`, `%${farEnd.id as string}%`]);
    expect(farDrafts).toEqual([]);

    // T46 places the UFMP4 from its draft: the far end is linked, one op, the same cable
    const { id: ufmp } = await editor.create('device', { level_id: ids.l02, category: 'Foundry panel', device: 'UFMP4', baseline_ref_id: ids.dE, origin: 'baseline' }, { change_type: 'Master edit', reason: 'Place' });
    const before = (await store.opsFor(farEnd.id as string)).length;
    expect(await commitWaitingCables(editor, store, PROJECT)).toBe(1);
    const linkOps = (await store.opsFor(farEnd.id as string)).slice(before);
    expect(linkOps.map((o) => [o.kind, o.field, o.now])).toEqual([['set', 'device_id', ufmp]]);
    expect((await endsOf()).map((e) => [e.side, e.device_id, e.draft_device_id, e.to_text])).toEqual([
      ['A', ids.panel, null, 'DMX to Level 02 UFMP4'],
      ['B', ufmp, ids.dE, 'DMX to Level 06M CT06LCPA'],
    ]);
    const xCables = await store.db.query<Record<string, unknown>>(`SELECT DISTINCT c.id FROM cable c JOIN cable_end e ON e.cable_id = c.id WHERE c.cable = 'X' AND e.device_id IN (?, ?)`, [ids.panel, ufmp]);
    expect(xCables.map((c) => c.id)).toEqual([res.cableId]);
    expect((await loadDeviceCard(store, ids.panel))!.connections.find((c) => c.id === conn.id)).toMatchObject({ farDraft: null, jump: { deviceId: ufmp, sameLevel: false } });
    expect((await loadDeviceCard(store, ufmp))!.connections.map((c) => c.to)).toEqual(['DMX to Level 06M CT06LCPA']);
    expect(row((await loadDraftReview(store, PROJECT)).devices, ids.dE).placed).toBe(1);
    expect(await commitWaitingCables(editor, store, PROJECT)).toBe(0);
  });

  it('both ends unplaced drafts still wait; placing one makes the cable with the other end waiting', async () => {
    const { store, editor, ids } = await setup();
    // the 01 stations draft (12 units, none placed) → the 02 UFMP4 draft
    await setEndpoint(editor, store, ids.c1, 'from', { kind: 'draft_device', id: ids.dA, label: 'PI1002', levelId: ids.l01 });
    let data = await loadDraftReview(store, PROJECT);
    const res = await acceptCable(editor, store, data, row(data.cables, ids.c1), { confirm: false });
    expect(res).toMatchObject({ waiting: true, pending: false, cableId: null });
    expect(await commitWaitingCables(editor, store, PROJECT)).toBe(0);
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, ids.c1)).toMatchObject({ state: 'edited', waiting: true, committed: false });
    expect(readyCables(data)).toEqual([]);
    await editor.create('device', { level_id: ids.l02, category: 'Foundry panel', device: 'UFMP4', baseline_ref_id: ids.dE, origin: 'baseline' }, { change_type: 'Master edit', reason: 'Place' });
    expect(readyCables(await loadDraftReview(store, PROJECT)).map((r) => [r.c.id, r.a.kind, r.b.kind])).toEqual([[ids.c1, 'draft', 'device']]);
    expect(await commitWaitingCables(editor, store, PROJECT)).toBe(1);
    const ends = await store.db.query<Record<string, unknown>>(`SELECT e.* FROM cable_end e JOIN cable c ON c.id = e.cable_id WHERE c.cable = 'X' AND (e.draft_device_id = ? OR e.level_id = ?) ORDER BY e.side`, [ids.dA, ids.l02]);
    expect(ends.map((e) => [e.side, e.device_id === null, e.draft_device_id, e.from_text, e.to_text])).toEqual([
      ['A', true, ids.dA, 'PI1002', 'DMX to Level 02 UFMP4'],
      ['B', false, null, 'UFMP4', 'DMX to Level 01 PI1002'],
    ]);
    expect(row((await loadDraftReview(store, PROJECT)).cables, ids.c1)).toMatchObject({ waiting: false, committed: true });
  });

  it('a waiting end takes the level of the device it is linked to (T145)', async () => {
    const { store, editor, ids } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    // 06M panel → the 02 UFMP4 draft: the far end waits on 02
    const res = await acceptCable(editor, store, data, row(data.cables, ids.c1), { confirm: true });
    const farEnd = (await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ? AND side = ?', params: [res.cableId, 'B'] }))[0]!;
    expect(farEnd).toMatchObject({ level_id: ids.l02, draft_device_id: ids.dE, device_id: null });

    // the draft is moved to 01 (T143) and its unit placed there: the end follows, in the link's group
    await editor.setField('draft_device', ids.dE, 'level_id', ids.l01, { change_type: 'Master edit', reason: 'Place devices: moved to 01' });
    const { id: ufmp } = await editor.create('device', { level_id: ids.l01, category: 'Foundry panel', device: 'UFMP4', baseline_ref_id: ids.dE, origin: 'baseline' }, { change_type: 'Master edit', reason: 'Place' });
    const before = (await store.opsFor(farEnd.id as string)).length;
    expect(await commitWaitingCables(editor, store, PROJECT)).toBe(1);
    const linkOps = (await store.opsFor(farEnd.id as string)).slice(before);
    expect(linkOps.map((o) => [o.kind, o.field, o.now])).toEqual([
      ['set', 'device_id', ufmp],
      ['set', 'level_id', ids.l01],
    ]);
    expect(new Set(linkOps.map((o) => o.group_id)).size).toBe(1);
    expect(await store.get<Record<string, unknown>>('cable_end', farEnd.id as string)).toMatchObject({ device_id: ufmp, level_id: ids.l01, to_text: 'DMX to Level 06M CT06LCPA' });
    // the 06M end's To, never edited, now names 01 — in the link's group (T167, D260)
    const nearEnd = (await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ? AND side = ?', params: [res.cableId, 'A'] }))[0]!;
    expect(nearEnd).toMatchObject({ level_id: ids.l06m, to_text: 'DMX to Level 01 UFMP4' });
    const textOp = (await store.opsFor(nearEnd.id as string)).at(-1)!;
    expect([textOp.kind, textOp.field, textOp.was, textOp.now, textOp.group_id]).toEqual(['set', 'to_text', 'DMX to Level 02 UFMP4', 'DMX to Level 01 UFMP4', linkOps[0]!.group_id]);
    // the 01 Connections list has it now, the 02 one no longer
    const on01 = (await loadLevelLists(store, PROJECT, ids.l01, '01', [])).connections.map((r) => r.title);
    const on02 = (await loadLevelLists(store, PROJECT, ids.l02, '02', [])).connections.map((r) => r.title);
    expect(on01).toContain('X · UFMP4 → DMX to Level 06M CT06LCPA');
    expect(on02).not.toContain('X · UFMP4 → DMX to Level 06M CT06LCPA');
  });

  it('a linked end that moved floors: an edited To stays, a move onto the far end\'s floor drops "Level nn" (T167)', async () => {
    // 06M panel → the 02 UFMP4 draft (waiting on 02); `move` puts the draft on another floor and places its unit there
    const accepted = async () => {
      const s = await setup();
      const data = await loadDraftReview(s.store, PROJECT);
      const res = await acceptCable(s.editor, s.store, data, row(data.cables, s.ids.c1), { confirm: true });
      const end = async (side: 'A' | 'B') => (await s.store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ? AND side = ?', params: [res.cableId, side] }))[0]!;
      const move = async (levelId: string) => {
        await s.editor.setField('draft_device', s.ids.dE, 'level_id', levelId, { change_type: 'Master edit', reason: 'Place devices: moved' });
        await s.editor.create('device', { level_id: levelId, category: 'Foundry panel', device: 'UFMP4', baseline_ref_id: s.ids.dE, origin: 'baseline' }, { change_type: 'Master edit', reason: 'Place' });
        expect(await commitWaitingCables(s.editor, s.store, PROJECT)).toBe(1);
      };
      return { ...s, end, move };
    };

    // moved onto 06M, the panel's own floor: both To texts lose their "Level nn"
    const same = await accepted();
    expect([(await same.end('A')).to_text, (await same.end('B')).to_text]).toEqual(['DMX to Level 02 UFMP4', 'DMX to Level 06M CT06LCPA']);
    await same.move(same.ids.l06m);
    expect([(await same.end('A')).to_text, (await same.end('B')).to_text]).toEqual(['DMX to UFMP4', 'DMX to CT06LCPA']);

    // a To edited by hand is left as written; the moved end's own To still names 06M and is unchanged
    const edited = await accepted();
    const a = await edited.end('A');
    await edited.editor.setField('cable_end', a.id as string, 'to_text', 'DMX to Level 02 UFMP4 (north wall)', { change_type: 'Field survey', reason: 'End editor' });
    const before = (await edited.store.opsFor(a.id as string)).length;
    await edited.move(edited.ids.l01);
    expect((await edited.end('A')).to_text).toBe('DMX to Level 02 UFMP4 (north wall)');
    expect(await edited.store.opsFor(a.id as string)).toHaveLength(before);
    expect(await edited.end('B')).toMatchObject({ level_id: edited.ids.l01, to_text: 'DMX to Level 06M CT06LCPA' });
  });

  it('endOrDraft: a placed draft is its device, an unplaced one the draft with the text its device will read as', async () => {
    const { store, ids } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    expect(endOrDraft(data, { kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', levelId: ids.l06m })).toMatchObject({ kind: 'device', id: ids.panel });
    expect(endOrDraft(data, { kind: 'draft_device', id: ids.dE, label: 'UFMP4', levelId: ids.l02 })).toMatchObject({ kind: 'draft', id: ids.dE, levelCode: '02', text: 'UFMP4' });
    expect(endOrDraft(data, { kind: 'draft_device', id: ids.dG, label: 'PI1002', levelId: null })).toMatchObject({ kind: 'draft', levelId: null, text: 'PI1002' });
    expect(draftEndLabel({ model: 'ERN4-RM-120', name: 'Equipment Rack 18U' }, '06M')).toBe('Equipment Rack 18U (draft on 06M, not placed yet)');
    expect(draftEndLabel(undefined, null)).toBe('draft device (draft, not placed yet)');
    expect(makeEnds(data, { ends: { from: { kind: 'draft_device', id: ids.dA, label: 'PI1002', levelId: ids.l01 }, to: { kind: 'draft_device', id: ids.dE, label: 'UFMP4', levelId: ids.l02 } } })).toBeNull();
  });

  it('a run the baseline already has is linked, not duplicated; Accept all makes unconfirmed cables', async () => {
    const { store, editor, ids } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    const linked = await acceptCable(editor, store, data, row(data.cables, ids.c4), { confirm: false, riserBlob: 'cd'.repeat(32) });
    expect(linked).toMatchObject({ linked: true, cableId: ids.fiber });
    const fiber = await store.get<Record<string, unknown>>('cable', ids.fiber);
    expect(fiber).toMatchObject({ vertical: 'Equipment rack F', endpoint_confirmed: false });
    expect((fiber!.riser_ref as Record<string, unknown>).blob).toBe('cd'.repeat(32));
    expect((await store.list('cable', { where: "cable = 'F'" })).length).toBe(1);

    data = await loadDraftReview(store, PROJECT);
    expect(await acceptAll(editor, store, data, ids.l06m, 'cables', { riserBlob: 'ef'.repeat(32) })).toBe(1);
    const x = await store.db.query<Record<string, unknown>>(`SELECT c.* FROM cable c JOIN cable_end e ON e.cable_id = c.id WHERE e.placeholder_id = ?`, [ids.canyon]);
    expect(x).toHaveLength(1);
    expect(x[0]).toMatchObject({ cable: 'X', endpoint_confirmed: 0, vertical: 'Equipment rack X' });
    const ends = await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [String(x[0]!.id)], orderBy: 'side' });
    expect(ends.map((e) => [e.side, e.endpoint_kind, e.from_text, e.to_text])).toEqual([
      ['A', 'device', 'Equipment rack', 'DMX to B3A Canyon'],
      ['B', 'placeholder', 'B3A Canyon', null],
    ]);
    expect(row((await loadDraftReview(store, PROJECT)).cables, ids.c2)).toMatchObject({ state: 'accepted', committed: true, confirmed: false });
  });

  it("the project's own cable codes (T121): offered and accepted once its Rules give them a signal word", async () => {
    const { store, editor, ids } = await setup();
    await expect(setCableCode(editor, store, await loadDraftReview(store, PROJECT), ids.c3, 'DX')).rejects.toThrow(/Cable code must be one of: X · N .* · D\.$/);
    await setRuleParam(editor, 'R3', 'signal', { DX: 'DALI-2' });
    expect((await loadDraftReview(store, PROJECT)).codes).toEqual([...CABLE_CODES, 'DX']);
    await setCableCode(editor, store, await loadDraftReview(store, PROJECT), ids.c3, 'DX');
    const withDx = await loadDraftReview(store, PROJECT);
    const hand = (await addCableDraft(editor, PROJECT, withDx, { levelId: ids.l02, code: 'DX', from: { text: 'CT02LCPA' }, to: { text: 'DALI-2 bus' } })).id;
    // a project whose Rules give DX no signal word refuses it
    await expect(addCableDraft(editor, PROJECT, { ...withDx, codes: [...CABLE_CODES] }, { levelId: ids.l02, code: 'DX', from: { text: 'a' }, to: { text: 'b' } })).rejects.toThrow(/Cable code/);
    const data = await loadDraftReview(store, PROJECT);
    expect([row(data.cables, ids.c3).code, row(data.cables, hand).code]).toEqual(['DX', 'DX']);
  });

  it('a code is chosen for a line without one; panic and single-row texts', async () => {
    const { store, editor, ids } = await setup();
    await expect(setCableCode(editor, store, await loadDraftReview(store, PROJECT), ids.c3, 'Z')).rejects.toThrow(/Cable code/);
    await setCableCode(editor, store, await loadDraftReview(store, PROJECT), ids.c3, 'NG');
    const data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, ids.c3).code).toBe('NG');
    expect(data.codes).toEqual(CABLE_CODES);
    const a = realEnd(data, { kind: 'device', id: ids.panel, label: '', levelId: ids.l06m })!;
    const b = realEnd(data, { kind: 'placeholder', id: ids.lvl9, label: '', levelId: null })!;
    const p = cablePayload({ id: 'x', code: 'P', qty: null, origin: 'manual', levelId: ids.l06m, toLevelId: null, sourceRef: null }, a, b, { confirm: false });
    expect(p.cable).toMatchObject({ cable: 'P', single_row: true, origin: 'manual', riser_ref: null, vertical: null, qty: 1 });
    // a panic run reads its far end as any run does: no generic "EBDK panic wire" on a new row (T199, D293 (1))
    expect(p.ends[0]).toMatchObject({ from_text: 'CT06LCPA', to_text: 'Panic to Level 09' });
    const q = cablePayload({ id: 'x', code: 'X', qty: 1, origin: 'riser', levelId: ids.l06m, toLevelId: null, sourceRef: null }, a, b, { confirm: false });
    expect(q.ends.map((e) => e.to_text)).toEqual(['DMX to Level 09', null]);
  });
});

describe('cable drafts pick their ends, never typed (T207, D300 (7))', () => {
  const MASTER = { change_type: 'Master edit', reason: 'test' } as const;
  const ids = (list: { end: { id: string } }[]) => list.map((x) => x.end.id);

  it('lists this level first, then other levels, then the placeholders; drafts not yet placed included', async () => {
    const { store, editor, ids: k } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    const list = endpointChoices(data, k.l06m);
    expect([...new Set(list.map((x) => x.group))]).toEqual(['level', 'other', 'placeholder']);
    // 06M: its two devices; the panel and rack drafts are those devices (D30), so not listed again
    expect(list.filter((x) => x.group === 'level').map((x) => x.end.label)).toEqual(['06M-01 Equipment Rack 18U', '06M-04 CT06LCPA']);
    // the other levels in floor order — 01, 02, 06 — then the drafts with no level
    const other = list.filter((x) => x.group === 'other');
    expect(other.map((x) => x.end.kind)).toEqual(Array(7).fill('draft_device'));
    expect(ids(other)).toEqual([k.dB, k.dA, k.dC, k.dE, k.dH, k.dF, k.dG]);
    expect(other.map((x) => x.end.label)).toEqual(['P-DOC-C-SR (draft, 01)', 'PI1002 (draft, 01)', 'PI1004 (draft, 01)', 'UFMP4 (draft, 02)', 'ERP24-FT-241P (draft, 06)', 'EBDK (draft)', 'PI1002 (draft, 09)']);
    expect(list.filter((x) => x.group === 'placeholder').map((x) => x.end.label)).toEqual(['B3A Canyon', 'Level 09']);
    // seen from 02, its own draft comes first and 06M's devices are among the other levels
    const from02 = endpointChoices(data, k.l02);
    expect(from02[0]).toMatchObject({ group: 'level', end: { id: k.dE } });
    expect(from02.filter((x) => x.group === 'other').map((x) => x.end.id)).toEqual(expect.arrayContaining([k.panel, k.rack]));

    // the search: every word, in the label or what else names the row (the panel's Device text)
    expect(ids(matchChoices(list, 'ufmp'))).toEqual([k.dE]);
    expect(ids(matchChoices(list, 'ERP48'))).toEqual([k.panel]);
    expect(ids(matchChoices(list, 'rack 06m'))).toEqual([k.rack]);
    expect(ids(matchChoices(list, 'canyon'))).toEqual([k.canyon]);
    expect(matchChoices(list, '  ')).toHaveLength(list.length);

    // a rejected draft leaves the list; a placed one is listed as its device
    await rejectDraft(editor, 'device', row(data.devices, k.dB), 'Duplicate draft');
    const { id: ufmp } = await editor.create('device', { level_id: k.l02, category: 'Foundry panel', device: 'UFMP4', baseline_ref_id: k.dE, origin: 'baseline' }, MASTER);
    data = await loadDraftReview(store, PROJECT);
    const after = endpointChoices(data, k.l06m);
    expect(ids(after)).not.toContain(k.dB);
    expect(ids(after)).not.toContain(k.dE);
    expect(after.find((x) => x.end.id === ufmp)).toMatchObject({ group: 'other', end: { kind: 'device', label: '02-? UFMP4', levelId: k.l02 } });
  });

  it('adds a draft with two picked ends: the ends are set, Accept writes From / To from the picks once (D32)', async () => {
    const { store, editor, ids: k } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    const pick = (q: string, levelId = k.l06m) => matchChoices(endpointChoices(data, levelId), q)[0]!.end;
    // on 06M: X from the 06M panel to the 02 UFMP4 draft, not placed yet
    const from = pick('CT06LCPA');
    const to = pick('UFMP4');
    expect(cableDraftFields(data, { levelId: k.l06m, from: { pick: from }, to: { pick: to } })).toEqual({
      level_id: k.l06m,
      to_level_id: k.l02,
      from_label: 'CT06LCPA',
      to_label: 'UFMP4',
      candidates: [
        { side: 'from', kind: 'device', id: k.panel, label: '06M-04 CT06LCPA', level_id: k.l06m, confidence: null, chosen: true, manual: true },
        { side: 'to', kind: 'draft_device', id: k.dE, label: 'UFMP4 (draft, 02)', level_id: k.l02, confidence: null, chosen: true, manual: true },
      ],
    });
    const added = await addCableDraft(editor, PROJECT, data, { levelId: k.l06m, code: 'X', from: { pick: from }, to: { pick: to } });
    expect(added.levelId).toBe(k.l06m);
    expect((await store.opsFor(added.id)).at(-1)).toMatchObject({ kind: 'create', reason: 'Draft review: cable draft added by hand (X 06M-04 CT06LCPA → UFMP4 (draft, 02))' });
    data = await loadDraftReview(store, PROJECT);
    const c = row(data.cables, added.id);
    expect(c).toMatchObject({ src: 'hand', code: 'X', toLevelCode: '02', ends: { from: { id: k.panel, label: '06M-04 CT06LCPA' }, to: { id: k.dE, label: 'UFMP4 (draft, 02)' } }, handPicked: { from: true, to: true } });
    expect(cableBlockers(c)).toEqual([]);
    expect(cablesOn(data, k.l06m, 'open').map((x) => x.id)).toContain(added.id);
    // Accept: the cable on the placed end now, From / To by the D32 templates (the far end waits, D235)
    const res = await acceptCable(editor, store, data, c, { confirm: true });
    expect(res).toMatchObject({ pending: true, linked: false });
    const ends = await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [res.cableId], orderBy: 'side' });
    expect(ends.map((e) => [e.side, e.device_id, e.draft_device_id, e.level_id, e.from_text, e.to_text])).toEqual([
      ['A', k.panel, null, k.l06m, 'CT06LCPA', 'DMX to Level 02 UFMP4'],
      ['B', null, k.dE, k.l02, 'UFMP4', 'DMX to Level 06M CT06LCPA'],
    ]);

    // a feed picked From its source placeholder To the rack: the device's one row, From the source (D306)
    const power = (await editor.create('placeholder', { project_id: PROJECT, label: '120v Power', kind: 'power' }, MASTER)).id;
    data = await loadDraftReview(store, PROJECT);
    const feed = await addCableDraft(editor, PROJECT, data, { levelId: k.l06m, code: '120V', from: { pick: pick('120v') }, to: { pick: pick('Equipment Rack') } });
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, feed.id)).toMatchObject({ levelId: k.l06m, toLevelId: null, fromLabel: '120v Power', toLabel: 'Equipment rack', ends: { from: { id: power }, to: { id: k.rack } } });
    const made = await acceptCable(editor, store, data, row(data.cables, feed.id), { confirm: true });
    const feedEnds = await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [made.cableId], orderBy: 'side' });
    expect(feedEnds.map((e) => [e.side, e.device_id ?? e.placeholder_id, e.from_text, e.to_text])).toEqual([
      ['A', k.rack, '120v Power', 'Equipment rack'],
      ['B', power, '120v Power', null],
    ]);
  });

  it('a typed end is only "not in the list": its text kept, the end left for a pick before Accept', async () => {
    const { store, editor, ids: k } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    const panel = matchChoices(endpointChoices(data, k.l06m), '06M-04')[0]!.end;
    const added = await addCableDraft(editor, PROJECT, data, { levelId: k.l06m, code: 'N', from: { pick: panel }, to: { text: '  Maestro NSPS ' } });
    data = await loadDraftReview(store, PROJECT);
    const c = row(data.cables, added.id);
    expect(c).toMatchObject({ levelId: k.l06m, fromLabel: 'CT06LCPA', toLabel: 'Maestro NSPS', ends: { from: { id: k.panel }, to: null } });
    expect(cableBlockers(c)).toEqual(['Pick the To end.']);
    // picked later with Change…, it accepts as any draft
    await setEndpoint(editor, store, added.id, 'to', { kind: 'device', id: k.rack, label: '06M-01 Equipment Rack 18U', levelId: k.l06m });
    expect(cableBlockers(row((await loadDraftReview(store, PROJECT)).cables, added.id))).toEqual([]);
    expect(endInputLabel({ text: ' Maestro NSPS ' })).toBe('“Maestro NSPS”');
    expect(endInputLabel({ text: '  ' })).toBeNull();
    expect(endInputLabel({ pick: panel })).toBe('06M-04 CT06LCPA');
    expect(endInputLabel(null)).toBeNull();
  });

  it("is listed where its ends are: this level when either is on it, else its From end's", async () => {
    const { store, ids: k } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    const end = (id: string) => endpointChoices(data, null).find((x) => x.end.id === id)!.end;
    const fields = (levelId: string | null, from: string, to: string) => {
      const f = cableDraftFields(data, { levelId, from: { pick: end(from) }, to: { pick: end(to) } });
      return [f.level_id, f.to_level_id];
    };
    expect(fields(k.l02, k.dA, k.dE)).toEqual([k.l02, null]); // To on 02, where it was added
    expect(fields(k.l06m, k.dA, k.dE)).toEqual([k.l01, k.l02]); // neither on 06M: its From's level
    expect(fields(k.l01, k.canyon, k.panel)).toEqual([k.l06m, null]); // a placeholder has no level: the device's
    expect(fields(k.l06m, k.canyon, k.lvl9)).toEqual([k.l06m, null]); // two placeholders: where it was added
    expect(fields(k.l02, k.panel, k.dG)).toEqual([k.l06m, null]); // a pooled draft has no level either
    // typed ends name no level
    expect(cableDraftFields(data, { levelId: k.l01, from: { text: 'CT02LCPA' }, to: { text: 'UFMP4' } })).toMatchObject({ level_id: k.l01, to_level_id: null, candidates: [] });
  });

  it('refuses the same end twice, an empty end and a code the project lacks', async () => {
    const { store, editor, ids: k } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    const panel = matchChoices(endpointChoices(data, k.l06m), '06M-04')[0]!.end;
    await expect(addCableDraft(editor, PROJECT, data, { levelId: k.l06m, code: 'X', from: { pick: panel }, to: { pick: panel } })).rejects.toThrow(/From and To are the same/);
    await expect(addCableDraft(editor, PROJECT, data, { levelId: k.l06m, code: 'X', from: { pick: panel }, to: { text: ' ' } })).rejects.toThrow(/Pick the To end, or type it/);
    await expect(addCableDraft(editor, PROJECT, data, { levelId: k.l06m, code: 'Q', from: { pick: panel }, to: { text: 'x' } })).rejects.toThrow(/Cable code/);
    // an end this iPad no longer has
    await expect(addCableDraft(editor, PROJECT, data, { levelId: k.l06m, code: 'X', from: { pick: { kind: 'device', id: uuidv7(), label: 'gone', levelId: k.l06m } }, to: { pick: panel } })).rejects.toThrow(/From end is not on this iPad/);
    expect(await store.list('draft_cable', { where: 'origin = ?', params: ['manual'] })).toEqual([]);
  });
});

describe('cross-floor riser drafts show on both floors (T211, D300 (15))', () => {
  const MASTER = { change_type: 'Master edit', reason: 'test' } as const;
  const idsOf = (rows: { id: string }[]) => rows.map((r) => r.id);

  it("one draft listed under its own level and its far end's, the source named there, counted on both", async () => {
    const { store, ids: k } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    // c1: the DMX run from 06M's panel down to 02's UFMP4 — one draft, on 06M, its far end on 02
    const c1 = row(data.cables, k.c1);
    expect(c1).toMatchObject({ levelKeys: [k.l06m, k.l02], farLevelId: k.l02, farLevelCode: '02', levelCode: '06M' });
    expect(idsOf(cablesOn(data, k.l02, 'open'))).toEqual([k.c1]);
    expect(idsOf(cablesOn(data, k.l06m, 'open'))).toContain(k.c1);
    expect(data.cables.filter((c) => c.id === k.c1)).toHaveLength(1); // never two rows (D2)
    // the level column: where it goes on its own level, where it comes from on the far one
    expect(otherLevelText(c1, k.l06m)).toBe('→ 02');
    expect(otherLevelText(c1, k.l02)).toBe('from 06M');
    expect(otherLevelText(row(data.cables, k.c2), k.l06m)).toBe(''); // a run on its own floor
    // counted on both: the chip's open count, the header count, the bulk
    expect(data.levels.find((l) => l.levelId === k.l02)).toMatchObject({ cables: 1, open: 2 });
    expect(levelCounts(data, k.l02)).toMatchObject({ cables: 1 });
    // the other runs on 06M stay there alone
    expect(row(data.cables, k.c2).levelKeys).toEqual([k.l06m]);
    expect(row(data.cables, k.c3).levelKeys).toEqual([k.l06m]);
  });

  it('accepting it on the far level accepts it for both: one accept, one record, one cable', async () => {
    const { store, editor, ids: k } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    const open06m = cablesOn(data, k.l06m, 'open').length;
    const onFar = cablesOn(data, k.l02, 'open').find((c) => c.id === k.c1)!;
    const res = await acceptCable(editor, store, data, onFar, { confirm: true });
    expect(res).toMatchObject({ waiting: false, pending: true });
    data = await loadDraftReview(store, PROJECT);
    // gone from both levels' open lists, accepted on both, the same row
    expect(idsOf(cablesOn(data, k.l02, 'open'))).toEqual([]);
    expect(idsOf(cablesOn(data, k.l06m, 'open'))).not.toContain(k.c1);
    expect(cablesOn(data, k.l06m, 'open')).toHaveLength(open06m - 1);
    expect(idsOf(cablesOn(data, k.l02, 'accepted'))).toEqual([k.c1]);
    expect(idsOf(cablesOn(data, k.l06m, 'accepted'))).toEqual([k.c1]);
    expect(data.levels.find((l) => l.levelId === k.l02)!.open).toBe(1); // only its UFMP4 draft
    expect(await store.list('draft_cable', { where: 'id = ?', params: [k.c1] })).toHaveLength(1);
    const made = await store.db.query<{ n: number }>(`SELECT count(*) AS n FROM cable WHERE cable = 'X' AND deleted_at IS NULL`);
    expect(made[0]!.n).toBe(1);
    // accepted from either level, Accept on the other refuses: it is not a second draft
    await expect(acceptCable(editor, store, data, row(data.cables, k.c1), { confirm: true })).rejects.toThrow(/This draft is accepted/);
  });

  it("is listed by its far end, not by a chip on that floor: a To on another level, else to_level_id", async () => {
    const { store, editor, ids: k } = await setup();
    const dc = async (f: Record<string, unknown>) =>
      (await editor.create('draft_cable', { project_id: PROJECT, qty: 1, origin: 'riser', state: 'proposed', level_basis: 'riser_band', confidence: 0.9, code: 'X', ...f }, MASTER)).id;
    // a run drawn with a chip at its source only: no to_level_id written, its To the 02 draft
    const sourceOnly = await dc({ level_id: k.l01, from_label: 'PI1002', candidates: [{ side: 'from', kind: 'draft_device', id: k.dA, label: 'PI1002' }, { side: 'to', kind: 'draft_device', id: k.dE, label: 'UFMP4' }] });
    // a far end named by a placeholder: to_level_id says the floor
    const byLevel = await dc({ level_id: k.l01, to_level_id: k.l06, candidates: [{ side: 'from', kind: 'draft_device', id: k.dA, label: 'PI1002' }, { side: 'to', kind: 'placeholder', id: k.canyon, label: 'B3A Canyon' }] });
    // the To end on the draft's own level wins over a stale to_level_id
    const stale = await dc({ level_id: k.l06m, to_level_id: k.l02, candidates: [{ side: 'from', kind: 'draft_device', id: k.dD, label: 'CT06LCPA' }, { side: 'to', kind: 'draft_device', id: k.dRack, label: 'Equipment Rack 18U' }] });
    // a far level this project lacks lists nothing extra
    const offProject = await dc({ level_id: k.l01, to_level_id: uuidv7(), candidates: [] });
    const data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, sourceOnly).levelKeys).toEqual([k.l01, k.l02]);
    expect(row(data.cables, byLevel).levelKeys).toEqual([k.l01, k.l06]);
    expect(row(data.cables, stale).levelKeys).toEqual([k.l06m]);
    expect(row(data.cables, offProject).levelKeys).toEqual([k.l01]);
    expect(idsOf(cablesOn(data, k.l02, 'open'))).toEqual(expect.arrayContaining([k.c1, sourceOnly]));
    expect(idsOf(cablesOn(data, k.l06, 'open'))).toEqual([byLevel]);
  });

  it('a To changed by hand keeps to_level_id in step, in the same group', async () => {
    const { store, editor, ids: k } = await setup();
    // c3 (06M, N, far end unresolved) → the 02 UFMP4 draft: listed on 02 too
    let ops = await setEndpoint(editor, store, k.c3, 'to', { kind: 'draft_device', id: k.dE, label: 'UFMP4', levelId: null });
    expect(ops.map((o) => o.field)).toEqual(['candidates', 'to_level_id']);
    expect(new Set(ops.map((o) => o.group_id)).size).toBe(1);
    let data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, k.c3)).toMatchObject({ toLevelId: k.l02, levelKeys: [k.l06m, k.l02] });
    // back onto its own floor: cleared
    ops = await setEndpoint(editor, store, k.c3, 'to', { kind: 'device', id: k.rack, label: '06M-01 Equipment Rack 18U', levelId: k.l06m });
    expect(ops.map((o) => [o.field, o.now])).toEqual([['candidates', expect.anything()], ['to_level_id', null]]);
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, k.c3)).toMatchObject({ toLevelId: null, levelKeys: [k.l06m] });
    // a From change, or the same level again, writes no to_level_id
    expect((await setEndpoint(editor, store, k.c3, 'to', { kind: 'device', id: k.panel, label: '06M-04 CT06LCPA', levelId: k.l06m })).map((o) => o.field)).toEqual(['candidates']);
    expect((await setEndpoint(editor, store, k.c3, 'from', { kind: 'draft_device', id: k.dE, label: 'UFMP4', levelId: k.l02 })).map((o) => o.field)).toEqual(['candidates']);
  });

  it('adding by hand the cable an open draft already is offers that draft (D2): same code, the same two ends either way round', async () => {
    const { store, editor, ids: k } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    const end = (id: string) => endpointChoices(data, k.l02).find((x) => x.end.id === id)!.end;
    // Landry's case on 02: the 02 UFMP4 up to 06M's panel (c1's ends, the panel draft as the device it is)
    expect(openDraftLike(data, 'X', end(k.dE), end(k.panel))?.id).toBe(k.c1);
    expect(openDraftLike(data, 'X', end(k.panel), end(k.dE))?.id).toBe(k.c1);
    expect(openDraftLike(data, 'X', { kind: 'draft_device', id: k.dD }, end(k.dE))?.id).toBe(k.c1);
    expect(openDraftLike(data, 'N', end(k.panel), end(k.dE))).toBeNull(); // another code
    expect(openDraftLike(data, 'X', end(k.rack), end(k.dE))).toBeNull(); // another end
    // once accepted it is no longer open: nothing offered (a second would meet its cable on Accept)
    await acceptCable(editor, store, data, row(data.cables, k.c1), { confirm: true });
    data = await loadDraftReview(store, PROJECT);
    expect(openDraftLike(data, 'X', end(k.panel), end(k.dE))).toBeNull();
  });

  it("the lock table and the dashboard count it on the far level too", async () => {
    const { store, ids: k } = await setup();
    const lock = await loadLockTable(store, PROJECT);
    const drafts = (id: string) => lock.find((l) => l.id === id)!.drafts;
    // 02: its UFMP4 draft and c1; 06M: its two device drafts and its four cable drafts
    expect(drafts(k.l02)).toBe(2);
    expect(drafts(k.l06m)).toBe(6);
    // the dashboard's readiness: 02's UFMP4 draft and c1 to review
    const ready = (await loadDashboard(store, PROJECT)).readiness;
    expect(ready.find((r) => r.levelId === k.l02)!.toReview).toBe(2);
    expect(ready.find((r) => r.levelId === k.l06m)!.toReview).toBe(6);
  });

  it('Unison landings: read from the host draft, listed under the chain\'s level and the host\'s, nothing to accept', async () => {
    const { store, editor, ids: k } = await setup();
    // the riser lands 01's chain on the 02 UFMP4 (a stand-in host here) and 02's own on it too
    const ref = (await store.get<Record<string, unknown>>('draft_device', k.dE))!.source_ref as Record<string, unknown>;
    const chip = (code: string, levelId: string | null, extra: Record<string, unknown> = {}) => ({ kind: 'riser_unison', file: 'riser.pdf', page: 1, sheet: '001', band: 'p1c0b9', bbox: [1398, 2132, 21, 10], chip: 'u10', level_code: code, level_id: levelId, chips: 1, traced: true, ...extra });
    await editor.setField('draft_device', k.dE, 'source_ref', { ...ref, unison: [chip('01', k.l01, { lines: ['l96'] }), chip('02', k.l02, { chip: 'u11' }), chip('12', null, { chip: 'u1' })] }, MASTER);
    let data = await loadDraftReview(store, PROJECT);
    expect(data.landings.map((l) => [l.levelCode, l.key, l.hostKey, l.host.label])).toEqual([
      ['01', k.l01, k.l02, 'UFMP4 (draft, 02)'],
      ['02', k.l02, k.l02, 'UFMP4 (draft, 02)'],
      ['12', 'code:12', k.l02, 'UFMP4 (draft, 02)'],
    ]);
    expect(landingsOn(data, k.l01).map((l) => l.levelCode)).toEqual(['01']);
    expect(landingsOn(data, k.l02).map((l) => l.levelCode)).toEqual(['01', '02', '12']);
    expect(landingsOn(data, k.l06m)).toEqual([]);
    const l01 = landingsOn(data, k.l01)[0]!;
    expect(l01).toMatchObject({ lines: ['l96'], chips: 1, source: { kind: 'riser', label: 'Riser 001 · level 01 · Unison chip u10', page: 1, bbox: [1398, 2132, 21, 10] } });
    expect(landingText(l01)).toBe('01’s stations and sensors → UFMP4 (draft, 02)');
    // no cable draft and no count: the levels' numbers are what they were
    expect(data.cables.some((c) => c.code === 'U')).toBe(false);
    expect(data.levels.find((l) => l.levelId === k.l01)).toMatchObject({ cables: 0 });
    // once the host is placed, the landing names the device it became
    await editor.create('device', { level_id: k.l02, category: 'Foundry panel', device: 'UFMP4', baseline_ref_id: k.dE, origin: 'baseline' }, MASTER);
    data = await loadDraftReview(store, PROJECT);
    expect(landingText(landingsOn(data, k.l01)[0]!)).toBe('01’s stations and sensors → 02-? UFMP4 (in the baseline)');
  });
});

describe('riser lines with no bubble (T108, D192, D194)', () => {
  const MASTER = { change_type: 'Master edit', reason: 'test' } as const;

  async function withLines() {
    const s = await setup();
    const { editor, ids } = s;
    const fixtures = (await editor.create('placeholder', { project_id: PROJECT, label: 'Fixtures', kind: 'fixtures' }, MASTER)).id;
    const power = (await editor.create('placeholder', { project_id: PROJECT, label: '120v Power', kind: 'power' }, MASTER)).id;
    const lineRef = (line: string, label: string) => ({ kind: 'riser_line', file: 'riser.pdf', page: 1, sheet: '001', band: 'p1c0b3', bbox: [40, 70, 30, 9], line, label, level_code: '06M' });
    const line = async (f: Record<string, unknown>) =>
      (await editor.create('draft_cable', { project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l06m, code: null, qty: 1, origin: 'riser', state: 'proposed', level_basis: 'riser_band', extraction: 'text', ...f }, MASTER)).id;
    // the panel's 0-10V leader: guessed from its text, the library's far end offered
    const ctl = await line({
      from_label: 'CT06LCPA', to_label: '(2)#16 AWG STRANDED WIRES PER CHANNEL TO 0-10V CONTROL (BY OTHERS)', confidence: 0.5,
      conflicts: ['code:unknown', 'endpoint:low_confidence'], source_ref: lineRef('l36', '(2)#16 AWG … TO 0-10V CONTROL (BY OTHERS)'),
      candidates: [{ side: 'from', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.9 }, { side: 'code', value: '0-10V', confidence: 0.5, source: 'label' }, { side: 'to', kind: 'placeholder', id: fixtures, label: 'Fixtures', confidence: 0.5 }],
    });
    // the rack's 120V feed
    const feed = await line({
      from_label: 'Equipment Rack 18U', to_label: '1Ø, 2 WIRE + GND 120V / 60 Hz.', confidence: 0.5, conflicts: ['code:unknown', 'endpoint:low_confidence'], source_ref: lineRef('l41', '1Ø, 2 WIRE + GND 120V'),
      candidates: [{ side: 'from', kind: 'draft_device', id: ids.dRack, label: 'Equipment Rack 18U', confidence: 0.9 }, { side: 'code', value: '120V', confidence: 0.85, source: 'model' }, { side: 'to', kind: 'placeholder', id: power, label: '120v Power', confidence: 0.85 }],
    });
    // a load arrow: the panel's load circuits, guessed 120V to Fixtures (D221)
    const load = await line({
      from_label: 'CT06LCPA', to_label: 'TO LOAD CKTS', confidence: 0.5, conflicts: ['code:unknown'], source_ref: lineRef('l35', 'TO LOAD CKTS'),
      candidates: [{ side: 'from', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.9 }, { side: 'code', value: '120V', confidence: 0.5, source: 'label', reason: 'load' }, { side: 'to', kind: 'placeholder', id: fixtures, label: 'Fixtures', confidence: 0.5 }],
    });
    // the panel's 120V feed arrow (the library's 120v Power far end)
    const panelFeed = await line({
      from_label: 'CT06LCPA', to_label: '(24) 20A. 120V CIRCUITS', confidence: 0.5, conflicts: ['code:unknown'], source_ref: lineRef('l37', '(24) 20A. 120V CIRCUITS'),
      candidates: [{ side: 'from', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.9 }, { side: 'code', value: '120V', confidence: 0.5, source: 'label' }, { side: 'to', kind: 'placeholder', id: power, label: '120v Power', confidence: 0.5 }],
    });
    return { ...s, fixtures, power, ctl, feed, load, panelFeed };
  }

  it('reads the guess, asks first and never takes the guess as the code', async () => {
    const { store, ids, ctl, feed, load, panelFeed } = await withLines();
    const data = await loadDraftReview(store, PROJECT);
    const c = row(data.cables, ctl);
    expect(c).toMatchObject({ code: null, unknownCode: true, flagged: true, codeGuess: { value: '0-10V', confidence: 0.5, source: 'label' } });
    expect(c.ends.to).toMatchObject({ kind: 'placeholder', label: 'Fixtures' });
    expect(c.sources[0]).toMatchObject({ kind: 'riser', label: 'Riser 001 · level 06M · line l36', bbox: [40, 70, 30, 9] });
    expect(row(data.cables, feed).codeGuess).toEqual({ value: '120V', confidence: 0.85, source: 'model', reason: null });
    // a load-circuit line: 120V to Fixtures, still a question (D221, D194)
    expect(row(data.cables, load)).toMatchObject({ code: null, unknownCode: true, codeGuess: { value: '120V', confidence: 0.5, source: 'label', reason: 'load' }, ends: { to: { kind: 'placeholder', label: 'Fixtures' } } });
    expect(cableBlockers(row(data.cables, load))).toEqual(['Pick the cable code.']);
    expect(bulkCables(data, ids.l06m).map((x) => x.id)).not.toContain(load);
    expect(cableBlockers(c)).toEqual(['Pick the cable code.']);
    // the open questions lead the level's cable list
    expect(cablesOn(data, ids.l06m, 'open').slice(0, 4).map((x) => x.id).sort()).toEqual([ctl, feed, load, panelFeed].sort());
    expect(mismatchList(data, ids.l06m).map((m) => m.text)).toContain('A riser line with no wire code from CT06LCPA → "TO LOAD CKTS" — what is it? (guess: 120V (load circuits))');
    expect(bulkCables(data, ids.l06m).map((x) => x.id)).not.toContain(ctl);
  });

  it('Accept writes the picked code, clears the question and makes the library row (0-10V → Fixtures)', async () => {
    const { store, editor, ids, ctl, fixtures } = await withLines();
    // the panel's type requires a 0-10V and a panic run (the library is what says so, T199)
    await editor
      .forStream(LIBRARY_STREAM)
      .create('library_type', { project_id: null, model: 'ERP48', category: 'Relay panel', state: 'accepted', default_cables: [{ code: '0-10V', single_row: true, qty: 1 }, { code: 'P', single_row: true, qty: 1 }] }, { change_type: 'Master edit', reason: 'test' });
    const engine = engineFor(store, PROJECT, ME);
    await engine.run();
    const r2c = async () => (await loadDeviceCard(store, ids.panel))!.drafts.filter((d) => d.ruleId === 'R2g').map((d) => (d.payload.cable as { cable: string }).cable).sort();
    expect(await r2c()).toEqual(['0-10V', 'P']);
    await setCableCode(editor, store, await loadDraftReview(store, PROJECT), ctl, '0-10V');
    let data = await loadDraftReview(store, PROJECT);
    const res = await acceptCable(editor, store, data, row(data.cables, ctl), { confirm: true, riserBlob: 'ab'.repeat(32) });
    expect(res).toMatchObject({ linked: false, waiting: false });
    const cable = await store.get<Record<string, unknown>>('cable', res.cableId!);
    expect(cable).toMatchObject({ cable: '0-10V', single_row: true, origin: 'riser', vertical: 'CT06LCPA 0-10V', endpoint_confirmed: true });
    expect((cable!.riser_ref as Record<string, unknown>).bbox).toEqual([40, 70, 30, 9]);
    const ends = await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [res.cableId], orderBy: 'side' });
    expect(ends.map((e) => [e.side, e.device_id ?? e.placeholder_id, e.from_text, e.to_text])).toEqual([
      ['A', ids.panel, 'CT06LCPA', 'Fixtures'],
      ['B', fixtures, 'Fixtures', null],
    ]);
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, ctl)).toMatchObject({ code: '0-10V', state: 'edited', unknownCode: false, committed: true });
    expect(row(data.cables, ctl).conflicts).toEqual(['endpoint:low_confidence']);
    // the library's R2g draft for that row is gone: one cable, not two
    await engine.run();
    expect(await r2c()).toEqual(['P']);
  });

  it('meets the library row the device already has: linked, one cable not two (120V and 0-10V)', async () => {
    const { store, editor, ids, ctl, feed, fixtures, power } = await withLines();
    // an accepted library draft already made the panel's 0-10V row (another far end than the line's pick)
    const ends = [uuidv7(), uuidv7()];
    const { id: lib } = await editor.create('cable', { project_id: PROJECT, cable: '0-10V', qty: 1, single_row: true, origin: 'library', endpoint_confirmed: true, end_a_id: ends[0], end_b_id: ends[1] }, MASTER);
    await editor.create('cable_end', { id: ends[0], cable_id: lib, side: 'A', endpoint_kind: 'device', device_id: ids.panel, level_id: ids.l06m, from_text: 'CT06LCPA', to_text: 'Fixtures' }, MASTER);
    await editor.create('cable_end', { id: ends[1], cable_id: lib, side: 'B', endpoint_kind: 'placeholder', placeholder_id: ids.canyon, from_text: 'B3A Canyon' }, MASTER);
    await setCableCode(editor, store, await loadDraftReview(store, PROJECT), ctl, '0-10V');
    let data = await loadDraftReview(store, PROJECT);
    const res = await acceptCable(editor, store, data, row(data.cables, ctl), { confirm: false, riserBlob: 'cd'.repeat(32) });
    expect(res).toMatchObject({ linked: true, cableId: lib });
    expect(await store.list('cable', { where: "cable = '0-10V'" })).toHaveLength(1);
    expect(((await store.get<Record<string, unknown>>('cable', lib))!.riser_ref as Record<string, unknown>).draft).toBe(ctl);
    expect(fixtures).toBeTruthy();
    // the rack's 120V feed, accepted first: it is the library's row (D52's texts)
    await setCableCode(editor, store, await loadDraftReview(store, PROJECT), feed, '120V');
    data = await loadDraftReview(store, PROJECT);
    const r = await acceptCable(editor, store, data, row(data.cables, feed), { confirm: true });
    const e = await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [r.cableId], orderBy: 'side' });
    expect(e.map((x) => [x.device_id ?? x.placeholder_id, x.from_text, x.to_text])).toEqual([
      [ids.rack, '120v Power', 'Equipment rack'],
      [power, '120v Power', null],
    ]);
    expect(libraryRow('120V', realEnd(data, { kind: 'placeholder', id: power, label: '', levelId: null })!, realEnd(data, { kind: 'device', id: ids.rack, label: '', levelId: ids.l06m })!)).toMatchObject({ to: 'Equipment rack' });
    // a feed on any device reads From its source To the device (T204: no To by role, so its own name)
    expect(libraryRow('120V', realEnd(data, { kind: 'device', id: ids.panel, label: '', levelId: ids.l06m })!, realEnd(data, { kind: 'placeholder', id: power, label: '', levelId: null })!)).toMatchObject({ from: '120v Power', to: 'CT06LCPA', exact: false });
  });

  it('Accept on a load-circuit line makes the panel’s 120V → Fixtures row, never linked to its 120V feed (D221)', async () => {
    const { store, editor, ids, load, panelFeed, fixtures, power } = await withLines();
    // the panel's feed first: a 120V cable on the panel, to 120v Power
    await setCableCode(editor, store, await loadDraftReview(store, PROJECT), panelFeed, '120V');
    let data = await loadDraftReview(store, PROJECT);
    const f = await acceptCable(editor, store, data, row(data.cables, panelFeed), { confirm: false });
    expect(f).toMatchObject({ linked: false, waiting: false });
    await setCableCode(editor, store, await loadDraftReview(store, PROJECT), load, '120V');
    data = await loadDraftReview(store, PROJECT);
    const res = await acceptCable(editor, store, data, row(data.cables, load), { confirm: false, riserBlob: 'ef'.repeat(32) });
    expect(res).toMatchObject({ linked: false, waiting: false });
    expect(res.cableId).not.toBe(f.cableId);
    expect(await store.get<Record<string, unknown>>('cable', res.cableId!)).toMatchObject({ cable: '120V', single_row: true, origin: 'riser', vertical: 'CT06LCPA 120V' });
    const ends = await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [res.cableId], orderBy: 'side' });
    expect(ends.map((e) => [e.side, e.device_id ?? e.placeholder_id, e.from_text, e.to_text])).toEqual([
      ['A', ids.panel, 'CT06LCPA', 'Fixtures'],
      ['B', fixtures, 'Fixtures', null],
    ]);
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, load)).toMatchObject({ code: '120V', state: 'edited', unknownCode: false, committed: true });
    const panel = realEnd(data, { kind: 'device', id: ids.panel, label: '', levelId: ids.l06m })!;
    expect(libraryRow('120V', panel, realEnd(data, { kind: 'placeholder', id: fixtures, label: '', levelId: null })!)).toMatchObject({ from: 'CT06LCPA', to: 'Fixtures', exact: true });
    expect(libraryRow('120V', panel, realEnd(data, { kind: 'placeholder', id: power, label: '', levelId: null })!)).toMatchObject({ from: '120v Power', to: 'CT06LCPA', exact: false }); // its feed, another cable (T204)
    // a second iPad's copy of the same line meets that row: linked, one cable not two
    const again = await editor.create('draft_cable', { project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l06m, code: '120V', qty: 1, origin: 'riser', state: 'proposed', level_basis: 'riser_band', extraction: 'text', from_label: 'CT06LCPA', to_label: 'TO LOAD CKTS', confidence: 0.5, conflicts: [], candidates: [{ side: 'from', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.9 }, { side: 'to', kind: 'placeholder', id: fixtures, label: 'Fixtures', confidence: 0.5 }] }, { change_type: 'Master edit', reason: 'test' });
    data = await loadDraftReview(store, PROJECT);
    expect(await acceptCable(editor, store, data, row(data.cables, again.id), { confirm: false })).toMatchObject({ linked: true, cableId: res.cableId });
  });

  it('a line that is not a cable to survey is rejected with a reason', async () => {
    const { store, editor, load } = await withLines();
    let data = await loadDraftReview(store, PROJECT);
    await rejectDraft(editor, 'cable', row(data.cables, load), 'Not a cable to survey');
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, load)).toMatchObject({ state: 'rejected', code: null });
    expect(await store.list('cable', { where: 'cable IS NULL' })).toHaveLength(0);
  });
});

describe('panic drafts start at the EBDK (T206, D300 (6))', () => {
  const MASTER = { change_type: 'Master edit', reason: 'test' } as const;

  async function withPanic() {
    const s = await setup();
    const { store, editor, ids } = s;
    const ebdk = (await editor.create('device', { level_id: ids.l06m, display_id: '06M-03', category: 'Emergency Equipment', device: 'EBDK' }, MASTER)).id;
    const source = (await editor.create('placeholder', { project_id: PROJECT, label: 'Panic source (by others)', kind: 'external' }, MASTER)).id;
    const at = { panel: { kind: 'device', id: ids.panel, label: 'CT06LCPA' }, ebdk: { kind: 'device', id: ebdk, label: 'EBDK' }, source: { kind: 'placeholder', id: source, label: 'Panic source (by others)' } };
    /** A riser panic draft as the model read it, From `from` To `to`. */
    const draft = async (from: Record<string, unknown>, to: Record<string, unknown>) =>
      (
        await editor.create(
          'draft_cable',
          {
            project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l06m, code: 'P', qty: 1, origin: 'riser', state: 'proposed', level_basis: 'riser_band', extraction: 'model',
            from_label: from.label, to_label: to.label, confidence: 0.8, candidates: [{ side: 'from', confidence: 0.8, ...from }, { side: 'to', confidence: 0.8, ...to }],
          },
          MASTER,
        )
      ).id;
    const accept = async (id: string) => {
      const data = await loadDraftReview(store, PROJECT);
      return acceptCable(editor, store, data, row(data.cables, id), { confirm: true });
    };
    const ends = async (cableId: string | null) =>
      (await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [cableId], orderBy: 'side' })).map((e) => [e.side, e.device_id ?? e.placeholder_id, e.from_text, e.to_text ?? null]);
    const panics = async () => (await store.list<Record<string, unknown>>('cable', { where: "cable = 'P' AND deleted_at IS NULL" })).length;
    return { ...s, ebdk, source, at, draft, accept, ends, panics };
  }

  it('the EBDK end is side A, From the EBDK, whichever way round the draft has it; an EBDK to a placeholder is its own output', async () => {
    const { store, editor, ids, ebdk, source, at, draft, accept, ends } = await withPanic();
    const data = await loadDraftReview(store, PROJECT);
    const panel = realEnd(data, at.panel as never)!;
    const box = realEnd(data, at.ebdk as never)!;
    const src = realEnd(data, at.source as never)!;
    expect(panicOrder(panel, box).map((e) => e.id)).toEqual([ebdk, ids.panel]);
    expect(panicOrder(box, panel).map((e) => e.id)).toEqual([ebdk, ids.panel]);
    // a panel and a placeholder: its input, From the source To the panel, either way round
    expect(libraryRow('P', src, panel)).toMatchObject({ from: 'Panic source (by others)', to: 'CT06LCPA', exact: false });
    expect(libraryRow('P', box, src)).toBeNull();
    // read backward (From the panel To the EBDK): written From the EBDK, its end side A
    const back = await accept(await draft(at.panel, at.ebdk));
    expect(await ends(back.cableId)).toEqual([
      ['A', ebdk, 'EBDK', 'Panic to CT06LCPA'],
      ['B', ids.panel, 'CT06LCPA', 'Panic to EBDK'],
    ]);
    // a placeholder picked as a panel's source: the panel's input, its end side A
    await editor.delete('cable', back.cableId!, MASTER);
    const input = await accept(await draft(at.source, at.panel));
    expect(input.linked).toBe(false);
    expect(await ends(input.cableId)).toEqual([
      ['A', ids.panel, 'Panic source (by others)', 'CT06LCPA'],
      ['B', source, 'Panic source (by others)', null],
    ]);
  });

  it("the no-duplicate case: an EBDK's draft meeting a panel whose input is on a placeholder is that input — its source becomes the EBDK, one cable", async () => {
    const { editor, ids, ebdk, source, at, draft, accept, ends, panics } = await withPanic();
    // the panel's R2g input, accepted on its source placeholder
    const e = [uuidv7(), uuidv7()];
    const { id: input } = await editor.create('cable', { project_id: PROJECT, cable: 'P', qty: 1, single_row: true, origin: 'library', endpoint_confirmed: true, end_a_id: e[0], end_b_id: e[1] }, MASTER);
    await editor.create('cable_end', { id: e[0], cable_id: input, side: 'A', endpoint_kind: 'device', device_id: ids.panel, level_id: ids.l06m, from_text: 'Panic source (by others)', to_text: 'CT06LCPA', status: 'Issue' }, MASTER);
    await editor.create('cable_end', { id: e[1], cable_id: input, side: 'B', endpoint_kind: 'placeholder', placeholder_id: source, from_text: 'Panic source (by others)' }, MASTER);
    const res = await accept(await draft(at.ebdk, at.panel));
    expect(res).toMatchObject({ linked: true, cableId: input });
    expect(await panics()).toBe(1);
    // the panel keeps its end (side A, its number and survey); the source is the EBDK now
    expect(await ends(input)).toEqual([
      ['A', ids.panel, 'EBDK', 'CT06LCPA'],
      ['B', ebdk, 'EBDK', 'Panic to CT06LCPA'],
    ]);
    // a second EBDK draft to the same panel meets that cable (the same two ends): still one
    expect(await accept(await draft(at.panel, at.ebdk))).toMatchObject({ linked: true, cableId: input });
    expect(await panics()).toBe(1);
  });
});

describe('changing an open cable draft’s code (T128, round 2026-10-18 C-26)', () => {
  const MASTER = { change_type: 'Master edit', reason: 'test' } as const;

  async function withMisread() {
    const s = await setup();
    const { editor, ids } = s;
    const fixtures = (await editor.create('placeholder', { project_id: PROJECT, label: 'Fixtures', kind: 'fixtures' }, MASTER)).id;
    const power = (await editor.create('placeholder', { project_id: PROJECT, label: '120v Power', kind: 'power' }, MASTER)).id;
    // the panel's 0-10V leader the riser read as 120V: a feed, From the 120v Power source To the
    // panel, as the riser job writes a feed since T204 (D300 (3))
    const misread = (
      await editor.create('draft_cable', {
        project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l06m, code: '120V', qty: 1, origin: 'riser', state: 'proposed', level_basis: 'riser_band', extraction: 'text',
        from_label: '120v Power', to_label: 'CT06LCPA', confidence: 0.95, conflicts: [],
        candidates: [{ side: 'from', kind: 'placeholder', id: power, label: '120v Power', confidence: 0.95 }, { side: 'to', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.95 }],
      }, MASTER)
    ).id;
    return { ...s, fixtures, power, misread };
  }
  const change = async (s: Awaited<ReturnType<typeof withMisread>>, id: string, code: string) => setCableCode(s.editor, s.store, await loadDraftReview(s.store, PROJECT), id, code);

  it('offers the code on a draft with one, the draft turns round and the To follows it, and Accept writes edited (120V → 0-10V)', async () => {
    const s = await withMisread();
    const { store, editor, ids, misread, fixtures } = s;
    expect(row((await loadDraftReview(store, PROJECT)).cables, misread)).toMatchObject({ code: '120V', unknownCode: false, codeEdited: false, codeWas: undefined });
    await change(s, misread, '0-10V');
    let data = await loadDraftReview(store, PROJECT);
    const c = row(data.cables, misread);
    expect(c).toMatchObject({ code: '0-10V', codeWas: '120V', codeEdited: true, state: 'proposed', handPicked: { from: false, to: false } });
    // not a feed any more: From the panel, To the 0-10V's Fixtures (T204)
    expect(c.ends.from).toMatchObject({ kind: 'draft_device', id: ids.dD });
    expect(c.ends.to).toMatchObject({ kind: 'placeholder', id: fixtures, label: 'Fixtures' });
    expect(cableBlockers(c)).toEqual([]);
    const res = await acceptCable(editor, store, data, c, { confirm: true });
    const ends = await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [res.cableId], orderBy: 'side' });
    expect(ends.map((e) => [e.side, e.device_id ?? e.placeholder_id, e.from_text, e.to_text])).toEqual([
      ['A', ids.panel, 'CT06LCPA', 'Fixtures'],
      ['B', fixtures, 'Fixtures', null],
    ]);
    expect(await store.get<Record<string, unknown>>('cable', res.cableId!)).toMatchObject({ cable: '0-10V', single_row: true });
    data = await loadDraftReview(store, PROJECT);
    expect(row(data.cables, misread)).toMatchObject({ code: '0-10V', state: 'edited', committed: true });
  });

  it('back to its own code is no edit; the same code is no op', async () => {
    const s = await withMisread();
    const { store, editor, misread, power } = s;
    expect(await change(s, misread, '120V')).toEqual([]);
    await change(s, misread, '0-10V');
    await change(s, misread, '120V');
    const data = await loadDraftReview(store, PROJECT);
    const c = row(data.cables, misread);
    expect(c).toMatchObject({ code: '120V', codeWas: '120V', codeEdited: false, handPicked: { from: false, to: false } });
    // a feed again: From its source To the panel (T204)
    expect(c.ends.from).toMatchObject({ id: power, label: '120v Power' });
    expect(c.ends.to).toMatchObject({ kind: 'draft_device', id: s.ids.dD });
    await acceptCable(editor, store, data, c, { confirm: false });
    expect(row((await loadDraftReview(store, PROJECT)).cables, misread).state).toBe('accepted');
  });

  it('a To picked by hand stays; a code with no placeholder clears the one the old code gave', async () => {
    const s = await withMisread();
    const { store, editor, ids, misread, fixtures } = s;
    // P has no placeholder far end: it runs to a device the reviewer picks (D293 (1), D294), so the
    // feed's 120v Power goes and the To waits for a pick (T204) — also where a project still holds
    // an "EBDK panic wire" placeholder
    await change(s, misread, 'P');
    let c = row((await loadDraftReview(store, PROJECT)).cables, misread);
    expect(c.ends.from).toMatchObject({ kind: 'draft_device', id: ids.dD });
    expect(c.ends.to).toBeNull();
    expect(cableBlockers(c)).toEqual(['Pick the To end.']);
    await editor.create('placeholder', { project_id: PROJECT, label: 'EBDK panic wire', kind: 'custom' }, MASTER);
    await change(s, misread, '0-10V');
    expect(row((await loadDraftReview(store, PROJECT)).cables, misread).ends.to).toMatchObject({ id: fixtures });
    await change(s, misread, 'P');
    c = row((await loadDraftReview(store, PROJECT)).cables, misread);
    expect(c.ends.to).toBeNull();
    // the reviewer picks Fixtures by hand: a later code change leaves it
    await setEndpoint(editor, store, misread, 'to', { kind: 'placeholder', id: fixtures, label: 'Fixtures', levelId: null });
    await change(s, misread, '120V');
    c = row((await loadDraftReview(store, PROJECT)).cables, misread);
    expect(c).toMatchObject({ code: '120V', handPicked: { to: true } });
    expect(c.ends.to).toMatchObject({ id: fixtures });
  });

  it('a To that is not a code placeholder never follows; a closed draft asks to be reopened', async () => {
    const s = await withMisread();
    const { store, editor, ids, misread } = s;
    // c2: X to B3A Canyon (a fixture run) — the code changes, the far end stays
    await change(s, ids.c2, 'N');
    expect(row((await loadDraftReview(store, PROJECT)).cables, ids.c2)).toMatchObject({ code: 'N', codeEdited: true, ends: { to: { id: ids.canyon } } });
    await expect(change(s, ids.c2, 'Z')).rejects.toThrow(/Cable code/);
    await rejectDraft(editor, 'cable', row((await loadDraftReview(store, PROJECT)).cables, misread), 'Not a cable to survey');
    await expect(change(s, misread, '0-10V')).rejects.toThrow(/Reopen/);
  });
});

describe('draft review server helpers (T44)', () => {
  const bom: Batch = { id: 'b1', kind: 'bom', job_state: 'done', created_at: '2026-10-15T10:00:00Z', files: [{ name: 'BOM.pdf' }], stats: { file: 'BOM.pdf', drafts: 108, excluded: 1, flagged: 9, excluded_lines: [{ reason: 'service line', model: null, part_number: 'ENERGIZATION', description: 'Energization', qty: 1, source_ref: { kind: 'bom_line', page: 2, line: 7, bbox: [1, 2, 3, 4], level_code: '01' }, extraction: 'text' }] } };
  const riserOld: Batch = { id: 'r0', kind: 'riser', job_state: 'done', created_at: '2026-10-14T10:00:00Z', files: [{ name: 'riser.pdf' }], stats: { file: 'riser.pdf', blob: 'old' } };
  const riser: Batch = { id: 'r1', kind: 'riser', job_state: 'done', created_at: '2026-10-15T11:00:00Z', files: [{ name: 'riser.pdf' }], stats: { file: 'riser.pdf', blob: 'new', device_drafts: 93, merged_into_bom: 40, cable_drafts: 71, endpoints_unresolved: 0, claude: { cost_usd: 1.93 } } };
  const batches = [bom, riserOld, riser];

  it('finds the batch of a source, builds the crop URL, reads the riser blob', () => {
    expect(batchFor(batches, { kind: 'riser', file: 'riser.pdf', batchId: null })?.id).toBe('r1');
    expect(batchFor(batches, { kind: 'riser', file: 'riser.pdf', batchId: 'r0' })?.id).toBe('r0');
    expect(batchFor(batches, { kind: 'bom', file: 'other.pdf', batchId: null })).toBeNull();
    const url = cropUrl('https://survey.example/', bom, { kind: 'bom', label: '', file: 'BOM.pdf', batchId: 'b1', page: 3, bbox: [10.04, 20, 290, 12] }, { px: 800 });
    expect(url).toBe('https://survey.example/imports/b1/crop?page=3&bbox=10%2C20%2C290%2C12&pad=24&px=800');
    expect(cropUrl('https://s', null, { kind: 'bom', label: '', file: null, batchId: null, page: 1, bbox: [1, 1, 1, 1] })).toBeNull();
    expect(riserBlobFor(batches, 'riser.pdf')).toBe('new');
    expect(extractionLine('riser', riser)).toBe("Done: 93 device drafts (40 merged into the BOM's), 71 cable drafts, 0 far ends to pick · Claude $1.93");
    expect(extractionLine('bom', bom)).toBe('Done: 108 device drafts, 1 excluded lines, 9 flagged');
    const davinci: Batch = { id: 'd1', kind: 'davinci', job_state: 'done', files: [{ name: 'library.json' }, { name: 'DaVinci_categories.xlsx' }], stats: { created: 1130, updated: 2, unchanged: 0, placeable: 501, accessory_only: 631, vocab_drafts: 33, kept_accepted: 1, kept_rejected: 0, retired: ['P-NSPS-D-KIT', 'PI1002'], clashes: [{ type_id: 'x', model: 'P-NSPS-D', held_by: null }] } };
    expect(extractionLine('davinci', davinci)).toBe('Done: 1130 new drafts, 2 updated, 0 unchanged (501 device types, 631 accessories), 33 protocol drafts, 2 hand-made types retired, 1 model clash');
    expect(extractionLine('davinci', { ...davinci, stats: { ...davinci.stats, neuron_flags_corrected: 2 } })).toBe('Done: 1130 new drafts, 2 updated, 0 unchanged (501 device types, 631 accessories), 33 protocol drafts, 2 Neuron flags corrected, 2 hand-made types retired, 1 model clash');
    expect(extractionLine('davinci', { ...davinci, stats: { ...davinci.stats, neuron_flags_corrected: 1, categories_corrected: 22 } })).toBe('Done: 1130 new drafts, 2 updated, 0 unchanged (501 device types, 631 accessories), 33 protocol drafts, 1 Neuron flag corrected, 22 categories corrected, 2 hand-made types retired, 1 model clash');
    expect(extractionLine('davinci', { ...davinci, job_state: 'skipped' })).toBe('Already imported — this library and mapping were imported before');
  });

  it('lists excluded lines and knows which were promoted', async () => {
    const { store, editor } = await setup();
    const lines = excludedLines(batches);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ levelCode: '01', batch: { id: 'b1', file: 'BOM.pdf' } });
    await promoteExcluded(editor, PROJECT, lines[0]!.batch, lines[0]!, null);
    const data = await loadDraftReview(store, PROJECT);
    expect(promotedKeys(data.devices).has(lines[0]!.key)).toBe(true);
    expect(data.devices.find((d) => d.sourceRef?.promoted)).toMatchObject({ model: 'ENERGIZATION', levelId: null, levelCode: '01' });
  });

  it('counts the flagged open drafts for Needs review (D11)', async () => {
    const { store, editor, ids } = await setup();
    expect(await flaggedDraftCounts(store, PROJECT)).toEqual({ devices: 4, cables: 1 });
    const data = await loadDraftReview(store, PROJECT);
    await rejectDraft(editor, 'device', row(data.devices, ids.dF), 'Pooled; placed by the riser');
    expect(await flaggedDraftCounts(store, PROJECT)).toEqual({ devices: 3, cables: 1 });
  });
});

describe('draft roles (T115, D201)', () => {
  const MASTER = { change_type: 'Master edit' as const, reason: 'seed' };

  it("reads the extraction's role and finds the master's old-spelled device by it", async () => {
    const { store, editor, ids } = await setup();
    // a riser rack written the T115 way: role + D196 category, beside the master's `Equipment rack`
    const { id } = await editor.create('draft_device', { project_id: PROJECT, level_id: ids.l06m, model: 'ERN4-RM-120', category: 'Equipment Panels', role: 'equipment_rack', qty: 1, state: 'proposed', level_basis: 'riser_band' }, MASTER);
    const data = await loadDraftReview(store, PROJECT);
    const d = row(data.devices, id);
    expect(d.role).toBe('equipment_rack');
    expect(deviceForDraft(data, d)?.id).toBe(ids.rack);
    // a draft from before T115 has no role: its category's
    expect(row(data.devices, ids.dD).role).toBeNull();
    expect(draftRole(row(data.devices, ids.dD))).toBe('relay_panel');
    // `Power Distribution` names no role: compared by canonical category — the master's `Relay panel` is one
    expect(deviceForDraft(data, { ...d, id: uuidv7(), role: null, category: 'Power Distribution', name: null })?.id).toBe(ids.panel);
  });

  it('a category picked or edited by hand sets the role it names; a hand draft too', async () => {
    const { store, editor, ids } = await setup();
    const data = await loadDraftReview(store, PROJECT);
    await editDevice(editor, row(data.devices, ids.dA), { category: 'Sensor' });
    await editDevice(editor, row(data.devices, ids.dE), { category: 'Power Distribution' });
    const hand = await addDeviceDraft(editor, PROJECT, { levelId: ids.l02, model: 'EBDK', category: 'EBDK', qty: 1 });
    const after = await loadDraftReview(store, PROJECT);
    expect(row(after.devices, ids.dA)).toMatchObject({ category: 'Sensor', role: 'sensor' });
    expect(row(after.devices, ids.dE)).toMatchObject({ category: 'Power Distribution', role: null }); // the type decides
    expect(row(after.devices, hand)).toMatchObject({ category: 'Emergency Equipment', role: 'ebdk' });
  });

  it("placement's type match (T46): the catalogue type by model, its role before the draft's", () => {
    const t = (id: string, model: string, category: string, role: string | null): DeviceType => ({ id, model, aliases: [], state: 'accepted', category, needs_neuron_id: null, role });
    const types = new Map<string, DeviceType>([
      ['a', t('a', 'ERP24-FT-241P', 'Power Distribution', null)],
      ['b', t('b', 'UFMP8', 'Power Distribution', 'foundry_panel')],
      ['c', t('c', 'P-GWY', 'Equipment', null)],
    ]);
    expect(typeForDraft(types, { model: 'UFMP8', role: 'relay_panel', category: 'Power Distribution' })).toMatchObject({ type: { id: 'b' }, role: 'foundry_panel' });
    expect(typeForDraft(types, { model: 'erp24-ft-241p', role: 'relay_panel', category: 'Power Distribution' })).toMatchObject({ type: { id: 'a' }, role: 'relay_panel' });
    expect(typeForDraft(types, { model: 'P-GWY', role: 'other', category: 'Equipment' })).toMatchObject({ type: { id: 'c' }, role: 'other' });
    expect(typeForDraft(types, { model: 'PI1002', role: null, category: 'Station' })).toEqual({ type: null, role: 'station' });
  });
});

describe('accessory drafts (T126, round 2026-10-18 C-38)', () => {
  const ctx = { change_type: 'Master edit' as const, reason: 'test' };
  /** The catalogue's touchscreen with its backboxes, the 18U rack with its outlet strip; drafts of them on 01. */
  async function seed() {
    const s = await setup();
    const { editor, ids } = s;
    const lt = (f: Record<string, unknown>) => editor.create('library_type', { project_id: null, state: 'accepted', ...f }, ctx);
    await lt({ model: 'P-TS7-E', category: 'Touchscreen', role: 'touchscreen', optional_accessories: [{ model: 'P-LCD-SBB', expected_qty: null }] });
    await lt({ model: 'P-LCD-SBB', aliases: ['7" Touchscreen Surface Back Box'], accessory_only: true, state: 'draft' });
    await lt({ model: 'SGE1552', aliases: ['8 Outlet Strip'], accessory_only: true, state: 'draft' });
    const bom = (page: number, line: number) => ({ kind: 'bom_line', file: 'BOM.pdf', page, line, bbox: [10, 20, 300, 32], venue: 'Level 1' });
    const dd = async (f: Record<string, unknown>) => (await editor.create('draft_device', { project_id: PROJECT, import_batch_id: ids.bom, level_id: ids.l01, state: 'proposed', confidence: 0.95, qty: 1, ...f }, ctx)).id;
    const far = await dd({ model: 'P-TS7-E', category: 'Touchscreen', source_ref: bom(1, 900) });
    const near = await dd({ model: 'P-TS7-E', category: 'Touchscreen', source_ref: bom(1, 500) });
    const backbox = await dd({ model: 'P-LCD-SBB', category: 'Touchscreen', qty: 2, source_ref: bom(1, 510) });
    const strip = await dd({ model: '8 Outlet Strip', category: 'Equipment', state: 'accepted', source_ref: bom(1, 520) });
    return { ...s, far, near, backbox, strip };
  }

  it('flags a draft of an accessory-only model with its nearest parent, out of Accept and Accept all', async () => {
    const { store, ids, near, backbox, strip } = await seed();
    const data = await loadDraftReview(store, PROJECT);
    const b = row(data.devices, backbox);
    expect(b.accessoryOf).toEqual({ model: 'P-LCD-SBB', parentId: near, parentLabel: 'P-TS7-E' });
    expect(b.flagged).toBe(true);
    expect(deviceBlockers(b)).toContain('An accessory, never a device: fold it into its parent or reject it.');
    expect(bulkDevices(data, ids.l01).map((d) => d.id)).not.toContain(backbox);
    // the strip's 18U rack is not a draft here: only Reject
    expect(row(data.devices, strip).accessoryOf).toEqual({ model: 'SGE1552', parentId: null, parentLabel: null });
    expect(mismatchList(data, ids.l01).map((m) => m.text)).toEqual(
      expect.arrayContaining(['P-LCD-SBB is an accessory of P-TS7-E — fold it in', '8 Outlet Strip is an accessory and no draft here lists it — reject it']),
    );
    expect(row(data.devices, near).accessoryOf).toBeNull();
    // the unplaced list never offers either (accepted or not)
    const { loadUnplaced } = await import('../placement/model');
    expect((await loadUnplaced(store, PROJECT, ids.l01))!.items.some((i) => i.kind === 'draft' && (i.draftId === strip || i.draftId === backbox))).toBe(false);
  });

  it('Fold puts the line on the parent and deletes the accessory draft, in one group', async () => {
    const { store, editor, near, backbox, strip } = await seed();
    let data = await loadDraftReview(store, PROJECT);
    expect(foldBlockers(data, row(data.devices, strip))).toEqual(['No draft of this level lists SGE1552: reject it.']);
    await expect(foldAccessory(editor, store, data, row(data.devices, strip))).rejects.toThrow(DraftError);
    const ops = await foldAccessory(editor, store, data, row(data.devices, backbox));
    expect(new Set(ops.map((o) => o.group_id)).size).toBe(1);
    expect(ops.map((o) => o.kind)).toEqual(['set', 'delete']);
    expect(ops[0]!.reason).toBe('Draft review: P-LCD-SBB ×2 folded into P-TS7-E as an accessory');
    data = await loadDraftReview(store, PROJECT);
    expect(data.devices.some((d) => d.id === backbox)).toBe(false);
    expect(row(data.devices, near).accessories).toEqual([{ model: 'P-LCD-SBB', qty: 2, role: 'accessory' }]);
    const raw = await store.get<Record<string, unknown>>('draft_device', near);
    expect(raw!.accessories).toEqual([expect.objectContaining({ model: 'P-LCD-SBB', qty: 2, role: 'accessory', folded_from: backbox, source_ref: expect.objectContaining({ page: 1, line: 510 }) })]);
    // the strip is rejected instead
    await rejectDraft(editor, 'device', row(data.devices, strip), 'An accessory of the 18U rack');
    expect(row((await loadDraftReview(store, PROJECT)).devices, strip)).toMatchObject({ state: 'rejected', accessoryOf: null });
  });

  it('Fold waits while a cable draft runs to the accessory', async () => {
    const { store, editor, ids, backbox } = await seed();
    await editor.create('draft_cable', { project_id: PROJECT, level_id: ids.l01, code: 'N', qty: 1, origin: 'riser', state: 'proposed', candidates: [{ side: 'to', kind: 'draft_device', id: backbox, label: 'P-LCD-SBB' }] }, ctx);
    const data = await loadDraftReview(store, PROJECT);
    expect(foldBlockers(data, row(data.devices, backbox))).toEqual(['A cable draft runs to it: give that cable another end first.']);
  });
});

describe('power feeds read From their source (T204, D300 (3), (4))', () => {
  const MASTER = { change_type: 'Master edit', reason: 'test' } as const;

  async function withFeeds() {
    const s = await setup();
    const { editor, ids } = s;
    const ph = async (label: string, kind: string) => (await editor.create('placeholder', { project_id: PROJECT, label, kind }, MASTER)).id;
    const fixtures = await ph('Fixtures', 'fixtures');
    const p120 = await ph('120v Power', 'power');
    const p277 = await ph('277v Power', 'power');
    const line = async (f: Record<string, unknown>) =>
      (await editor.create('draft_cable', { project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l06m, code: null, qty: 1, origin: 'riser', state: 'proposed', level_basis: 'riser_band', extraction: 'text', confidence: 0.5, conflicts: ['code:unknown'], ...f }, MASTER)).id;
    // the rack's feed as the riser job writes a feed since T204: From the source To the rack
    const feed = await line({
      from_label: '1Ø, 2 WIRE + GND 120V', to_label: 'Equipment Rack 18U',
      candidates: [{ side: 'from', kind: 'placeholder', id: p120, label: '120v Power', confidence: 0.5 }, { side: 'code', value: '120V', confidence: 0.5, source: 'label' }, { side: 'to', kind: 'draft_device', id: ids.dRack, label: 'Equipment Rack 18U', confidence: 0.9 }],
    });
    // the panel's 0-10V leader: From the panel To Fixtures
    const ctl = await line({
      from_label: 'CT06LCPA', to_label: 'TO 0-10V CONTROL',
      candidates: [{ side: 'from', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.9 }, { side: 'code', value: '0-10V', confidence: 0.5, source: 'label' }, { side: 'to', kind: 'placeholder', id: fixtures, label: 'Fixtures', confidence: 0.5 }],
    });
    // the panel's load circuits, 120V to Fixtures (D221)
    const load = await line({
      from_label: 'CT06LCPA', to_label: 'TO LOAD CKTS',
      candidates: [{ side: 'from', kind: 'draft_device', id: ids.dD, label: 'CT06LCPA', confidence: 0.9 }, { side: 'code', value: '120V', confidence: 0.5, source: 'label', reason: 'load' }, { side: 'to', kind: 'placeholder', id: fixtures, label: 'Fixtures', confidence: 0.5 }],
    });
    return { ...s, fixtures, p120, p277, feed, ctl, load };
  }
  const change = async (s: Awaited<ReturnType<typeof withFeeds>>, id: string, code: string) => setCableCode(s.editor, s.store, await loadDraftReview(s.store, PROJECT), id, code);
  const endsOf = async (store: Store, cableId: string) =>
    (await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ?', params: [cableId], orderBy: 'side' })).map((e) => [e.side, e.device_id ?? e.placeholder_id, e.from_text, e.to_text]);

  it('277V and 208V are cable codes; a feed draft accepts From its source To the device (never "From EBDK To 120v Power")', async () => {
    const s = await withFeeds();
    const { store, editor, ids, feed, p120 } = s;
    let data = await loadDraftReview(store, PROJECT);
    expect(data.codes).toEqual(expect.arrayContaining(['120V', '277V', '208V']));
    await change(s, feed, '120V');
    data = await loadDraftReview(store, PROJECT);
    const res = await acceptCable(editor, store, data, row(data.cables, feed), { confirm: true });
    expect(await store.get<Record<string, unknown>>('cable', res.cableId!)).toMatchObject({ cable: '120V', single_row: true });
    // the device is side A, the one Connections row: From the source To what it feeds (R2g.to_120v by role)
    expect(await endsOf(store, res.cableId!)).toEqual([
      ['A', ids.rack, '120v Power', 'Equipment rack'],
      ['B', p120, '120v Power', null],
    ]);
  });

  it('a code change follows the code: 120V → 277V moves the source, 0-10V → 208V turns the draft round, back again turns it back', async () => {
    const s = await withFeeds();
    const { store, editor, ids, feed, ctl, fixtures, p277 } = s;
    await change(s, feed, '277V');
    const data = await loadDraftReview(store, PROJECT);
    let c = row(data.cables, feed);
    expect(c.ends.from).toMatchObject({ kind: 'placeholder', id: p277, label: '277v Power' });
    expect(c.ends.to).toMatchObject({ kind: 'draft_device', id: ids.dRack });
    expect(c.handPicked).toEqual({ from: false, to: false });
    const res = await acceptCable(editor, store, data, c, { confirm: false });
    expect(await endsOf(store, res.cableId!)).toEqual([
      ['A', ids.rack, '277v Power', 'Equipment rack'],
      ['B', p277, '277v Power', null],
    ]);
    // 0-10V → 208V: a feed now, so From the source; the project has no 208v Power placeholder, so
    // the From is left for the reviewer and the old code's Fixtures is not kept
    await change(s, ctl, '208V');
    c = row((await loadDraftReview(store, PROJECT)).cables, ctl);
    expect(c.ends.from).toBeNull();
    expect(c.ends.to).toMatchObject({ kind: 'draft_device', id: ids.dD });
    expect(cableBlockers(c)).toEqual(['Pick the From end.']);
    // back to 0-10V: From the panel, To Fixtures again
    await change(s, ctl, '0-10V');
    c = row((await loadDraftReview(store, PROJECT)).cables, ctl);
    expect(c.ends.from).toMatchObject({ kind: 'draft_device', id: ids.dD });
    expect(c.ends.to).toMatchObject({ kind: 'placeholder', id: fixtures });
  });

  it("the project's own nomenclature (Rule defaults) is what follows the code; an end picked by hand stays", async () => {
    const s = await withFeeds();
    const { store, editor, ids, feed, ctl, p120 } = s;
    const own = (await editor.create('placeholder', { project_id: PROJECT, label: '208V Normal Power', kind: 'power' }, MASTER)).id;
    await setRuleParam(editor, 'R2g', 'far', { '208V': '208V Normal Power' });
    await setRuleParam(editor, 'R2g', 'from', { '208V': '208V Normal Power' });
    await change(s, ctl, '208V');
    let data = await loadDraftReview(store, PROJECT);
    let c = row(data.cables, ctl);
    expect(c.ends.from).toMatchObject({ id: own, label: '208V Normal Power' });
    expect(c.ends.to).toMatchObject({ kind: 'draft_device', id: ids.dD });
    const res = await acceptCable(editor, store, data, c, { confirm: false });
    // a relay panel has no To by role: the feed reads To the panel itself
    expect(await endsOf(store, res.cableId!)).toEqual([
      ['A', ids.panel, '208V Normal Power', 'CT06LCPA'],
      ['B', own, '208V Normal Power', null],
    ]);
    // the reviewer picks another source by hand: a later code change leaves it as it is
    const panelLp = (await editor.create('placeholder', { project_id: PROJECT, label: 'Panel LP-2A', kind: 'power' }, MASTER)).id;
    await setEndpoint(editor, store, feed, 'from', { kind: 'placeholder', id: panelLp, label: 'Panel LP-2A', levelId: null });
    await change(s, feed, '277V');
    data = await loadDraftReview(store, PROJECT);
    c = row(data.cables, feed);
    expect(c).toMatchObject({ code: '277V', handPicked: { from: true } });
    expect(c.ends.from).toMatchObject({ id: panelLp });
    expect(c.ends.from!.id).not.toBe(p120);
  });

  it("a feed meets the device's feed, never its load circuits (D221)", async () => {
    const s = await withFeeds();
    const { store, editor, ids, load, ctl, fixtures, p120 } = s;
    await change(s, load, '120V');
    let data = await loadDraftReview(store, PROJECT);
    const l = await acceptCable(editor, store, data, row(data.cables, load), { confirm: false });
    expect(await endsOf(store, l.cableId!)).toEqual([
      ['A', ids.panel, 'CT06LCPA', 'Fixtures'],
      ['B', fixtures, 'Fixtures', null],
    ]);
    // the panel's 0-10V leader re-read as its 120V feed: a cable of its own, not the load's
    await change(s, ctl, '120V');
    data = await loadDraftReview(store, PROJECT);
    const f = await acceptCable(editor, store, data, row(data.cables, ctl), { confirm: false });
    expect(f).toMatchObject({ linked: false });
    expect(f.cableId).not.toBe(l.cableId);
    expect(await endsOf(store, f.cableId!)).toEqual([
      ['A', ids.panel, '120v Power', 'CT06LCPA'],
      ['B', p120, '120v Power', null],
    ]);
  });
});

describe('a level\'s Unison host (T208, D314)', () => {
  const MASTER = { change_type: 'Master edit', reason: 'test' } as const;

  it('the riser\'s landing once its host is placed, a person\'s pick over it, the question while a level has stations and neither', async () => {
    const { store, editor, ids: k } = await setup();
    const ref = (await store.get<Record<string, unknown>>('draft_device', k.dE))!.source_ref as Record<string, unknown>;
    const chip = (code: string, levelId: string | null) => ({ kind: 'riser_unison', file: 'riser.pdf', page: 1, sheet: '001', band: 'p1c0b9', bbox: [1398, 2132, 21, 10], chip: 'u10', level_code: code, level_id: levelId, chips: 1, traced: true });
    // the riser lands 01's chain on the 02 UFMP4 draft (a stand-in host here), which nobody has placed yet
    await editor.setField('draft_device', k.dE, 'source_ref', { ...ref, unison: [chip('01', k.l01)] }, MASTER);
    await editor.create('device', { level_id: k.l01, category: 'Station', device: 'PI1002', display_id: '01-S1' }, MASTER);
    await editor.create('device', { level_id: k.l01, category: 'Sensor', device: 'P-DOC-W', display_id: '01-D1' }, MASTER);
    await editor.create('device', { level_id: k.l06, category: 'Station', device: 'PI1002', display_id: '06-S1' }, MASTER);
    let data = await loadDraftReview(store, PROJECT);
    // 01 waits for its host to be placed; 06 has a station and nothing, so it is asked; 02 and 06M have no station and no landing of their own
    expect(data.hosts.map((h) => [h.levelCode, h.devices, h.state, h.host?.label ?? null])).toEqual([
      ['01', 2, 'pending', null],
      ['06', 1, 'ask', null],
    ]);
    expect(hostText(hostOn(data, k.l01)!)).toBe('01’s stations and sensors (2): waiting for UFMP4 (draft, 02) to be placed');
    expect(hostText(hostOn(data, k.l06)!)).toBe('06’s stations and sensors (1): no host yet — pick the device their Unison lands on');
    expect(hostOn(data, k.l02)).toBeNull();
    // the picker offers the level's own NSPS and racks first: 06 has none, 06M its rack
    expect(hostSuggestions(data, hostOn(data, k.l06)!)).toEqual([]);
    expect(hostSuggestions(data, { levelId: k.l06m, landings: [] }).map((e) => e.label)).toEqual(['06M-01 Equipment Rack 18U']);
    // the answer for 06 is 06M's rack: one Master edit op on the level
    const op = await setUnisonHost(editor, store, k.l06, k.rack);
    expect(op).toMatchObject({ entity_kind: 'level', entity_id: k.l06, kind: 'set', field: 'unison_host_id', now: k.rack, change_type: 'Master edit', reason: 'Unison host of 06: 06M-01 Equipment Rack 18U' });
    // placing the UFMP4 from its draft answers 01 from the riser, with no question
    const placed = await editor.create('device', { level_id: k.l02, category: 'Foundry panel', device: 'UFMP4', display_id: '02-01', baseline_ref_id: k.dE, origin: 'baseline' }, MASTER);
    data = await loadDraftReview(store, PROJECT);
    expect(data.hosts.map((h) => [h.levelCode, h.state, h.host?.id ?? null])).toEqual([
      ['01', 'riser', placed.id],
      ['06', 'picked', k.rack],
    ]);
    expect(hostText(hostOn(data, k.l01)!)).toBe('01’s stations and sensors (2) → 02-01 UFMP4 · from the riser');
    expect(hostText(hostOn(data, k.l06)!)).toBe('06’s stations and sensors (1) → 06M-01 Equipment Rack 18U · picked');
    expect(hostSuggestions(data, hostOn(data, k.l01)!).map((e) => e.id)).toEqual([placed.id]);
    // a pick wins over the riser, and clearing it goes back to the landing
    await setUnisonHost(editor, store, k.l01, k.rack);
    expect(hostOn(await loadDraftReview(store, PROJECT), k.l01)).toMatchObject({ state: 'picked', host: { id: k.rack }, landings: [{ levelCode: '01' }] });
    const cleared = await setUnisonHost(editor, store, k.l01, null);
    expect(cleared).toMatchObject({ field: 'unison_host_id', now: null, reason: 'Unison host of 01: the riser' });
    expect(hostOn(await loadDraftReview(store, PROJECT), k.l01)).toMatchObject({ state: 'riser', host: { id: placed.id } });
    await expect(setUnisonHost(editor, store, k.l01, uuidv7())).rejects.toThrow(/not on this iPad/);
    // the rules read the same hosts: 01's two run to the UFMP4, 06's one to the rack, and each host gets its generic row
    const engine = engineFor(store, PROJECT, ME);
    await engine.run();
    const drafts = await store.list<Record<string, unknown>>('proposal', { where: `project_id = ? AND rule_id = 'R2e' AND state = 'proposed'`, params: [PROJECT] });
    const farOf = (p: Record<string, unknown>) => (p.payload as { ends: Record<string, unknown>[] }).ends[1]!.device_id;
    const runsTo = (id: string) => drafts.filter((p) => p.discriminator === 'U' && farOf(p) === id).length;
    expect([runsTo(placed.id), runsTo(k.rack)]).toEqual([2, 1]);
    expect(drafts.filter((p) => p.discriminator === 'bus').map((p) => (p.subject as { entity_id: string }).entity_id).sort()).toEqual([placed.id, k.rack].sort());
  });

  it('a level with several hosts (T223, D329): each station runs to its own chain\'s host, no level question, the uncovered one picked on its card', async () => {
    const { store, editor, ids: k } = await setup();
    const cell = (area: string) => `TICKETING LVL - AREA ${area}`;
    const landing = (area: string) => ({ kind: 'riser_unison', file: 'IAH_riser.pdf', page: 1, sheet: '001', band: 'p1r4c0', bbox: [10, 10, 12, 5], cell: cell(area), chip: 'u1', level_code: '01', level_id: k.l01, chips: 1, traced: true });
    const draft = (model: string, category: string, role: string, ref: Record<string, unknown>, more: Record<string, unknown> = {}) =>
      editor.create('draft_device', { project_id: PROJECT, level_id: k.l01, model, category, role, qty: 1, state: 'accepted', source_ref: { kind: 'riser_symbol', page: 1, ...ref }, ...more }, MASTER);
    // an NSPS kit takes areas 44 and 45, a DIN28 area 46; three station symbols, one in a cell with no landing
    const kitDraft = await draft('P-NSPS-D', 'Equipment', 'nsps', { cell: cell('44'), unison: [landing('44'), landing('45')] });
    const dinDraft = await draft('DIN28', 'Equipment Rack', 'equipment_rack', { cell: cell('46'), unison: [landing('46')] }, { name: 'DIN28 Area 46' });
    const s44 = await draft('PI1002', 'Station', 'station', { cell: cell('44') });
    const s46 = await draft('PI1002', 'Station', 'station', { cell: cell('46') });
    const s99 = await draft('PI1002', 'Station', 'station', { cell: cell('99') });
    const place = (d: { id: string }, fields: Record<string, unknown>) => editor.create('device', { level_id: k.l01, baseline_ref_id: d.id, origin: 'baseline', ...fields }, MASTER);
    const kit = await place(kitDraft, { category: 'NSPS', device: 'P-NSPS-D', display_id: '01-01' });
    const a = await place(s44, { category: 'Station', device: 'PI1002', display_id: '01-S1' });
    const b = await place(s46, { category: 'Station', device: 'PI1002', display_id: '01-S2' });
    const c = await place(s99, { category: 'Station', device: 'PI1002', display_id: '01-S3' });

    // Review drafts: nothing to pick for the level; each landing names its area
    let data = await loadDraftReview(store, PROJECT);
    const host = hostOn(data, k.l01)!;
    expect([host.state, host.host, host.devices]).toEqual(['several', null, 3]);
    expect(hostText(host)).toBe('01’s stations and sensors (3): each runs to its own area’s host — 2 hosts on the riser');
    expect(data.landings.map(landingText)).toEqual([
      '01 · TICKETING LVL - AREA 44’s stations and sensors → 01-01 P-NSPS-D (in the baseline)',
      '01 · TICKETING LVL - AREA 45’s stations and sensors → 01-01 P-NSPS-D (in the baseline)',
      '01 · TICKETING LVL - AREA 46’s stations and sensors → DIN28 DIN28 Area 46 (draft, 01)',
    ]);
    expect(new Set(data.landings.map((l) => l.id)).size).toBe(3);

    // the rules, through the snapshot the engine loads: 44's station runs to the kit, 46's waits
    // for its DIN28, 99's is asked by itself — never the level
    const engine = engineFor(store, PROJECT, ME);
    const runs = async () => {
      await engine.run();
      const drafts = await store.list<Record<string, unknown>>('proposal', { where: `project_id = ? AND rule_id = 'R2e' AND state = 'proposed'`, params: [PROJECT] });
      const farOf = (p: Record<string, unknown>) => (p.payload as { ends: Record<string, unknown>[] }).ends[1]!.device_id;
      return drafts.filter((p) => p.discriminator === 'U').map((p) => [(p.subject as { entity_id: string }).entity_id, farOf(p)]).sort();
    };
    const asked = async () =>
      (await store.list<Record<string, unknown>>('finding', { where: `project_id = ? AND lint_id = 'lint.unison_host' AND state = 'open'`, params: [PROJECT] })).map((f) => [(f.subject as { entity_kind: string }).entity_kind, (f.subject as { entity_id: string }).entity_id]);
    expect(await runs()).toEqual([[a.id, kit.id]]);
    expect(await asked()).toEqual([['device', c.id]]);

    // the card of the one asked: the row says so and offers the project's hosts, this level's first
    let card = (await loadDeviceCard(store, c.id))!;
    expect(card.unison).toMatchObject({ picked: null, asked: true });
    expect(card.unison!.choices.filter((x) => x.sameLevel).map((x) => x.label)).toEqual(['01-01 P-NSPS-D']);
    expect((await loadDeviceCard(store, kit.id))!.unison).toBeNull(); // a host has no such row
    await expect(setDeviceUnisonHost(editor, c.id, c.id, 'itself')).rejects.toThrow(/its own/);
    const op = await setDeviceUnisonHost(editor, c.id, kit.id, '01-01 P-NSPS-D');
    expect(op).toMatchObject({ entity_kind: 'device', entity_id: c.id, kind: 'set', field: 'unison_host_id', now: kit.id, change_type: 'Master edit', reason: 'Unison host: 01-01 P-NSPS-D' });
    expect(await runs()).toEqual([[a.id, kit.id], [c.id, kit.id]].sort());
    expect(await asked()).toEqual([]);
    card = (await loadDeviceCard(store, c.id))!;
    expect(card.unison).toMatchObject({ picked: { id: kit.id, label: '01-01 P-NSPS-D' }, asked: false });

    // the DIN28 placed from its draft: area 46's station gets its run with no one asked
    const din = await place(dinDraft, { category: 'Equipment Rack', device: 'DIN28', panel_name: 'DIN28 Area 46', display_id: '01-02' });
    expect(await runs()).toEqual([[a.id, kit.id], [b.id, din.id], [c.id, kit.id]].sort());
    data = await loadDraftReview(store, PROJECT);
    expect(data.landings.map(landingText)[2]).toBe('01 · TICKETING LVL - AREA 46’s stations and sensors → 01-02 DIN28 Area 46 (in the baseline)');
    // back to the riser: 99 has no landing, so it is asked again
    expect(await setDeviceUnisonHost(editor, c.id, null, null)).toMatchObject({ now: null, reason: 'Unison host: back to the riser' });
    await runs();
    expect(await asked()).toEqual([['device', c.id]]);
  });
});

describe("a device placed from a draft is that draft's own (T234, D332)", () => {
  const MASTER = { change_type: 'Master edit', reason: 'test' } as const;

  it('two untagged EBDK drafts of one level: the first one placed takes its own feed and panic run, never the other’s', async () => {
    const { store, editor, ids } = await setup();
    // IAH's Level 01 as its riser draws it: an EBDK and a relay panel per area, each EBDK a draft with no tag
    const p277 = (await editor.create('placeholder', { project_id: PROJECT, label: '277v Power', kind: 'power' }, MASTER)).id;
    const dev = async (f: Record<string, unknown>) =>
      (await editor.create('draft_device', { project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l01, qty: 1, state: 'accepted', level_basis: 'riser_band', confidence: 0.9, ...f }, MASTER)).id;
    const area = async (cell: string, panel: string) => {
      const ebdk = await dev({ model: 'EBDK', category: 'Emergency Equipment', role: 'ebdk', source_ref: { kind: 'riser_symbol', cell } });
      const rp = await dev({ model: 'ERP48-FT-481P', name: panel, category: 'Power Distribution', role: 'relay_panel', source_ref: { kind: 'riser_symbol', cell } });
      const cable = async (code: string, from: Record<string, unknown>, to: Record<string, unknown>) =>
        (
          await editor.create(
            'draft_cable',
            { project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l01, code, qty: 1, origin: 'riser', state: 'proposed', level_basis: 'riser_band', confidence: 0.9, from_label: from.label, to_label: to.label, candidates: [{ side: 'from', confidence: 0.9, ...from }, { side: 'to', confidence: 0.9, ...to }] },
            MASTER,
          )
        ).id;
      const feed = await cable('277V', { kind: 'placeholder', id: p277, label: '277v Power' }, { kind: 'draft_device', id: ebdk, label: 'EBDK' });
      const panic = await cable('P', { kind: 'draft_device', id: ebdk, label: 'EBDK' }, { kind: 'draft_device', id: rp, label: panel });
      return { ebdk, rp, feed, panic };
    };
    const a44 = await area('TICKETING LVL - AREA 44', 'H1NA-RP2');
    const a63 = await area('TICKETING LVL - AREA 63', 'H1SA-RP4');
    // every cable draft accepted before anything is placed: a feed names its EBDK draft (D235), a panic run waits
    for (const id of [a44.feed, a44.panic, a63.feed, a63.panic]) {
      const data = await loadDraftReview(store, PROJECT);
      await acceptCable(editor, store, data, row(data.cables, id), { confirm: true });
    }
    const onDraft = async (draft: string) =>
      (await store.db.query<Record<string, unknown>>(`SELECT e.device_id, c.cable FROM cable_end e JOIN cable c ON c.id = e.cable_id WHERE e.draft_device_id = ? AND e.deleted_at IS NULL ORDER BY c.cable`, [draft])).map((e) => [e.cable, e.device_id]);
    const onDevice = async (device: string) =>
      (await store.db.query<Record<string, unknown>>(`SELECT c.cable, e.from_text, e.to_text FROM cable_end e JOIN cable c ON c.id = e.cable_id WHERE e.device_id = ? AND e.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY c.cable`, [device])).map((e) => [e.cable, e.from_text, e.to_text]);
    expect(await onDraft(a44.ebdk)).toEqual([['277V', null]]);
    expect(await onDraft(a63.ebdk)).toEqual([['277V', null]]);

    // the first EBDK is placed from the Area 44 draft: the only EBDK on the level, and no look-alike of Area 63's
    const first = (await editor.create('device', { level_id: ids.l01, display_id: '01-01', category: 'Emergency Equipment', device: 'EBDK', baseline_ref_id: a44.ebdk }, MASTER)).id;
    let data = await loadDraftReview(store, PROJECT);
    expect(deviceForDraft(data, row(data.devices, a44.ebdk))?.id).toBe(first);
    expect(deviceForDraft(data, row(data.devices, a63.ebdk))).toBeNull();
    // Area 63's EBDK is still a draft to pick as an end, not "that device"
    expect(endpointChoices(data, ids.l01).some((c) => c.end.kind === 'draft_device' && c.end.id === a63.ebdk)).toBe(true);
    await commitWaitingCables(editor, store, PROJECT);
    expect(await onDevice(first)).toEqual([
      ['277V', '277v Power', 'EBDK'],
      ['P', 'EBDK', 'Panic to H1NA-RP2'],
    ]);
    expect(await onDraft(a63.ebdk)).toEqual([['277V', null]]);

    // the second EBDK gets its own two when it is placed
    const second = (await editor.create('device', { level_id: ids.l01, display_id: '01-25', category: 'Emergency Equipment', device: 'EBDK', baseline_ref_id: a63.ebdk }, MASTER)).id;
    await commitWaitingCables(editor, store, PROJECT);
    expect(await onDevice(first)).toHaveLength(2);
    expect(await onDevice(second)).toEqual([
      ['277V', '277v Power', 'EBDK'],
      ['P', 'EBDK', 'Panic to H1SA-RP4'],
    ]);
    data = await loadDraftReview(store, PROJECT);
    expect(deviceForDraft(data, row(data.devices, a63.ebdk))?.id).toBe(second);
  });

  it('the seeded master’s device is still its draft’s look-alike; one placed from another draft is nobody’s', async () => {
    const { store, editor, ids } = await setup();
    let data = await loadDraftReview(store, PROJECT);
    // D30: the master's rack and panel, never placed from a draft
    expect(deviceForDraft(data, row(data.devices, ids.dRack))?.id).toBe(ids.rack);
    expect(deviceForDraft(data, row(data.devices, ids.dD))?.id).toBe(ids.panel);
    // a UFMP4 placed on 02 from another draft is not the look-alike of the level's own UFMP4 draft, by role or by tag
    const other = (await editor.create('draft_device', { project_id: PROJECT, import_batch_id: ids.riser, level_id: ids.l02, model: 'UFMP8', name: 'FP-1', category: 'Power Distribution', role: 'foundry_panel', qty: 1, state: 'accepted', level_basis: 'riser_band' }, MASTER)).id;
    await editor.create('device', { level_id: ids.l02, display_id: '02-01', category: 'Power Distribution', device: 'UFMP8', panel_name: 'FP-1', baseline_ref_id: other }, MASTER);
    data = await loadDraftReview(store, PROJECT);
    expect(deviceForDraft(data, row(data.devices, ids.dE))).toBeNull();
    const twin = (await editor.create('draft_device', { project_id: PROJECT, import_batch_id: ids.bom, level_id: ids.l02, model: 'UFMP8', name: 'FP-1', category: 'Power Distribution', role: 'foundry_panel', qty: 1, state: 'accepted', level_basis: 'venue' }, MASTER)).id;
    data = await loadDraftReview(store, PROJECT);
    expect(deviceForDraft(data, row(data.devices, twin))).toBeNull();
  });
});
