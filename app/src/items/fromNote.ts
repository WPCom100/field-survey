/**
 * A punch item made from a note (T209, D300 (9), D311): "Make punch item" under a device's Notes or
 * an end's Note opens a form with Item = the note's text (editable), the device and / or end
 * linked, Type and Owner picked by the person — nothing preselected, no default guessed — and Save
 * writes one ordinary punch item: `Open`, no rule, no proposal, one op group (`Field survey`). The
 * note stays as it is. Only a person's tap does this; the rules never turn a note into an item
 * (D172). Landry's example: "Missing cover on a wall switch". No React or Expo imports: tested in
 * Node.
 */

import { OpError, displayNumber, vocab, type Editor, type Op, type Store } from '@field-survey/core';
import { loadRuleParams } from '@field-survey/rules';

import { FIELD_SURVEY } from '../card/actions';
import { loadDeviceTypes, typeOf } from '../library/neuron';
import { chipsFor, loadChipRows } from '../suggestions/model';

/** Whose note the item is made from: a device's Notes or an end's Note. */
export type NoteSource = { kind: 'device'; id: string } | { kind: 'end'; id: string };

/** What the form shows besides the Item text the screen hands it (the note as typed). */
export type PunchFormView = {
  source: NoteSource;
  /** What the item will be linked to, as the form names it: `06M-02`, `C-08 · 06M-02`, `C-09 · Fixtures`. */
  linkLabel: string;
  /** The note as stored (the screen passes what is typed, which it commits first). */
  note: string | null;
  /**
   * Chips under Item, as the draft Edit form's (T99, D174): the library's for the device's type and
   * category and, from an end, its cable code, then the project's `punch_item` list. A chip
   * replaces the Item text, as it does there.
   */
  itemChips: string[];
  /** The nine Punch Types and three Owners (CLAUDE.md §3), in the master's order; none preselected. */
  types: readonly vocab.PunchType[];
  owners: readonly vocab.Owner[];
};

export type PunchFromNote = { item: string; type: string | null; owner: string | null };

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** Where the item goes: its level, device and end; what it is named by. Refuses a deleted subject. */
type Target = { levelId: string; projectId: string; device: Row | null; end: Row | null; cable: Row | null; linkLabel: string };

async function targetOf(store: Store, source: NoteSource): Promise<Target> {
  let device: Row | null = null;
  let end: Row | null = null;
  let cable: Row | null = null;
  if (source.kind === 'device') {
    device = await store.get<Row>('device', source.id);
    if (!device) throw new OpError('This device is not on this iPad.');
    if (device.deleted_at) throw new OpError('This device is deleted.');
  } else {
    end = await store.get<Row>('cable_end', source.id);
    if (!end) throw new OpError('This connection is not on this iPad.');
    cable = await store.get<Row>('cable', String(end.cable_id));
    if (end.deleted_at || !cable || cable.deleted_at) throw new OpError('This connection is deleted.');
    if (str(end.device_id)) {
      device = await store.get<Row>('device', String(end.device_id));
      // an end whose device was deleted links the end alone (its card is gone)
      if (device?.deleted_at) device = null;
    }
  }
  // the end's own level, else its device's, else (an end on a placeholder, which carries none)
  // the level of the cable's other end
  let levelId = str(end?.level_id) ?? str(device?.level_id);
  if (!levelId && end) {
    const others = await store.list<Row>('cable_end', { where: 'cable_id = ? AND id <> ? AND deleted_at IS NULL', params: [String(end.cable_id), String(end.id)], orderBy: 'side, id' });
    for (const o of others) {
      levelId = str(o.level_id) ?? (str(o.device_id) ? str((await store.get<Row>('device', String(o.device_id)))?.level_id) : null);
      if (levelId) break;
    }
  }
  const level = levelId ? await store.get<Row>('level', levelId) : null;
  if (!levelId || !level) throw new OpError('This connection is on no level: its punch item would have no floor.');

  const deviceLabel = async (d: Row) => {
    const lv = await store.get<Row>('level', String(d.level_id));
    return displayNumber('device', d, lv ? String(lv.level) : null);
  };
  let linkLabel: string;
  if (!end) linkLabel = await deviceLabel(device!);
  else {
    let far: string | null = device ? await deviceLabel(device) : null;
    if (!far && str(end.placeholder_id)) far = str((await store.get<Row>('placeholder', String(end.placeholder_id)))?.label);
    linkLabel = [displayNumber('cable_end', end), far].filter(Boolean).join(' · ');
  }
  return { levelId, projectId: String(level.project_id), device, end, cable, linkLabel };
}

/** The form for `source`'s note; throws (`OpError`) when the device or end is not here or deleted. */
export async function loadPunchForm(store: Store, source: NoteSource): Promise<PunchFormView> {
  const t = await targetOf(store, source);
  const types = await loadDeviceTypes(store);
  const type = t.device ? typeOf(types, t.device) : null;
  const params = await loadRuleParams(store, t.projectId);
  const list = (
    await store.list<Row>('vocab', { where: `project_id = ? AND list = 'punch_item' AND canonical_of_id IS NULL`, params: [t.projectId], orderBy: 'id' })
  ).map((v) => String(v.value));
  const ctx = {
    typeId: type?.id ?? null,
    category: str(t.device?.category),
    codes: [str(t.cable?.cable)],
    params,
    termKit: t.cable?.term_kit == null ? null : !!t.cable.term_kit,
  };
  return {
    source,
    linkLabel: t.linkLabel,
    note: source.kind === 'device' ? str(t.device?.notes) : str(t.end?.note),
    itemChips: chipsFor(await loadChipRows(store, [type?.id]), ctx, 'punch_item', list),
    types: vocab.PUNCH_TYPE,
    owners: vocab.OWNER,
  };
}

/** Why Save is not offered yet, or null when the form can be saved (the screen's hint). */
export function punchFormMissing(input: PunchFromNote): string | null {
  const missing = [!input.item.trim() ? 'an Item' : null, !input.type ? 'a Type' : null, !input.owner ? 'an Owner' : null].filter(Boolean);
  return missing.length ? `Needs ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : null;
}

/**
 * Save: one `punch_item` create in one op group — level, device (from an end, the end's device),
 * end, Item (trimmed), Type, Owner, Tracking status `Open`; no rule, no proposal, no number (the
 * server numbers it, D25). The note is not touched. Refuses an empty Item, a missing or unknown
 * Type or Owner, and a deleted device or end.
 */
export async function makePunchFromNote(editor: Editor, source: NoteSource, input: PunchFromNote): Promise<{ id: string; ops: Op[] }> {
  const item = input.item.trim();
  if (!item) throw new OpError('The punch item needs an Item.');
  if (!input.type) throw new OpError('Pick a Type.');
  if (!(vocab.PUNCH_TYPE as readonly string[]).includes(input.type)) throw new OpError(`Not a punch type: ${input.type}`);
  if (!input.owner) throw new OpError('Pick an Owner.');
  if (!(vocab.OWNER as readonly string[]).includes(input.owner)) throw new OpError(`Not an owner: ${input.owner}`);
  const t = await targetOf(editor.store, source);
  let id = '';
  const ops = await editor.group(FIELD_SURVEY, async (g) => {
    const r = await g.create('punch_item', {
      level_id: t.levelId,
      device_id: t.device ? String(t.device.id) : null,
      cable_end_id: t.end ? String(t.end.id) : null,
      item,
      type: input.type,
      owner: input.owner,
      tracking_status: 'Open',
    });
    id = r.id;
  });
  return { id, ops };
}
