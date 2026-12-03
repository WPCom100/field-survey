/**
 * Place devices from the unplaced list (T46, Phase 3 §3.4): what is still to be put on a level's
 * plan, the panel pins proposed from the sheet's text tags, and the progress per level. Pure: a
 * `Store` in, plain rows out; no React or Expo imports, tested in Node.
 *
 * The unplaced list of a level (D205):
 * - **Devices** of the level with no pin on any sheet — the seeded master's, a device added from
 *   Needs review — listed by their ID; placing one only sets its pin.
 * - **Draft units**: accepted / edited device drafts of the level, and the **pool** (drafts with no
 *   level, offered on every in-scope level), with units left = qty − devices placed from the draft
 *   (`baseline_ref_id`) − devices of the level already standing for it. A device stands for a
 *   draft when it carries the draft's panel tag, else when it has the draft's model, and it was not
 *   placed from another draft; each device stands for one draft at most (drafts in id order). So
 *   reviewing a level seeded from the master never lists its panels twice (D193 (1)).
 * - A draft flagged **not on this sheet** (`draft_device.not_on_sheet`) leaves the list for the
 *   Flagged section until it is unflagged, or moved to another level or the pool (T143).
 * - A draft whose model is an **accessory-only** library type is never offered (T126): it is an
 *   accessory of another draft, folded into it in Review drafts.
 */

import { canonicalCategory, isRole, type Role, type SheetFeatures, type Store } from '@field-survey/core';

export type Point = { x: number; y: number };

import { POOL_BASIS } from '../drafts/model';
import { accessoryTypeOf, loadDeviceTypes, roleOfDevice, typeForDraft, typeOf, typeOfPrinted, type DeviceType, type DeviceTypes } from '../library/neuron';

// ------------------------------------------------------------------ shapes

export type DraftAccessory = { model: string; qty: number | null; role: string; sourceRef: Record<string, unknown> | null };

type ItemBase = {
  /** `device:<id>` or `draft:<id>`: one row of the list. */
  key: string;
  /** What the row says first: the ID for a device, the panel tag or model for a draft. */
  title: string;
  model: string | null;
  category: string | null;
  role: Role;
  /** The panel tag (`CT06LCPA`) — the device's `panel_name`, the draft's `name`. */
  panelName: string | null;
  /** What the library type is called (`Echo Relay Panel 24`, T127), when it says more than the model. */
  typeName: string | null;
  /** The library type: a device's (`library_type_id`, else its Device text), the one a draft will get (`typeForDraft`, T115). */
  libraryTypeId: string | null;
};

export type UnplacedDevice = ItemBase & {
  kind: 'device';
  deviceId: string;
  levelId: string;
  /** `06M-04`, or `06M-?` while the server has not numbered it (D93). */
  label: string;
  isNew: boolean;
  room: string | null;
  drawingPosition: string | null;
};

export type UnplacedDraft = ItemBase & {
  kind: 'draft';
  draftId: string;
  /** null = the pool: the level comes from the sheet it is placed on. */
  levelId: string | null;
  pool: boolean;
  qty: number;
  /** Devices made from it (any level, for the pool). */
  placed: number;
  /** Devices of its level already standing for it (the master's). */
  covered: number;
  remaining: number;
  notOnSheet: boolean;
  /** The type's category, else the draft's (canonical). */
  deviceCategory: string | null;
  accessories: DraftAccessory[];
  name: string | null;
  /** The riser cell it was read in (`TICKETING LVL - AREA 44`, `source_ref.cell`), and the number it ends with (T235). */
  cell?: string | null;
  area?: string | null;
  /** What the riser prints on the symbol to name its units (`source_ref.tag`: `B9-B13`, T239). */
  tag?: string | null;
};

export type UnplacedItem = UnplacedDevice | UnplacedDraft;

export type LevelPlacement = {
  levelId: string;
  code: string;
  inScope: boolean;
  /** Live devices of the level. */
  devices: number;
  /** …with a pin on some sheet. */
  placed: number;
  /** Live devices with no pin (the list's device rows). */
  unplacedDevices: number;
  /** Units still to place from the level's own drafts (flagged ones left out). */
  draftUnits: number;
  /** Drafts of the level flagged not on this sheet, with units left. */
  flagged: number;
};

export type PlacementProgress = {
  levels: LevelPlacement[];
  /** The pool: units left across its drafts, and the flagged ones. */
  pool: { draftUnits: number; flagged: number };
};

export type LevelUnplaced = {
  levelId: string;
  code: string;
  /** Device rows and draft rows with units left, level drafts before the pool; flagged left out. */
  items: UnplacedItem[];
  /** Drafts flagged not on this sheet (level and pool), with units left. */
  flagged: UnplacedDraft[];
  progress: LevelPlacement;
  /** The project's and the app library's types, for what the sheet prints (`tagProposals`, T140). */
  types: DeviceTypes;
  /** The in-scope levels in floor order: where Move to… sends a flagged draft (T143). */
  levels: { levelId: string; code: string }[];
};

// ------------------------------------------------------------------ small parsers

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const truthy = (v: unknown): boolean => v === true || v === 1;

function json<T>(v: unknown): T | null {
  if (v == null) return null;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return null;
    }
  }
  return v as T;
}

/** Model and tag comparison: spaces ignored, any case. */
export const tagKey = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, '').toUpperCase();

/**
 * The name a row shows after the model (T127, D197): the catalogue's display name, else the first
 * line of its description, else an alias — the first that reads as a name (has a space; `NSPS-KIT`
 * and `ERn-BM` are codes) and is not just the model again.
 */
export function typeNameOf(type: Pick<DeviceType, 'model' | 'aliases' | 'description' | 'source_ref'> | null, model: string | null): string | null {
  if (!type) return null;
  const known = [tagKey(model), tagKey(type.model)].filter(Boolean);
  const aliases = Array.isArray(type.aliases) ? (type.aliases as unknown[]).map(str) : [];
  const candidates = [str(json<Row>(type.source_ref)?.display_name), str(type.description?.split('\n')[0]), ...aliases];
  return candidates.find((c): c is string => !!c && /\s/.test(c) && !known.includes(tagKey(c))) ?? null;
}

function pinOf(v: unknown): { sheet: string; x: number; y: number } | null {
  const p = json<Row>(v);
  if (!p) return null;
  const sheet = str(p.sheet);
  const x = num(p.x);
  const y = num(p.y);
  return sheet && x != null && y != null ? { sheet, x, y } : null;
}

function accessoriesOf(v: unknown): DraftAccessory[] {
  return (json<Row[]>(v) ?? [])
    .filter((a): a is Row => !!a && typeof a === 'object')
    .map((a) => ({ model: str(a.model) ?? '?', qty: num(a.qty), role: str(a.role) ?? 'accessory', sourceRef: json<Row>(a.source_ref) }));
}

// ------------------------------------------------------------------ the computation

type LevelRow = { id: string; level: string; in_scope: unknown };

type DeviceRec = {
  id: string;
  levelId: string;
  displayId: string | null;
  category: string | null;
  device: string | null;
  panelName: string | null;
  room: string | null;
  drawingPosition: string | null;
  pinned: boolean;
  baselineRef: string | null;
  role: Role;
  typeName: string | null;
  typeId: string | null;
};

type DraftRec = {
  id: string;
  levelId: string | null;
  levelCode: string | null;
  model: string | null;
  name: string | null;
  category: string | null;
  role: Role | null;
  qty: number;
  notOnSheet: boolean;
  /** Put in the pool by a person (`project_pool`, T143): its level code no longer counts. */
  pooledByHand: boolean;
  accessories: DraftAccessory[];
  /** The riser cell it was read in (`source_ref.cell`, D317 (2)). */
  cell: string | null;
  /** The symbol's printed tag (`source_ref.tag`, T220). */
  tag: string | null;
};

type Computed = {
  types: DeviceTypes;
  levels: LevelRow[];
  devices: DeviceRec[];
  drafts: (DraftRec & { placed: number; covered: number; remaining: number; typeId: string | null; typeRole: Role; deviceCategory: string | null; typeName: string | null })[];
};

async function compute(store: Store, projectId: string): Promise<Computed> {
  const levels = await store.list<LevelRow>('level', { where: 'project_id = ?', params: [projectId], orderBy: 'floor_order, level' });
  const types = await loadDeviceTypes(store);
  const rawDevices = await store.db.query<Row>(
    `SELECT d.id, d.level_id, d.display_id, d.category, d.device, d.panel_name, d.room_location, d.drawing_position, d.pin, d.baseline_ref_id, d.library_type_id
       FROM device d JOIN level l ON l.id = d.level_id
      WHERE l.project_id = ? AND d.deleted_at IS NULL`,
    [projectId],
  );
  const devices: DeviceRec[] = rawDevices.map((d) => ({
    id: String(d.id),
    levelId: String(d.level_id),
    displayId: str(d.display_id),
    category: str(d.category),
    device: str(d.device),
    panelName: str(d.panel_name),
    room: str(d.room_location),
    drawingPosition: str(d.drawing_position),
    pinned: pinOf(d.pin) !== null,
    baselineRef: str(d.baseline_ref_id),
    role: roleOfDevice(types, d),
    typeName: typeNameOf(typeOf(types, d), str(d.device)),
    typeId: typeOf(types, d)?.id ?? null,
  }));

  const rawDrafts = await store.list<Row>('draft_device', {
    where: `project_id = ? AND state IN ('accepted', 'edited')`,
    params: [projectId],
    orderBy: 'id',
  });
  const draftIds = new Set(rawDrafts.map((d) => String(d.id)));
  const placedBy = new Map<string, number>();
  for (const d of devices) if (d.baselineRef) placedBy.set(d.baselineRef, (placedBy.get(d.baselineRef) ?? 0) + 1);

  // devices that may stand for a draft of their level: not placed from a draft of this project
  const free = new Map<string, DeviceRec[]>();
  for (const d of devices) {
    if (d.baselineRef && draftIds.has(d.baselineRef)) continue;
    free.set(d.levelId, [...(free.get(d.levelId) ?? []), d]);
  }
  const claimed = new Set<string>();

  const drafts: Computed['drafts'] = [];
  for (const r of rawDrafts) {
    const ref = json<Row>(r.source_ref);
    const rec: DraftRec = {
      id: String(r.id),
      levelId: str(r.level_id),
      levelCode: str(ref?.level_code),
      model: str(r.model),
      name: str(r.name),
      category: str(r.category),
      role: isRole(r.role) ? r.role : null,
      qty: Math.max(0, num(r.qty) ?? 1),
      notOnSheet: truthy(r.not_on_sheet),
      pooledByHand: str(r.level_basis) === POOL_BASIS,
      accessories: accessoriesOf(r.accessories),
      cell: str(ref?.cell),
      tag: str(ref?.tag),
    };
    // a floor the project lacks (`code:09`) is nowhere to place it
    if (!rec.levelId && rec.levelCode && !rec.pooledByHand) continue;
    // an accessory is no unit to place (T126)
    if (accessoryTypeOf(types, rec.model)) continue;
    const placed = placedBy.get(rec.id) ?? 0;
    const { type, role } = typeForDraft(types, rec);
    let covered = 0;
    if (rec.levelId) {
      const want = Math.max(0, rec.qty - placed);
      const pool = (free.get(rec.levelId) ?? []).filter((d) => !claimed.has(d.id));
      const tag = tagKey(rec.name);
      const model = tagKey(rec.model);
      // as `deviceForDraft`: the panel tag first (the riser names panels by it; a rack by its
      // Device text), then the model, then — for one unit — the only device of its role
      const byTag = tag ? pool.filter((d) => tagKey(d.panelName) === tag || tagKey(d.device) === tag) : [];
      const byModel = model ? pool.filter((d) => tagKey(d.device) === model && !byTag.includes(d)) : [];
      const sameRole = pool.filter((d) => d.role === role);
      const byRole = rec.qty === 1 && role !== 'other' && !byTag.length && !byModel.length && sameRole.length === 1 ? sameRole : [];
      for (const d of [...byTag, ...byModel, ...byRole]) {
        if (covered >= want) break;
        claimed.add(d.id);
        covered++;
      }
    }
    drafts.push({
      ...rec,
      placed,
      covered,
      remaining: Math.max(0, rec.qty - placed - covered),
      typeId: type?.id ?? null,
      typeRole: role,
      deviceCategory: canonicalCategory(type?.category ?? null) ?? canonicalCategory(rec.category) ?? rec.category,
      typeName: typeNameOf(type, rec.model),
    });
  }
  return { types, levels, devices, drafts };
}

const inScope = (l: LevelRow) => l.in_scope !== 0 && l.in_scope !== false;

function progressOf(c: Computed, l: LevelRow): LevelPlacement {
  const mine = c.devices.filter((d) => d.levelId === l.id);
  const drafts = c.drafts.filter((d) => d.levelId === l.id && d.remaining > 0);
  return {
    levelId: l.id,
    code: l.level,
    inScope: inScope(l),
    devices: mine.length,
    placed: mine.filter((d) => d.pinned).length,
    unplacedDevices: mine.filter((d) => !d.pinned).length,
    draftUnits: drafts.filter((d) => !d.notOnSheet).reduce((n, d) => n + d.remaining, 0),
    flagged: drafts.filter((d) => d.notOnSheet).length,
  };
}

/** Progress of every level (Setup → 5 Place devices, the Lock table, Needs review). */
export async function loadPlacementProgress(store: Store, projectId: string): Promise<PlacementProgress> {
  const c = await compute(store, projectId);
  const pool = c.drafts.filter((d) => !d.levelId && d.remaining > 0);
  return {
    levels: c.levels.map((l) => progressOf(c, l)),
    pool: { draftUnits: pool.filter((d) => !d.notOnSheet).reduce((n, d) => n + d.remaining, 0), flagged: pool.filter((d) => d.notOnSheet).length },
  };
}

function draftTitle(d: { name: string | null; model: string | null; category: string | null }): string {
  return d.name ?? d.model ?? d.category ?? 'Draft device';
}

/** The unplaced list of one level: its pinless devices, its draft units, then the pool's. */
export async function loadUnplaced(store: Store, projectId: string, levelId: string): Promise<LevelUnplaced | null> {
  const c = await compute(store, projectId);
  const level = c.levels.find((l) => l.id === levelId);
  if (!level) return null;
  const devices: UnplacedDevice[] = c.devices
    .filter((d) => d.levelId === levelId && !d.pinned)
    .map((d): UnplacedDevice => ({
      kind: 'device',
      key: `device:${d.id}`,
      deviceId: d.id,
      levelId: d.levelId,
      label: d.displayId ?? `${level.level}-?`,
      isNew: !d.displayId,
      title: d.displayId ?? `${level.level}-?`,
      model: d.device,
      category: d.category,
      role: d.role,
      panelName: d.panelName,
      typeName: d.typeName,
      libraryTypeId: d.typeId,
      room: d.room,
      drawingPosition: d.drawingPosition,
    }))
    .sort((a, b) => Number(a.isNew) - Number(b.isNew) || a.label.localeCompare(b.label, 'en', { numeric: true }));
  const draftItem = (d: Computed['drafts'][number]): UnplacedDraft => ({
    kind: 'draft',
    key: `draft:${d.id}`,
    draftId: d.id,
    levelId: d.levelId,
    pool: !d.levelId,
    title: draftTitle(d),
    model: d.model,
    name: d.name,
    category: d.category,
    role: d.typeRole,
    panelName: d.name,
    typeName: d.typeName,
    qty: d.qty,
    placed: d.placed,
    covered: d.covered,
    remaining: d.remaining,
    notOnSheet: d.notOnSheet,
    libraryTypeId: d.typeId,
    deviceCategory: d.deviceCategory,
    accessories: d.accessories,
    cell: d.cell,
    area: areaOfCell(d.cell),
    tag: d.tag,
  });
  const order = (a: UnplacedDraft, b: UnplacedDraft) => Number(a.pool) - Number(b.pool) || a.title.localeCompare(b.title, 'en', { numeric: true }) || a.draftId.localeCompare(b.draftId);
  const drafts = c.drafts.filter((d) => (d.levelId === levelId || (!d.levelId && inScope(level))) && d.remaining > 0).map(draftItem).sort(order);
  return {
    levelId,
    code: level.level,
    items: [...devices, ...drafts.filter((d) => !d.notOnSheet)],
    flagged: drafts.filter((d) => d.notOnSheet),
    progress: progressOf(c, level),
    types: c.types,
    levels: c.levels.filter(inScope).map((l) => ({ levelId: l.id, code: l.level })),
  };
}

// ------------------------------------------------------------------ list filters

export type PlaceScope = 'level' | 'pool' | 'flagged';

/** The rows a scope and a role filter keep. */
export function itemsIn(u: LevelUnplaced, scope: PlaceScope, role: Role | null = null): UnplacedItem[] {
  const rows = scope === 'flagged' ? u.flagged : u.items.filter((i) => (scope === 'pool' ? i.kind === 'draft' && i.pool : !(i.kind === 'draft' && i.pool)));
  return role ? rows.filter((i) => i.role === role) : rows;
}

/** The roles present in the list, for the Type filter. */
export function rolesIn(u: LevelUnplaced): Role[] {
  return [...new Set([...u.items, ...u.flagged].map((i) => i.role))].sort();
}

/** Units an item stands for in the list: 1 for a device, the units left for a draft. */
export const unitsOf = (i: UnplacedItem): number => (i.kind === 'device' ? 1 : i.remaining);

/** How a row reads: `06M-04 · CT06LCPA`, `ERP24-FT-241P · Echo Relay Panel 24 · ×1`, `PI1002 · pool ×120` — the type's name after the model (T127), then the riser cell a draft was read in (`PI1002 · AREA 55 · ×7`, T235). */
export function itemLine(i: UnplacedItem): string {
  if (i.kind === 'device') return [i.label, i.panelName ?? i.model ?? i.category, i.typeName].filter(Boolean).join(' · ');
  const what = i.name && i.model && i.name !== i.model ? `${i.name} (${i.model})` : i.title;
  return [what, i.typeName, cellTail(i.cell), `${i.pool ? 'pool ' : ''}×${i.remaining}`].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------------ the plan's areas (T235, D333)

/**
 * One source sheet of a composite plan as the riser's cells name it: `key` is the number its
 * cell ends with (`44` for `TICKETING LVL - AREA 44`, drawn on source sheet `BP-EL3.144`), the
 * rectangle the part of the sheet nearest its label.
 */
export type SheetArea = { key: string; label: string; x0: number; y0: number; x1: number; y1: number };

/** Labels nearer than this (sheet pt) in one direction stand in one row or column of sheets. */
export const AREA_MIN_GAP_PT = 300;

/** The number a riser cell ends with (`TICKETING LVL - AREA 44` → `44`); null when it ends with none. */
export function areaOfCell(cell: string | null | undefined): string | null {
  return /(\d+)\s*$/.exec(cell ?? '')?.[1] ?? null;
}

/** What a row says of a draft's cell: its last part (`AREA 44`). */
export function cellTail(cell: string | null | undefined): string | null {
  const tail = (cell ?? '').split(' - ').pop()?.trim();
  return tail ? tail : null;
}

function bands(values: readonly number[]): { centres: number[]; lines: number[] } {
  const vs = [...values].sort((a, b) => a - b);
  let widest = 0;
  for (let i = 1; i < vs.length; i++) widest = Math.max(widest, vs[i]! - vs[i - 1]!);
  const gap = Math.max(AREA_MIN_GAP_PT, 0.4 * widest);
  const groups: number[][] = [];
  for (const v of vs) {
    const last = groups[groups.length - 1];
    if (last && v - last[last.length - 1]! < gap) last.push(v);
    else groups.push([v]);
  }
  const centres = groups.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
  return { centres, lines: centres.slice(1).map((c, i) => (c + centres[i]!) / 2) };
}

/**
 * The areas of a composite sheet, from the labels of its source sheets (`features.boundary_labels`,
 * one per sheet, D100): the labels stand in rows and columns, and an area reaches halfway to the
 * next row and column. The lines are not the drawing's match lines — a label sits where its sheet
 * shows most, up to a few hundred points off — so an area is never read alone: `areaOwners` weighs
 * every printed unit against the units the riser counts per area. Empty for a sheet of one source.
 */
export function sheetAreas(features: Partial<Pick<SheetFeatures, 'boundary_labels'>>): SheetArea[] {
  const labels = (features.boundary_labels ?? []).flatMap((b) => {
    const digits = /(\d+)\D*$/.exec(b.text)?.[1];
    return digits ? [{ ...b, digits }] : [];
  });
  if (labels.length < 2) return [];
  const cols = bands(labels.map((b) => b.x));
  const rows = bands(labels.map((b) => b.y));
  const nearest = (centres: number[], v: number) => centres.reduce((best, c, i) => (Math.abs(c - v) < Math.abs(centres[best]! - v) ? i : best), 0);
  const edge = (lines: number[], i: number): [number, number] => [i > 0 ? lines[i - 1]! : -Infinity, i < lines.length ? lines[i]! : Infinity];
  return labels.map((b) => {
    const [x0, x1] = edge(cols.lines, nearest(cols.centres, b.x));
    const [y0, y1] = edge(rows.lines, nearest(rows.centres, b.y));
    return { key: b.digits, label: b.text, x0, y0, x1, y1 };
  });
}

/** The sheet's area a cell number names: the one source sheet whose number ends with it (`44` → `BP-EL3.144`). */
export function areaFor(areas: readonly SheetArea[], cellNumber: string | null | undefined): SheetArea | null {
  if (!cellNumber || cellNumber.length < 2) return null;
  const hits = areas.filter((a) => a.key.endsWith(cellNumber));
  return hits.length === 1 ? hits[0]! : null;
}

/** How far (sheet pt) a point is from an area; 0 inside. */
export function areaDistance(a: SheetArea, p: Point): number {
  return Math.hypot(Math.max(a.x0 - p.x, 0, p.x - a.x1), Math.max(a.y0 - p.y, 0, p.y - a.y1));
}

/** Rows to columns at the least total cost (rows ≤ columns): the Hungarian algorithm. */
function assignRows(cost: readonly (readonly number[])[]): number[] {
  const n = cost.length;
  const m = cost[0]?.length ?? 0;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0);
  const way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(Infinity);
    const used = new Array<boolean>(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]!] = u[p[j]!]! + delta;
          v[j] = v[j]! - delta;
        } else minv[j] = minv[j]! - delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0 !== 0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) out[p[j]! - 1] = j - 1;
  return out;
}

/**
 * Which unit goes to which draft, by area (T235, D333): the `points` (the places a model is
 * printed, or pinned) against the `slots` (one per unit a draft still has, with its area), so
 * that the distances from each point to its draft's area add up to the least. Counting does the
 * work the rough area lines cannot: the riser says how many units an area has, so a point just
 * across a line still lands in its own area when its neighbour's units are spoken for. Returns,
 * per point, the index of its slot, or -1 where there are more points than slots.
 */
export function assignToAreas(points: readonly Point[], slots: readonly SheetArea[]): number[] {
  if (!points.length || !slots.length) return points.map(() => -1);
  const cost = (p: Point, a: SheetArea) => areaDistance(a, p);
  if (points.length <= slots.length) return assignRows(points.map((p) => slots.map((a) => cost(p, a))));
  const bySlot = assignRows(slots.map((a) => points.map((p) => cost(p, a))));
  const out = points.map(() => -1);
  bySlot.forEach((point, slot) => {
    if (point >= 0) out[point] = slot;
  });
  return out;
}

// ------------------------------------------------------------------ a symbol's unit names (T239, D338)

/** A plan word this close (sheet pt) to a pin names the unit standing there. */
export const NAME_TAG_PT = 60;

/**
 * The names of the units one riser symbol stands for, from the tag the riser prints on it
 * (`source_ref.tag`; a Foundry panel's `A15`, `B5-B6,B8`, `A4-A11`, `A4.5,A9.5,A12`): a list by
 * commas, a range `B9-B13` every number between. The plan prints each unit's own name at it, so
 * the names tell the units of a several-unit symbol apart. Empty when the symbol has no tag.
 */
export function unitNames(tag: string | null | undefined): string[] {
  const out: string[] = [];
  for (const part of (tag ?? '').split(',').map((p) => p.trim().toUpperCase()).filter(Boolean)) {
    const m = /^([A-Z]+)(\d+)-([A-Z]+)?(\d+)$/.exec(part);
    if (m && (!m[3] || m[3] === m[1]) && Number(m[4]) >= Number(m[2]) && Number(m[4]) - Number(m[2]) < 100) {
      for (let n = Number(m[2]); n <= Number(m[4]); n++) out.push(`${m[1]}${n}`);
    } else out.push(part);
  }
  return [...new Set(out)];
}

/**
 * The name a unit placed at `spot` takes from its symbol: the symbol's only name, else the one
 * of its names the plan prints nearest the spot (within `NAME_TAG_PT`); null when the plan prints
 * none of them there — a person types it.
 */
export function nameForSpot(features: Pick<SheetFeatures, 'tags'>, item: UnplacedItem, spot: Point): string | null {
  if (item.kind !== 'draft') return null;
  const names = unitNames(item.tag);
  if (!names.length) return null;
  if (names.length === 1) return names[0]!;
  let best: { text: string; d: number } | null = null;
  for (const t of features.tags) {
    const d = Math.hypot(t.x - spot.x, t.y - spot.y);
    if (d <= NAME_TAG_PT && names.includes(tagKey(t.text)) && (!best || d < best.d)) best = { text: tagKey(t.text), d };
  }
  return best?.text ?? null;
}

// ------------------------------------------------------------------ proposals from text tags

/** The panel roles: their units carry a panel tag (`CT06LCPA`, `EBDK`, `UFMP8`, `NSPS`, rack parts — D147 (2)), and their `-` model parts are printed too. */
export const TAGGED_ROLES: ReadonlySet<Role> = new Set<Role>(['relay_panel', 'foundry_panel', 'ebdk', 'equipment_rack', 'nsps']);
/** Two tags of one text this close (pt) are one: the composite overlays its source sheets. */
export const TAG_SAME_PT = 24;
/** The same word printed again this close (pt) is the same print: two source sheets overlapping. */
export const TAG_SAME_WORD_PT = 4;
/** A tag this close (pt) to a pin already on the sheet is taken. */
export const TAG_TAKEN_PT = 30;
/** Words this close (pt) are printed beside one another: `CT03LCPA` over `ERP24-FT241P`, `CT06LCPA` over `UFMP8` (T140). */
export const TAG_BESIDE_PT = 20;

/** `guess`: by role alone (D234 (3)), drawn fainter and labelled so. */
export type Proposal = { key: string; itemKey: string; at: Point; tag: string; guess: boolean };

/** The roles a panel tag alone may stand for, for a guess (D234 (3)): `CT06LCPA` is a relay or a Foundry panel. A printed model (`UFMP8`, `EBDK`) is matched by its text and type, never by role. */
const TAG_ROLES: readonly (readonly [RegExp, readonly Role[]])[] = [[/^CT[0-9A-Z]{1,3}LCP[AB]$/, ['relay_panel', 'foundry_panel']]];

export function tagRoles(text: string): readonly Role[] {
  const key = tagKey(text);
  return TAG_ROLES.find(([rx]) => rx.test(key))?.[1] ?? [];
}

/** Model text compared as printed: spaces, case and dashes ignored (`ERP24-FT241P` is `ERP24-FT-241P`). */
const looseKey = (s: string | null | undefined): string => tagKey(s).replace(/-/g, '');

/** Two texts of one type do not name different variants of it (`P-DOC-C-LR` is not `P-DOC-C-SR-X`; plain `P-DOC-C` is either). */
function sameVariant(a: string, b: string, model: string): boolean {
  const m = `${tagKey(model)}-`;
  const va = a.startsWith(m) ? a.slice(m.length) : '';
  const vb = b.startsWith(m) ? b.slice(m.length) : '';
  return !va || !vb || va === vb || va.startsWith(`${vb}-`) || vb.startsWith(`${va}-`);
}

/**
 * Dashed pins proposed at what the sheet prints (Phase 2 "Pre-placement", Phase 3 §3.4; T140,
 * D234): the text pass's tags — panel tags and every library model or alias beside a device —
 * never next to a pin already on the sheet. For every role, stations and sensors included:
 * 1. **the printed model**, exact text (`PI1104`, `ERP24-FT241P` for `ERP24-FT-241P`);
 * 2. **its type**: a printed alias or variant of the item's library type (`P-DOC-C-LR` for a
 *    `P-DOC-C-LR-X` draft), never another variant of it;
 * 3. **the panel tag** (`CT06LCPA`) — also a master panel whose category names no role (D201 (2));
 * 4. one `-` part of the model of 4+ characters, panel roles (`ERP48` in `ERP48-FT-481P`);
 * 5. **a guess**: a panel tag still left (`CT…LCPA/B`) to a relay or Foundry item of the level with
 *    none yet and no tag of its own, one each — only when the model printed beside the tag, if
 *    any, is the item's (a `UFMP4` never on the `CT06LCPA` over `UFMP8`), and never a tag another
 *    item is named by or one beside a proposal already made.
 * An item whose own panel tag is printed takes a model only beside that tag (passes 1, 2, 4). Every
 * word goes to one item, every item gets as many as it has units: a ×n draft one proposal per
 * matching word. Nothing is written until a person confirms one.
 *
 * **By area (T235, D333).** On a composite whose source sheets are labelled, drafts of one model
 * read in different riser cells share the words that print the model by area (`assignToAreas`):
 * a word goes to the draft whose area it stands in, as many per draft as it has units, and the
 * passes keep to that. Before, the first draft of a model took the first words in reading order,
 * whatever their area — and the device took that draft's cables and Unison host with it.
 */
export function tagProposals(features: Pick<SheetFeatures, 'tags'> & Partial<Pick<SheetFeatures, 'boundary_labels'>>, items: readonly UnplacedItem[], pins: readonly Point[], types: DeviceTypes = new Map()): Proposal[] {
  type Tag = { text: string; key: string; at: Point; type: DeviceType | null };
  const far = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  // every word once: the composite prints a word again a point or two off where two sheets overlap
  const printed: Tag[] = [];
  for (const t of features.tags) {
    const key = tagKey(t.text);
    if (!key) continue;
    if (printed.some((o) => o.key === key && far(o.at, t) <= TAG_SAME_WORD_PT)) continue;
    printed.push({ text: t.text, key, at: { x: t.x, y: t.y }, type: typeOfPrinted(types, t.text) });
  }
  // a pin takes the words beside it — of each text one, the nearest: of two stations printed side
  // by side the second is still to place when the first has its pin (T235)
  const taken = new Set<Tag>();
  for (const p of pins) {
    const nearest = new Map<string, Tag>();
    for (const t of printed) {
      if (taken.has(t) || far(t.at, p) > TAG_TAKEN_PT) continue;
      const best = nearest.get(t.key);
      if (!best || far(t.at, p) < far(best.at, p)) nearest.set(t.key, t);
    }
    for (const t of nearest.values()) taken.add(t);
  }
  // words of one text close together are one, as before — and `spare` while the items do not need them
  const tags: Tag[] = [];
  const spare: Tag[] = [];
  for (const t of printed) {
    if (taken.has(t)) continue;
    if (tags.some((o) => o.key === t.key && far(o.at, t.at) <= TAG_SAME_PT)) spare.push(t);
    else tags.push(t);
  }
  const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) <= TAG_BESIDE_PT;
  const open = items.filter((i) => unitsOf(i) > 0);
  const left = new Map(open.map((i) => [i.key, unitsOf(i)]));
  // where an item's own panel tag is printed, its model is the word beside it
  const ownTags = new Map(open.map((i) => [i.key, tags.filter((t) => i.panelName && t.key === tagKey(i.panelName))]));
  const atOwn = (i: UnplacedItem, t: Tag) => {
    const own = ownTags.get(i.key) ?? [];
    return !own.length || own.some((o) => near(o.at, t.at));
  };
  const used = new Set<number>();
  const out: Proposal[] = [];
  const give = (i: UnplacedItem, t: Tag, n: number, guess = false) => {
    used.add(n);
    left.set(i.key, (left.get(i.key) ?? 0) - 1);
    out.push({ key: `${i.key}@${n}`, itemKey: i.key, at: t.at, tag: t.text, guess });
  };
  const isModelOf = (i: UnplacedItem, t: Tag) => !!i.model && looseKey(t.text) === looseKey(i.model);
  const isTypeOf = (i: UnplacedItem, t: Tag) => !!t.type && t.type.id === i.libraryTypeId && sameVariant(t.key, tagKey(i.model), t.type.model);
  // printed side by side (T235): a word merged into its neighbour comes back while the items that
  // print as it have more units than words — two `PI1002` a foot apart are two stations, and the
  // same word printed twice by two overlapping sheets stays one when one unit is all there is
  for (const t of spare) {
    const units = open.reduce((n, i) => n + (isModelOf(i, t) || isTypeOf(i, t) ? unitsOf(i) : 0), 0);
    if (units > tags.filter((o) => o.key === t.key).length) tags.push(t);
  }
  // the draft of the area a word stands in (T235, D333): the riser's drafts of one model, each read
  // in its own cell, share the words that print that model out by area — every pass below keeps to it
  const owner = new Map<number, string>();
  const areas = sheetAreas(features);
  if (areas.length) {
    const groups = new Map<string, { item: UnplacedDraft; area: SheetArea }[]>();
    for (const i of open) {
      const area = i.kind === 'draft' ? areaFor(areas, i.area) : null;
      if (i.kind !== 'draft' || !area || !i.model) continue;
      const k = `${looseKey(i.model)}|${i.libraryTypeId ?? ''}`;
      groups.set(k, [...(groups.get(k) ?? []), { item: i, area }]);
    }
    for (const group of groups.values()) {
      const first = group[0]!.item;
      const words = tags.flatMap((t, n) => (isModelOf(first, t) || isTypeOf(first, t) ? [n] : []));
      const slots = group.flatMap((g) => Array.from({ length: unitsOf(g.item) }, () => g));
      assignToAreas(words.map((n) => tags[n]!.at), slots.map((g) => g.area)).forEach((slot, w) => {
        if (slot >= 0) owner.set(words[w]!, slots[slot]!.item.key);
      });
    }
  }
  const mine = (i: UnplacedItem, n: number) => (owner.get(n) ?? i.key) === i.key;
  const pass = (among: readonly UnplacedItem[], fits: (i: UnplacedItem, t: Tag) => boolean) => {
    for (const i of among) {
      tags.forEach((t, n) => {
        if ((left.get(i.key) ?? 0) <= 0 || used.has(n) || !mine(i, n) || !fits(i, t)) return;
        give(i, t, n);
      });
    }
  };
  const isModel = isModelOf;
  const isType = isTypeOf;
  pass(open, (i, t) => isModel(i, t) && atOwn(i, t));
  pass(open, (i, t) => isType(i, t) && atOwn(i, t));
  pass(open, (i, t) => !!i.panelName && t.key === tagKey(i.panelName));
  pass(
    open.filter((i) => TAGGED_ROLES.has(i.role)),
    (i, t) => atOwn(i, t) && (i.model ?? '').split('-').map(tagKey).filter((k) => k.length >= 4).includes(t.key),
  );
  // 5. guesses: a panel tag by role, within the family of what is printed beside it
  const named = new Set(open.map((i) => tagKey(i.panelName)).filter(Boolean));
  for (const i of open) {
    if ((i.kind === 'draft' && i.pool) || i.panelName || (left.get(i.key) ?? 0) <= 0 || out.some((p) => p.itemKey === i.key)) continue;
    const n = tags.findIndex((t, m) => {
      if (used.has(m) || !tagRoles(t.text).includes(i.role) || named.has(t.key)) return false;
      if (out.some((p) => near(p.at, t.at))) return false;
      const beside = tags.filter((o, k) => k !== m && o.type && near(o.at, t.at));
      return !beside.length || beside.some((o) => isModel(i, o) || isType(i, o));
    });
    if (n >= 0) give(i, tags[n]!, n, true);
  }
  return out;
}

/**
 * The row a spot on the sheet belongs to (T235, D333), given the row a person selected: where the
 * sheet has areas and the selected draft was read in one, the draft of the same model whose area
 * the spot is nearest to — units left only — so a unit placed by hand takes its own area's draft
 * as a proposal does. A spot on a printed word that the proposals gave to a draft takes that
 * draft. Any other row, and a sheet with no areas, is returned as it is.
 */
export function itemForSpot(features: Pick<SheetFeatures, 'tags'> & Partial<Pick<SheetFeatures, 'boundary_labels'>>, items: readonly UnplacedItem[], selected: UnplacedItem, spot: Point, proposals: readonly Proposal[] = []): UnplacedItem {
  if (selected.kind !== 'draft' || !selected.model) return selected;
  const areas = sheetAreas(features);
  if (!areaFor(areas, selected.area)) return selected;
  const same = items.flatMap((i) => {
    const area = i.kind === 'draft' && unitsOf(i) > 0 && i.model && looseKey(i.model) === looseKey(selected.model) && i.libraryTypeId === selected.libraryTypeId ? areaFor(areas, i.area) : null;
    return area ? [{ item: i, area }] : [];
  });
  const at = proposals.find((p) => Math.hypot(p.at.x - spot.x, p.at.y - spot.y) <= TAG_TAKEN_PT && same.some((s) => s.item.key === p.itemKey));
  if (at) return same.find((s) => s.item.key === at.itemKey)!.item;
  let best: { item: UnplacedItem; d: number } | null = null;
  for (const s of same) {
    const d = areaDistance(s.area, spot);
    if (!best || d < best.d || (d === best.d && s.item.key === selected.key)) best = { item: s.item, d };
  }
  return best?.item ?? selected;
}

export type { DeviceTypes };
