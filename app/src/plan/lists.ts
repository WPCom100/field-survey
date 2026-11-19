/**
 * Read model of the side lists (T19, Phase 3 §4.2): connections, punch items and missing parts of
 * one level beside the devices of `loadLevelPlan`, with the record badges of Phase 3 §2.3 and
 * the plan filters (D99) applied to every tab. Reads only; no React or Expo imports.
 *
 * Filter semantics on the other tabs (D108): a row inherits its device's Category and Status
 * (a connection uses its own end status, `Not started` counting as Unsurveyed (D110)); Owner is
 * the item's own for punch and parts and the device's open owners for a connection; Open punch
 * is "this item is open" for punch and parts and "the device has an open punch item" for a
 * connection. Rows without a device match only when Category is not being filtered.
 *
 * A connection row is headed by its path, `X · 06M-01 → DMX to CT06LCPB` (`connectionHead`, D300 (13)),
 * its `C-nn` small beside it, and names both ends under it, `06M-04 ↔ ERP24` (D167): each end's device
 * ID, or the placeholder's text (D26) where an end is not a device. A connection-number search (D163)
 * also returns the two end devices, so the Devices tab lists them and the plan shows their pins.
 *
 * A punch or part row is found by what it shows (T163): its device's ID and Device text (D148,
 * D151) as well as its own text in the search index, each term at the start of a word as the
 * index matches; the row itself is returned, never its device.
 */

import { defaultDeviceText, displayNumber, isNew, punchDeviceText, type Store } from '@field-survey/core';
import { cableCodes, isUnisonFarEnd, loadRuleParams } from '@field-survey/rules';

import { loadDraftEndLabels, waitsForDraft } from '../cables/draftEnds';
import type { PlanDevice } from './data';
import { ownerMatches, statusKey, type PlanFilter } from './filters';

/** The project's cable codes (`cableCodes`, T121): a search term equal to one matches that cable type exactly. */
export async function projectCableCodes(store: Store, projectId: string | null): Promise<string[]> {
  return projectId ? cableCodes(await loadRuleParams(store, projectId)) : cableCodes();
}

export type Tab = 'devices' | 'connections' | 'punch' | 'parts';
export const TABS: readonly Tab[] = ['devices', 'connections', 'punch', 'parts'];
export const TAB_LABEL: Record<Tab, string> = { devices: 'Devices', connections: 'Conns', punch: 'Punch', parts: 'Parts' };

/** Record badges (Phase 3 §2.3). `pending` is the `↑n` count of unsynced ops. */
export type Badges = { isNew: boolean; pending: number; inReview: boolean; draft: boolean; deleted: boolean };
export const NO_BADGES: Badges = { isNew: false, pending: 0, inReview: false, draft: false, deleted: false };

export type ListRow = {
  id: string;
  tab: Exclude<Tab, 'devices'>;
  /** `C-07`, `12`, or `NEW` (never a guess, D25). */
  label: string;
  title: string;
  sub: string;
  deviceId: string | null;
  /** The device at the other end of a connection (any level); null for punch, parts and placeholder ends. */
  farDeviceId: string | null;
  badges: Badges;
  /** The end's own status (connections); null for punch and parts. */
  endStatus: string | null;
  open: boolean;
  owner: string | null;
  /** Filter inputs inherited from the device. */
  category: string | null;
  deviceStatus: string | null;
  deviceOwners: readonly string[];
  deviceOpenPunch: number;
  /** Cable code of a connection (`N`, `NG`, `0-10V`…); null for punch and parts. */
  cable: string | null;
  /** Lower-cased text the in-memory search matches (connections are not in the FTS index). */
  text: string;
};

export type LevelLists = {
  /** Badges of the level's devices, by id. */
  deviceBadges: Map<string, Badges>;
  connections: ListRow[];
  punch: ListRow[];
  parts: ListRow[];
};

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** Badge sources: unsynced ops, open reviews, proposed drafts (by subject record id). */
async function loadBadgeSources(store: Store, projectId: string) {
  const pending = new Map<string, number>();
  for (const r of await store.db.query<{ entity_id: string; n: number }>(
    `SELECT entity_id, count(*) AS n FROM op WHERE project_id = ? AND state = 'pending' AND server_seq IS NULL GROUP BY entity_id`,
    [projectId],
  )) {
    pending.set(r.entity_id, r.n);
  }
  const review = new Set<string>();
  for (const r of await store.db.query<{ id: string | null }>(
    `SELECT json_extract(subject, '$.entity_id') AS id FROM review_item WHERE state = 'open' AND project_id = ?`,
    [projectId],
  )) {
    if (r.id) review.add(r.id);
  }
  const draft = new Set<string>();
  for (const r of await store.db.query<{ id: string | null }>(
    `SELECT json_extract(subject, '$.entity_id') AS id FROM proposal
     WHERE state = 'proposed' AND deleted_at IS NULL AND project_id = ?`,
    [projectId],
  )) {
    if (r.id) draft.add(r.id);
  }
  return { pending, review, draft };
}

export async function loadLevelLists(
  store: Store,
  projectId: string,
  levelId: string,
  levelCode: string,
  devices: readonly PlanDevice[],
  opts: { includeDeleted?: boolean } = {},
): Promise<LevelLists> {
  const src = await loadBadgeSources(store, projectId);
  const byDevice = new Map(devices.map((d) => [d.id, d]));
  const badgesOf = (id: string, isNewRecord: boolean, deleted: boolean): Badges => ({
    isNew: isNewRecord,
    pending: src.pending.get(id) ?? 0,
    inReview: src.review.has(id),
    draft: src.draft.has(id),
    deleted,
  });

  const deviceBadges = new Map<string, Badges>();
  for (const d of devices) deviceBadges.set(d.id, badgesOf(d.id, d.isNew, d.deleted));

  const inherit = (deviceId: string | null) => {
    const d = deviceId ? byDevice.get(deviceId) : undefined;
    return {
      deviceId,
      deviceLabel: d?.label ?? null,
      category: d?.category ?? null,
      deviceStatus: d?.status ?? null,
      deviceOwners: d?.openOwners ?? [],
      deviceOpenPunch: d?.openPunch ?? 0,
    };
  };
  const includeDeleted = opts.includeDeleted;
  const withText = (row: Omit<ListRow, 'text'>, extra: (string | null)[]): ListRow => ({
    ...row,
    text: [row.label, row.title, row.sub, ...extra].filter(Boolean).join(' ').toLowerCase(),
  });

  // --- connections: the ends on this level, titled with their cable code
  const ends = await store.list<Row>('cable_end', { where: 'level_id = ?', params: [levelId], includeDeleted });
  const cableIds = [...new Set(ends.map((e) => String(e.cable_id)))];
  const cables = new Map<string, Row>();
  /** Every end of those cables (the far ends may be on other levels), by cable. */
  const endsOf = new Map<string, Row[]>();
  if (cableIds.length) {
    const marks = cableIds.map(() => '?').join(',');
    for (const c of await store.db.query<Row>(`SELECT id, cable, single_row, deleted_at FROM cable WHERE id IN (${marks})`, cableIds)) {
      cables.set(String(c.id), c);
    }
    for (const e of await store.db.query<Row>(
      `SELECT id, cable_id, side, endpoint_kind, device_id, placeholder_id, draft_device_id, deleted_at FROM cable_end WHERE cable_id IN (${marks})`,
      cableIds,
    )) {
      endsOf.set(String(e.cable_id), [...(endsOf.get(String(e.cable_id)) ?? []), e]);
    }
  }
  const endLabels = await loadEndLabels(store, [...endsOf.values()].flat());
  const draftLabels = await loadDraftEndLabels(store, [...endsOf.values()].flat());
  /** What an end is called: its device ID, its placeholder's text, the draft it waits for (D235), or `?` when it is not set yet. */
  const endLabel = (e: Row | undefined) =>
    (e && (endLabels.get(str(e.device_id) ?? '') ?? endLabels.get(str(e.placeholder_id) ?? '') ?? (waitsForDraft(e) ? draftLabels.get(String(e.draft_device_id)) : undefined))) ?? '?';
  /** The cable's other end: the opposite side, a live one before a deleted one. */
  const farEnd = (e: Row) =>
    (endsOf.get(String(e.cable_id)) ?? [])
      .filter((o) => String(o.id) !== String(e.id) && o.side !== e.side)
      .sort((a, b) => Number(!!a.deleted_at) - Number(!!b.deleted_at))[0];
  // a deleted cable takes its ends with it (T138): shown only where deleted rows are. The host's end
  // of a station's or sensor's own Unison run is no row here: the run is listed at the station (T208).
  const listed = ends.filter((e) => (includeDeleted || !cables.get(String(e.cable_id))?.deleted_at) && !isUnisonFarEnd(cables.get(String(e.cable_id)), e, farEnd(e)));
  const connections = listed.map((e): ListRow => {
    const id = String(e.id);
    const cable = cables.get(String(e.cable_id));
    const { deviceLabel: _deviceLabel, ...inherited } = inherit(str(e.device_id));
    void _deviceLabel; // the near end is named from the ends below, like the far one
    const far = farEnd(e);
    return withText(
      {
        id,
        tab: 'connections',
        label: displayNumber('cable_end', e),
        title: connectionHead(str(cable?.cable), str(e.from_text) ?? endLabel(e), str(e.to_text) ?? endLabel(far)),
        sub: [`${endLabel(e)} ↔ ${endLabel(far)}`, str(e.status) ?? 'Not started'].join(' · '),
        farDeviceId: str(far?.device_id),
        ...inherited,
        badges: badgesOf(id, isNew('cable_end', e), !!e.deleted_at || !!cable?.deleted_at),
        cable: str(cable?.cable),
        endStatus: str(e.status),
        open: true,
        owner: null,
      },
      [str(e.note)],
    );
  });

  // --- punch items and missing parts
  // A punch item's Device text follows its device (D148); an unlinked one shows the master's (D150).
  const deviceRows = new Map(
    (await store.list<Row>('device', { where: 'level_id = ?', params: [levelId], includeDeleted: true })).map((d) => [String(d.id), d]),
  );
  const punch = (await store.list<Row>('punch_item', { where: 'level_id = ?', params: [levelId], includeDeleted })).map((p): ListRow => {
    const id = String(p.id);
    const { deviceLabel, ...inherited } = inherit(str(p.device_id));
    const linked = str(p.device_id) ? deviceRows.get(String(p.device_id)) : undefined;
    const deviceText = punchDeviceText(p, linked && !linked.deleted_at ? linked : null);
    return withText(
      {
        id,
        tab: 'punch',
        label: displayNumber('punch_item', p),
        title: str(p.item) ?? '(no text)',
        farDeviceId: null,
        sub: [deviceLabel, deviceText, str(p.type), str(p.owner), str(p.tracking_status) ?? 'Open'].filter(Boolean).join(' · '),
        ...inherited,
        badges: badgesOf(id, isNew('punch_item', p), !!p.deleted_at),
        cable: null,
        endStatus: null,
        open: str(p.tracking_status) !== 'Closed',
        owner: str(p.owner),
      },
      [str(p.notes)],
    );
  });
  const parts = (await store.list<Row>('missing_part', { where: 'level_id = ?', params: [levelId], includeDeleted })).map((m): ListRow => {
    const id = String(m.id);
    const { deviceLabel, ...inherited } = inherit(str(m.device_id));
    const linked = str(m.device_id) ? deviceRows.get(String(m.device_id)) : undefined;
    return withText(
      {
        id,
        tab: 'parts',
        label: displayNumber('missing_part', m),
        title: [str(m.part), m.qty != null ? `×${String(m.qty)}` : null].filter(Boolean).join(' ') || '(no part)',
        farDeviceId: null,
        sub: [deviceLabel ?? str(m.device_location), str(m.owner), str(m.part_status) ?? 'Needed'].filter(Boolean).join(' · '),
        ...inherited,
        badges: badgesOf(id, isNew('missing_part', m), !!m.deleted_at),
        cable: null,
        endStatus: null,
        open: str(m.part_status) !== 'Installed',
        owner: str(m.owner),
      },
      // the device's Device text is searched too (T163), so a room finds its parts as it finds its items
      [str(m.notes), str(m.part_no), linked && !linked.deleted_at ? defaultDeviceText(linked) : null],
    );
  });

  // Connections by their C-nn; punch and parts by number, NEW rows (no number yet) last.
  const byLabel = (a: ListRow, b: ListRow) =>
    Number(a.label === 'NEW') - Number(b.label === 'NEW') ||
    a.label.localeCompare(b.label, 'en', { numeric: true }) ||
    a.id.localeCompare(b.id);
  connections.sort(byLabel);
  punch.sort(byLabel);
  parts.sort(byLabel);

  return { deviceBadges, connections, punch, parts };
}

/**
 * A connection row's head (D300 (13), T202): `<code> · <From> → <To>` — the end's stored From / To
 * texts (D32), each falling back to the name of its end (this end for From, the far end for To) while
 * empty. The `C-nn` is shown small beside it, not in it.
 */
export function connectionHead(code: string | null, from: string, to: string): string {
  return `${code ?? '?'} · ${from} → ${to}`;
}

/**
 * A device row's head and line under it (D300 (13), T202): headed by its Device text (its category
 * while it has none), the ID shown small beside it by the row; status and room under it.
 */
export function deviceRowText(d: Pick<PlanDevice, 'device' | 'category' | 'status' | 'room'>, unsurveyed: string): { head: string; sub: string } {
  return {
    head: d.device ?? d.category ?? '(no device text)',
    sub: [d.status ?? unsurveyed, d.room].filter(Boolean).join(' · '),
  };
}

/** Labels of the devices (`06M-04`, `06M-?` while NEW) and placeholders (D26) the ends point at, by id. */
async function loadEndLabels(store: Store, ends: readonly Row[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = (col: string) => [...new Set(ends.map((e) => str(e[col])).filter((v): v is string => v !== null))];
  const deviceIds = ids('device_id');
  if (deviceIds.length) {
    const marks = deviceIds.map(() => '?').join(',');
    for (const d of await store.db.query<Row>(
      `SELECT d.*, l.level AS level FROM device d LEFT JOIN level l ON l.id = d.level_id WHERE d.id IN (${marks})`,
      deviceIds,
    )) {
      out.set(String(d.id), displayNumber('device', d));
    }
  }
  const placeholderIds = ids('placeholder_id');
  if (placeholderIds.length) {
    const marks = placeholderIds.map(() => '?').join(',');
    for (const p of await store.db.query<Row>(`SELECT id, label FROM placeholder WHERE id IN (${marks})`, placeholderIds)) {
      const label = str(p.label);
      if (label) out.set(String(p.id), label);
    }
  }
  return out;
}

/** The plan filters (D99) applied to a non-device row; see the file header for the rules. */
export function rowMatches(row: ListRow, f: PlanFilter): boolean {
  if (f.categories.length && !f.categories.includes(row.category ?? '')) return false;
  if (f.statuses.length) {
    // A connection's `Not started` is Unsurveyed; statusKey maps anything unknown to it.
    const key = statusKey(row.tab === 'connections' ? row.endStatus : row.deviceStatus);
    if (!f.statuses.includes(key)) return false;
  }
  if (f.owners.length) {
    const owners = row.tab === 'connections' ? row.deviceOwners : row.owner ? [row.owner] : [];
    if (!owners.some((o) => ownerMatches(f.owners, o))) return false;
  }
  if (f.openPunch && !(row.tab === 'connections' ? row.deviceOpenPunch > 0 : row.open)) return false;
  return true;
}

/**
 * Ids matching a search on this level: FTS (or the LIKE fallback) for devices, punch and parts,
 * a text match for connections (not in the index). `null` means no query, so no restriction.
 * A connection-number search (`C-14`, D163) also returns the devices at both ends (D167).
 * `rows` are the level's list rows (connections, punch, parts): a punch or part row also matches
 * by its shown text, its device's ID and Device text included (T163), and adds only itself.
 */
export async function searchIds(
  store: Store,
  levelId: string,
  query: string,
  rows: readonly ListRow[],
): Promise<Set<string> | null> {
  const q = query.trim();
  if (!q) return null;
  const hits = await store.search(q, { levelId, limit: 5000 });
  const ids = new Set(hits.map((h) => h.entity_id));
  const terms = q.toLowerCase().split(/\s+/);
  const byNumber = terms.some((t) => connectionNumber(t) !== undefined);
  const level = await store.get<{ project_id: string }>('level', levelId);
  const codes = await projectCableCodes(store, level?.project_id ?? null);
  for (const c of rows) {
    if (c.tab !== 'connections') {
      if (wordsMatch(terms, c.text)) ids.add(c.id);
      continue;
    }
    if (!connectionMatches(terms, c, codes)) continue;
    ids.add(c.id);
    if (byNumber) {
      if (c.deviceId) ids.add(c.deviceId);
      if (c.farDeviceId) ids.add(c.farDeviceId);
    }
  }
  return ids;
}

/** Every lower-case term starts a word of `text` (as the search index's prefix match): `b1-s3`, `xxb1-c005`, `c005`, `8`; not `1-s3` or `18` for `8`. */
export function wordsMatch(terms: readonly string[], text: string): boolean {
  return terms.every((t) => {
    for (let i = text.indexOf(t); i >= 0; i = text.indexOf(t, i + 1)) {
      if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1]!) || !/[\p{L}\p{N}]/u.test(t[0]!)) return true;
    }
    return false;
  });
}

/** The number of a term shaped like a connection number (`c-14`, `c14`, `14`), else undefined. */
const connectionNumber = (t: string): string | undefined => /^(?:c-?)?(\d+)$/.exec(t)?.[1];

/**
 * Does a connection row match every search term? Shared by the side lists and the dashboard's
 * project search (T38). `text` is the row's lower-case searched text; `codes` the project's cable
 * codes (`projectCableCodes`), the master's ten by default.
 */
export function connectionMatches(terms: readonly string[], c: { cable: string | null; label: string; text: string }, codes: readonly string[] = cableCodes()): boolean {
  return terms.every((t) => {
    // A term that is a cable code ("n", "ng", "0-10v", a project's own) means that cable type, not the letter anywhere.
    if (codes.some((k) => k.toLowerCase() === t)) return c.cable?.toLowerCase() === t;
    // A term shaped like a connection number ("c-14", "c14", "14") means that C-nn exactly (D163), so
    // "14" does not find C-140 or a "14" inside the text. A NEW end has no number and never matches.
    const n = connectionNumber(t);
    if (n !== undefined) {
      const own = /^C-(\d+)$/.exec(c.label)?.[1];
      return own !== undefined && Number(own) === Number(n);
    }
    return c.text.includes(t);
  });
}
