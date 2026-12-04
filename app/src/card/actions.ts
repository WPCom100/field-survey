/**
 * Edits the device card makes (T20, Phase 3 §4.3). Each tap is one op through `Editor` (D45,
 * D83), never a table write. Plain field taps carry `Field survey` / "Field survey" (D96);
 * delete, restore and move pin are `Correction`s with the reason the surveyor typed.
 * No React or Expo imports: tested in Node.
 */

import { OpError, displayNumber, vocab, type EditContext, type Editor, type Op, type Store } from '@field-survey/core';
import { cablePlan, isUnisonFarEnd, libraryCablePayload, type LibraryCable } from '@field-survey/rules';

import { loadDeviceTypes, roleOfDevice } from '../library/neuron';

/** The context of every plain status / notes / accessory / Neuron ID tap (D96). */
export const FIELD_SURVEY: EditContext = { change_type: 'Field survey', reason: 'Field survey' };

/** A `Correction` with the typed reason; refuses a blank one before any op is built. */
export function correction(reason: string): EditContext {
  if (!reason.trim()) throw new OpError('Say why.');
  return { change_type: 'Correction', reason: reason.trim() };
}

/** The roles whose device ends follow `Complete` / `Installed, untested` (D343 (2)). */
const END_FOLLOWS_DEVICE_ROLES: ReadonlySet<string> = new Set(['station', 'sensor']);

type Row = Record<string, unknown>;

/**
 * The cable ends on a device that a status cascade may write (D343): live ends of live cables,
 * never a Unison host's hidden far end (the host's end of a station's run has no status, T208).
 * Each with its `status`, so the caller can tell a surveyed end from an empty one.
 */
async function cascadeEnds(store: Store, deviceId: string): Promise<Row[]> {
  const ends = await store.list<Row>('cable_end', { where: 'device_id = ? AND deleted_at IS NULL', params: [deviceId], orderBy: 'display_id, id' });
  const out: Row[] = [];
  for (const e of ends) {
    const cable = await store.get<Row>('cable', String(e.cable_id));
    if (!cable || cable.deleted_at) continue;
    const other = (await store.list<Row>('cable_end', { where: 'cable_id = ? AND id <> ? AND deleted_at IS NULL', params: [String(cable.id), String(e.id)] }))[0] ?? null;
    if (isUnisonFarEnd(cable, e, other)) continue;
    out.push(e);
  }
  return out;
}

/**
 * The device ends a device status cascades to (D343), pure over the ends' present statuses:
 * - `No access`, any device: every end with **no** status yet (an end with any status, `Not started`
 *   included, is kept — rule 1);
 * - `Complete` / `Installed, untested` on a **station or sensor**: every end, whatever it had (rule 2);
 * - anything else: none.
 * Only ends **on the device**: the far end of a cable is never among them.
 */
export function endsToCascade(status: vocab.DeviceStatus, role: string, ends: readonly { id: string; status: string | null }[]): string[] {
  if (status === 'No access') return ends.filter((e) => !e.status).map((e) => e.id);
  if ((status === 'Complete' || status === 'Installed, untested') && END_FOLLOWS_DEVICE_ROLES.has(role)) return ends.map((e) => e.id);
  return [];
}

/**
 * One tap on a status button: the device's status and, in the same group, the connection ends on
 * the device that follow it (`endsToCascade`, D343) as `status_source = derived`, surveyed by the
 * tapping user now. Tapping the status the device already has writes nothing. The far end of a
 * cable is never written here; `setEndStatus` (ends) owns the one far-end rule, the fixture copy.
 */
export async function setStatus(editor: Editor, deviceId: string, status: vocab.DeviceStatus, at: string = new Date().toISOString()): Promise<Op | null> {
  const store = editor.store;
  const device = await store.get<Row>('device', deviceId);
  if (!device) throw new OpError('This device is not on this iPad.');
  if (device.status === status) return null;
  const role = roleOfDevice(await loadDeviceTypes(store), device);
  const ends = await cascadeEnds(store, deviceId);
  const follow = new Set(endsToCascade(status, role, ends.map((e) => ({ id: String(e.id), status: (e.status as string | null) ?? null }))));
  // nothing follows: the plain single op it always was (no group in History)
  if (!follow.size) return editor.setField('device', deviceId, 'status', status, FIELD_SURVEY);
  const ops = await editor.group(FIELD_SURVEY, async (g) => {
    await g.setField('device', deviceId, 'status', status);
    for (const e of ends) {
      if (!follow.has(String(e.id))) continue;
      await g.setFields('cable_end', String(e.id), { status, status_source: 'derived', surveyed_by_id: editor.userId, surveyed_at: at });
    }
  });
  return ops.find((o) => o.entity_kind === 'device') ?? null;
}

/** Notes as committed from the text box: trimmed, empty → no note. One op, or none if unchanged. */
export function setNotes(editor: Editor, deviceId: string, text: string): Promise<Op | null> {
  const t = text.trim();
  return editor.setField('device', deviceId, 'notes', t === '' ? null : t, FIELD_SURVEY);
}

/** The master's Type column (T104): trimmed, empty → none. One op, or none if unchanged. */
export function setType(editor: Editor, deviceId: string, text: string): Promise<Op | null> {
  const t = text.replace(/\s+/g, ' ').trim();
  return editor.setField('device', deviceId, 'type', t === '' ? null : t, FIELD_SURVEY);
}

/**
 * Notes after tapping a vocabulary chip: the phrase on its own, or appended with "; " (the
 * master's separator). A phrase the note already ends with is not added twice.
 */
export function appendPhrase(notes: string | null, phrase: string): string {
  const cur = (notes ?? '').trim().replace(/;+$/, '').trimEnd();
  if (!cur) return phrase;
  if (cur === phrase || cur.endsWith(`; ${phrase}`)) return cur;
  return `${cur}; ${phrase}`;
}

// ------------------------------------------------------------------ optional cables and accessories (T105)

/**
 * "+ add N → switch": the type's optional run created on the device with both ends, as R2g's
 * builder makes it (the template's code, qty, From / To, the far end on its placeholder). One
 * `Field survey` group.
 */
export async function addOptionalCable(editor: Editor, store: Store, deviceId: string, cable: LibraryCable): Promise<Op[]> {
  const d = await store.get<Record<string, unknown>>('device', deviceId);
  if (!d || d.deleted_at) throw new OpError('This device is not on this iPad.');
  const level = await store.get<Record<string, unknown>>('level', String(d.level_id));
  if (!level) throw new OpError('This device has no level on this iPad.');
  const projectId = String(level.project_id);
  const placeholders = await store.list<{ id: string; label: string; level_id: string | null }>('placeholder', {
    where: 'project_id = ?',
    params: [projectId],
  });
  const device = {
    id: deviceId,
    level_id: String(d.level_id),
    panel_name: (d.panel_name as string | null) ?? null,
    device: (d.device as string | null) ?? null,
    display_id: (d.display_id as string | null) ?? null,
  };
  const plan = cablePlan(projectId, libraryCablePayload(device, cable, placeholders));
  return editor.group(FIELD_SURVEY, async (g) => {
    for (const step of plan) if (step.kind === 'create') await g.create(step.entity, { id: step.id, ...step.payload });
  });
}

/** "+ add <model>": an accessory row on the device, expected as the type says, found not yet counted. */
export async function addOptionalAccessory(editor: Editor, deviceId: string, model: string, expected: number | null): Promise<Op> {
  const { op } = await editor.create('accessory', { device_id: deviceId, model, expected_qty: expected }, FIELD_SURVEY);
  return op;
}

/** Accessory found quantity (expected stays as the BOM said). */
export function setFound(editor: Editor, accessoryId: string, found: number | null): Promise<Op | null> {
  if (found !== null && (!Number.isInteger(found) || found < 0)) throw new OpError('Found must be a whole number, 0 or more.');
  return editor.setField('accessory', accessoryId, 'found_qty', found, FIELD_SURVEY);
}

// ------------------------------------------------------------------ Neuron ID

/** Characters people type for hex digits by mistake, with what they probably meant. */
const LOOKALIKE: Readonly<Record<string, string>> = { O: '0', Q: '0', I: '1', L: '1', S: '5', G: '6', Z: '2' };

/** Upper case, separators (space, `:`, `-`, `.`) removed: `00:a1:b2…` → `00A1B2…`. */
export function normalizeNeuronId(input: string): string {
  return input.toUpperCase().replace(/[\s:.-]/g, '');
}

/** The normalised ID and, if it is not 12 hex digits, why not (with look-alike hints). */
export function checkNeuronId(input: string): { value: string; error: string | null } {
  const value = normalizeNeuronId(input);
  const bad = [...new Set([...value].filter((c) => !/[0-9A-F]/.test(c)))];
  if (bad.length) {
    const hints = bad.map((c) => (LOOKALIKE[c] ? `${c} (${LOOKALIKE[c]}?)` : c)).join(', ');
    return { value, error: `Not hex: ${hints}. A Neuron ID is 0–9 and A–F.` };
  }
  if (value.length !== 12) return { value, error: `A Neuron ID has 12 hex digits; this has ${value.length}.` };
  return { value, error: null };
}

/** Other live devices of the project with this Neuron ID (D76: a duplicate is a warning, not a refusal). */
export async function neuronDuplicates(
  store: Store,
  projectId: string,
  neuronId: string,
  exceptDeviceId: string,
): Promise<{ id: string; label: string }[]> {
  const rows = await store.db.query<Record<string, unknown>>(
    `SELECT d.id, d.display_id, l.level FROM device d JOIN level l ON l.id = d.level_id
     WHERE l.project_id = ? AND d.neuron_id = ? AND d.id <> ? AND d.deleted_at IS NULL ORDER BY d.display_id`,
    [projectId, neuronId, exceptDeviceId],
  );
  return rows.map((r) => ({ id: String(r.id), label: displayNumber('device', r) }));
}

/** Typed Neuron ID: `neuron_id` + `neuron_method = typed` as one group. Refuses an invalid ID. */
export function saveNeuronId(editor: Editor, deviceId: string, input: string): Promise<Op[]> {
  const { value, error } = checkNeuronId(input);
  if (error) throw new OpError(error);
  return editor.setFields('device', deviceId, { neuron_id: value, neuron_method: 'typed' }, FIELD_SURVEY);
}

// ------------------------------------------------------------------ IP address, DMX address (T146, D246)

/** An IPv4 dotted quad with no subnet (`10.101.4.23`): the four octets, or why not. */
export function checkIpAddress(input: string): { value: string; error: string | null } {
  const value = input.trim();
  if (!value) return { value, error: 'Type the IP address.' };
  if (/\//.test(value)) return { value, error: 'No subnet: type the address only, e.g. 10.101.4.23.' };
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return { value, error: 'An IPv4 address is four numbers separated by dots, e.g. 10.101.4.23.' };
  const octets = parts.map(Number);
  if (octets.some((n) => n > 255)) return { value, error: 'Each number of an IPv4 address is 0–255.' };
  return { value: octets.join('.'), error: null };
}

/** `<universe>/<address>` with the address 1–512 (`1/001`): normalised to a three-digit address, or why not. */
export function checkDmxAddress(input: string): { value: string; error: string | null } {
  const value = input.trim().replace(/\s+/g, '');
  if (!value) return { value, error: 'Type the DMX address.' };
  const m = /^(\d{1,5})\/(\d{1,3})$/.exec(value);
  if (!m) return { value, error: 'A DMX address is <universe>/<address>, e.g. 1/001.' };
  const universe = Number(m[1]);
  const address = Number(m[2]);
  if (universe < 1) return { value, error: 'The universe is 1 or more.' };
  if (address < 1 || address > 512) return { value, error: 'The address is 1–512.' };
  return { value: `${universe}/${String(address).padStart(3, '0')}`, error: null };
}

/** Other live devices of the project with this IP address (a duplicate is a warning and a lint, never a refusal — D247). */
export async function ipDuplicates(store: Store, projectId: string, ip: string, exceptDeviceId: string): Promise<{ id: string; label: string }[]> {
  const rows = await store.db.query<Record<string, unknown>>(
    `SELECT d.id, d.display_id, l.level FROM device d JOIN level l ON l.id = d.level_id
     WHERE l.project_id = ? AND d.ip_address = ? AND d.id <> ? AND d.deleted_at IS NULL ORDER BY d.display_id`,
    [projectId, ip, exceptDeviceId],
  );
  return rows.map((r) => ({ id: String(r.id), label: displayNumber('device', r) }));
}

/** Typed IP address: one `Field survey` op; an empty box clears it. Refuses an invalid address. */
export function saveIpAddress(editor: Editor, deviceId: string, input: string): Promise<Op | null> {
  if (!input.trim()) return editor.setField('device', deviceId, 'ip_address', null, FIELD_SURVEY);
  const { value, error } = checkIpAddress(input);
  if (error) throw new OpError(error);
  return editor.setField('device', deviceId, 'ip_address', value, FIELD_SURVEY);
}

/** Typed DMX address: one `Field survey` op; an empty box clears it. Refuses an invalid address. */
export function saveDmxAddress(editor: Editor, deviceId: string, input: string): Promise<Op | null> {
  if (!input.trim()) return editor.setField('device', deviceId, 'dmx_address', null, FIELD_SURVEY);
  const { value, error } = checkDmxAddress(input);
  if (error) throw new OpError(error);
  return editor.setField('device', deviceId, 'dmx_address', value, FIELD_SURVEY);
}

/**
 * One device's Unison host, picked on its card (T223, D329): the answer for a station or sensor
 * the riser shows no landing for, and the correction of the one it shows. One `Master edit` op on
 * `device.unison_host_id`; null goes back to its riser chain's landing (else its level's host).
 * R2e's draft follows on the next rules run; a connection already accepted keeps its far end.
 */
export async function setDeviceUnisonHost(editor: Editor, deviceId: string, hostId: string | null, label: string | null): Promise<Op | null> {
  if (hostId === deviceId) throw new OpError('A device cannot be its own Unison host.');
  return editor.setField('device', deviceId, 'unison_host_id', hostId, { change_type: 'Master edit', reason: hostId ? `Unison host: ${label ?? 'a device'}` : 'Unison host: back to the riser' });
}

// ------------------------------------------------------------------ [⋯] corrections

export function deleteDevice(editor: Editor, deviceId: string, reason: string): Promise<Op> {
  return editor.delete('device', deviceId, correction(reason));
}

export function restoreDevice(editor: Editor, deviceId: string, reason: string): Promise<Op> {
  return editor.restore('device', deviceId, correction(reason));
}

/**
 * A connection added in error (T138): one `delete` op on the cable, its ends going with it; the
 * device's History offers Restore. Punch items and parts on its ends stay (the lint flags them).
 */
export function deleteCable(editor: Editor, cableId: string, reason: string): Promise<Op> {
  return editor.delete('cable', cableId, correction(reason));
}

export function restoreCable(editor: Editor, cableId: string, reason: string): Promise<Op> {
  return editor.restore('cable', cableId, correction(reason));
}

/** New pin position in sheet coordinates (D92), rounded to 0.1 pt. */
export function movePin(
  editor: Editor,
  deviceId: string,
  pin: { sheet: string; x: number; y: number },
  reason: string,
  /** The Drawing Position the new pin reads as (T45), set in the same group when given. */
  drawingPosition?: string | null,
): Promise<Op | null> {
  const round = (n: number) => Math.round(n * 10) / 10;
  const at = { sheet: pin.sheet, x: round(pin.x), y: round(pin.y) };
  if (drawingPosition === undefined) return editor.setField('device', deviceId, 'pin', at, correction(reason));
  return editor
    .group(correction(reason), async (g) => {
      await g.setField('device', deviceId, 'pin', at);
      await g.setField('device', deviceId, 'drawing_position', drawingPosition);
    })
    .then((ops) => ops[0] ?? null);
}
