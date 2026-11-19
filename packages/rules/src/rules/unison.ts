/**
 * Unison (T208; D300 (8), D314 — amends R2e, D50 and D301).
 *
 * - **One connection per station and sensor.** Every device of role `station` or `sensor`, and
 *   any other device whose required cables hold a `U` (an Echo relay panel's EchoConnect, D199),
 *   gets one required `U` draft of its own: From the device To the **Unison host** of its level.
 *   Topology-free: no route, no chaining. It is a single row (`single_row`, like P and the
 *   feeds): the device's end is the Connections row and carries the status; the host's end is the
 *   same cable's far end (one record, two ends, D2) with no row of its own.
 * - **One generic row per source device.** A device that hosts the Unison of one level or more
 *   has one row To `Stations & Sensors` (D50's spelling, the project's `station_bus` placeholder
 *   as its far end), surveyed once there, whatever floors land on it (D314 (2): Landry, "the
 *   source device just has one connection to a generic stations and sensors placeholder").
 * - **The host of a level** is the device a person picked for it (`level.unison_host_id`), else
 *   the one the riser lands that level's chain on (`source_ref.unison` on the host's draft,
 *   T211 / D313 — the device that draft has become, `deviceOfDraft`). A level with neither is
 *   **asked once**: `lint.unison_host`, answered in Setup → Review drafts → Cables → Unison
 *   landings; its devices get no draft until then. A landing whose host draft is not placed yet
 *   is waited for, not asked.
 * - A host (an NSPS, a rack, or the device a level names) gets no station draft, even when its
 *   type lists a `U`: its Unison is the far end of the stations' cables and its own generic row.
 *
 * Nothing here handles a stored bus pair (the master's `Stations & Sensors` ↔ NSPS rows, D302):
 * it keeps its text, counts as its host's generic row, and tells no level's host.
 */

import { canonicalCategory, defaultDeviceText, roleOfCategory, type Role } from '@field-survey/core';

import { statusParam, textParam } from '../params';
import type { Rule, RuleContext } from '../rule';
import type { CableEndRow, DeviceRow, LevelRow, UnisonLandingRow } from '../snapshot';
import { BUS_ROLES, deviceCables, deviceFromText, deviceRole } from './library';
import { BUS_LABEL, cableOf, compareIds, compareLevels, deviceLabel, endPlaceholder, placeholderFor, str } from './shared';

/** The Unison cable code (EchoConnect too, D199). */
export const UNISON_CODE = 'U';

/** Roles that host a Unison chain and never run one of their own to a host (R2e). */
export const UNISON_HOST_ROLES: readonly Role[] = ['nsps', 'equipment_rack'];

// ------------------------------------------------------------------ a draft's device

/** A live device, as `deviceOfDraft` reads it; the app's review rows satisfy it too. */
export interface PlacedLike {
  id: string;
  levelId: string;
  baselineRef: string | null;
  panelName: string | null;
  role: Role;
  category: string | null;
}

/** A device draft, as `deviceOfDraft` reads it. */
export interface DraftLike {
  id: string;
  levelId: string | null;
  name: string | null;
  category: string | null;
  qty: number | null;
  /** The role the extraction read (T115); absent = the category's. */
  role?: Role | null;
}

/**
 * The live device a draft device has become: one placed from it (`baseline_ref`, T46), else the
 * one device on its level that is plainly the same — the same panel tag, or the only device of
 * its role (T115; its category when the role is `other`) when the draft names no tag and counts
 * one (the seeded master's panels, racks and NSPS, D30). Null when there is none or more than
 * one. Shared by Review drafts (`deviceForDraft`) and the Unison host of a level (T208), so the
 * panel and the rule name the same device.
 */
export function deviceOfDraft<T extends PlacedLike>(devices: readonly T[], d: DraftLike): T | null {
  const placed = devices.filter((x) => x.baselineRef === d.id);
  if (placed.length === 1) return placed[0]!;
  if (placed.length > 1 || !d.levelId) return null;
  const here = devices.filter((x) => x.levelId === d.levelId);
  const tag = d.name?.replace(/\s+/g, '').toUpperCase();
  const role = d.role ?? roleOfCategory(d.category);
  if (tag && role !== 'equipment_rack') {
    const byTag = here.filter((x) => x.panelName?.replace(/\s+/g, '').toUpperCase() === tag);
    return byTag.length === 1 ? byTag[0]! : null;
  }
  if (d.qty === 1 && d.category) {
    // the draft writes the D196 category, the seeded master its own spelling: compare roles
    const same = role !== 'other' ? here.filter((x) => x.role === role) : here.filter((x) => canonicalCategory(x.category) === canonicalCategory(d.category));
    return same.length === 1 ? same[0]! : null;
  }
  return null;
}

// ------------------------------------------------------------------ the host of a level

/** How a level's host is known: a person picked it, or the riser lands the chain on it. */
export type HostBasis = 'picked' | 'riser';

export interface LevelUnison {
  /** The device the level's Unison runs to; null = not known. */
  host: DeviceRow | null;
  basis: HostBasis | null;
  /** The riser shows a landing whose host draft is not a device yet: wait for it, do not ask. */
  pending: boolean;
  /** The devices the riser's landings of this level have become (more than one: a person picks). */
  landed: DeviceRow[];
}

const HOSTS = new WeakMap<object, Map<string, LevelUnison>>();

/** The riser's landings by the level whose chain they are: its id when this project has it, else its code. */
function landingsByLevel(ctx: RuleContext): Map<string, UnisonLandingRow[]> {
  const out = new Map<string, UnisonLandingRow[]>();
  for (const r of ctx.snap.unisonLandings ?? []) {
    const level = (r.level_id ? ctx.index.level.get(r.level_id) : null) ?? (r.level_code ? ctx.index.levelByCode.get(r.level_code) : null);
    if (!level) continue;
    const list = out.get(level.id);
    if (list) list.push(r);
    else out.set(level.id, [r]);
  }
  return out;
}

/**
 * Every live level's Unison host (once per run): the device its `unison_host_id` names while
 * that device is live — a person's answer, and their correction of the riser — else the one
 * device its riser landings have become. Two landings on two devices name no host (a person
 * picks); a landing on a draft nobody has placed yet is `pending`, a rejected draft's is not.
 */
export function unisonHosts(ctx: RuleContext): Map<string, LevelUnison> {
  const cached = HOSTS.get(ctx.index);
  if (cached) return cached;
  const out = new Map<string, LevelUnison>();
  const landings = landingsByLevel(ctx);
  let placed: (PlacedLike & { row: DeviceRow })[] | null = null;
  const devices = () =>
    (placed ??= [...ctx.index.device.values()].map((d) => ({
      id: d.id,
      levelId: d.level_id,
      baselineRef: str(d.baseline_ref_id),
      panelName: str(d.panel_name),
      role: deviceRole(ctx, d),
      category: d.category,
      row: d,
    })));
  for (const level of ctx.index.level.values()) {
    const picked = str(level.unison_host_id);
    const pickedDevice = picked ? (ctx.index.device.get(picked) ?? null) : null;
    const landed = new Map<string, DeviceRow>();
    let pending = false;
    for (const l of landings.get(level.id) ?? []) {
      const dev = deviceOfDraft(devices(), { id: l.draft_id, levelId: l.host.level_id, name: l.host.name, category: l.host.category, qty: l.host.qty, role: l.host.role });
      if (dev) landed.set(dev.id, dev.row);
      else if (l.host.state !== 'rejected') pending = true;
    }
    const list = [...landed.values()].sort((a, b) => compareIds(a.display_id ?? '', b.display_id ?? '') || a.id.localeCompare(b.id));
    if (pickedDevice) out.set(level.id, { host: pickedDevice, basis: 'picked', pending: false, landed: list });
    else if (list.length === 1) out.set(level.id, { host: list[0]!, basis: 'riser', pending: false, landed: list });
    else out.set(level.id, { host: null, basis: null, pending: list.length === 0 && pending, landed: list });
  }
  HOSTS.set(ctx.index, out);
  return out;
}

// ------------------------------------------------------------------ texts

/**
 * A station's or sensor's end as its Unison row names it (D314 (3): Landry, "Model, tag and
 * room"): the Punch List's Device form, `PI1002 S15 - Corridor XX02-C015`. Any other device
 * reads as every library run names it (its panel tag, else its Device text, else its ID).
 */
export function unisonFromText(d: Pick<DeviceRow, 'device' | 'type' | 'category' | 'display_id' | 'panel_name' | 'room_location'>, role: Role): string | null {
  return BUS_ROLES.includes(role) ? defaultDeviceText({ ...d, role }) : deviceFromText(d);
}

/** The host as a row's To names it: its name, `Level B2 P-NSPS-D` from another floor. */
export function unisonToText(ctx: RuleContext, host: DeviceRow, fromLevelId: string): string | null {
  const name = deviceFromText(host);
  const level = ctx.index.level.get(host.level_id);
  return level && level.id !== fromLevelId ? `Level ${level.level} ${name ?? ''}`.trim() : name;
}

/** A starting status for a drafted Unison row (`R2e.status`): the fields, or none for `Unsurveyed`. */
function startStatus(ctx: RuleContext): Record<string, unknown> {
  const status = statusParam(ctx.params, 'R2e', 'status');
  return status ? { status, status_source: 'derived' } : {};
}

const sameText = (a: string | null, b: string) => (a ?? '').toLowerCase() === b.toLowerCase();

function unisonEnds(ctx: RuleContext, d: DeviceRow): CableEndRow[] {
  return (ctx.index.endsByDevice.get(d.id) ?? []).filter((e) => cableOf(ctx, e)?.cable === UNISON_CODE);
}

/** Does the device hold its generic row: a `U` end whose far end is the `Stations & Sensors` placeholder (or that text)? */
export function hasBusRow(ctx: RuleContext, d: DeviceRow): boolean {
  return unisonEnds(ctx, d).some((e) => {
    const other = ctx.index.otherEnd(e);
    if (!other) return false;
    const p = endPlaceholder(ctx, other);
    if (p) return p.kind === 'station_bus' || sameText(p.label, BUS_LABEL);
    return !other.device_id && sameText(str(other.from_text), BUS_LABEL);
  });
}

/**
 * The host's end of a station's or sensor's own Unison run: side B of a single-row `U` cable
 * whose side A is on a device. It is that device's connection, listed and surveyed there; the
 * host's card and its level's list show the host's one generic row instead (D314 (2)), not every
 * station that lands on it.
 */
export function isUnisonFarEnd(
  cable: { cable?: unknown; single_row?: unknown } | null | undefined,
  end: { side?: unknown },
  other: { device_id?: unknown } | null | undefined,
): boolean {
  return !!cable && cable.cable === UNISON_CODE && !!cable.single_row && end.side === 'B' && !!other?.device_id;
}

// ------------------------------------------------------------------ R2e

const levelSubject = (l: LevelRow) => ({ entity_kind: 'level' as const, entity_id: l.id, level_id: l.id });

export const R2e: Rule = {
  id: 'R2e',
  title: 'Unison per station and sensor',
  text: 'Every station and sensor, and any other device whose required cables hold a `U`, gets one Unison connection of its own: From the device To its level\'s Unison host, one row, at the device (D300 (8), D314). The host is the device a person picked for the level, else the one the riser lands that level\'s chain on; a level with neither is asked once (Setup → Review drafts → Cables → Unison landings). A device that hosts the Unison of one level or more has one generic row To `Stations & Sensors`, whatever floors land on it. Offered as drafts to accept (D173).',
  lints: ['lint.unison_host'],
  run(ctx) {
    const levels = unisonHosts(ctx);
    const hosted = new Map<string, { host: DeviceRow; levels: LevelRow[] }>();
    for (const level of [...ctx.index.level.values()].filter((l) => l.in_scope).sort(compareLevels)) {
      const host = levels.get(level.id)?.host;
      if (!host) continue;
      const have = hosted.get(host.id);
      if (have) have.levels.push(level);
      else hosted.set(host.id, { host, levels: [level] });
    }
    const asked = new Set<string>();

    // one connection per station and sensor (and per required U of any other device)
    for (const d of ctx.index.device.values()) {
      const level = ctx.index.level.get(d.level_id);
      if (!level?.in_scope) continue;
      const role = deviceRole(ctx, d);
      if (UNISON_HOST_ROLES.includes(role) || hosted.has(d.id)) continue;
      const required = deviceCables(ctx, d).required.filter((r) => r.cable.code === UNISON_CODE).length;
      const want = Math.max(required, BUS_ROLES.includes(role) ? 1 : 0);
      if (!want) continue;
      const ends = unisonEnds(ctx, d);
      if (BUS_ROLES.includes(role)) tagFrom(ctx, d, role, ends);
      if (ends.length >= want) continue;
      const found = levels.get(level.id);
      if (!found?.host) {
        if (!found?.pending) asked.add(level.id);
        continue;
      }
      const host = found.host;
      const from = unisonFromText(d, role);
      const to = unisonToText(ctx, host, level.id);
      for (let n = ends.length; n < want; n++) {
        ctx.propose({
          subject: { entity_kind: 'device', entity_id: d.id, level_id: d.level_id },
          discriminator: n === 0 ? UNISON_CODE : `${UNISON_CODE}#${n + 1}`,
          kind: 'cable',
          payload: {
            cable: { cable: UNISON_CODE, qty: null, origin: 'library', single_row: true, endpoint_confirmed: true },
            ends: [
              { side: 'A', endpoint_kind: 'device', device_id: d.id, level_id: d.level_id, from_text: from, to_text: to, ...startStatus(ctx) },
              { side: 'B', endpoint_kind: 'device', device_id: host.id, level_id: host.level_id, from_text: deviceFromText(host), to_text: null },
            ],
          },
          inputs: { device: d.id, host: host.id },
          params: [['R2e', 'status']],
          why: `${deviceLabel(ctx, d)} runs its Unison to ${deviceLabel(ctx, host)}, where ${found.basis === 'picked' ? `Level ${level.level}'s Unison was set to land` : `the riser lands Level ${level.level}'s Unison`}.`,
        });
      }
    }

    // one generic row per source device
    const to = textParam(ctx.params, 'R2e', 'host.to');
    for (const { host, levels: served } of hosted.values()) {
      if (hasBusRow(ctx, host)) continue;
      const p = placeholderFor(ctx, 'station_bus', BUS_LABEL);
      ctx.propose({
        subject: { entity_kind: 'device', entity_id: host.id, level_id: host.level_id },
        discriminator: 'bus',
        kind: 'cable',
        payload: {
          cable: { cable: UNISON_CODE, qty: null, origin: 'library', single_row: true, endpoint_confirmed: true },
          ends: [
            { side: 'A', endpoint_kind: 'device', device_id: host.id, level_id: host.level_id, from_text: deviceFromText(host), to_text: to, ...startStatus(ctx) },
            { side: 'B', endpoint_kind: p ? 'placeholder' : null, placeholder_id: p?.id ?? null, level_id: null, from_text: BUS_LABEL, to_text: null },
          ],
        },
        inputs: { host: host.id },
        params: [['R2e', 'host.to'], ['R2e', 'status']],
        why: `${deviceLabel(ctx, host)} takes the Unison of Level${served.length === 1 ? '' : 's'} ${served.map((l) => l.level).join(', ')}: one row for its end (${BUS_LABEL}).`,
      });
    }

    // a level whose riser shows no landing is asked once
    for (const id of asked) {
      const level = ctx.index.level.get(id)!;
      const landed = levels.get(id)?.landed ?? [];
      const what = landed.length > 1 ? `the riser lands its Unison on ${landed.map((d) => deviceLabel(ctx, d)).join(' and ')}: pick the one its stations and sensors run to` : 'no Unison host for its stations and sensors: pick the device their Unison lands on';
      ctx.find({ lint_id: 'lint.unison_host', subject: levelSubject(level), message: `Level ${level.level}: ${what}` });
    }
  },
};

/**
 * A station accepted before the server gave it its ID (added offline) reads `PI1002 - Corridor …`
 * with no tag. Once the ID is there, the tagged text is offered as a one-tap draft on that end —
 * only while From is still exactly what the rule wrote; a text a person typed is theirs (D32).
 */
function tagFrom(ctx: RuleContext, d: DeviceRow, role: Role, ends: readonly CableEndRow[]): void {
  if (!d.display_id) return;
  const tagged = defaultDeviceText({ ...d, role });
  const bare = defaultDeviceText({ ...d, role, display_id: null });
  if (!tagged || !bare || tagged === bare) return;
  for (const e of ends) {
    if (e.side !== 'A' || !cableOf(ctx, e)?.single_row || str(e.from_text) !== bare) continue;
    ctx.propose({
      subject: { entity_kind: 'cable_end', entity_id: e.id, level_id: d.level_id },
      discriminator: 'from',
      kind: 'note',
      payload: { field: 'from_text', now: tagged, text: `From: ${tagged}` },
      inputs: { end: e.id, now: tagged },
      why: `${deviceLabel(ctx, d)} has its ID now: From can name it (it reads "${bare}").`,
    });
  }
}
