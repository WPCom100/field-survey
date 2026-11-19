/**
 * The PLAN §6.3 lint checks the T34 rules do not already raise (T36). Findings only: they never
 * propose or write. The checks already covered elsewhere: Issue device without an open item
 * (`R1.no_item`), item text outside `vocab(punch_item)` (`R3f`), To ≠ riser (`R2b`), accessory
 * found < expected (`Acc`; a type's accessory groups and max quantities are
 * `lint.accessory_group`, T113). The by-role checks "NSPS/rack without 120V row" and "Relay panel
 * without P or 0-10V row" went with R2c / R2d (T199, D289, D290): a required run a device lacks is
 * R2g's open draft; a run the device cannot take without an accessory is
 * `lint.cable_needs_accessory` (D288 (4)). "Ends with different code" cannot happen: a cable is one record
 * with one code (CLAUDE.md §8), so only incompatible statuses are checked.
 *
 * Every message names the facts the finding follows from and nothing volatile: a dismissed
 * finding reopens when its message changes (D178).
 */

import { canonicalCategory, MASTER_CATEGORY_RENAME } from '@field-survey/core';

import { DEVICE_CATEGORIES } from '../lints';
import type { Rule, RuleContext } from '../rule';
import type { CableEndRow, DeviceRow, LevelRow, PunchItemRow } from '../snapshot';
import { ADDRESS_KINDS, ADDRESS_LABEL, deviceCables, parseLibraryAccessories, typeOfDevice, type AddressKind, type LibraryAccessory } from './library';
import { fedFromEnd, takesFedFrom } from './feeds';
import { addressItemText, addressItems, addressSubject, floorAddresses } from './r3';
import { cableOf, compareIds, compareLevels, deviceLabel, endLabel, signal, str, subjectOfDevice, subjectOfEnd } from './shared';

function punchLabel(p: PunchItemRow): string {
  return `Punch #${p.number ?? 'NEW'}${p.item ? ` "${p.item}"` : ''}`;
}

function levelNames(levels: readonly LevelRow[]): string {
  return levels.length === 1 ? `Level ${levels[0]!.level}` : `Levels ${levels.map((l) => l.level).join('/')}`;
}

// ------------------------------------------------------------------ library cables

/**
 * Without the accessory the device does not take the cable (T199, D288 (4)): a live cable end on
 * a device whose code neither its type nor the accessories it carries give (required or optional),
 * while a slot of its type it does not carry would. Never an automatic change: the surveyor adds
 * the accessory row (found or not) or corrects the cable; removing an accessory row deletes no
 * cable, this finding appears instead. A code no slot of the type could give is not this lint's
 * business.
 */
export const LintCableNeedsAccessory: Rule = {
  id: 'lint.cable_needs_accessory',
  title: 'Cable needs an accessory the device does not carry',
  text: 'A device takes a cable only from its type or an accessory it carries (D288): an end whose code neither gives, while an accessory slot of the type would, is flagged with the accessory to add; no cable is changed by itself.',
  run(ctx) {
    for (const d of ctx.index.device.values()) {
      const ends = ctx.index.endsByDevice.get(d.id);
      if (!ends?.length) continue;
      const plan = deviceCables(ctx, d);
      if (!plan.absent.length) continue;
      const given = new Set([...plan.required, ...plan.optional].map((r) => r.cable.code));
      const seen = new Set<string>();
      for (const e of ends) {
        const code = cableOf(ctx, e)?.cable;
        if (!code || given.has(code) || seen.has(code)) continue;
        seen.add(code);
        const models = plan.absent.filter((a) => a.codes.includes(code)).map((a) => a.model);
        if (!models.length) continue;
        ctx.find({ subject: subjectOfDevice(d), discriminator: code, message: `${deviceLabel(ctx, d)}: ${code} needs ${models.join(' or ')}` });
      }
    }
  },
};

// ------------------------------------------------------------------ punch items

export const LintOwner: Rule = {
  id: 'lint.item_owner',
  title: 'Punch item without Owner',
  text: 'Every punch item has an Owner (`EC`, `ETC` or `EC/ETC`); one without is flagged.',
  run(ctx) {
    for (const p of ctx.index.punchItem.values()) {
      if (p.owner) continue;
      ctx.find({ subject: { entity_kind: 'punch_item', entity_id: p.id, level_id: p.level_id }, message: `${punchLabel(p)}: no Owner` });
    }
  },
};

/** The lint id per address kind (T146): `lint.neuron_item` is T36's. */
export const ADDRESS_ITEM_LINT: Readonly<Record<AddressKind, string>> = { neuron: 'lint.neuron_item', ip: 'lint.ip_item', dmx: 'lint.dmx_item' };

export const LintNeuronItem: Rule = {
  id: 'lint.neuron_item',
  title: 'Address item missing or not last',
  text: 'A floor with a device still missing its Neuron ID, IP address or DMX address has that kind\'s "Missing all / some Device …" item sorted last (R3c, D49, D245; per floor since T169, D258); a floor without one, or an item not sorted last, is flagged (`lint.neuron_item`, `lint.ip_item`, `lint.dmx_item`).',
  lints: ADDRESS_KINDS.map((k) => ADDRESS_ITEM_LINT[k]),
  run(ctx) {
    for (const group of ctx.index.levelsByGroup.values()) {
      const levels = group.slice().sort(compareLevels);
      for (const level of levels) {
        const name = levelNames([level]);
        for (const kind of ADDRESS_KINDS) {
          const lint_id = ADDRESS_ITEM_LINT[kind];
          const items = addressItems(ctx, kind, [level]);
          for (const p of items) {
            if (!p.sort_last) ctx.find({ lint_id, subject: { entity_kind: 'punch_item', entity_id: p.id, level_id: p.level_id }, message: `${name}: "${p.item ?? addressItemText(ctx, kind)}" is not sorted last` });
          }
          if (items.length) continue;
          // the floor's R3c draft's subject, so the Lint view shows the finding with its draft
          if (floorAddresses(ctx, kind, level).missing.length) ctx.find({ lint_id, subject: addressSubject(level, levels), message: `${name}: no "${addressItemText(ctx, kind)}" item` });
        }
      }
    }
  },
};

// ------------------------------------------------------------------ vocabulary

/** Which record field each editable vocabulary list governs; `phrases` = "; "-separated chips. */
export const VOCAB_FIELDS: readonly { list: string; entity: 'device' | 'punch_item' | 'missing_part' | 'cable_end'; field: string; label: string; phrases?: boolean }[] = [
  { list: 'punch_item', entity: 'punch_item', field: 'item', label: 'Item' },
  { list: 'punch_note', entity: 'punch_item', field: 'notes', label: 'Notes', phrases: true },
  { list: 'part_note', entity: 'missing_part', field: 'notes', label: 'Notes', phrases: true },
  { list: 'device_note', entity: 'device', field: 'notes', label: 'Notes', phrases: true },
  { list: 'connection_note', entity: 'cable_end', field: 'note', label: 'Note', phrases: true },
  { list: 'type', entity: 'device', field: 'type', label: 'Type' },
  { list: 'category', entity: 'device', field: 'category', label: 'Category' },
];

function phrases(value: string, split: boolean): string[] {
  return split ? value.split(/;\s*/).map((s) => s.trim()).filter(Boolean) : [value.trim()];
}

export const LintVocab: Rule = {
  id: 'lint.vocab',
  title: 'Value outside vocabulary',
  text: 'Values come from the project vocabulary and the app library\'s category list: an old spelling a rename recorded (`vocab.canonical_of`) is flagged with its canonical value, a device category outside the category list and a cable code outside the master\'s codes are flagged. Status, type and owner are fixed lists the pickers enforce; item text is R3f.',
  run(ctx) {
    // the project's lists, and the app library's category list (T196, D292 (9))
    const vocab = [...ctx.snap.vocab, ...(ctx.snap.appVocab ?? [])].filter((v) => v.deleted_at == null);
    const byId = new Map(vocab.map((v) => [v.id, v] as const));
    const seen = new Set<string>();
    const recordsOf = (entity: (typeof VOCAB_FIELDS)[number]['entity']): { id: string; level_id: string | null; row: Record<string, unknown>; name: string }[] => {
      switch (entity) {
        case 'device':
          return [...ctx.index.device.values()].map((d) => ({ id: d.id, level_id: d.level_id, row: d as unknown as Record<string, unknown>, name: deviceLabel(ctx, d) }));
        case 'punch_item':
          return [...ctx.index.punchItem.values()].map((p) => ({ id: p.id, level_id: p.level_id, row: p as unknown as Record<string, unknown>, name: punchLabel(p) }));
        case 'missing_part':
          return [...ctx.index.missingPart.values()].map((m) => ({ id: m.id, level_id: m.level_id, row: m as unknown as Record<string, unknown>, name: `Part #${m.number ?? 'NEW'}` }));
        case 'cable_end':
          return [...ctx.index.cableEnd.values()].map((e) => ({ id: e.id, level_id: subjectOfEnd(ctx, e).level_id ?? null, row: e as unknown as Record<string, unknown>, name: endLabel(ctx, e) }));
      }
    };
    // Old spellings (a variant row points at its canonical value).
    for (const spec of VOCAB_FIELDS) {
      const variants = new Map<string, string>();
      for (const v of vocab) {
        if (v.list !== spec.list || !v.canonical_of_id) continue;
        const canonical = byId.get(v.canonical_of_id);
        if (canonical && canonical.value !== v.value) variants.set(v.value, canonical.value);
      }
      if (!variants.size) continue;
      for (const r of recordsOf(spec.entity)) {
        const value = str(r.row[spec.field]);
        if (!value) continue;
        for (const part of phrases(value, !!spec.phrases)) {
          const to = variants.get(part);
          if (to === undefined) continue;
          seen.add(`${r.id}|${spec.field}`);
          ctx.find({
            subject: { entity_kind: spec.entity, entity_id: r.id, level_id: r.level_id },
            discriminator: `${spec.field}=${part}`,
            fix: { field: spec.field, from: part, to },
            message: `${r.name}: ${spec.label} "${part}" is an old spelling of "${to}"`,
          });
        }
      }
    }
    // Device category outside the list: CLAUDE.md §3 (the D196 eleven), the master's own
    // spellings (D1 — old spellings once the vocabulary says so, caught above) and the app
    // library's `category` entries (one list for every project, T196).
    const categories = new Set<string>([
      ...DEVICE_CATEGORIES,
      ...Object.keys(MASTER_CATEGORY_RENAME),
      ...vocab.filter((v) => v.list === 'category' && !v.canonical_of_id).map((v) => v.value),
    ]);
    for (const d of ctx.index.device.values()) {
      const c = str(d.category);
      if (!c || categories.has(c) || seen.has(`${d.id}|category`)) continue;
      ctx.find({
        subject: subjectOfDevice(d),
        discriminator: `category=${c}`,
        fix: { field: 'category', from: c, to: null },
        message: `${deviceLabel(ctx, d)}: Category "${c}" is not in the vocabulary`,
      });
    }
    // Cable code outside the master's codes.
    for (const cable of ctx.index.cable.values()) {
      const code = str(cable.cable);
      if (code && Object.prototype.hasOwnProperty.call(ctx.param('R3', 'signal'), code)) continue; // the project's codes (T102)
      const ends = (ctx.index.endsByCable.get(cable.id) ?? []).slice().sort((a, b) => a.side.localeCompare(b.side));
      const end = ends[0];
      const where = end ? `${endLabel(ctx, end)}: ` : '';
      ctx.find({
        subject: { entity_kind: 'cable', entity_id: cable.id, level_id: end ? (subjectOfEnd(ctx, end).level_id ?? null) : null },
        discriminator: `cable=${code ?? ''}`,
        ...(code ? { fix: { field: 'cable', from: code, to: null } } : {}),
        message: code ? `${where}Cable code "${code}" is not in the vocabulary` : `${where}Cable has no code`,
      });
    }
  },
};

/**
 * A device whose category is not its type's (T144, D232): set from the type when it was placed,
 * then the type was regrouped (the ERn enclosures moved from Equipment to Equipment Panels), or
 * the device's was changed by hand. Old master spellings compare as their canonical value
 * (`lint.vocab` flags those). Fix all via ruling renames the device's to the type's.
 */
export const LintTypeCategory: Rule = {
  id: 'lint.type_category',
  title: 'Category differs from its type',
  text: 'A device\'s category is its library type\'s (D232): a device whose category differs from its type\'s (old master spellings read as their canonical value) is flagged with the type\'s as the fix.',
  run(ctx) {
    for (const d of ctx.index.device.values()) {
      const own = str(d.category);
      const type = typeOfDevice(ctx, d);
      const theirs = str(type?.category);
      if (!own || !theirs || canonicalCategory(own) === canonicalCategory(theirs)) continue;
      ctx.find({
        subject: subjectOfDevice(d),
        discriminator: `category=${own}`,
        fix: { field: 'category', from: own, to: theirs },
        message: `${deviceLabel(ctx, d)}: type ${type!.model} says ${theirs}, device says ${own}`,
      });
    }
  },
};

/**
 * A device whose type left the library (T197, D292 (6)): its `library_type_id` names a type that
 * was deleted or rejected — in the Library, on any iPad, since every project reads the one
 * library. The device keeps the link (never a silent change); a person restores or reopens the
 * type in the Library, or adds the device again with another type. A link to a type this iPad has
 * not pulled yet is not judged.
 */
export const LintTypeGone: Rule = {
  id: 'lint.type_gone',
  title: 'Device of a deleted or rejected type',
  text: 'A device\'s library type is live and not rejected (D292 (6)): a device linked to a type deleted from or rejected in the library is flagged; the link is never changed by itself.',
  run(ctx) {
    const all = new Map(ctx.snap.libraryTypes.map((t) => [t.id, t] as const));
    for (const d of ctx.index.device.values()) {
      const t = d.library_type_id ? all.get(d.library_type_id) : undefined;
      if (!t) continue;
      const how = t.deleted_at != null ? 'deleted from' : t.state === 'rejected' ? 'rejected in' : null;
      if (!how) continue;
      ctx.find({ subject: subjectOfDevice(d), message: `${deviceLabel(ctx, d)}: type ${t.model} was ${how} the library` });
    }
  },
};

// ------------------------------------------------------------------ cables

/** A device, a placeholder, or a draft device not placed yet (D235; R5: far-end items wait). */
function hasEndpoint(e: CableEndRow): boolean {
  return !!(e.device_id || e.placeholder_id || e.draft_device_id);
}

export const LintFarEnd: Rule = {
  id: 'lint.far_end',
  title: 'Cable with missing far end',
  text: 'A cable has two ends, each a device or a placeholder (D26), or a draft device not placed yet (D235); a cable with one end, or an end naming none, is flagged on the end that has one.',
  run(ctx) {
    for (const cable of ctx.index.cable.values()) {
      const ends = (ctx.index.endsByCable.get(cable.id) ?? []).slice().sort((a, b) => a.side.localeCompare(b.side));
      if (!ends.length) continue;
      const anchored = ends.find(hasEndpoint) ?? ends[0]!;
      const word = signal(ctx, cable.cable);
      if (ends.length < 2) {
        ctx.find({ subject: subjectOfEnd(ctx, anchored), message: `${endLabel(ctx, anchored)}: ${word} cable has no far end` });
        continue;
      }
      const missing = ends.filter((e) => !hasEndpoint(e));
      if (!missing.length) continue;
      const text = missing.length === 2 ? 'neither end names a device or placeholder' : `the far end${str(missing[0]!.from_text) ? ` "${str(missing[0]!.from_text)}"` : ''} names no device or placeholder`;
      ctx.find({ subject: subjectOfEnd(ctx, anchored), message: `${endLabel(ctx, anchored)}: ${word} cable, ${text}` });
    }
  },
};

/** The statuses that say a feed's wire is there to be read at its panel (T205, D307). */
const FED_STATUSES: readonly (string | null)[] = ['Complete', 'Installed, untested', 'Issue'];

/**
 * A power feed records where it is fed from (T205, D300 (5), D307): a feed (`takesFedFrom` — a
 * `<n>V` code, not a panel's load circuit to Fixtures) whose device end was surveyed **on an
 * iPad** (`surveyed_at`: a status tapped; the seed import's statuses carry none, so the master's
 * feeds are not flagged) with the wire there, and whose Fed from is empty. Raised on that end
 * (`fedFromEnd`); no punch item, no fix: a person types it on the connection.
 */
export const LintFedFrom: Rule = {
  id: 'lint.fed_from',
  title: 'Power feed without Fed from',
  text: 'A power feed records where it is fed from (D307): a feed (`120V`, `277V`, `208V`; not a panel\'s load circuit to Fixtures) whose device end was surveyed on an iPad as `Complete`, `Installed, untested` or `Issue` and whose Fed from is empty is flagged on that end. No punch item.',
  run(ctx) {
    for (const cable of ctx.index.cable.values()) {
      if (str(cable.fed_from)) continue;
      const ends = ctx.index.endsByCable.get(cable.id) ?? [];
      const kinds = ends.map((e) => (e.placeholder_id ? ctx.index.placeholder.get(e.placeholder_id)?.kind : null));
      if (!takesFedFrom(cable.cable, kinds)) continue;
      const end = fedFromEnd(ends);
      if (!end?.device_id || end.surveyed_at == null || !FED_STATUSES.includes(end.status)) continue;
      ctx.find({ subject: subjectOfEnd(ctx, end), message: `${endLabel(ctx, end)}: ${cable.cable} feed has no Fed from` });
    }
  },
};

const RUN_STATUSES: readonly (string | null)[] = ['Complete', 'Installed, untested'];

export const LintEndStatus: Rule = {
  id: 'lint.end_status',
  title: 'Cable ends with incompatible statuses',
  text: 'A wire is either run or not: one end `Not installed` while the other is `Complete` or `Installed, untested` is flagged on the `Not installed` end.',
  run(ctx) {
    for (const e of ctx.index.cableEnd.values()) {
      if (e.status !== 'Not installed') continue;
      const other = ctx.index.otherEnd(e);
      if (!other || !RUN_STATUSES.includes(other.status)) continue;
      ctx.find({ subject: subjectOfEnd(ctx, e), message: `${endLabel(ctx, e)}: Not installed here, ${other.status} at the other end (${endLabel(ctx, other)})` });
    }
  },
};

// ------------------------------------------------------------------ duplicates

function duplicates(ctx: RuleContext, key: (d: DeviceRow) => string | null): Map<string, DeviceRow[]> {
  const out = new Map<string, DeviceRow[]>();
  for (const d of ctx.index.device.values()) {
    const k = key(d);
    if (!k) continue;
    const list = out.get(k);
    if (list) list.push(d);
    else out.set(k, [d]);
  }
  for (const [k, list] of out) if (list.length < 2) out.delete(k);
  return out;
}

function others(ctx: RuleContext, list: readonly DeviceRow[], d: DeviceRow): string {
  return list
    .filter((x) => x.id !== d.id)
    .map((x) => deviceLabel(ctx, x))
    .sort(compareIds)
    .join(', ');
}

export const LintNeuronDup: Rule = {
  id: 'lint.neuron_dup',
  title: 'Duplicate Neuron ID',
  text: 'A Neuron ID belongs to one device; the same ID on several devices of the project is flagged on each.',
  run(ctx) {
    for (const list of duplicates(ctx, (d) => str(d.neuron_id)?.toUpperCase() ?? null).values()) {
      for (const d of list) ctx.find({ subject: subjectOfDevice(d), message: `${deviceLabel(ctx, d)}: Neuron ID ${str(d.neuron_id)} is also on ${others(ctx, list, d)}` });
    }
  },
};

/** A duplicate IP address is a lint like a duplicate Neuron ID (T146, D247); a duplicate DMX address is not — two devices may share one. */
export const LintIpDup: Rule = {
  id: 'lint.ip_dup',
  title: 'Duplicate IP address',
  text: 'An IP address belongs to one device; the same address on several devices of the project is flagged on each. DMX addresses may repeat.',
  run(ctx) {
    for (const list of duplicates(ctx, (d) => str(d.ip_address)).values()) {
      for (const d of list) ctx.find({ subject: subjectOfDevice(d), message: `${deviceLabel(ctx, d)}: ${ADDRESS_LABEL.ip} ${str(d.ip_address)} is also on ${others(ctx, list, d)}` });
    }
  },
};

export const LintIdDup: Rule = {
  id: 'lint.id_dup',
  title: 'Duplicate device ID',
  text: 'Device IDs are unique per project (D25, D88); the same ID on several live devices is flagged on each.',
  run(ctx) {
    for (const list of duplicates(ctx, (d) => str(d.display_id)).values()) {
      for (const d of list) ctx.find({ subject: subjectOfDevice(d), message: `${deviceLabel(ctx, d)}: ID also used by ${list.length - 1} other device${list.length === 2 ? '' : 's'}` });
    }
  },
};

// ------------------------------------------------------------------ links, pins, locks

/** Punch items and parts (by their sources) still on an end of a deleted cable (its ends are not in the index). */
function deletedCableLinks(ctx: RuleContext): void {
  const goneCables = new Map(ctx.snap.cables.filter((c) => c.deleted_at != null).map((c) => [c.id, c] as const));
  if (!goneCables.size) return;
  const goneEnds = new Map<string, string>();
  for (const e of ctx.snap.cableEnds) {
    const c = goneCables.get(e.cable_id);
    if (c) goneEnds.set(e.id, `${e.display_id ?? 'NEW'}${c.cable ? ` (${c.cable})` : ''}`);
  }
  const gone = (id: string | null) => (id ? goneEnds.get(id) : undefined);
  for (const p of ctx.index.punchItem.values()) {
    const end = gone(p.cable_end_id);
    if (end) ctx.find({ subject: { entity_kind: 'punch_item', entity_id: p.id, level_id: p.level_id }, message: `${punchLabel(p)}: linked to deleted connection ${end}` });
  }
  for (const m of ctx.index.missingPart.values()) {
    const end = (ctx.index.sourcesByPart.get(m.id) ?? []).map((src) => (src.target_kind === 'cable_end' ? gone(src.target_id) : undefined)).find(Boolean);
    if (end) ctx.find({ subject: { entity_kind: 'missing_part', entity_id: m.id, level_id: m.level_id }, message: `Part #${m.number ?? 'NEW'}${m.part ? ` "${m.part}"` : ''}: linked to deleted connection ${end}` });
  }
}

export const LintDeletedLink: Rule = {
  id: 'lint.deleted_link',
  title: 'Linked to a deleted device or connection',
  text: 'A punch item, missing part, connection end or photo that still points at a deleted device, and a punch item or missing part on an end of a deleted connection (T138), is flagged: relink it or delete it.',
  run(ctx) {
    deletedCableLinks(ctx);
    const deleted = new Map(ctx.snap.devices.filter((d) => d.deleted_at != null).map((d) => [d.id, d] as const));
    if (!deleted.size) return;
    const gone = (id: string | null) => (id ? deleted.get(id) : undefined);
    const label = (d: DeviceRow) => deviceLabel(ctx, d);
    for (const p of ctx.index.punchItem.values()) {
      const d = gone(p.device_id);
      if (d) ctx.find({ subject: { entity_kind: 'punch_item', entity_id: p.id, level_id: p.level_id }, message: `${punchLabel(p)}: linked to deleted device ${label(d)}` });
    }
    for (const m of ctx.index.missingPart.values()) {
      const d = gone(m.device_id);
      if (d) ctx.find({ subject: { entity_kind: 'missing_part', entity_id: m.id, level_id: m.level_id }, message: `Part #${m.number ?? 'NEW'}${m.part ? ` "${m.part}"` : ''}: linked to deleted device ${label(d)}` });
    }
    for (const e of ctx.index.cableEnd.values()) {
      const d = gone(e.device_id);
      if (d) ctx.find({ subject: subjectOfEnd(ctx, e), message: `${e.display_id ?? `${signal(ctx, cableOf(ctx, e)?.cable)} end`}: endpoint is deleted device ${label(d)}` });
    }
    for (const ph of ctx.snap.photos ?? []) {
      if (ph.deleted_at != null) continue;
      const d = gone(ph.device_id);
      if (d) ctx.find({ subject: { entity_kind: 'photo', entity_id: ph.id, level_id: ph.level_id }, message: `Photo #${ph.number ?? 'NEW'}: linked to deleted device ${label(d)}` });
    }
  },
};

export const LintPin: Rule = {
  id: 'lint.pin_sheet',
  title: 'Pin outside the sheet',
  text: 'A pin lies on its sheet (sheet coordinates, PDF points from the CropBox top-left); one outside the sheet, or on a deleted sheet, is flagged.',
  run(ctx) {
    const deletedSheets = new Set((ctx.snap.sheets ?? []).filter((s) => s.deleted_at != null).map((s) => s.id));
    for (const d of ctx.index.device.values()) {
      const pin = d.pin;
      if (!pin || typeof pin.x !== 'number' || typeof pin.y !== 'number' || !pin.sheet) continue;
      if (deletedSheets.has(pin.sheet) && !ctx.index.sheet.has(pin.sheet)) {
        ctx.find({ subject: subjectOfDevice(d), message: `${deviceLabel(ctx, d)}: pin is on a deleted sheet` });
        continue;
      }
      const sheet = ctx.index.sheet.get(pin.sheet);
      if (!sheet || sheet.width_pt == null || sheet.height_pt == null) continue;
      if (pin.x < 0 || pin.y < 0 || pin.x > sheet.width_pt || pin.y > sheet.height_pt) {
        ctx.find({ subject: subjectOfDevice(d), message: `${deviceLabel(ctx, d)}: pin outside the sheet` });
      }
    }
  },
};

export const LintLockedDrafts: Rule = {
  id: 'lint.locked_drafts',
  title: 'Level locked with unreviewed drafts',
  text: 'A level\'s baseline is locked once its drafts are reviewed (PLAN §5 Setup); a locked level that still has unreviewed device or cable drafts is flagged.',
  run(ctx) {
    const byLevel = new Map<string, number>();
    for (const dr of ctx.snap.drafts ?? []) {
      if (dr.deleted_at != null || dr.state !== 'proposed') continue;
      // a cross-floor cable draft is one to review on its far end's level too (T211)
      const at = new Set([dr.level_id, dr.to_level_id].filter((x): x is string => !!x));
      for (const id of at) byLevel.set(id, (byLevel.get(id) ?? 0) + 1);
    }
    for (const level of ctx.index.level.values()) {
      if (level.state !== 'baseline_locked') continue;
      const n = byLevel.get(level.id) ?? 0;
      if (n) ctx.find({ subject: { entity_kind: 'level', entity_id: level.id, level_id: level.id }, message: `Level ${level.level} is locked with ${n} unreviewed draft${n === 1 ? '' : 's'}` });
    }
  },
};

// ------------------------------------------------------------------ accessory groups (T113)

const accKey = (s: string) => s.replace(/\s+/g, '').toUpperCase();

/** `needs 2`, `needs at least 1`, `needs 0 to 1`. */
function groupRange(min: number, max: number | null): string {
  if (max === null) return `needs at least ${min}`;
  return min === max ? `needs ${min}` : `needs ${min} to ${max}`;
}

/**
 * The accessory slots of the device's **accepted** type (D197 (4), D202) against what was found:
 * a `group` ("one of these back boxes", "two ERn modules") whose members were found fewer than its
 * min or more than its max, and one model found more than its `max_quantity`. A group is checked
 * once one of its members has been counted (found set); members not counted add nothing. The
 * per-model found < expected stays `Acc` (D52).
 */
export const LintAccessoryGroup: Rule = {
  id: 'lint.accessory_group',
  title: 'Accessory group out of range',
  text: 'An accepted type\'s accessory groups (one of these back boxes, two ERn modules) are found within their min and max, and no model more than its max quantity (D197 (4), D202).',
  run(ctx) {
    for (const d of ctx.index.device.values()) {
      const type = typeOfDevice(ctx, d);
      if (!type || type.state !== 'accepted') continue;
      const slots = parseLibraryAccessories(type.optional_accessories);
      if (!slots.length) continue;
      const counted = new Map<string, number>();
      for (const a of ctx.index.accessoriesByDevice.get(d.id) ?? []) {
        if (a.found_qty == null || !a.model) continue;
        const k = accKey(a.model);
        counted.set(k, (counted.get(k) ?? 0) + a.found_qty);
      }
      if (!counted.size) continue;
      const label = deviceLabel(ctx, d);
      const groups = new Map<string, { group: NonNullable<LibraryAccessory['group']>; members: string[] }>();
      const maxSeen = new Set<string>();
      for (const s of slots) {
        const k = accKey(s.model);
        const n = counted.get(k);
        if (s.max_quantity != null && n !== undefined && n > s.max_quantity && !maxSeen.has(k)) {
          maxSeen.add(k);
          ctx.find({ subject: subjectOfDevice(d), discriminator: `max:${k}`, message: `${label}: ${s.model} found ${n}, at most ${s.max_quantity}` });
        }
        if (!s.group) continue;
        const gk = JSON.stringify([s.group.label, s.group.min, s.group.max]);
        const g = groups.get(gk) ?? { group: s.group, members: [] };
        if (!g.members.some((m) => accKey(m) === k)) g.members.push(s.model);
        groups.set(gk, g);
      }
      for (const { group, members } of groups.values()) {
        const keys = members.map(accKey);
        if (!keys.some((k) => counted.has(k))) continue;
        const n = keys.reduce((sum, k) => sum + (counted.get(k) ?? 0), 0);
        if (n >= group.min && (group.max === null || n <= group.max)) continue;
        ctx.find({
          subject: subjectOfDevice(d),
          discriminator: `group:${group.label}`,
          message: `${label}: ${group.label} found ${n}, ${groupRange(group.min, group.max)} (${members.join(', ')})`,
        });
      }
    }
  },
};

export const LINT_RULES: readonly Rule[] = [
  LintCableNeedsAccessory,
  LintOwner,
  LintNeuronItem,
  LintVocab,
  LintTypeCategory,
  LintTypeGone,
  LintFarEnd,
  LintFedFrom,
  LintEndStatus,
  LintNeuronDup,
  LintIpDup,
  LintIdDup,
  LintDeletedLink,
  LintPin,
  LintLockedDrafts,
  LintAccessoryGroup,
];
