/**
 * Floor review on the iPad (T238, D337): the findings of Claude's review as a list, and Accept /
 * Dismiss of one — the change written by ordinary ops, the item closed, never in bulk.
 */

import { Editor, OpError, Store, uuidv7 } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { describe, expect, it } from 'vitest';

import { acceptFinding, applies, dismissFinding, loadFloorFindings, reviewLine, type FloorReviewBatch } from './floorReview';

const PROJECT = uuidv7();
const ME = uuidv7();
let clock = 1_761_100_000_000;
const now = () => new Date((clock += 1000)).toISOString();
const SEED = { change_type: 'Master edit', reason: 'seed' } as const;

async function setup() {
  const store = await Store.open(new BetterSqliteDriver(), { installId: uuidv7(), search: 'like' });
  const editor = new Editor(store, { projectId: PROJECT, userId: ME, now });
  const make = async (kind: Parameters<Editor['create']>[0], payload: Record<string, unknown>) => (await editor.create(kind, payload, SEED)).id;
  await make('project', { id: PROJECT, name: 'IAH' });
  const level = await make('level', { project_id: PROJECT, level: '02', floor_order: 1, numbering_group_id: uuidv7(), in_scope: true });
  const symbol = (model: string) => make('draft_device', { project_id: PROJECT, level_id: level, model, qty: 1, state: 'accepted', level_basis: 'riser_band' });
  const d1 = await symbol('ERP48-FT-481P');
  const d2 = await symbol('ERP24-FT-241P');
  const a = await make('device', { level_id: level, display_id: '02-43', category: 'Power Distribution', device: 'ERP48-FT-481P', baseline_ref_id: d1 });
  const b = await make('device', { level_id: level, display_id: '02-44', category: 'Power Distribution', device: 'ERP24-FT-241P', baseline_ref_id: d2 });
  const [ea, eb] = [uuidv7(), uuidv7()];
  const cable = await make('cable', { project_id: PROJECT, cable: 'N', qty: 1, origin: 'riser', single_row: false, end_a_id: ea, end_b_id: eb });
  await make('cable_end', { id: ea, cable_id: cable, side: 'A', endpoint_kind: 'device', device_id: a, level_id: level, from_text: 'H2NA-RP1', to_text: 'Network to SNB16F' });
  await make('cable_end', { id: eb, cable_id: cable, side: 'B', endpoint_kind: 'device', device_id: b, level_id: level, from_text: 'SNB16F', to_text: 'Network to H2NA-RP1' });
  const finding = (f: Record<string, unknown>, change: Record<string, unknown>, lint = 'floor_review') =>
    make('review_item', {
      project_id: PROJECT, level_id: level, kind: 'lint', state: 'open',
      subject: { entity_kind: 'device', entity_id: a, field: lint, lint_id: lint, level_id: level },
      candidates: [{ area: '44', kind: 'wrong_symbol', subject: '02-43, R9', statement: 'A statement.', riser_evidence: 'R', plan_evidence: 'P', confidence: 0.5, ...f, change: { action: 'none', text: 'Do it.', ...change } }],
    });
  return { store, editor, level, d1, d2, a, b, cable, ea, eb, finding };
}

const item = async (store: Store, id: string) => (await store.get<Record<string, unknown>>('review_item', id))!;

describe('floor review findings (T238, D337)', () => {
  it('lists the level’s open findings, the surest first, and says which the app can apply', async () => {
    const s = await setup();
    await s.finding({ confidence: 0.35, kind: 'plan_vs_riser', statement: 'SNB16FP against SNB16F.' }, { action: 'none' });
    await s.finding({ confidence: 0.65, statement: '02-43 is the riser’s R12.' }, { action: 'tie_device_to_symbol', device_id: s.a, draft_id: s.d2, text: 'Tie 02-43 to R12.' });
    await s.finding({ confidence: 0.6 }, { action: 'add_connection', to_device_id: s.b, code: 'N' });
    await s.finding({}, {}, 'punch_device'); // another lint's item: not ours
    const rows = await loadFloorFindings(s.store, PROJECT, s.level);
    expect(rows.map((r) => [r.confidence, r.kind, r.change.action, r.applies])).toEqual([
      [0.65, 'wrong_symbol', 'tie_device_to_symbol', true],
      [0.6, 'wrong_symbol', 'add_connection', false],
      [0.35, 'plan_vs_riser', 'none', false],
    ]);
    expect(rows[0]).toMatchObject({ area: '44', subject: '02-43, R9', riserEvidence: 'R', planEvidence: 'P' });
    expect(await loadFloorFindings(s.store, PROJECT, uuidv7())).toEqual([]);
    // a change is the app's only with the records it names
    expect(applies({ action: 'move_connection_end', text: '', cable_id: 'c', device_id: 'd' })).toBe(false);
    expect(applies({ action: 'set_code', text: '', cable_id: 'c', code: 'NG' })).toBe(true);
    expect(applies({ action: 'other', text: '' })).toBe(false);
  });

  it('Accept writes the change and resolves the item: a device to its symbol, an end moved, a code set, a run removed', async () => {
    const s = await setup();
    const tie = await s.finding({ statement: '02-43 is the riser’s R12.' }, { action: 'tie_device_to_symbol', device_id: s.a, draft_id: s.d2 });
    const move = await s.finding({ confidence: 0.4 }, { action: 'move_connection_end', cable_id: s.cable, device_id: s.a, to_device_id: s.b });
    const [f1, f2] = await loadFloorFindings(s.store, PROJECT, s.level);
    expect(await acceptFinding(s.editor, s.store, f1!)).toMatchObject({ applied: true });
    expect((await s.store.get<Record<string, unknown>>('device', s.a))!.baseline_ref_id).toBe(s.d2);
    expect(await item(s.store, tie)).toMatchObject({ state: 'resolved', resolved_by_id: ME });
    const ops = await s.store.opsFor(s.a);
    expect(ops[ops.length - 1]).toMatchObject({ field: 'baseline_ref_id', change_type: 'Master edit', reason: 'Floor review: 02-43 is the riser’s R12.' });
    await acceptFinding(s.editor, s.store, f2!);
    expect((await s.store.get<Record<string, unknown>>('cable_end', s.ea))!.device_id).toBe(s.b);
    expect((await item(s.store, move)).state).toBe('resolved');
    // a code, then the run removed
    await s.finding({}, { action: 'set_code', cable_id: s.cable, code: 'NG' });
    await acceptFinding(s.editor, s.store, (await loadFloorFindings(s.store, PROJECT, s.level))[0]!);
    expect((await s.store.get<Record<string, unknown>>('cable', s.cable))!.cable).toBe('NG');
    await s.finding({}, { action: 'remove_connection', cable_id: s.cable });
    await acceptFinding(s.editor, s.store, (await loadFloorFindings(s.store, PROJECT, s.level))[0]!);
    expect((await s.store.get<Record<string, unknown>>('cable', s.cable))!.deleted_at).toBeTruthy();
    expect(await loadFloorFindings(s.store, PROJECT, s.level)).toEqual([]);
  });

  it('a finding the app cannot apply is only marked done; one whose records are gone is refused; Dismiss needs a reason', async () => {
    const s = await setup();
    const hand = await s.finding({ confidence: 0.9 }, { action: 'other', text: 'Add the NET/AC plug-in.' });
    const gone = await s.finding({ confidence: 0.8 }, { action: 'remove_connection', cable_id: uuidv7() });
    const no = await s.finding({ confidence: 0.1, statement: 'The DEBC runs are not on the riser.' }, { action: 'none' });
    const [f1, f2, f3] = await loadFloorFindings(s.store, PROJECT, s.level);
    expect(await acceptFinding(s.editor, s.store, f1!)).toMatchObject({ applied: false });
    expect(await item(s.store, hand)).toMatchObject({ state: 'resolved' });
    await expect(acceptFinding(s.editor, s.store, f2!)).rejects.toThrow(OpError);
    expect((await item(s.store, gone)).state).toBe('open');
    await expect(dismissFinding(s.editor, f3!, '  ')).rejects.toThrow('Say why');
    await dismissFinding(s.editor, f3!, 'Landry described those runs himself');
    const closed = await item(s.store, no);
    expect(closed.state).toBe('dismissed');
    expect(JSON.stringify(closed.resolution)).toContain('Landry described those runs himself');
    expect((await loadFloorFindings(s.store, PROJECT, s.level)).map((r) => r.id)).toEqual([gone]);
  });

  it('says where a run stands', () => {
    const b = (job_state: string, stats: Record<string, unknown> | null): FloorReviewBatch => ({ id: 'x', kind: 'floor_review', job_state, stats }) as unknown as FloorReviewBatch;
    expect(reviewLine(null)).toBeNull();
    expect(reviewLine(b('running', null))).toContain('Claude is reviewing');
    expect(reviewLine(b('done', { findings: 9, claude: { cost_usd: 0.3713 } }))).toBe('Review done: 9 findings · $0.37. Sync to see them.');
    expect(reviewLine(b('failed', { error: 'the server has no Claude API key' }))).toBe('Review failed: the server has no Claude API key');
  });
});
