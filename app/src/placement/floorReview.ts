/**
 * Floor review on the iPad (T238, D337): the findings Claude's review of a placed level wrote
 * (`server/app/jobs/floor_review.py`, T237) — `review_item(kind = lint)` rows whose subject carries
 * `lint_id = floor_review` — as a list for Place devices, and what a person does with one:
 *
 * - **Accept** writes the finding's proposed change with ordinary ops in one group — the finding's
 *   statement is the reason — and resolves the item. The app applies four kinds itself: tie a
 *   device to a riser symbol, move a connection's end, remove a connection, set a cable code.
 *   Anything else (`none`, `other`, add a connection, a model) is an instruction to act on by
 *   hand: accepting it only records that it was done.
 * - **Dismiss** takes a reason and closes the item.
 *
 * Never in bulk. The review is queued with `startFloorReview` (the server asks Claude; the iPad
 * never does) and its findings arrive with a sync. No React or Expo imports: tested in Node.
 */

import { HttpClient, OpError, type EditContext, type Editor, type Store } from '@field-survey/core';

import type { Identity } from '../identity/api';
import { httpOptions } from '../identity/http';
import type { ImportBatch } from '../setup/imports';

export const FLOOR_REVIEW_LINT = 'floor_review';

export type FindingChange = {
  action: string;
  text: string;
  device_id?: string | null;
  draft_id?: string | null;
  cable_id?: string | null;
  to_device_id?: string | null;
  code?: string | null;
};

export type FloorFindingRow = {
  /** The review item. */
  id: string;
  area: string | null;
  kind: string;
  subject: string;
  statement: string;
  riserEvidence: string;
  planEvidence: string;
  confidence: number;
  change: FindingChange;
  /** The app can write this change itself on Accept. */
  applies: boolean;
};

type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
function json<T>(v: unknown): T | null {
  if (v == null) return null;
  if (typeof v !== 'string') return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
}

/** Can Accept write this change, or is it an instruction for a person? */
export function applies(c: FindingChange): boolean {
  switch (c.action) {
    case 'tie_device_to_symbol':
      return !!c.device_id && !!c.draft_id;
    case 'move_connection_end':
      return !!c.cable_id && !!c.device_id && !!c.to_device_id;
    case 'remove_connection':
      return !!c.cable_id;
    case 'set_code':
      return !!c.cable_id && !!c.code;
    default:
      return false;
  }
}

/** The level's open findings, the surest first. */
export async function loadFloorFindings(store: Store, projectId: string, levelId: string): Promise<FloorFindingRow[]> {
  const items = await store.list<Row>('review_item', { where: `project_id = ? AND level_id = ? AND kind = 'lint' AND state = 'open'`, params: [projectId, levelId], orderBy: 'id' });
  const out: FloorFindingRow[] = [];
  for (const item of items) {
    if (json<Row>(item.subject)?.lint_id !== FLOOR_REVIEW_LINT) continue;
    const f = (json<Row[]>(item.candidates) ?? [])[0];
    if (!f) continue;
    const change = { action: 'none', text: '', ...(json<FindingChange>(f.change) ?? {}) };
    out.push({
      id: String(item.id),
      area: str(f.area) || null,
      kind: str(f.kind),
      subject: str(f.subject),
      statement: str(f.statement),
      riserEvidence: str(f.riser_evidence),
      planEvidence: str(f.plan_evidence),
      confidence: typeof f.confidence === 'number' ? f.confidence : 0,
      change,
      applies: applies(change),
    });
  }
  return out.sort((a, b) => b.confidence - a.confidence);
}

async function settle(editor: Editor, itemId: string, state: 'resolved' | 'dismissed', resolution: Row, ctx: EditContext, write?: (g: Parameters<Parameters<Editor['group']>[1]>[0]) => Promise<void>): Promise<number> {
  const ops = await editor.group(ctx, async (g) => {
    if (write) await write(g);
    await g.setField('review_item', itemId, 'resolution', resolution);
    await g.setField('review_item', itemId, 'resolved_by_id', editor.userId);
    await g.setField('review_item', itemId, 'resolved_at', new Date().toISOString());
    await g.setField('review_item', itemId, 'state', state);
  });
  return ops.length;
}

/**
 * Accept one finding: its change written (where the app can), the item resolved, one group whose
 * reason is the finding. Returns whether a change was written. Throws `OpError` when the records
 * the change names are gone.
 */
export async function acceptFinding(editor: Editor, store: Store, f: FloorFindingRow): Promise<{ applied: boolean; ops: number }> {
  const c = f.change;
  const ctx: EditContext = { change_type: 'Master edit', reason: `Floor review: ${f.statement}`.slice(0, 300) };
  if (!f.applies) {
    return { applied: false, ops: await settle(editor, f.id, 'resolved', { accepted: true, applied: false, action: c.action }, ctx) };
  }
  const live = async (kind: 'device' | 'cable' | 'draft_device', id: string) => {
    const row = await store.get<Row>(kind, id);
    if (!row || row.deleted_at) throw new OpError(`The ${kind === 'draft_device' ? 'riser symbol' : kind} this finding names is no longer there.`);
    return row;
  };
  let endId: string | null = null;
  if (c.action === 'tie_device_to_symbol') {
    await live('device', c.device_id!);
    await live('draft_device', c.draft_id!);
  } else {
    await live('cable', c.cable_id!);
    if (c.action === 'move_connection_end') {
      await live('device', c.to_device_id!);
      const ends = await store.list<Row>('cable_end', { where: 'cable_id = ? AND device_id = ?', params: [c.cable_id!, c.device_id!] });
      if (ends.length !== 1) throw new OpError('That connection no longer has an end on the device the finding names.');
      endId = String(ends[0]!.id);
    }
  }
  const ops = await settle(editor, f.id, 'resolved', { accepted: true, applied: true, action: c.action }, ctx, async (g) => {
    if (c.action === 'tie_device_to_symbol') await g.setField('device', c.device_id!, 'baseline_ref_id', c.draft_id!);
    else if (c.action === 'move_connection_end') await g.setField('cable_end', endId!, 'device_id', c.to_device_id!);
    else if (c.action === 'remove_connection') await g.delete('cable', c.cable_id!);
    else if (c.action === 'set_code') await g.setField('cable', c.cable_id!, 'cable', c.code!);
  });
  return { applied: true, ops };
}

/** Dismiss one finding with the reason a person gives. */
export async function dismissFinding(editor: Editor, f: Pick<FloorFindingRow, 'id' | 'statement'>, reason: string): Promise<number> {
  const text = reason.trim();
  if (!text) throw new OpError('Say why it is dismissed.');
  return settle(editor, f.id, 'dismissed', { dismissed: true, reason: text }, { change_type: 'Master edit', reason: `Floor review dismissed: ${text}`.slice(0, 300) });
}

// ------------------------------------------------------------------ the server

export type FloorReviewBatch = ImportBatch & { kind: string; stats?: (ImportBatch['stats'] & { findings?: number; claude?: { cost_usd?: number; calls?: number } }) | null };

const client = (identity: Identity) => new HttpClient({ ...httpOptions(identity), timeoutMs: 30_000 });

/** Queue Claude's review of one level (the server returns the one already queued or running, if any). */
export const startFloorReview = (identity: Identity, projectId: string, levelId: string): Promise<FloorReviewBatch> =>
  client(identity).json<FloorReviewBatch>('POST', '/imports/floor-review', { project_id: projectId, level_id: levelId });

export const floorReviewState = (identity: Identity, batchId: string): Promise<FloorReviewBatch> => client(identity).json<FloorReviewBatch>('GET', `/imports/${encodeURIComponent(batchId)}`);

/** What the panel says of a run: `Reviewing…`, `Done: 9 findings · $0.37`, `Failed: …`. */
export function reviewLine(b: FloorReviewBatch | null): string | null {
  if (!b) return null;
  if (b.job_state === 'queued' || b.job_state === 'running') return 'Claude is reviewing this level (a minute or two per area). Findings arrive with a sync.';
  if (b.job_state === 'failed') return `Review failed: ${String((b.stats as Row | null)?.error ?? 'no reason given')}`;
  const cost = b.stats?.claude?.cost_usd;
  const n = b.stats?.findings ?? 0;
  return `Review done: ${n} finding${n === 1 ? '' : 's'}${typeof cost === 'number' ? ` · $${cost.toFixed(2)}` : ''}. Sync to see them.`;
}
