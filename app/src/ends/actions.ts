/**
 * Edits of the connection end editor (T22, Phase 3 §4.5): one op (or one group) per tap through
 * `Editor` (D45, D83), plain field-survey context (D96). No React or Expo imports: tested in Node.
 */

import { OpError, vocab, type Editor, type Op } from '@field-survey/core';
import { PANIC_CODE, PANIC_SOURCE_KIND, cableCodes, deviceFromText, isFeedCode, isFixtureKind, loadRuleParams, refillEndTexts } from '@field-survey/rules';

import { FIELD_SURVEY } from '../card/actions';
import { TO_WORDS, toText } from '../drafts/actions';
import { loadDeviceTypes, roleOfDevice } from '../library/neuron';
import { connectionCodeChoices } from './model';
import { checkPanicSourceDevice, panicInputEnds, writePanicSource, type PanicSourcePick } from './panic';

/**
 * Status tap on an end: the status plus who surveyed it and when, `status_source = surveyed`, as
 * one group. Tapping the status the end already has (as surveyed) writes nothing.
 *
 * The fixture copy (D343 (3)): when the end is a device's and the cable's other end is a fixture
 * placeholder (`isFixtureKind`: `Fixtures`, a fixture run — a panel's load output, which no one
 * surveys on its own), that far end takes the same status in the same group, `status_source =
 * copied`. It stays an ordinary end: a status tapped on it later writes it alone (it has no device,
 * so nothing follows), and the device cascades of `setStatus` (card) never reach it.
 */
export async function setEndStatus(editor: Editor, endId: string, status: vocab.ConnectionStatus, at: string = new Date().toISOString()): Promise<Op[]> {
  if (!(vocab.CONNECTION_STATUS as readonly string[]).includes(status)) throw new OpError(`Not a connection status: ${status}`);
  const store = editor.store;
  return editor.group(FIELD_SURVEY, async (g) => {
    const before = await store.get<Record<string, unknown>>('cable_end', endId);
    if (!before) throw new OpError('This connection end is not on this iPad.');
    if (before.status === status && before.status_source === 'surveyed') return;
    await g.setFields('cable_end', endId, {
      status,
      status_source: 'surveyed',
      surveyed_by_id: editor.userId,
      surveyed_at: at,
    });
    const fixture = await fixtureFarEnd(store, before);
    if (fixture) await g.setFields('cable_end', fixture, { status, status_source: 'copied', surveyed_by_id: editor.userId, surveyed_at: at });
  });
}

/** The id of the cable's other end when `end` is a device's and that other end is a fixture placeholder (D343 (3)); else null. */
async function fixtureFarEnd(store: Editor['store'], end: Record<string, unknown>): Promise<string | null> {
  if (!str(end.device_id)) return null;
  const cable = await store.get<Record<string, unknown>>('cable', String(end.cable_id));
  if (!cable || cable.deleted_at) return null;
  const other = (await store.list<Record<string, unknown>>('cable_end', { where: 'cable_id = ? AND id <> ? AND deleted_at IS NULL', params: [String(cable.id), String(end.id)] }))[0];
  if (!other || str(other.device_id) || !str(other.placeholder_id)) return null;
  const ph = await store.get<Record<string, unknown>>('placeholder', String(other.placeholder_id));
  return ph && isFixtureKind(str(ph.kind)) ? String(other.id) : null;
}

/** Note as committed from the box: trimmed, empty → none. One op, or none if unchanged. */
export function setEndNote(editor: Editor, endId: string, text: string): Promise<Op | null> {
  const t = text.trim();
  return editor.setField('cable_end', endId, 'note', t === '' ? null : t, FIELD_SURVEY);
}

/**
 * From / To text (D32: generated once, then stored and editable; the export writes it verbatim).
 * Trimmed; empty clears it.
 */
export function setEndText(editor: Editor, endId: string, field: 'from_text' | 'to_text', text: string): Promise<Op | null> {
  const t = text.trim();
  return editor.setField('cable_end', endId, field, t === '' ? null : t, FIELD_SURVEY);
}

/**
 * Whether the cable takes termination kits (T103, D213): true / false over its code's `R4b.kit`,
 * null = back to the code's. One op, or none if unchanged. R3b / R4b follow on the next rules run.
 */
export function setCableTermKit(editor: Editor, cableId: string, value: boolean | null): Promise<Op | null> {
  return editor.setField('cable', cableId, 'term_kit', value, FIELD_SURVEY);
}

/**
 * Where a power feed is fed from (T205, D300 (5), D307): the cable's `fed_from`, typed on survey as
 * the surveyor reads it (`LP-2A / 14`). Trimmed; empty clears it. One op, or none if unchanged;
 * `lint.fed_from` follows on the next rules run.
 */
export function setCableFedFrom(editor: Editor, cableId: string, text: string): Promise<Op | null> {
  const t = text.trim();
  return editor.setField('cable', cableId, 'fed_from', t === '' ? null : t, FIELD_SURVEY);
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/**
 * Change a connection's code (T204, D300 (4)): the cable's code, and the texts that follow it —
 * each of the device end's From / To and the far end that is still what the old code generated
 * (`refillEndTexts`: the project's Rule defaults, the draft accept's `<word> to <far end>` To)
 * becomes what the new code generates; a text a person typed is kept (D32). A far end on the old
 * code's placeholder moves to the new code's, made in the project when it has none yet. Among the
 * codes of the cable's row kind only (`connectionCodeChoices`). A change to a code that is not a
 * feed clears the cable's Fed from (T205, D307), which only a feed carries; feed to feed keeps it.
 * One `Correction` group.
 */
export async function setConnectionCode(editor: Editor, cableId: string, code: string): Promise<Op[]> {
  const store = editor.store;
  const cable = await store.get<Row>('cable', cableId);
  if (!cable || cable.deleted_at) throw new OpError('This connection is not on this iPad.');
  const was = str(cable.cable);
  if (was === code) return [];
  const params = await loadRuleParams(store, String(cable.project_id));
  const choices = connectionCodeChoices(cableCodes(params), !!cable.single_row, was);
  if (!choices.includes(code)) throw new OpError(`This connection's code can be one of: ${choices.join(' · ')}.`);
  const ends = await store.list<Row>('cable_end', { where: 'cable_id = ? AND deleted_at IS NULL', params: [cableId], orderBy: 'side, id' });
  // the end whose texts the code generated: the device end (side A of a library row or a feed)
  const near = ends.find((e) => str(e.device_id)) ?? ends[0] ?? null;
  const far = ends.find((e) => e !== near) ?? null;
  const types = await loadDeviceTypes(store);
  const deviceOf = async (e: Row | null) => (e && str(e.device_id) ? await store.get<Row>('device', String(e.device_id)) : null);
  const nameOf = (d: Row) => deviceFromText({ panel_name: str(d.panel_name), device: str(d.device), display_id: str(d.display_id) });
  const device = await deviceOf(near);
  const farDevice = await deviceOf(far);
  const farPlaceholder = far && str(far.placeholder_id) ? await store.get<Row>('placeholder', String(far.placeholder_id)) : null;
  const r = near
    ? refillEndTexts(
        {
          was,
          now: code,
          role: device ? roleOfDevice(types, device) : null,
          deviceText: device ? nameOf(device) : str(near.from_text),
          from: str(near.from_text),
          to: str(near.to_text),
          far: farPlaceholder ? String(farPlaceholder.label) : farDevice ? null : far ? str(far.from_text) : null,
          words: TO_WORDS,
        },
        params,
      )
    : null;
  // a two-ended run's other device end reads its own "<word> to <far end>" To
  const rFar =
    far && farDevice
      ? refillEndTexts({ was, now: code, role: roleOfDevice(types, farDevice), deviceText: nameOf(farDevice), from: str(far.from_text), to: str(far.to_text), far: null, words: TO_WORDS }, params)
      : null;
  let target: Row | null = null;
  if (r?.changed.includes('far') && far && farPlaceholder) {
    const k = r.far!.toLowerCase();
    target = (await store.list<Row>('placeholder', { where: 'project_id = ?', params: [String(cable.project_id)], orderBy: 'id' })).find((p) => String(p.label).toLowerCase() === k) ?? null;
  }
  return editor.group({ change_type: 'Correction', reason: `Cable code ${was ?? '?'} → ${code}` }, async (g) => {
    await g.setField('cable', cableId, 'cable', code);
    if (str(cable.fed_from) && !isFeedCode(code)) await g.setField('cable', cableId, 'fed_from', null);
    if (!r || !near) return;
    const nearFields: Row = {};
    if (r.changed.includes('from')) nearFields.from_text = r.from;
    if (r.changed.includes('to')) nearFields.to_text = r.to;
    if (Object.keys(nearFields).length) await g.setFields('cable_end', String(near.id), nearFields);
    if (far && rFar?.changed.includes('to')) await g.setField('cable_end', String(far.id), 'to_text', rFar.to);
    if (!r.changed.includes('far') || !far) return;
    if (farPlaceholder) {
      const kind = isFeedCode(code) ? 'power' : code === PANIC_CODE ? PANIC_SOURCE_KIND : String(farPlaceholder.kind ?? 'custom');
      const placeholderId = target ? String(target.id) : (await g.create('placeholder', { project_id: cable.project_id, label: r.far, kind })).id;
      await g.setFields('cable_end', String(far.id), { placeholder_id: placeholderId, from_text: r.far });
    } else {
      await g.setField('cable_end', String(far.id), 'from_text', r.far);
    }
  });
}

/**
 * Pick the source of a panic input (T206, D300 (6)): `endId` is the end naming where a device's
 * panic comes from (`panicInputEnds`: a `P` cable whose one device end is no EBDK). A placeholder
 * of the project (pick or add, as the endpoint picker) or an EBDK — then the cable is that EBDK's
 * own run, no second cable is made, and R2g drafts none for it (`writePanicSource`). The device
 * end's From follows when it named the old source. One `Field survey` group, or none if unchanged.
 */
export async function setPanicSource(editor: Editor, endId: string, pick: { kind: 'placeholder' | 'device'; id: string }): Promise<Op[]> {
  const store = editor.store;
  const end = await store.get<Row>('cable_end', endId);
  if (!end || end.deleted_at) throw new OpError('This connection end is not on this iPad.');
  const cable = await store.get<Row>('cable', String(end.cable_id));
  if (!cable || cable.deleted_at || cable.project_id !== editor.projectId) throw new OpError('This connection is not in this project.');
  const ends = await store.list<Row>('cable_end', { where: 'cable_id = ? AND deleted_at IS NULL', params: [String(cable.id)], orderBy: 'side, id' });
  const types = await loadDeviceTypes(store);
  const devices = new Map<string, Row>();
  for (const e of ends) {
    const d = str(e.device_id) ? await store.get<Row>('device', String(e.device_id)) : null;
    if (d) devices.set(String(d.id), d);
  }
  const input = panicInputEnds(str(cable.cable), ends, (id) => (devices.has(id) ? roleOfDevice(types, devices.get(id)!) : null));
  if (!input || input.sourceEnd?.id !== endId) throw new OpError("This end is not the source of a device's panic input.");
  const device = devices.get(String(input.deviceEnd.device_id))!;
  const levelCode = async (levelId: string | null) => (levelId ? str((await store.get<Row>('level', levelId))?.level) : null);
  let target: PanicSourcePick;
  if (pick.kind === 'placeholder') {
    const ph = await store.get<Row>('placeholder', pick.id);
    if (!ph || ph.deleted_at || ph.project_id !== editor.projectId) throw new OpError('That placeholder is not in this project.');
    target = { kind: 'placeholder', id: String(ph.id), label: String(ph.label) };
  } else {
    const d = await store.get<Row>('device', pick.id);
    const lv = d ? await store.get<Row>('level', String(d.level_id)) : null;
    if (!d || d.deleted_at || !lv || lv.project_id !== editor.projectId) throw new OpError('That device is not in this project.');
    checkPanicSourceDevice(roleOfDevice(types, d));
    target = { kind: 'device', id: String(d.id), levelId: String(d.level_id), levelCode: str(lv.level), text: nameOf(d) ?? 'EBDK' };
  }
  const params = await loadRuleParams(store, editor.projectId);
  const ctx = { params, device: { text: nameOf(device), levelId: str(device.level_id), levelCode: await levelCode(str(device.level_id)) }, toText };
  return editor.group(FIELD_SURVEY, async (g) => {
    await writePanicSource(g, { deviceEnd: input.deviceEnd, sourceEnd: input.sourceEnd! }, target, ctx);
  });
}

/** A device as a run's From names it: its panel tag, else its Device text, else its ID. */
const nameOf = (d: Row) => deviceFromText({ panel_name: str(d.panel_name), device: str(d.device), display_id: str(d.display_id) });

/**
 * Point an end at a placeholder (D26) — the endpoint picker. Only an end that is not a device may
 * change (a device end is placed on the plan); the placeholder must belong to the editor's project.
 */
export async function setEndPlaceholder(editor: Editor, endId: string, placeholderId: string): Promise<Op[]> {
  const [end, ph] = await Promise.all([
    editor.store.get<Record<string, unknown>>('cable_end', endId),
    editor.store.get<Record<string, unknown>>('placeholder', placeholderId),
  ]);
  if (!end) throw new OpError('This connection end is not on this iPad.');
  if (!ph || ph.deleted_at || ph.project_id !== editor.projectId) throw new OpError('That placeholder is not in this project.');
  if (end.device_id) throw new OpError('This end is a device; change it on the plan.');
  if (end.draft_device_id && !end.placeholder_id) throw new OpError('This end waits for its draft device to be placed; place it on the plan.');
  return editor.group(FIELD_SURVEY, async (g) => {
    if (end.endpoint_kind === 'placeholder' && end.placeholder_id === placeholderId) return;
    await g.setFields('cable_end', endId, { endpoint_kind: 'placeholder', placeholder_id: placeholderId });
  });
}
