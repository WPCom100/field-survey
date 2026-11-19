/**
 * Draft review edits (T44, Phase 3 §3.3, D193): Accept / Edit / Reject / Reopen a device or cable
 * draft, Accept all ≥ 0.9 (each draft still gets its own reviewed op), Promote an excluded BOM
 * line (D12), hand-entered drafts (the K12 fallback), a cable draft's endpoints and code, and
 * Confirm endpoint (D6). Every edit is an op through the `Editor` (`Master edit`, setup work
 * before the baseline lock). No React or Expo imports: tested in Node.
 *
 * What Accept writes (D193, D235): a device draft only changes state — its devices are made when
 * they are placed (T46, `baseline_ref`); a cable draft becomes its `cable` with both ends once one
 * endpoint is a real record (a device or a placeholder) — the other, while still an unplaced draft
 * device, an end that names the draft (`draft_device_id`, no device yet) and is linked to the
 * device when the draft is placed (`commitWaitingCables`) — or links to the matching cable already
 * in the baseline; a draft with both ends unplaced waits, accepted, until one is placed.
 */

import type { EditBatch, EditContext, Editor, Op, Store } from '@field-survey/core';
import { DEFAULT_PARAMS, DEVICE_CATEGORIES, PANIC_CODE, codePlaceholder, codePlaceholderLabels, feedTo, hashUuid, isFeedCode, isPanicOutputRole, isSingleRowCode, type RuleParams } from '@field-survey/rules';
import { canonicalCategory, roleOfCategory, type Role } from '@field-survey/core';

import { panicInputOnPlaceholder, writePanicSource } from '../ends/panic';
import {
  BULK_MIN,
  POOL_BASIS,
  RISER_KINDS,
  bulkCables,
  bulkDevices,
  candidateList,
  deviceForDraft,
  draftRole,
  loadDraftReview,
  withChosen,
  type CableDraftRow,
  type DeviceDraftRow,
  type DraftReviewData,
  type Endpoint,
  type LevelKey,
  type Side,
} from './model';

export class DraftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DraftError';
  }
}

const ctx = (reason: string): EditContext => ({ change_type: 'Master edit', reason });

// the D196 eleven; an extraction job's category (the master's spelling, D1) is read as its canonical value
const CATEGORIES: readonly string[] = DEVICE_CATEGORIES;
const known = (c: string | null | undefined): string | null => canonicalCategory(c);
// a category picked by hand names the draft's role when it names one (T115); else the type decides at placement
const roleFor = (category: string | null): Role | null => {
  const r = roleOfCategory(category);
  return r === 'other' ? null : r;
};

function wholePositive(n: unknown, what: string): number {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new DraftError(`${what} must be a whole number, 1 or more.`);
  return n;
}

function label(d: Pick<DeviceDraftRow, 'model' | 'name' | 'qty'>): string {
  return `${d.name ?? d.model ?? 'draft'}${d.qty && d.qty > 1 ? ` ×${d.qty}` : ''}`;
}

/** Settle the draft's open source-conflict item (D30) in the same group as the decision. */
async function settleReview(g: EditBatch, editor: Editor, itemId: string | null, resolution: Record<string, unknown>, now: string): Promise<void> {
  if (!itemId) return;
  await g.setField('review_item', itemId, 'resolution', resolution);
  await g.setField('review_item', itemId, 'resolved_by_id', editor.userId);
  await g.setField('review_item', itemId, 'resolved_at', now);
  await g.setField('review_item', itemId, 'state', 'resolved');
}

const iso = () => new Date().toISOString();

// ------------------------------------------------------------------ device drafts

export type DeviceChoice = { model?: string | null; qty?: number | null; levelId?: string | null; category?: string | null };

/** What Accept still waits for, in words (empty = Accept can go). */
export function deviceBlockers(d: DeviceDraftRow, choice: DeviceChoice = {}): string[] {
  const out: string[] = [];
  if (d.state !== 'proposed') out.push(`This draft is ${d.state}.`);
  if (d.accessoryOf) out.push('An accessory, never a device: fold it into its parent or reject it.');
  if (d.needs.model && !(choice.model && d.needs.model.options.includes(choice.model))) out.push(`Pick the model: ${d.needs.model.options.join(' or ')}.`);
  if (d.needs.qty && !(typeof choice.qty === 'number' && choice.qty >= 1)) out.push('Pick the quantity: BOM or riser.');
  if (d.needs.level && !(choice.levelId && d.needs.level.options.some((o) => o.id === choice.levelId))) out.push(`Pick the level: ${d.needs.level.options.map((o) => o.code).join(' or ')}.`);
  if (d.needs.category && !(known(choice.category) && CATEGORIES.includes(known(choice.category)!))) out.push('Pick a category.');
  if (!(choice.model ?? d.model)) out.push('The draft has no model: Edit… first.');
  return out;
}

/**
 * Accept a device draft with the choices it needed (D28): the chosen fields are set and the state
 * becomes `edited` when anything changed, else `accepted`; an open source conflict on it is
 * resolved with the accepted quantity. One group.
 */
export async function acceptDevice(editor: Editor, d: DeviceDraftRow, choice: DeviceChoice = {}, opts: { now?: () => string } = {}): Promise<Op[]> {
  const blockers = deviceBlockers(d, choice);
  if (blockers.length) throw new DraftError(blockers.join(' '));
  const changes: Record<string, unknown> = {};
  if (d.needs.model && choice.model !== d.model) changes.model = choice.model;
  if (d.needs.qty && choice.qty !== d.qty) changes.qty = wholePositive(choice.qty, 'Quantity');
  if (d.needs.level && choice.levelId !== d.levelId) changes.level_id = choice.levelId;
  if (d.needs.category) {
    changes.category = known(choice.category);
    changes.role = roleFor(changes.category as string);
  }
  const qty = (changes.qty as number | undefined) ?? d.qty;
  const model = (changes.model as string | undefined) ?? d.model;
  return editor.group(ctx(`Draft review: accepted ${label({ ...d, model, qty })}`), async (g) => {
    await g.setFields('draft_device', d.id, changes);
    await g.setField('draft_device', d.id, 'state', Object.keys(changes).length ? 'edited' : 'accepted');
    await settleReview(g, editor, d.reviewItemId, { choice: 'drafts', value: qty, reason: 'Accepted in draft review' }, (opts.now ?? iso)());
  });
}

export type DeviceFields = { model?: string; category?: string | null; qty?: number | null; name?: string | null; levelId?: string | null };

/** Edit… → Save & accept: the fields as typed, state `edited` (Phase 3 §3.3). */
export async function editDevice(editor: Editor, d: DeviceDraftRow, f: DeviceFields, opts: { now?: () => string } = {}): Promise<Op[]> {
  if (d.state === 'rejected') throw new DraftError('Reopen the draft first.');
  if (d.placed > 0) throw new DraftError('Devices were already placed from this draft; edit them on the plan.');
  const model = f.model !== undefined ? f.model.trim() : d.model;
  if (!model) throw new DraftError('Model is required.');
  const category = known(f.category !== undefined ? f.category : d.category);
  if (!category || !CATEGORIES.includes(category)) throw new DraftError(`Category must be one of: ${CATEGORIES.join(' · ')}.`);
  const qty = f.qty !== undefined && f.qty !== null ? wholePositive(f.qty, 'Quantity') : d.qty;
  const changes: Record<string, unknown> = { model, category, qty, name: f.name !== undefined ? f.name?.trim() || null : d.name };
  if (category !== known(d.category)) changes.role = roleFor(category);
  if (f.levelId !== undefined) changes.level_id = f.levelId;
  // a level picked by hand: the extraction's level code no longer places it (T143)
  if (f.levelId !== undefined && f.levelId !== d.levelId) changes.level_basis = f.levelId ? 'manual' : POOL_BASIS;
  return editor.group(ctx(`Draft review: edited ${label({ model, name: changes.name as string | null, qty })}`), async (g) => {
    await g.setFields('draft_device', d.id, changes);
    await g.setField('draft_device', d.id, 'state', 'edited');
    await settleReview(g, editor, d.reviewItemId, { choice: 'drafts', value: qty, reason: 'Edited in draft review' }, (opts.now ?? iso)());
  });
}

/** Reject with a reason (required); a source conflict on the draft resolves to the baseline's count. */
export async function rejectDraft(editor: Editor, kind: 'device' | 'cable', d: DeviceDraftRow | CableDraftRow, reason: string, opts: { now?: () => string } = {}): Promise<Op[]> {
  if (!reason.trim()) throw new DraftError('Say why it is rejected.');
  if (d.state === 'rejected') throw new DraftError('Already rejected.');
  if (kind === 'device' && (d as DeviceDraftRow).placed > 0) throw new DraftError('Devices were already placed from this draft; delete them on the plan instead.');
  if (kind === 'cable' && (d as CableDraftRow).committed) throw new DraftError('Its cable exists; delete the cable in the cable view instead.');
  const entity = kind === 'device' ? 'draft_device' : 'draft_cable';
  return editor.group(ctx(`Draft review: rejected — ${reason.trim()}`), async (g) => {
    await g.setField(entity, d.id, 'state', 'rejected');
    if (kind === 'device') await settleReview(g, editor, (d as DeviceDraftRow).reviewItemId, { choice: 'baseline', reason: reason.trim() }, (opts.now ?? iso)());
  });
}

/** Back to `proposed`, while nothing was made from it (no device placed, no cable made). */
export async function reopenDraft(editor: Editor, kind: 'device' | 'cable', d: DeviceDraftRow | CableDraftRow): Promise<Op | null> {
  if (d.state === 'proposed') return null;
  if (kind === 'device' && (d as DeviceDraftRow).placed > 0) throw new DraftError('Devices were already placed from this draft.');
  if (kind === 'cable' && (d as CableDraftRow).committed) throw new DraftError('Its cable exists; change it in the cable view.');
  return editor.setField(kind === 'device' ? 'draft_device' : 'draft_cable', d.id, 'state', 'proposed', ctx('Draft review: reopened'));
}

// ------------------------------------------------------------------ accessory drafts (T126)

/** What Fold into the parent still waits for (empty = it can go). */
export function foldBlockers(data: Pick<DraftReviewData, 'cables'>, d: DeviceDraftRow): string[] {
  if (!d.accessoryOf) return ['This draft is not an accessory.'];
  const out: string[] = [];
  if (d.state === 'rejected') out.push('Reopen the draft first.');
  if (d.placed > 0) out.push('Devices were already placed from this draft; delete them on the plan instead.');
  if (!d.accessoryOf.parentId) out.push(`No draft of this level lists ${d.accessoryOf.model}: reject it.`);
  const end = data.cables.some((c) => c.state !== 'rejected' && (['from', 'to'] as const).some((s) => c.ends[s]?.kind === 'draft_device' && c.ends[s]?.id === d.id));
  if (end) out.push('A cable draft runs to it: give that cable another end first.');
  return out;
}

/**
 * Fold an accessory draft into its parent (T126): the line joins the parent draft's
 * `accessories[]` as the BOM extraction would have put it (D27), and the accessory draft is
 * soft-deleted — its history keeps it. An open source conflict on it is settled. One group.
 */
export async function foldAccessory(editor: Editor, store: Store, data: DraftReviewData, d: DeviceDraftRow, opts: { now?: () => string } = {}): Promise<Op[]> {
  const blockers = foldBlockers(data, d);
  if (blockers.length) throw new DraftError(blockers.join(' '));
  const parentId = d.accessoryOf!.parentId!;
  const parent = await store.get<Record<string, unknown>>('draft_device', parentId);
  if (!parent || parent.deleted_at != null) throw new DraftError('Its parent draft is not on this iPad.');
  const raw = typeof parent.accessories === 'string' ? (JSON.parse(parent.accessories) as unknown) : parent.accessories;
  const list = Array.isArray(raw) ? raw : [];
  const entry = {
    model: d.model,
    model_raw: d.modelRaw,
    qty: d.qty,
    role: 'accessory',
    source_ref: d.sourceRef,
    extraction: d.extraction,
    confidence: d.confidence,
    folded_from: d.id,
  };
  return editor.group(ctx(`Draft review: ${label(d)} folded into ${d.accessoryOf!.parentLabel ?? 'its parent'} as an accessory`), async (g) => {
    await g.setField('draft_device', parentId, 'accessories', [...list, entry]);
    await settleReview(g, editor, d.reviewItemId, { choice: 'baseline', reason: 'Folded into its parent as an accessory' }, (opts.now ?? iso)());
    await g.delete('draft_device', d.id);
  });
}

// ------------------------------------------------------------------ hand-entered and promoted drafts

export type NewDeviceDraft = { levelId: string | null; model: string; category: string; qty: number; name?: string | null };

/** A draft typed in by hand — the K12 fallback when a floor comes before the BOM and riser are extracted. */
export async function addDeviceDraft(editor: Editor, projectId: string, f: NewDeviceDraft): Promise<string> {
  const model = f.model.trim();
  if (!model) throw new DraftError('Model is required.');
  const category = known(f.category);
  if (!category || !CATEGORIES.includes(category)) throw new DraftError(`Category must be one of: ${CATEGORIES.join(' · ')}.`);
  const { id } = await editor.create(
    'draft_device',
    {
      project_id: projectId,
      level_id: f.levelId,
      model,
      model_raw: model,
      name: f.name?.trim() || null,
      category,
      role: roleFor(category),
      qty: wholePositive(f.qty, 'Quantity'),
      level_basis: f.levelId ? 'manual' : POOL_BASIS,
      extraction: 'manual',
      state: 'proposed',
    },
    ctx(`Draft review: device draft added by hand (${model})`),
  );
  return id;
}

/**
 * One end of a cable draft added by hand (T207, D300 (7)): a device, draft device or placeholder
 * picked from the list (`endpointChoices`), or — only for what the list lacks — the text as
 * written, which leaves the end for a reviewer to pick before Accept (as a riser end not found).
 */
export type DraftEndInput = { pick: Endpoint } | { text: string };

/** `levelId`: the level the draft was added on (the review's level chip). */
export type NewCableDraft = { levelId: string | null; code: string; from: DraftEndInput; to: DraftEndInput; qty?: number };

/** What the screen shows for an end input: the pick's label, or the typed text in quotes. */
export function endInputLabel(e: DraftEndInput | null): string | null {
  if (!e) return null;
  return 'pick' in e ? e.pick.label : e.text.trim() ? `“${e.text.trim()}”` : null;
}

/**
 * The stored fields of a cable draft added by hand (T207): each picked end is the side's chosen
 * hand pick in `candidates` (as Change… writes it, `withChosen`), so the draft opens with its ends
 * set and Accept writes the connection's From / To once from the D32 templates (`cablePayload`,
 * `libraryRow`); a typed end has no candidate. `from_label` / `to_label` keep what each end was
 * written as — a pick's From text (`endOrDraft`: panel tag, `Equipment rack`, Device text, the
 * placeholder's label), a typed end its text. The draft is listed on the level it was added on
 * when either picked end is there (or neither has a level), else on its From end's level (its To
 * end's when From has none); `to_level_id` is the To end's level when that is another.
 */
export function cableDraftFields(data: DraftReviewData, f: Pick<NewCableDraft, 'levelId' | 'from' | 'to'>): {
  level_id: string | null;
  to_level_id: string | null;
  from_label: string;
  to_label: string;
  candidates: Record<string, unknown>[];
} {
  const side = (e: DraftEndInput, which: string) => {
    if ('pick' in e) {
      const real = endOrDraft(data, e.pick);
      if (!real) throw new DraftError(`The ${which} end is not on this iPad any more: pick it again.`);
      return { pick: e.pick, text: real.text, levelId: real.levelId ?? e.pick.levelId };
    }
    const text = e.text.trim();
    if (!text) throw new DraftError(`Pick the ${which} end, or type it if it is not in the list.`);
    return { pick: null, text, levelId: null };
  };
  const a = side(f.from, 'From');
  const b = side(f.to, 'To');
  if (a.pick && b.pick && a.pick.kind === b.pick.kind && a.pick.id === b.pick.id) throw new DraftError('From and To are the same: pick another end.');
  const here = f.levelId;
  const level = here && (a.levelId === here || b.levelId === here) ? here : (a.levelId ?? b.levelId ?? here);
  return {
    level_id: level,
    to_level_id: b.levelId && b.levelId !== level ? b.levelId : null,
    from_label: a.text,
    to_label: b.text,
    candidates: withChosen(withChosen([], 'from', a.pick), 'to', b.pick),
  };
}

/** A code of `codes` (the project's, `cableCodes` — T121), else why not. */
function checkCode(code: string, codes: readonly string[]): void {
  if (!codes.includes(code)) throw new DraftError(`Cable code must be one of: ${codes.join(' · ')}.`);
}

/**
 * + Draft cable (T207): a cable draft added by hand, its ends picked (`cableDraftFields`); `data`
 * gives the project's cable codes (`DraftReviewData.codes`, T121) and the records the picks name.
 * Returns the draft's id and the level it is listed on.
 */
export async function addCableDraft(editor: Editor, projectId: string, data: DraftReviewData, f: NewCableDraft): Promise<{ id: string; levelId: string | null }> {
  checkCode(f.code, data.codes);
  const fields = cableDraftFields(data, f);
  const said = (e: DraftEndInput) => ('pick' in e ? e.pick.label : e.text.trim());
  const { id } = await editor.create(
    'draft_cable',
    {
      project_id: projectId,
      ...fields,
      code: f.code,
      qty: wholePositive(f.qty ?? 1, 'Quantity'),
      origin: 'manual',
      level_basis: 'manual',
      extraction: 'manual',
      state: 'proposed',
    },
    ctx(`Draft review: cable draft added by hand (${f.code} ${said(f.from)} → ${said(f.to)})`),
  );
  return { id, levelId: fields.level_id };
}

/** An excluded BOM line as the batch stats keep it (D188). */
export type ExcludedLine = {
  reason: string;
  model: string | null;
  part_number: string | null;
  description: string | null;
  qty: number | null;
  source_ref: Record<string, unknown>;
  extraction: string | null;
};

/** The key that ties a promoted draft to its excluded line: batch, page, line. */
export const excludedKey = (batchId: string, ref: Record<string, unknown>): string => `${batchId}|${String(ref.page ?? '')}|${String(ref.line ?? '')}`;

/** Promote an excluded BOM line (D12): a draft by hand that carries the line's `source_ref`. Category is the reviewer's to pick. */
export async function promoteExcluded(editor: Editor, projectId: string, batch: { id: string; file: string | null }, line: ExcludedLine, levelId: string | null): Promise<string> {
  const model = (line.model ?? line.part_number ?? '').trim();
  if (!model) throw new DraftError('This line has no model or part number to promote.');
  const { id } = await editor.create(
    'draft_device',
    {
      project_id: projectId,
      import_batch_id: batch.id,
      level_id: levelId,
      model,
      model_raw: line.part_number ?? model,
      category: null,
      qty: line.qty && line.qty > 0 ? Math.round(line.qty) : 1,
      source_ref: { ...line.source_ref, file: batch.file, promoted: true, excluded_reason: line.reason, description: line.description },
      // a line read for a floor the project lacks keeps its code (T143): it is not in the pool
      level_basis: levelId ? 'manual' : line.source_ref.level_code ? null : POOL_BASIS,
      extraction: 'manual',
      state: 'proposed',
    },
    ctx(`Draft review: promoted excluded BOM line (${model}${line.reason ? ` — was "${line.reason}"` : ''})`),
  );
  return id;
}

// ------------------------------------------------------------------ cable drafts

/** The level a picked end is on, read from its record (a riser candidate carries none): null for a placeholder with no level. */
async function endLevelOf(store: Store, e: Endpoint): Promise<string | null> {
  const table = e.kind === 'draft_device' ? 'draft_device' : e.kind === 'device' ? 'device' : 'placeholder';
  const row = await store.get<Record<string, unknown>>(table, e.id);
  const id = row?.level_id;
  return typeof id === 'string' && id ? id : e.levelId;
}

/**
 * Set (or clear) a side's endpoint; stored as the chosen entry in the draft's candidates. A To
 * picked on another level than the draft's own sets `to_level_id` to it, and one on its own level
 * (or with none) clears it, in the same group — so the draft is listed, and counted, under the
 * level its far end is on now (T211). Clearing a choice leaves `to_level_id` as it was.
 */
export async function setEndpoint(editor: Editor, store: Store, draftId: string, side: Side, pick: Endpoint | null): Promise<Op[]> {
  const raw = await store.get<Record<string, unknown>>('draft_cable', draftId);
  if (!raw) throw new DraftError('That draft is not on this iPad.');
  if (raw.state !== 'proposed') throw new DraftError('Reopen the draft to change its endpoints.');
  let toLevel: string | null | undefined;
  if (side === 'to' && pick) {
    const at = await endLevelOf(store, pick);
    toLevel = at && at !== raw.level_id ? at : null;
    if (toLevel === ((raw.to_level_id as string | null) ?? null)) toLevel = undefined;
  }
  return editor.group(ctx(`Draft review: ${side} end ${pick ? `→ ${pick.label}` : 'cleared'}`), async (g) => {
    await g.setField('draft_cable', draftId, 'candidates', withChosen(raw.candidates, side, pick));
    if (toLevel !== undefined) await g.setField('draft_cable', draftId, 'to_level_id', toLevel);
  });
}

/**
 * A level's Unison host, picked by a person (T208, D314): the answer for a level whose riser
 * shows no landing, and the correction of one it shows wrong. One `Master edit` op on
 * `level.unison_host_id`; null goes back to the riser's landing. R2e's drafts follow on the next
 * rules run; a connection already accepted keeps its far end.
 */
export async function setUnisonHost(editor: Editor, store: Store, levelId: string, deviceId: string | null): Promise<Op | null> {
  const level = await store.get<Record<string, unknown>>('level', levelId);
  if (!level || level.deleted_at) throw new DraftError('That level is not on this iPad.');
  let label = 'the riser';
  if (deviceId) {
    const device = await store.get<Record<string, unknown>>('device', deviceId);
    if (!device || device.deleted_at) throw new DraftError('That device is not on this iPad.');
    label = [device.display_id, device.panel_name ?? device.device].filter((x) => typeof x === 'string' && x).join(' ') || 'a device';
  }
  return editor.setField('level', levelId, 'unison_host_id', deviceId, ctx(`Unison host of ${String(level.level)}: ${label}`));
}

/** The side of a draft that holds its code's placeholder: a feed's source is its From (T204), any other run's far end its To. */
const placeholderSide = (code: string | null): Side => (isFeedCode(code) ? 'from' : 'to');

/**
 * What a code change does to a draft's endpoints (T128, T204; D300 (3), (4)), or null when nothing
 * moves. Two steps, each only over what the old code generated:
 *
 * 1. **Direction.** A power feed reads From its source To the device; any other run From the
 *    device. Moving between a feed code and another, the draft is turned round — every candidate
 *    changes side — when the old code's placeholder side is empty or holds one of the codes'
 *    placeholders nobody picked by hand, and the other side is a device.
 * 2. **Placeholder.** The new code's placeholder (`codePlaceholder`: `R2g.far`, the project's own
 *    nomenclature included — `120v Power`, `277v Power`, `Fixtures`) takes its side when that side
 *    is empty or holds a codes' placeholder nobody picked; a code with none in the project (a
 *    panic run's far end is a device, D294) clears it for the reviewer to pick.
 */
function followCode(data: DraftReviewData, c: CableDraftRow, candidates: Record<string, unknown>[], prev: string | null, code: string): Record<string, unknown>[] | null {
  const generated = codePlaceholderLabels(data.params, [...data.codes, ...(prev ? [prev] : []), code]);
  let list = candidates;
  let ends = { ...c.ends };
  let hand = { ...c.handPicked };
  let moved = false;
  const isGenerated = (side: Side) => {
    const e = ends[side];
    return !!e && e.kind === 'placeholder' && !hand[side] && generated.has(e.label.toLowerCase());
  };
  const from = placeholderSide(prev);
  const to = placeholderSide(code);
  if (from !== to) {
    const other: Side = from === 'from' ? 'to' : 'from';
    const device = ends[other];
    if ((ends[from] === null || isGenerated(from)) && device && device.kind !== 'placeholder') {
      list = list.map((v) => (v.side === 'from' ? { ...v, side: 'to' } : v.side === 'to' ? { ...v, side: 'from' } : v));
      ends = { from: ends.to, to: ends.from };
      hand = { from: hand.to, to: hand.from };
      moved = true;
    }
  }
  const here = ends[to];
  if (here === null || isGenerated(to)) {
    const label = codePlaceholder(data.params, code);
    const p = label ? data.placeholders.find((x) => x.label.toLowerCase() === label.toLowerCase()) : undefined;
    if (p) {
      if (here?.id !== p.id) {
        const pick: Endpoint = { kind: 'placeholder', id: p.id, label: p.label, levelId: p.levelId };
        list = withChosen(list, to, pick).map((v) => (v.side === to && v.id === p.id && v.chosen === true ? { ...v, follows_code: true } : v));
        moved = true;
      }
    } else if (here) {
      list = list.filter((v) => !(v.side === to && v.kind === 'placeholder' && generated.has(String(v.label ?? '').toLowerCase())));
      moved = true;
    }
  }
  return moved ? list : null;
}

/**
 * Set an open cable draft's code (T108 / T128 / T204): on any open draft, the project's codes. A
 * change from the code the draft had (or, with none, from the riser's guess) turns the draft round
 * between a power feed and any other run and moves the code's placeholder (`followCode`) — never
 * an end the reviewer picked by hand. The first change keeps the draft's own code (`code_set`), so
 * Accept writes `edited`. One group.
 */
export async function setCableCode(editor: Editor, store: Store, data: DraftReviewData, draftId: string, code: string): Promise<Op[]> {
  checkCode(code, data.codes);
  const raw = await store.get<Record<string, unknown>>('draft_cable', draftId);
  const c = data.cables.find((x) => x.id === draftId);
  if (!raw || !c) throw new DraftError('That draft is not on this iPad.');
  if (raw.state !== 'proposed') throw new DraftError('Reopen the draft to change its code.');
  const was = (raw.code as string | null) ?? null;
  if (was === code) return [];
  let candidates = candidateList(raw.candidates);
  let changed = false;
  if (!candidates.some((v) => v.side === 'code_set')) {
    candidates = [...candidates, { side: 'code_set', was }];
    changed = true;
  }
  const prev = was ?? c.codeGuess?.value ?? null;
  if (prev !== code) {
    const next = followCode(data, c, candidates, prev, code);
    if (next) {
      candidates = next;
      changed = true;
    }
  }
  return editor.group(ctx(`Draft review: cable code ${was ?? '?'} → ${code}`), async (g) => {
    await g.setField('draft_cable', draftId, 'code', code);
    if (changed) await g.setField('draft_cable', draftId, 'candidates', candidates);
  });
}

/** The master's words for a run's far end, by code (CLAUDE.md §3 and the master's Connections). */
const SIGNAL_TO: Readonly<Record<string, string>> = {
  X: 'DMX',
  N: 'Network',
  NG: 'Network & ground',
  U: 'Unison',
  F: 'Fiber',
  P: 'Panic',
  UV: 'UHCI-WM partition sensor',
  '0-10V': '0-10V',
  '120V': '120V',
  '277V': '277V',
  '208V': '208V',
};

/** The words `toText` spells each code with: what a code change reads a generated To by (T204, `refillEndTexts`). */
export const TO_WORDS: Readonly<Record<string, string>> = SIGNAL_TO;

/**
 * The master's To template (D32): `<signal> to [Level nn ]<far end>`, the far end's level only when
 * it is on another floor. A panic run reads its far end as any run does (`Panic to <device>`): the
 * generic "EBDK panic wire" is no longer written on a new row (T199, D293 (1)); rows that hold it keep it.
 */
export function toText(code: string, farLevelCode: string | null, farText: string): string {
  return `${SIGNAL_TO[code] ?? code} to ${farLevelCode ? `Level ${farLevelCode} ` : ''}${farText}`;
}

/**
 * An endpoint as a record: a device or a placeholder, with the From text it reads as — or (`draft`,
 * D235) an unplaced draft device the end will name until it is placed.
 */
export type RealEnd = { kind: 'device' | 'placeholder' | 'draft'; id: string; levelId: string | null; levelCode: string | null; text: string; category?: string | null; role?: Role; placeholderKind?: string };

/** A device reads as its panel tag, a rack (by role, T112) as "Equipment rack", else its Device text (the master's From column). */
function deviceText(d: DraftReviewData['devicesLive'][number]): string {
  if (d.panelName) return d.panelName;
  if (d.role === 'equipment_rack') return 'Equipment rack';
  return d.device ?? d.category ?? d.displayId ?? 'device';
}

/** The record an endpoint is now: itself, or the device a draft device has become; null while that draft is unplaced. */
export function realEnd(data: DraftReviewData, e: Endpoint | null): RealEnd | null {
  if (!e) return null;
  const code = (id: string | null) => (id ? (data.levels.find((l) => l.levelId === id)?.code ?? null) : null);
  if (e.kind === 'placeholder') {
    const p = data.placeholders.find((x) => x.id === e.id);
    return p ? { kind: 'placeholder', id: p.id, levelId: p.levelId, levelCode: code(p.levelId), text: p.label, placeholderKind: p.kind } : null;
  }
  let dev = e.kind === 'device' ? (data.devicesLive.find((x) => x.id === e.id) ?? null) : null;
  if (e.kind === 'draft_device') {
    const dd = data.devices.find((x) => x.id === e.id);
    dev = dd ? deviceForDraft(data, dd) : null;
  }
  return dev ? { kind: 'device', id: dev.id, levelId: dev.levelId, levelCode: code(dev.levelId), text: deviceText(dev), category: dev.category, role: dev.role } : null;
}

/**
 * `realEnd`, or — for a draft device not placed yet — the draft itself (D235): its level and the
 * text its device will read as (`deviceText`'s rule: a rack "Equipment rack", else its tag or
 * model). Null when the endpoint is unset or names nothing on this iPad.
 */
export function endOrDraft(data: DraftReviewData, e: Endpoint | null): RealEnd | null {
  const real = realEnd(data, e);
  if (real || e?.kind !== 'draft_device') return real;
  const dd = data.devices.find((x) => x.id === e.id);
  if (!dd || dd.state === 'rejected') return null;
  const role = draftRole(dd);
  const text = role === 'equipment_rack' ? 'Equipment rack' : (dd.name ?? dd.model ?? dd.category ?? 'device');
  return { kind: 'draft', id: dd.id, levelId: dd.levelId, levelCode: dd.levelCode, text, category: dd.category, role };
}

/** The two ends a cable draft is made with — at least one real (D235) — else null: it waits. */
export function makeEnds(data: DraftReviewData, c: Pick<CableDraftRow, 'ends'>): { a: RealEnd; b: RealEnd } | null {
  const a = endOrDraft(data, c.ends.from);
  const b = endOrDraft(data, c.ends.to);
  return a && b && (a.kind !== 'draft' || b.kind !== 'draft') ? { a, b } : null;
}

/**
 * The library's one row per device for a riser line accepted as `0-10V` or a power feed (D194,
 * D52; T204): a Relay panel's 0-10V run to its far end (`Fixtures`); a **feed** (`isFeedCode`:
 * 120V, 277V, 208V …) between a device and a placeholder reads From the placeholder — its source,
 * `120v Power` — To what it feeds (`R2g.to_120v` by role: `P-NSPS-D Power Supply`, `Equipment
 * rack`; else the device's own name), whichever way round the draft has its ends (D300 (3)); and
 * a relay or Foundry panel's load circuits, `120V` → `Fixtures` (D221) — `exact`: matched by its
 * two ends only, since the panel's feed is another cable; and a **panic input** (T206, D300 (6):
 * a `P` run between a device that is no EBDK and a placeholder) From the placeholder — its
 * third-party source — To the device, either way round. Null when the code, the device's role
 * (T112: its type's, else its category's) or the ends (one device, one placeholder) do not fit.
 */
export function libraryRow(code: string, a: RealEnd, b: RealEnd, params: RuleParams = DEFAULT_PARAMS): { device: RealEnd; far: RealEnd; from: string; to: string; exact: boolean } | null {
  const isDevice = (e: RealEnd) => e.kind === 'device' || e.kind === 'draft';
  const [device, far] = isDevice(a) && b.kind === 'placeholder' ? [a, b] : isDevice(b) && a.kind === 'placeholder' ? [b, a] : [null, null];
  if (!device || !far) return null;
  const role = device.role ?? roleOfCategory(device.category);
  if (code === '0-10V' && role === 'relay_panel') return { device, far, from: device.text, to: far.text, exact: false };
  // a panic input (T206, D300 (6)): From the third-party source To the device, the device's one
  // row; an EBDK's run to a placeholder is its own output, written as drawn (`panicOrder`)
  if (code === PANIC_CODE) return isPanicOutputRole(role) ? null : { device, far, from: far.text, to: device.text, exact: false };
  if (!isFeedCode(code)) return null;
  if (far.placeholderKind === 'fixtures') return role === 'relay_panel' || role === 'foundry_panel' ? { device, far, from: device.text, to: far.text, exact: true } : null;
  return { device, far, from: far.text, to: feedTo(params, code, role) ?? device.text, exact: false };
}

/**
 * A panic draft's ends in the order the run reads (T206, D300 (6)): an EBDK end first — the EBDK
 * creates the output, so its end is side A, From the EBDK, whichever way round the draft has them.
 * Any other pair as it stands (a device and a placeholder is `libraryRow`'s input).
 */
export function panicOrder(a: RealEnd, b: RealEnd): [RealEnd, RealEnd] {
  const ebdk = (e: RealEnd) => (e.kind === 'device' || e.kind === 'draft') && isPanicOutputRole(e.role ?? roleOfCategory(e.category));
  return ebdk(b) && !ebdk(a) ? [b, a] : [a, b];
}

/**
 * A live cable of this code with an end on this device (the library's one row per device); a
 * feed's leaves out the panel's load circuits (D221: the cable whose other end is a fixtures
 * placeholder).
 */
async function deviceCableOfCode(store: Store, projectId: string, code: string, deviceId: string): Promise<Record<string, unknown> | null> {
  const rows = await store.db.query<Record<string, unknown>>(
    `SELECT c.* FROM cable c JOIN cable_end e ON e.cable_id = c.id
     WHERE c.project_id = ? AND c.cable = ? AND e.device_id = ? AND c.deleted_at IS NULL AND e.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM cable_end o JOIN placeholder p ON p.id = o.placeholder_id
                       WHERE o.cable_id = c.id AND o.id <> e.id AND o.deleted_at IS NULL AND p.kind = 'fixtures' AND ?)
     ORDER BY c.id LIMIT 1`,
    [projectId, code, deviceId, isFeedCode(code) ? 1 : 0],
  );
  return rows[0] ?? null;
}

/**
 * The cable and its ends for an accepted draft (D32: From / To written once from the master's
 * templates, then stored): side A on the draft's From end — From its text, To "<signal> to [Level
 * nn ]<far end>"; side B likewise back, or the placeholder's own label as From with no To (as the
 * library's runs, T48). P, 0-10V and the power feeds are single-row (`isSingleRowCode`).
 * A riser draft's `source_ref` becomes `riser_ref` in its blob form (D191) and its A end names
 * the vertical.
 */
export function cablePayload(
  c: Pick<CableDraftRow, 'id' | 'code' | 'qty' | 'origin' | 'levelId' | 'toLevelId' | 'sourceRef'>,
  a: RealEnd,
  b: RealEnd,
  opts: { confirm: boolean; riserBlob?: string | null },
): { cable: Record<string, unknown>; ends: Record<string, unknown>[] } {
  const code = c.code!;
  const far = (from: RealEnd, to: RealEnd) =>
    toText(code, to.kind !== 'placeholder' && to.levelId && to.levelId !== from.levelId ? to.levelCode : null, to.text);
  const end = (side: 'A' | 'B', me: RealEnd, other: RealEnd, fallbackLevel: string | null): Record<string, unknown> =>
    me.kind === 'device'
      ? { side, endpoint_kind: 'device', device_id: me.id, level_id: me.levelId ?? fallbackLevel, from_text: me.text, to_text: far(me, other) }
      : me.kind === 'draft'
        ? // the draft's device-to-be (D235): `device_id` is set when it is placed
          { side, endpoint_kind: 'device', device_id: null, draft_device_id: me.id, level_id: me.levelId ?? fallbackLevel, from_text: me.text, to_text: far(me, other) }
        : { side, endpoint_kind: 'placeholder', placeholder_id: me.id, level_id: me.levelId ?? fallbackLevel, from_text: me.text, to_text: null };
  const ref = c.sourceRef;
  const riser = ref && RISER_KINDS.has(String(ref.kind)) && Array.isArray(ref.bbox);
  return {
    cable: {
      cable: code,
      qty: c.qty ?? 1,
      origin: c.origin === 'riser' ? 'riser' : 'manual',
      single_row: isSingleRowCode(code),
      riser_ref: riser ? { blob: opts.riserBlob ?? null, file: ref!.file ?? null, page: ref!.page, bbox: ref!.bbox, draft: c.id } : null,
      vertical: riser ? `${a.text} ${code}` : null,
      endpoint_confirmed: opts.confirm,
    },
    ends: [end('A', a, b, c.levelId), end('B', b, a, c.toLevelId ?? c.levelId)],
  };
}

/** `cablePayload` with the library's texts (`libraryRow`): the device end A, the placeholder B reading its own label. */
export function libraryPayload(
  c: Parameters<typeof cablePayload>[0],
  lib: NonNullable<ReturnType<typeof libraryRow>>,
  opts: { confirm: boolean; riserBlob?: string | null },
): ReturnType<typeof cablePayload> {
  const p = cablePayload(c, lib.device, lib.far, opts);
  p.ends[0] = { ...p.ends[0], from_text: lib.from, to_text: lib.to };
  p.ends[1] = { ...p.ends[1], from_text: lib.far.text, to_text: null };
  return p;
}

/** A live cable of this code whose two ends are exactly these records (either way round): the baseline already has it (D30). */
export async function matchingCable(store: Store, projectId: string, code: string, a: RealEnd, b: RealEnd): Promise<Record<string, unknown> | null> {
  const rows = await store.db.query<Record<string, unknown>>(
    `SELECT c.*, e.side AS e_side, e.device_id AS e_device, e.placeholder_id AS e_placeholder FROM cable c JOIN cable_end e ON e.cable_id = c.id
     WHERE c.project_id = ? AND c.cable = ? AND c.deleted_at IS NULL AND e.deleted_at IS NULL ORDER BY c.id`,
    [projectId, code],
  );
  const want = [a.id, b.id].sort().join('|');
  const byCable = new Map<string, { row: Record<string, unknown>; ids: string[] }>();
  for (const r of rows) {
    const id = String(r.id);
    const entry = byCable.get(id) ?? { row: r, ids: [] };
    const end = (r.e_device ?? r.e_placeholder) as string | null;
    if (end) entry.ids.push(end);
    byCable.set(id, entry);
  }
  for (const { row, ids } of byCable.values()) if (ids.length === 2 && [...ids].sort().join('|') === want) return row;
  return null;
}

/** `pending`: the cable was made with an end that waits for its draft device to be placed (D235). */
export type CableAcceptResult = { ops: Op[]; cableId: string | null; linked: boolean; waiting: boolean; pending: boolean };

async function writeCable(
  g: EditBatch,
  store: Store,
  projectId: string,
  c: CableDraftRow,
  a: RealEnd,
  b: RealEnd,
  opts: { confirm: boolean; riserBlob?: string | null },
  params: RuleParams,
): Promise<{ cableId: string; linked: boolean }> {
  // panic starts at the EBDK (T206): its end is side A, From the EBDK
  if (c.code === PANIC_CODE) [a, b] = panicOrder(a, b);
  // a 0-10V line, a power feed or a panic input meets the library's row for its device: one cable,
  // not two (D194, T204, T206); a panel's load circuits only the cable with the same two ends (D221)
  const lib = libraryRow(c.code!, a, b, params);
  // an end that is still a draft has no cable in the baseline yet: nothing to link to
  const draftEnd = a.kind === 'draft' || b.kind === 'draft';
  const existing = draftEnd ? null : lib && !lib.exact ? await deviceCableOfCode(store, projectId, c.code!, lib.device.id) : await matchingCable(store, projectId, c.code!, a, b);
  const p = lib ? libraryPayload(c, lib, opts) : cablePayload(c, a, b, opts);
  const link = async (id: string, row: Record<string, unknown>) => {
    if (row.riser_ref == null && p.cable.riser_ref) await g.setField('cable', id, 'riser_ref', p.cable.riser_ref);
    if (row.vertical == null && p.cable.vertical) await g.setField('cable', id, 'vertical', p.cable.vertical);
    if (opts.confirm) await g.setField('cable', id, 'endpoint_confirmed', true);
    await g.setField('draft_cable', c.id, 'placed', true);
    return { cableId: id, linked: true };
  };
  if (existing) return link(String(existing.id), existing);
  // an EBDK's run to a device whose panic input is still on a placeholder: that input is this run —
  // its source becomes the EBDK, no second cable (T206; the end editor's source pick does the same)
  if (!draftEnd && c.code === PANIC_CODE && a.kind === 'device' && b.kind === 'device' && isPanicOutputRole(a.role) && !isPanicOutputRole(b.role)) {
    const input = await panicInputOnPlaceholder(store, projectId, b.id);
    const row = input ? await store.get<Record<string, unknown>>('cable', input.cableId) : null;
    if (input && row) {
      await writePanicSource(g, input, { kind: 'device', id: a.id, levelId: a.levelId, levelCode: a.levelCode, text: a.text }, { params, device: { text: b.text, levelId: b.levelId, levelCode: b.levelCode }, toText });
      return link(input.cableId, row);
    }
  }
  // ids derived from the draft (as the rules' proposals, D169): two iPads accepting one draft offline make one cable
  const cableId = hashUuid('draft_cable', [c.id, 'cable']);
  const endIds = p.ends.map((e) => hashUuid('draft_cable', [c.id, String(e.side)]));
  await g.create('cable', { ...p.cable, id: cableId, project_id: projectId, end_a_id: endIds[0], end_b_id: endIds[1] });
  for (const [i, e] of p.ends.entries()) await g.create('cable_end', { ...e, id: endIds[i], cable_id: cableId });
  await g.setField('draft_cable', c.id, 'placed', true);
  return { cableId, linked: false };
}

/** What Accept on a cable draft still waits for (empty = it can go). */
export function cableBlockers(c: CableDraftRow): string[] {
  const out: string[] = [];
  if (c.state !== 'proposed') out.push(`This draft is ${c.state}.`);
  if (!c.code) out.push('Pick the cable code.');
  if (!c.ends.from) out.push('Pick the From end.');
  if (!c.ends.to) out.push('Pick the To end.');
  return out;
}

/**
 * Accept a cable draft — **Confirm endpoint** (D6) is Accept with `confirm`: the cable is made
 * with `endpoint_confirmed`, else it shows ⚑ in the cable view until someone confirms it there.
 * Both ends real → the cable (or the link to the one the baseline has); one end real and the other
 * an unplaced draft device → the cable now, its far end naming the draft (D235, `pending`); both
 * ends unplaced drafts → accepted and waiting (`commitWaitingCables`). One group.
 */
export async function acceptCable(
  editor: Editor,
  store: Store,
  data: DraftReviewData,
  c: CableDraftRow,
  opts: { confirm: boolean; riserBlob?: string | null; reason?: string },
): Promise<CableAcceptResult> {
  const blockers = cableBlockers(c);
  if (blockers.length) throw new DraftError(blockers.join(' '));
  const raw = await store.get<Record<string, unknown>>('draft_cable', c.id);
  if (!raw) throw new DraftError('That draft is not on this iPad.');
  const projectId = String(raw.project_id);
  const ends = makeEnds(data, c);
  let result: { cableId: string; linked: boolean } | null = null;
  const edited = c.handPicked.from || c.handPicked.to || c.codeEdited || c.conflicts.includes('code:unknown');
  const what = `${c.code} ${c.ends.from!.label} → ${c.ends.to!.label}`;
  const reason = opts.reason ?? `Draft review: ${opts.confirm ? 'endpoint confirmed' : 'accepted'} ${what}`;
  const ops = await editor.group(ctx(reason), async (g) => {
    const fixed = withChosen(withChosen(raw.candidates, 'from', c.ends.from, opts.confirm), 'to', c.ends.to, opts.confirm);
    await g.setField('draft_cable', c.id, 'candidates', fixed);
    // the reviewer said what the line is: its question is answered (T108)
    if (c.conflicts.includes('code:unknown')) await g.setField('draft_cable', c.id, 'conflicts', c.conflicts.filter((k) => k !== 'code:unknown'));
    await g.setField('draft_cable', c.id, 'state', edited ? 'edited' : 'accepted');
    if (ends) result = await writeCable(g, store, projectId, c, ends.a, ends.b, opts, data.params);
  });
  const r = result as { cableId: string; linked: boolean } | null;
  const pending = !!r && !!ends && (ends.a.kind === 'draft' || ends.b.kind === 'draft');
  return { ops, cableId: r?.cableId ?? null, linked: r?.linked ?? false, waiting: !r, pending };
}

/**
 * Accept all ≥ 0.9 on one level (Phase 3 §3.3; prompt Must): every open draft over the bar with
 * no conflict and nothing to choose, each with its own `state` op in one group, so each is still
 * recorded as reviewed by this person. Cables accepted in bulk stay unconfirmed (D6).
 */
export async function acceptAll(
  editor: Editor,
  store: Store,
  data: DraftReviewData,
  key: LevelKey,
  what: 'devices' | 'cables',
  opts: { min?: number; riserBlob?: string | null } = {},
): Promise<number> {
  const min = opts.min ?? BULK_MIN;
  const reason = `Draft review: Accept all ≥ ${min}`;
  if (what === 'devices') {
    const rows = bulkDevices(data, key, min);
    if (!rows.length) return 0;
    await editor.group(ctx(reason), async (g) => {
      for (const d of rows) await g.setField('draft_device', d.id, 'state', 'accepted');
    });
    return rows.length;
  }
  const rows = bulkCables(data, key, min);
  if (!rows.length) return 0;
  const raws = new Map<string, Record<string, unknown>>();
  for (const c of rows) {
    const raw = await store.get<Record<string, unknown>>('draft_cable', c.id);
    if (raw) raws.set(c.id, raw);
  }
  await editor.group(ctx(reason), async (g) => {
    for (const c of rows) {
      const raw = raws.get(c.id);
      if (!raw) continue;
      await g.setField('draft_cable', c.id, 'candidates', withChosen(withChosen(raw.candidates, 'from', c.ends.from), 'to', c.ends.to));
      await g.setField('draft_cable', c.id, 'state', 'accepted');
      const ends = makeEnds(data, c);
      if (ends) await writeCable(g, store, String(raw.project_id), c, ends.a, ends.b, { confirm: false, riserBlob: opts.riserBlob }, data.params);
    }
  });
  return rows.length;
}

/** The waiting drafts `commitWaitingCables` makes now: accepted, a code, one end real (D235). */
export function readyCables(data: DraftReviewData): { c: CableDraftRow; a: RealEnd; b: RealEnd }[] {
  return data.cables.flatMap((c) => {
    const ends = c.waiting && c.code ? makeEnds(data, c) : null;
    return ends ? [{ c, ...ends }] : [];
  });
}

/**
 * Cable ends that name a draft device (D235) whose device now exists — placed from it (T46), or
 * plainly the same device on its level (`deviceForDraft`) — with that device's id, and its level
 * when the end was made on another (T145: the draft was moved, T143, or a pooled unit was placed).
 */
export async function draftEndsToLink(
  store: Store,
  data: DraftReviewData,
  projectId: string,
): Promise<{ endId: string; deviceId: string; levelId: string | null }[]> {
  const rows = await store.db.query<{ id: string; draft_device_id: string; level_id: string | null }>(
    `SELECT e.id, e.draft_device_id, e.level_id FROM cable_end e JOIN cable c ON c.id = e.cable_id
     WHERE c.project_id = ? AND e.draft_device_id IS NOT NULL AND e.device_id IS NULL AND e.placeholder_id IS NULL
       AND e.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY e.id`,
    [projectId],
  );
  const draftById = new Map(data.devices.map((d) => [d.id, d]));
  return rows.flatMap((r) => {
    const dd = draftById.get(r.draft_device_id);
    const dev = dd ? deviceForDraft(data, dd) : null;
    return dev ? [{ endId: r.id, deviceId: dev.id, levelId: dev.levelId !== r.level_id ? dev.levelId : null }] : [];
  });
}

/**
 * The To texts of the cables these links touch, regenerated for the ends' floors after the links
 * (T167, D260): an end's To names its far end's level when the two are on different floors (D32's
 * template, `toText`). Only a To still as its cable was made — its field head is the `create`
 * (D81) — and still in the template's form (`<signal> to [Level nn ]…`, the far end's text kept as
 * written) is rewritten; an edited one, one not in that form (an older panic row's "EBDK panic wire",
 * D293) and one naming a placeholder are left alone.
 * Returns the ends whose text changes.
 */
export async function toTextsToRegenerate(
  store: Store,
  data: DraftReviewData,
  links: readonly { endId: string; levelId: string | null }[],
): Promise<{ endId: string; toText: string }[]> {
  if (!links.length) return [];
  const moved = new Map(links.map((l) => [l.endId, l.levelId]));
  const ids = [...moved.keys()];
  const rows = await store.db.query<{ id: string; cable_id: string; level_id: string | null; placeholder_id: string | null; to_text: string | null; code: string; head: string | null }>(
    `SELECT e.id, e.cable_id, e.level_id, e.placeholder_id, e.to_text, c.cable AS code,
       (SELECT o.kind FROM field_head h JOIN op o ON o.op_id = h.op_id WHERE h.entity_id = e.id AND h.field = 'to_text') AS head
     FROM cable_end e JOIN cable c ON c.id = e.cable_id
     WHERE e.deleted_at IS NULL AND c.deleted_at IS NULL
       AND e.cable_id IN (SELECT cable_id FROM cable_end WHERE id IN (${ids.map(() => '?').join(', ')}))
     ORDER BY e.cable_id, e.side`,
    ids,
  );
  const codeOf = new Map(data.levels.filter((l) => l.levelId).map((l) => [l.levelId!, l.code]));
  const levelPrefixes = [...new Set(codeOf.values())].map((c) => `Level ${c} `);
  const levelOf = (r: (typeof rows)[number]) => moved.get(r.id) ?? r.level_id;
  const out: { endId: string; toText: string }[] = [];
  for (const me of rows) {
    const far = rows.find((r) => r.cable_id === me.cable_id && r.id !== me.id);
    if (!far || far.placeholder_id || me.to_text == null || me.head !== 'create') continue;
    const signal = toText(me.code, null, '');
    if (!me.to_text.startsWith(signal)) continue;
    let rest = me.to_text.slice(signal.length);
    const stale = levelPrefixes.find((p) => rest.startsWith(p));
    if (stale) rest = rest.slice(stale.length);
    const farLevel = levelOf(far);
    const now = toText(me.code, farLevel && farLevel !== levelOf(me) ? (codeOf.get(farLevel) ?? null) : null, rest);
    if (now !== me.to_text) out.push({ endId: me.id, toText: now });
  }
  return out;
}

/**
 * After devices are placed (T46 calls this; the review screen offers it as "Make n waiting
 * cables"): link each end that named a draft now placed to its device — one `device_id` op, never
 * a second cable (D235), plus a `level_id` op when the device is on another level than the end was
 * made with (T145), so the end moves to that floor's rows — and make the cables of accepted drafts
 * that were waiting (both ends drafts then, or accepted before D235) once one end is real. One
 * group. Returns how many cables were made or linked. A linked cable's To texts that nobody has
 * edited are brought up to its ends' floors in the same group (`toTextsToRegenerate`, T167): the
 * other end's "DMX to Level 02 UFMP4" reads "DMX to Level 01 UFMP4" once the UFMP4 is placed on
 * 01; an edited To is left as written. Across numbering groups the server gives the moved end a
 * new `C-nn` (D250).
 */
export async function commitWaitingCables(editor: Editor, store: Store, projectId: string, opts: { riserBlob?: string | null } = {}): Promise<number> {
  const data = await loadDraftReview(store, projectId);
  const links = await draftEndsToLink(store, data, projectId);
  const ready = readyCables(data);
  if (!ready.length && !links.length) return 0;
  const texts = await toTextsToRegenerate(store, data, links);
  await editor.group(ctx('Draft review: cables of accepted drafts, endpoints now placed'), async (g) => {
    for (const l of links) {
      await g.setField('cable_end', l.endId, 'device_id', l.deviceId);
      if (l.levelId) await g.setField('cable_end', l.endId, 'level_id', l.levelId);
    }
    for (const t of texts) await g.setField('cable_end', t.endId, 'to_text', t.toText);
    for (const { c, a, b } of ready) await writeCable(g, store, projectId, c, a, b, { confirm: c.confirmed, riserBlob: opts.riserBlob }, data.params);
  });
  return ready.length + links.length;
}
