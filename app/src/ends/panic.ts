/**
 * A panic input's source (T206, D300 (6); D294 for the destination). Only an EBDK creates a panic
 * output; every other device receives panic from a third party. A `P` cable with exactly one
 * device end that is no EBDK is that device's **input**, and its other end names the source: a
 * placeholder (the project's `Panic source (by others)` by default, R2g), or an EBDK.
 *
 * Picking the source (`writePanicSource`):
 * - a **placeholder**: the source end on it, reading its label;
 * - an **EBDK**: the same cable now ends on the EBDK. It is that EBDK's own run, so no second
 *   cable is made, and R2g drafts none for the EBDK (it counts the EBDK's `P` ends, either side).
 *   The device end keeps its side (its Connections row and number); the direction is in the
 *   texts, From the EBDK To the device.
 *
 * Either way the device end's From follows when it still names the old source (or the project's
 * panic source label); a From a person typed stays (D32). An EBDK run accepted earlier with no far
 * end is left alone (Landry, 2026-11-18): the far-end lint flags it until a person deletes it or
 * points it elsewhere.
 *
 * No React or Expo imports: tested in Node.
 */

import { OpError, type EditBatch, type Role, type Store } from '@field-survey/core';
import { PANIC_CODE, isPanicOutputRole, panicSource, type RuleParams } from '@field-survey/rules';

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const same = (a: string | null, b: string | null) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/**
 * The two ends of a panic input, or null when the cable is none: a `P` cable with exactly one live
 * end on a device that is no EBDK (`roleOf` its role). `sourceEnd` is the other end (null on a
 * one-ended cable); an end waiting for a draft device (D235) is never a source to repoint.
 */
export function panicInputEnds<E extends Row>(code: string | null | undefined, ends: readonly E[], roleOf: (deviceId: string) => Role | null): { deviceEnd: E; sourceEnd: E | null } | null {
  if (code !== PANIC_CODE) return null;
  const live = ends.filter((e) => !e.deleted_at);
  const receivers = live.filter((e) => !!str(e.device_id) && !isPanicOutputRole(roleOf(String(e.device_id))));
  if (receivers.length !== 1) return null;
  const deviceEnd = receivers[0]!;
  const sourceEnd = live.find((e) => e !== deviceEnd) ?? null;
  if (sourceEnd && !str(sourceEnd.device_id) && str(sourceEnd.draft_device_id) && !str(sourceEnd.placeholder_id)) return null;
  return { deviceEnd, sourceEnd };
}

/**
 * A device's live panic input whose source is not a device yet — on a placeholder or on nothing
 * (an R2g input accepted on `Panic source (by others)`): the run an EBDK named as that device's
 * source becomes, rather than a second cable (T206). Null when it has none.
 */
export async function panicInputOnPlaceholder(store: Store, projectId: string, deviceId: string): Promise<{ cableId: string; deviceEnd: Row; sourceEnd: Row } | null> {
  const rows = await store.db.query<{ cable_id: string; device_end: string; source_end: string }>(
    `SELECT c.id AS cable_id, e.id AS device_end, o.id AS source_end FROM cable c
       JOIN cable_end e ON e.cable_id = c.id AND e.deleted_at IS NULL AND e.device_id = ?
       JOIN cable_end o ON o.cable_id = c.id AND o.id <> e.id AND o.deleted_at IS NULL
      WHERE c.project_id = ? AND c.cable = ? AND c.deleted_at IS NULL
        AND o.device_id IS NULL AND (o.draft_device_id IS NULL OR o.placeholder_id IS NOT NULL)
      ORDER BY c.id LIMIT 1`,
    [deviceId, projectId, PANIC_CODE],
  );
  const r = rows[0];
  if (!r) return null;
  const [deviceEnd, sourceEnd] = await Promise.all([store.get<Row>('cable_end', r.device_end), store.get<Row>('cable_end', r.source_end)]);
  return deviceEnd && sourceEnd ? { cableId: r.cable_id, deviceEnd, sourceEnd } : null;
}

/** What a panic input's source becomes: a placeholder, or an EBDK (its level and the name From reads it by). */
export type PanicSourcePick =
  | { kind: 'placeholder'; id: string; label: string }
  | { kind: 'device'; id: string; levelId: string | null; levelCode: string | null; text: string };

export interface PanicSourceContext {
  params: RuleParams;
  /** The device that receives panic: the name From / To read it by, and its level. */
  device: { text: string | null; levelId: string | null; levelCode: string | null };
  /** The master's To template (`toText` of the draft accept): `Panic to [Level nn ]<far end>`. */
  toText: (code: string, farLevelCode: string | null, farText: string) => string;
}

/**
 * The edits, in `g`, that make `pick` the source of a panic input: the source end on it — an EBDK
 * as a device end on its level, From its name, To "Panic to <device>"; a placeholder as a
 * placeholder end reading its label — and the device end's From, when it still names the old
 * source or the project's panic source label, the new source's name. Returns whether anything
 * changed.
 */
export async function writePanicSource(g: EditBatch, input: { deviceEnd: Row; sourceEnd: Row }, pick: PanicSourcePick, ctx: PanicSourceContext): Promise<boolean> {
  const { deviceEnd, sourceEnd } = input;
  const oldSource = str(sourceEnd.from_text);
  const sourceText = pick.kind === 'device' ? pick.text : pick.label;
  const fields: Row =
    pick.kind === 'device'
      ? {
          endpoint_kind: 'device',
          device_id: pick.id,
          placeholder_id: null,
          level_id: pick.levelId ?? str(sourceEnd.level_id),
          from_text: pick.text,
          to_text: ctx.device.text ? ctx.toText(PANIC_CODE, pick.levelId && ctx.device.levelId && pick.levelId !== ctx.device.levelId ? ctx.device.levelCode : null, ctx.device.text) : null,
        }
      : { endpoint_kind: 'placeholder', placeholder_id: pick.id, device_id: null, from_text: pick.label, to_text: null };
  const changes: Row = {};
  for (const [k, v] of Object.entries(fields)) if ((sourceEnd[k] ?? null) !== v) changes[k] = v;
  if (Object.keys(changes).length) await g.setFields('cable_end', String(sourceEnd.id), changes);
  const from = str(deviceEnd.from_text);
  const generated = from == null || same(from, oldSource) || same(from, panicSource(ctx.params));
  const followFrom = generated && !same(from, sourceText);
  if (followFrom) await g.setField('cable_end', String(deviceEnd.id), 'from_text', sourceText);
  return Object.keys(changes).length > 0 || followFrom;
}

/** Refuse a pick that is no EBDK (D300 (6): "The only device that creates a panic output is the EBDK"). */
export function checkPanicSourceDevice(role: Role | null): void {
  if (!isPanicOutputRole(role)) throw new OpError('Only an EBDK creates a panic output: pick an EBDK or a placeholder.');
}
