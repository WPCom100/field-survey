/**
 * The PLAN §6.3 lint checks (T36): one test per check over hand-built snapshots, the check
 * catalogue the lint view groups by, the ruling hand-off, and Dismiss / Reopen over a store with
 * a dismissal reopening when its facts change (D178).
 */

import { Editor, Store, uuidv7, type EditContext } from '@field-survey/core';
import { BetterSqliteDriver } from '@field-survey/core/node';
import { describe, expect, it } from 'vitest';

import { RuleEngine } from '../engine';
import { evaluate } from '../evaluate';
import { LINT_CHECKS, checkOf, rulingSeeds } from '../lints';
import type { Rule } from '../rule';
import type { FindingRow } from '../snapshot';
import { Build } from '../testing/build';
import { RULES } from './index';
import {
  LintAccessoryGroup,
  LintCableNeedsAccessory,
  LintDeletedLink,
  LintEndStatus,
  LintFarEnd,
  LintFedFrom,
  LintIdDup,
  LintIpDup,
  LintLockedDrafts,
  LintNeuronDup,
  LintNeuronItem,
  LintOwner,
  LintPin,
  LintTypeCategory,
  LintTypeGone,
  LintVocab,
  LINT_RULES,
} from './lint';

const NOW = '2026-10-15T12:00:00.000Z';
const found = (b: Build, rules: readonly Rule[]) => evaluate(b.snap, rules, undefined, { now: NOW }).findings.map((f) => [f.lint_id, f.subject.entity_id, f.message]);

describe('library cable lints (T199: no check by role; a cable needs the accessory that gives it, D288 (4))', () => {
  it('a relay panel, an NSPS and a rack with no cables raise nothing; a cable only an absent accessory would give is flagged on the device', () => {
    const b = new Build();
    const l = b.level('06M');
    b.device(l, 'NSPS', { display_id: '06M-04' });
    b.device(l, 'Equipment rack', { display_id: '06M-05' });
    const plain = b.device(l, 'Relay panel', { display_id: '06M-01' });
    b.cable('0-10V', { device: plain }, null, { single_row: true }); // no type: nothing says what it takes
    expect(found(b, RULES.filter((r) => r.id.startsWith('lint.')))).toEqual([['lint.far_end', expect.any(String), expect.stringContaining('no far end')]]);
    b.libraryType('ERP-FT-LVD', 'Power Distribution', { default_cables: [{ code: '0-10V', single_row: true, qty: 24 }] });
    b.libraryType('ERP-FT-CI', 'Power Distribution', { state: 'draft', optional_cables: [{ code: '0-10V' }, { code: 'UV' }] });
    const type = b.libraryType('ERP24-FT', 'Power Distribution', {
      state: 'draft', // the type's slots say what could give the cable, in any state but rejected
      default_cables: [{ code: 'X' }],
      optional_accessories: [{ model: 'ERP-FT-LVD', expected_qty: null }, { model: 'ERP-FT-CI', expected_qty: null }, { model: 'Not in the library', expected_qty: null }],
    });
    const panel = b.device(l, 'Power Distribution', { display_id: '06M-02', library_type_id: type.id });
    b.cable('X', { device: panel });
    b.cable('0-10V', { device: panel }, null, { single_row: true });
    b.cable('0-10V', { device: panel }, null, { single_row: true }); // one finding per code
    b.cable('UV', { device: panel });
    b.cable('F', { device: panel }); // no slot gives fiber: not this lint's business
    expect(found(b, [LintCableNeedsAccessory])).toEqual([
      ['lint.cable_needs_accessory', panel.id, '06M-02: 0-10V needs ERP-FT-LVD or ERP-FT-CI'],
      ['lint.cable_needs_accessory', panel.id, '06M-02: UV needs ERP-FT-CI'],
    ]);
    expect(checkOf('lint.cable_needs_accessory')).toMatchObject({ id: 'cable_needs_accessory', title: 'Cable needs an accessory the device does not carry' });
    // the accessory row, found or not, settles it: the card's is carried, so 0-10V is the device's
    b.accessory(panel, 'ERP-FT-LVD', null, 0);
    expect(found(b, [LintCableNeedsAccessory]).map((x) => x[2])).toEqual(['06M-02: UV needs ERP-FT-CI']);
    type.state = 'rejected';
    expect(found(b, [LintCableNeedsAccessory])).toEqual([]);
  });
});

describe('punch item lints', () => {
  it('flags an item without Owner', () => {
    const b = new Build();
    const l = b.level('03');
    const p = b.punch(l, { item: 'Replace wire nuts', owner: null });
    b.punch(l, { item: 'Owned', owner: 'EC' });
    expect(found(b, [LintOwner])).toEqual([['lint.item_owner', p.id, 'Punch #1 "Replace wire nuts": no Owner']]);
  });

  it('flags a floor missing its Neuron ID, IP address or DMX address item, and an item not sorted last (T146; per floor since T169)', () => {
    const b = new Build();
    const l06 = b.level('06', { numbering_group_id: 'g6' });
    const l06m = b.level('06M', { numbering_group_id: 'g6' });
    b.device(l06m, 'Station', { display_id: '06M-S1' }); // rides the Unison bus: Neuron ID
    const gw = b.device(l06m, 'Equipment', { display_id: '06M-03', device: 'RSN-DMX8-R' });
    b.cable('N', { device: gw }, null);
    b.cable('X', { device: gw }, null);
    const l03 = b.level('03');
    b.device(l03, 'Station', { display_id: '03-S1', neuron_id: '00A1' }); // every ID captured: no item needed
    const nsps = b.device(l03, 'NSPS', { display_id: '03-02' }); // hosts the bus, needs none (D185)
    b.cable('U', { device: nsps }, null);
    expect(found(b, [LintNeuronItem])).toEqual([
      ['lint.neuron_item', l06m.id, 'Level 06M: no "Missing all Device Neuron IDs" item'],
      ['lint.ip_item', l06m.id, 'Level 06M: no "Missing all Device IP addresses" item'],
      ['lint.dmx_item', l06m.id, 'Level 06M: no "Missing all Device DMX addresses" item'],
    ]);
    // an item on 06 is not 06M's (the floors of a shared group each have their own)
    b.punch(l06, { item: 'Missing all Device IP addresses', type: 'Information', sort_last: true });
    expect(found(b, [LintNeuronItem]).map((f) => f[0])).toEqual(['lint.neuron_item', 'lint.ip_item', 'lint.dmx_item']);
    // a one-level group's finding names the group, as its draft does (T34's subject)
    b.device(l03, 'Station', { display_id: '03-S2' });
    expect(found(b, [LintNeuronItem]).at(-1)).toEqual(['lint.neuron_item', l03.numbering_group_id, 'Level 03: no "Missing all Device Neuron IDs" item']);
    b.snap.devices.find((d) => d.display_id === '03-S2')!.neuron_id = '00A2';
    const item = b.punch(l06m, { item: 'Missing some Device Neuron IDs', type: 'Information', sort_last: false });
    b.punch(l06m, { item: 'Missing all Device IP addresses', type: 'Information', sort_last: true });
    b.punch(l06m, { item: 'Missing all Device DMX addresses', type: 'Information', sort_last: true });
    expect(found(b, [LintNeuronItem])).toEqual([['lint.neuron_item', item.id, 'Level 06M: "Missing some Device Neuron IDs" is not sorted last']]);
    item.sort_last = true;
    expect(found(b, [LintNeuronItem])).toEqual([]);
    expect(LintNeuronItem.lints).toEqual(['lint.neuron_item', 'lint.ip_item', 'lint.dmx_item']);
  });
});

describe('vocabulary lint', () => {
  it('flags an old spelling with its canonical value (as a fix), a category outside the list and a cable code outside the master\'s', () => {
    const b = new Build();
    const l = b.level('04');
    const station = b.device(l, 'Station', { display_id: '04-S3', notes: 'Run, not terminated; Empty box on wall' });
    const odd = b.device(l, 'Dimmer', { display_id: '04-07' });
    const ok = b.device(l, 'Station', { display_id: '04-S4', notes: 'Empty box on wall.' });
    const canonical = { id: 'v-1', project_id: b.snap.projectId, list: 'device_note', value: 'Empty box on wall.', canonical_of_id: null, deleted_at: null };
    const variant = { id: 'v-2', project_id: b.snap.projectId, list: 'device_note', value: 'Empty box on wall', canonical_of_id: 'v-1', deleted_at: null };
    b.snap.vocab.push(canonical, variant);
    const { cable } = b.cable('Z', { device: ok, display_id: 'C-04' }, null);
    const out = evaluate(b.snap, [LintVocab], undefined, { now: NOW });
    expect(out.findings.map((f) => [f.subject.entity_id, f.subject.discriminator, f.message])).toEqual([
      [station.id, 'notes=Empty box on wall', '04-S3: Notes "Empty box on wall" is an old spelling of "Empty box on wall."'],
      [odd.id, 'category=Dimmer', '04-07: Category "Dimmer" is not in the vocabulary'],
      [cable.id, 'cable=Z', 'C-04: Cable code "Z" is not in the vocabulary'],
    ]);
    expect(out.findings[0]!.subject.fix).toEqual({ field: 'notes', from: 'Empty box on wall', to: 'Empty box on wall.' });
    expect(out.findings[1]!.subject.fix).toEqual({ field: 'category', from: 'Dimmer', to: null });
    // the project's own category list widens the fixed one
    b.vocab('category', 'Dimmer');
    expect(found(b, [LintVocab]).map((f) => f[1])).toEqual([station.id, cable.id]);
  });
});

describe('cable lints', () => {
  it('flags a cable with one end, or a far end naming neither device nor placeholder, on the end that has one', () => {
    const b = new Build();
    const l = b.level('03');
    const panel = b.device(l, 'Relay panel', { display_id: '03-01' });
    const fixtures = b.placeholder('Fixtures', 'fixtures');
    const lonely = b.cable('X', { device: panel, display_id: 'C-01' }, null);
    const loose = b.cable('N', { device: panel, display_id: 'C-02' }, { from_text: 'UFMP4 #1, #2' });
    b.cable('0-10V', { device: panel, display_id: 'C-03' }, { placeholder: fixtures }, { single_row: true });
    // a far end that names a draft device not placed yet waits for it (D235, R5): not missing
    b.cable('N', { device: panel, display_id: 'C-04' }, { endpoint_kind: 'device', draft_device_id: 'draft-rack', level: b.level('06M'), from_text: 'Equipment rack' });
    expect(found(b, [LintFarEnd])).toEqual([
      ['lint.far_end', lonely.a.id, 'C-01: DMX cable has no far end'],
      ['lint.far_end', loose.a.id, 'C-02: network cable, the far end "UFMP4 #1, #2" names no device or placeholder'],
    ]);
  });

  it('flags ends that disagree on whether the wire is run (code mismatch cannot happen: one cable, one code)', () => {
    const b = new Build();
    const l = b.level('03');
    const a = b.device(l, 'Relay panel', { display_id: '03-01' });
    const c = b.device(l, 'Station', { display_id: '03-S1' });
    const bad = b.cable('X', { device: a, display_id: 'C-01', status: 'Not installed' }, { device: c, display_id: 'C-02', status: 'Installed, untested' });
    b.cable('N', { device: a, display_id: 'C-03', status: 'Not installed' }, { device: c, display_id: 'C-04', status: 'Issue' });
    expect(found(b, [LintEndStatus])).toEqual([['lint.end_status', bad.a.id, 'C-01: Not installed here, Installed, untested at the other end (C-02)']]);
  });

  it('flags a feed surveyed on an iPad with its wire there and no Fed from, on its device end (T205, D307)', () => {
    const b = new Build();
    const l = b.level('06M');
    const nsps = b.device(l, 'NSPS', { display_id: '06M-04' });
    const rack = b.device(l, 'Equipment rack', { display_id: '06M-05' });
    const ebdk = b.device(l, 'EBDK', { display_id: '06M-06' });
    const panel = b.device(l, 'Relay panel', { display_id: '06M-01' });
    const power = b.placeholder('120v Power', 'power');
    const power277 = b.placeholder('277v Power', 'power');
    const fixtures = b.placeholder('Fixtures', 'fixtures');
    const tapped = { surveyed_at: NOW, surveyed_by_id: 'u1', status_source: 'surveyed' as const };
    const single = { single_row: true };
    const empty = b.cable('120V', { device: nsps, display_id: 'C-01', status: 'Installed, untested', ...tapped }, { placeholder: power }, single);
    const issue = b.cable('277V', { device: rack, display_id: 'C-02', status: 'Issue', ...tapped }, { placeholder: power277 }, single);
    // filled in: nothing to say
    b.cable('120V', { device: ebdk, display_id: 'C-03', status: 'Complete', ...tapped }, { placeholder: power }, { ...single, fed_from: 'LP-2A / 14' });
    // the master's statuses came with the import, not from a tap: not flagged (TP-8 unchanged)
    b.cable('120V', { device: ebdk, display_id: 'C-04', status: 'Installed, untested', status_source: 'surveyed' }, { placeholder: power }, single);
    // no wire to read at the panel, or not reached
    b.cable('120V', { device: nsps, display_id: 'C-05', status: 'Not installed', ...tapped }, { placeholder: power }, single);
    b.cable('120V', { device: rack, display_id: 'C-06', status: 'No access', ...tapped }, { placeholder: power }, single);
    // a panel's load circuit to its fixtures is its own output (D221), and not a feed code at all
    b.cable('120V', { device: panel, display_id: 'C-07', status: 'Installed, untested', ...tapped }, { placeholder: fixtures }, single);
    b.cable('0-10V', { device: panel, display_id: 'C-08', status: 'Installed, untested', ...tapped }, { placeholder: fixtures }, single);
    expect(found(b, [LintFedFrom])).toEqual([
      ['lint.fed_from', empty.a.id, 'C-01: 120V feed has no Fed from'],
      ['lint.fed_from', issue.a.id, 'C-02: 277V feed has no Fed from'],
    ]);
    expect(checkOf('lint.fed_from')).toMatchObject({ id: 'fed_from', title: 'Power feed without Fed from' });
    // typed in: resolved
    empty.cable.fed_from = 'LP-2A / 14';
    expect(found(b, [LintFedFrom]).map((x) => x[2])).toEqual(['C-02: 277V feed has no Fed from']);
  });
});

describe('duplicates, links, pins, locks', () => {
  it('flags a Neuron ID or a device ID on two live devices, on each', () => {
    const b = new Build();
    const l = b.level('02');
    const x = b.device(l, 'Station', { display_id: '02-S1', neuron_id: '00a1b2' });
    const y = b.device(l, 'Station', { display_id: '02-S2', neuron_id: '00A1B2' });
    b.device(l, 'Station', { display_id: '02-S2', neuron_id: '00A1B2', deleted_at: '2026-10-01' }); // deleted: ignored
    const z = b.device(l, 'Station', { display_id: '02-S2' });
    expect(found(b, [LintNeuronDup, LintIdDup])).toEqual([
      ['lint.neuron_dup', x.id, '02-S1: Neuron ID 00a1b2 is also on 02-S2'],
      ['lint.neuron_dup', y.id, '02-S2: Neuron ID 00A1B2 is also on 02-S1'],
      ['lint.id_dup', y.id, '02-S2: ID also used by 1 other device'],
      ['lint.id_dup', z.id, '02-S2: ID also used by 1 other device'],
    ]);
  });

  it('flags an IP address on two live devices, on each; a DMX address may repeat (T146, D247)', () => {
    const b = new Build();
    const l = b.level('02');
    const x = b.device(l, 'Touchscreen', { display_id: '02-04', ip_address: '10.101.4.23', dmx_address: '1/001' });
    const y = b.device(l, 'Equipment', { display_id: '02-05', ip_address: '10.101.4.23', dmx_address: '1/001' });
    b.device(l, 'Equipment', { display_id: '02-06', ip_address: '10.101.4.23', deleted_at: '2026-10-01' }); // deleted: ignored
    b.device(l, 'Equipment', { display_id: '02-07', ip_address: '10.101.4.24' });
    expect(found(b, [LintIpDup])).toEqual([
      ['lint.ip_dup', x.id, '02-04: IP address 10.101.4.23 is also on 02-05'],
      ['lint.ip_dup', y.id, '02-05: IP address 10.101.4.23 is also on 02-04'],
    ]);
    expect(LINT_RULES.map((r) => r.id)).toContain('lint.ip_dup');
  });

  it('flags a punch item, part, end or photo still linked to a deleted device', () => {
    const b = new Build();
    const l = b.level('01');
    const gone = b.device(l, 'Station', { display_id: '01-S9', deleted_at: '2026-10-02' });
    const live = b.device(l, 'Relay panel', { display_id: '01-01' });
    const p = b.punch(l, { device_id: gone.id, item: 'Gain access' });
    const m = b.part(l, { device_id: gone.id, part: 'Backbox' });
    const { b: end } = b.cable('U', { device: live, display_id: 'C-01' }, { device: gone, display_id: 'C-02' });
    b.snap.photos.push({ id: 'photo-1', level_id: l.id, number: 4, device_id: gone.id, deleted_at: null });
    expect(found(b, [LintDeletedLink])).toEqual([
      ['lint.deleted_link', p.id, 'Punch #1 "Gain access": linked to deleted device 01-S9'],
      ['lint.deleted_link', m.id, 'Part #1 "Backbox": linked to deleted device 01-S9'],
      ['lint.deleted_link', end!.id, 'C-02: endpoint is deleted device 01-S9'],
      ['lint.deleted_link', 'photo-1', 'Photo #4: linked to deleted device 01-S9'],
    ]);
  });

  it('flags a punch item or part still on an end of a deleted connection (T138); the ends themselves are absent', () => {
    const b = new Build();
    const l = b.level('01');
    const panel = b.device(l, 'Relay panel', { display_id: '01-01' });
    const rack = b.device(l, 'Equipment rack', { display_id: '01-02' });
    const { a: end } = b.cable('X', { device: panel, display_id: 'C-01' }, { device: rack, display_id: 'C-02' }, { deleted_at: '2026-11-02' });
    const p = b.punch(l, { device_id: panel.id, cable_end_id: end.id, item: 'Run DMX to 01-02' });
    const m = b.part(l, { device_id: panel.id, part: 'DMX termination kit' }, [{ target_kind: 'cable_end', target_id: end.id }]);
    expect(found(b, [LintDeletedLink])).toEqual([
      ['lint.deleted_link', p.id, 'Punch #1 "Run DMX to 01-02": linked to deleted connection C-01 (X)'],
      ['lint.deleted_link', m.id, 'Part #1 "DMX termination kit": linked to deleted connection C-01 (X)'],
    ]);
    // nothing reads the ends of the deleted cable: no far-end or end-status lint on them
    expect(found(b, LINT_RULES).filter(([, id]) => id === end.id)).toEqual([]);
  });

  it('flags a pin outside its sheet or on a deleted sheet', () => {
    const b = new Build();
    const l = b.level('06M');
    b.snap.sheets.push({ id: 'sheet-1', level_id: l.id, width_pt: 2592, height_pt: 1728, deleted_at: null });
    b.snap.sheets.push({ id: 'sheet-0', level_id: l.id, width_pt: 2592, height_pt: 1728, deleted_at: '2026-10-01' });
    b.device(l, 'Station', { display_id: '06M-S1', pin: { sheet: 'sheet-1', x: 100, y: 100 } });
    const out = b.device(l, 'Station', { display_id: '06M-S2', pin: { sheet: 'sheet-1', x: 2600, y: 100 } });
    const old = b.device(l, 'Station', { display_id: '06M-S3', pin: { sheet: 'sheet-0', x: 10, y: 10 } });
    expect(found(b, [LintPin])).toEqual([
      ['lint.pin_sheet', out.id, '06M-S2: pin outside the sheet'],
      ['lint.pin_sheet', old.id, '06M-S3: pin is on a deleted sheet'],
    ]);
  });

  it('flags a locked level that still has unreviewed drafts', () => {
    const b = new Build();
    const locked = b.level('B2', { state: 'baseline_locked', baseline_locked_at: '2026-10-10' });
    const open = b.level('B1');
    b.snap.drafts.push(
      { id: 'dd-1', kind: 'device', level_id: locked.id, state: 'proposed', deleted_at: null },
      { id: 'dc-1', kind: 'cable', level_id: locked.id, state: 'proposed', deleted_at: null },
      { id: 'dd-2', kind: 'device', level_id: locked.id, state: 'accepted', deleted_at: null },
      { id: 'dd-3', kind: 'device', level_id: open.id, state: 'proposed', deleted_at: null },
    );
    expect(found(b, [LintLockedDrafts])).toEqual([['lint.locked_drafts', locked.id, 'Level B2 is locked with 2 unreviewed drafts']]);
  });

  it('counts a cross-floor cable draft on its far end\'s level too (T211)', () => {
    const b = new Build();
    const b2 = b.level('B2', { state: 'baseline_locked', baseline_locked_at: '2026-10-10' });
    const b1 = b.level('B1', { state: 'baseline_locked', baseline_locked_at: '2026-10-10' });
    // the DMX run from B1's relay panel down to B2's: one draft, on B1, its far end on B2
    b.snap.drafts.push({ id: 'dc-1', kind: 'cable', level_id: b1.id, to_level_id: b2.id, state: 'proposed', deleted_at: null });
    b.snap.drafts.push({ id: 'dc-2', kind: 'cable', level_id: b1.id, to_level_id: b1.id, state: 'proposed', deleted_at: null });
    expect(found(b, [LintLockedDrafts]).sort()).toEqual(
      [
        ['lint.locked_drafts', b1.id, 'Level B1 is locked with 2 unreviewed drafts'],
        ['lint.locked_drafts', b2.id, 'Level B2 is locked with 1 unreviewed draft'],
      ].sort(),
    );
  });
});

describe('accessory groups and max quantities (T113, D197 (4), D202)', () => {
  const ern = [
    { model: 'P-ACP-E Mk2', expected_qty: 1, max_quantity: 1, group: { label: 'ERn Modules', min: 2, max: 2 } },
    { model: 'ERn-BM', expected_qty: null, max_quantity: 2, group: { label: 'ERn Modules', min: 2, max: 2 } },
    { model: 'ERn-Net', expected_qty: null, max_quantity: 1, group: { label: 'ERn Accessories', min: 0, max: 1 } },
    { model: 'ERn-DMX', expected_qty: null, max_quantity: 1, group: { label: 'ERn Accessories', min: 0, max: 1 } },
    { model: 'URTO Mk2', expected_qty: null, max_quantity: 1 },
  ];

  it('flags a group found under its min or over its max, naming the label and the members, and a model over its max quantity', () => {
    const b = new Build();
    const l = b.level('06M');
    const type = b.libraryType('ERn2', 'Equipment Rack', { optional_accessories: ern });
    const rack = b.device(l, 'Equipment Rack', { display_id: '06M-05', library_type_id: type.id });
    b.accessory(rack, 'P-ACP-E Mk2', 1, 1);
    b.accessory(rack, 'ERn-Net', null, 1);
    b.accessory(rack, 'ern-DMX ', null, 1); // matched without spaces or case
    b.accessory(rack, 'URTO Mk2', null, 2);
    expect(found(b, [LintAccessoryGroup])).toEqual([
      ['lint.accessory_group', rack.id, '06M-05: URTO Mk2 found 2, at most 1'],
      ['lint.accessory_group', rack.id, '06M-05: ERn Modules found 1, needs 2 (P-ACP-E Mk2, ERn-BM)'],
      ['lint.accessory_group', rack.id, '06M-05: ERn Accessories found 2, needs 0 to 1 (ERn-Net, ERn-DMX)'],
    ]);
  });

  it('is quiet when the groups are in range, before anything is counted, and on a draft or no type', () => {
    const b = new Build();
    const l = b.level('06M');
    const type = b.libraryType('ERn2', 'Equipment Rack', { optional_accessories: ern });
    const ok = b.device(l, 'Equipment Rack', { display_id: '06M-05', library_type_id: type.id });
    b.accessory(ok, 'P-ACP-E Mk2', 1, 1);
    b.accessory(ok, 'ERn-BM', null, 1);
    b.accessory(ok, 'URTO Mk2', null, 1);
    const uncounted = b.device(l, 'Equipment Rack', { display_id: '06M-06', library_type_id: type.id });
    b.accessory(uncounted, 'P-ACP-E Mk2', 1, null);
    const draft = b.libraryType('P-TS7-E', 'Touchscreen', {
      state: 'draft',
      optional_accessories: [
        { model: 'P-BB-1', expected_qty: null, max_quantity: 1, group: { label: 'backbox accessory', min: 1, max: 1 } },
        { model: 'P-BB-2', expected_qty: null, max_quantity: 1, group: { label: 'backbox accessory', min: 1, max: 1 } },
      ],
    });
    const ts = b.device(l, 'Touchscreen', { display_id: '06M-07', library_type_id: draft.id });
    b.accessory(ts, 'P-BB-1', null, 1);
    b.accessory(ts, 'P-BB-2', null, 1);
    const none = b.device(l, 'Equipment Rack', { display_id: '06M-08' });
    b.accessory(none, 'URTO Mk2', null, 5);
    expect(found(b, [LintAccessoryGroup])).toEqual([]);
    // accepting the touchscreen type raises its back-box group: one of these, two found
    draft.state = 'accepted';
    expect(found(b, [LintAccessoryGroup])).toEqual([['lint.accessory_group', ts.id, '06M-07: backbox accessory found 2, needs 1 (P-BB-1, P-BB-2)']]);
  });

  it('reads a group with no max as "at least", and the D52 NSPS power supply stays the Acc finding', () => {
    const b = new Build();
    const l = b.level('06M');
    const type = b.libraryType('P-NSPS-D-KIT', 'Equipment', {
      role: 'nsps',
      optional_accessories: [
        { model: 'P-NSPS-D Power Supply', expected_qty: 1 },
        { model: 'Wago', expected_qty: null, group: { label: 'Connectors', min: 2, max: null } },
      ],
    });
    const nsps = b.device(l, 'Equipment', { display_id: '06M-04', library_type_id: type.id });
    b.accessory(nsps, 'P-NSPS-D Power Supply', 1, 0);
    b.accessory(nsps, 'Wago', null, 1);
    const all = evaluate(b.snap, RULES, undefined, { now: NOW }).findings.filter((f) => f.lint_id === 'Acc' || f.lint_id === 'lint.accessory_group');
    expect(all.map((f) => [f.lint_id, f.message])).toEqual([
      ['Acc', 'P-NSPS-D Power Supply: found 0 of 1'],
      ['lint.accessory_group', '06M-04: Connectors found 1, needs at least 2 (Wago)'],
    ]);
  });
});

describe('the lint view catalogue (Phase 3 §9)', () => {
  it('lists every lint the registry can raise under a PLAN §6.3 check, each once', () => {
    const raised = RULES.flatMap((r) => r.lints ?? [r.id]).filter((id) => !['R2c', 'R2d', 'R2e', 'R2f', 'R2g', 'R3a', 'R3b', 'R3c', 'R4b', 'E5', 'ruling'].includes(id));
    for (const id of raised) expect(checkOf(id).id, id).not.toMatch(/^other:/);
    const all = LINT_CHECKS.flatMap((c) => c.lints);
    expect(new Set(all).size).toBe(all.length);
    expect(LINT_RULES.every((r) => RULES.includes(r))).toBe(true);
    expect(checkOf('import.endpoint').title).toBe('Import');
  });

  it('groups vocabulary findings into one ruling seed per value: a rename when the canonical is known, else a set', () => {
    const seeds = rulingSeeds([
      { findingId: 'f1', lintId: 'lint.vocab', entityKind: 'device', entityId: 'd1', levelId: 'L3', fix: { field: 'notes', from: 'Empty box on wall', to: 'Empty box on wall.' } },
      { findingId: 'f2', lintId: 'lint.vocab', entityKind: 'device', entityId: 'd2', levelId: 'L4', fix: { field: 'notes', from: 'Empty box on wall', to: 'Empty box on wall.' } },
      { findingId: 'f3', lintId: 'R3f', entityKind: 'punch_item', entityId: 'p1', levelId: 'L3', fix: null, value: 'Pull missing DMX cable' },
      { findingId: 'f4', lintId: 'R1.no_item', entityKind: 'device', entityId: 'd3', levelId: 'L3', fix: null },
    ]);
    expect(seeds).toEqual([
      { entity: 'device', field: 'notes', action: 'rename', from: 'Empty box on wall', to: 'Empty box on wall.', recordIds: ['d1', 'd2'], levelIds: ['L3', 'L4'], findingIds: ['f1', 'f2'], text: 'Rename "Empty box on wall" to "Empty box on wall."' },
      { entity: 'punch_item', field: 'item', action: 'set', from: 'Pull missing DMX cable', to: null, recordIds: ['p1'], levelIds: ['L3'], findingIds: ['f3'], text: 'Replace "Pull missing DMX cable"' },
    ]);
  });
});

describe('Dismiss with a reason, over a store (D178)', () => {
  const PROJECT = uuidv7();
  const ME = uuidv7();
  const CTX: EditContext = { change_type: 'Field survey', reason: 'test' };

  it('dismisses with a reason, stays dismissed while the facts hold, reopens when they change; Reopen undoes a dismissal', async () => {
    let clock = 1_760_500_000_000;
    const now = () => new Date((clock += 1000)).toISOString();
    const store = await Store.open(new BetterSqliteDriver(), { installId: uuidv7(), search: 'like' });
    const editor = new Editor(store, { projectId: PROJECT, userId: ME, now });
    const level = uuidv7();
    const a = uuidv7();
    const c = uuidv7();
    await editor.group({ change_type: 'Master edit', reason: 'seed' }, async (g) => {
      await g.create('project', { id: PROJECT, name: 'T' });
      await g.create('level', { id: level, project_id: PROJECT, level: '02', floor_order: 3, numbering_group_id: uuidv7(), in_scope: true });
      await g.create('device', { id: a, level_id: level, display_id: '02-S1', category: 'Station', neuron_id: '00A1' });
      await g.create('device', { id: c, level_id: level, display_id: '02-S2', category: 'Station', neuron_id: '00A1' });
    });
    const engine = new RuleEngine(store, { projectId: PROJECT, userId: ME, rules: [LintNeuronDup], now });
    await engine.run();
    const findingOf = async (device: string) =>
      (await store.list<FindingRow>('finding', { where: `project_id = ? AND json_extract(subject, '$.entity_id') = ?`, params: [PROJECT, device] }))[0]!;
    const f = await findingOf(a);
    expect(f).toMatchObject({ state: 'open', message: '02-S1: Neuron ID 00A1 is also on 02-S2' });

    await expect(engine.dismiss(f.id, '  ')).rejects.toThrow(/reason/);
    expect(await engine.dismiss(f.id, 'Same panel, two Neuron chips')).toBe(2);
    expect(await store.get<FindingRow>('finding', f.id)).toMatchObject({ state: 'dismissed', dismissed_reason: 'Same panel, two Neuron chips' });
    const ops = await store.opsFor(f.id);
    expect(ops.filter((o) => o.reason === 'Dismiss lint.neuron_dup: Same panel, two Neuron chips').map((o) => o.field).sort()).toEqual(['dismissed_reason', 'state']);
    await expect(engine.dismiss(f.id, 'again')).rejects.toThrow(/dismissed/);
    expect((await engine.run()).ops).toBe(0); // same facts: stays dismissed

    // a third device with the same ID changes the facts: the message names it, the finding reopens
    await editor.group(CTX, (g) => g.create('device', { id: uuidv7(), level_id: level, display_id: '02-S3', category: 'Station', neuron_id: '00A1' }).then(() => {}));
    await engine.run();
    expect(await store.get<FindingRow>('finding', f.id)).toMatchObject({ state: 'open', dismissed_reason: null, message: '02-S1: Neuron ID 00A1 is also on 02-S2, 02-S3' });

    // Reopen undoes a dismissal by hand
    await engine.dismiss(f.id, 'checked');
    expect(await engine.reopen(f.id)).toBe(2);
    expect(await store.get<FindingRow>('finding', f.id)).toMatchObject({ state: 'open', dismissed_reason: null });
    await expect(engine.reopen(f.id)).rejects.toThrow(/open/);
  });
});

describe('vocabulary and type lints (T112, D201, T144, T197)', () => {
  it("the vocabulary lint accepts the master's eight category spellings until the project's vocabulary marks them as old", () => {
    const b = new Build();
    const l = b.level('06M');
    const d = b.device(l, 'Relay panel', { display_id: '06M-01' });
    b.device(l, 'Power Distribution', { display_id: '06M-02' });
    const odd = b.device(l, 'Dimmer rack', { display_id: '06M-03' });
    expect(found(b, [LintVocab])).toEqual([['lint.vocab', odd.id, '06M-03: Category "Dimmer rack" is not in the vocabulary']]);
    b.vocab('category', 'Power Distribution');
    b.vocabVariant('category', 'Relay panel', 'Power Distribution');
    expect(found(b, [LintVocab]).map((f) => f[2])).toEqual([
      '06M-01: Category "Relay panel" is an old spelling of "Power Distribution"',
      '06M-03: Category "Dimmer rack" is not in the vocabulary',
    ]);
    expect(evaluate(b.snap, [LintVocab], undefined, { now: NOW }).findings.find((f) => f.subject.entity_id === d.id)?.subject.fix).toEqual({ field: 'category', from: 'Relay panel', to: 'Power Distribution' });
  });

  it('flags a device whose category is not its type\'s (T144: the ERn moved to Equipment Panels) and seeds a rename ruling', () => {
    const b = new Build();
    const l = b.level('06M');
    const ern = b.libraryType('ERn2-W-120 Mk2', 'Equipment Panels', { role: 'equipment_rack' });
    const nsps = b.libraryType('P-NSPS-D', 'Equipment', { role: 'nsps' });
    const old = b.device(l, 'Equipment', { display_id: '06M-05', library_type_id: ern.id });
    const old2 = b.device(l, 'Equipment', { display_id: '06M-07', library_type_id: ern.id });
    b.device(l, 'Equipment Panels', { display_id: '06M-06', library_type_id: ern.id }); // placed after
    b.device(l, 'Equipment rack', { display_id: '06M-08', library_type_id: ern.id }); // the master's spelling: lint.vocab's
    b.device(l, 'Equipment', { display_id: '06M-04', library_type_id: nsps.id });
    b.device(l, 'Equipment'); // no type
    expect(found(b, [LintTypeCategory])).toEqual([
      ['lint.type_category', old.id, '06M-05: type ERn2-W-120 Mk2 says Equipment Panels, device says Equipment'],
      ['lint.type_category', old2.id, '06M-07: type ERn2-W-120 Mk2 says Equipment Panels, device says Equipment'],
    ]);
    const findings = evaluate(b.snap, [LintTypeCategory], undefined, { now: NOW }).findings;
    expect(checkOf('lint.type_category')).toMatchObject({ id: 'type_category', ruling: true });
    const seeds = rulingSeeds(
      findings.map((f, i) => ({ findingId: `f${i}`, lintId: f.lint_id, entityKind: f.subject.entity_kind, entityId: f.subject.entity_id, levelId: f.subject.level_id ?? null, fix: f.subject.fix ?? null })),
    );
    expect(seeds).toEqual([
      expect.objectContaining({ entity: 'device', field: 'category', action: 'rename', from: 'Equipment', to: 'Equipment Panels', recordIds: [old.id, old2.id], text: 'Rename "Equipment" to "Equipment Panels"' }),
    ]);
  });

  it('flags a device whose type was deleted from or rejected in the library; the link stays (T197, D292 (6))', () => {
    const b = new Build();
    const l = b.level('06M');
    const gone = b.libraryType('ERP-OLD', 'Power Distribution', { deleted_at: NOW });
    const nope = b.libraryType('ERP-NOPE', 'Power Distribution', { state: 'rejected' });
    const draft = b.libraryType('ERP-NEW', 'Power Distribution', { state: 'draft' });
    const a = b.device(l, 'Power Distribution', { display_id: '06M-01', library_type_id: gone.id });
    const c = b.device(l, 'Power Distribution', { display_id: '06M-02', library_type_id: nope.id });
    b.device(l, 'Power Distribution', { display_id: '06M-03', library_type_id: draft.id }); // a draft is a live type
    b.device(l, 'Power Distribution', { display_id: '06M-04', device: 'ERP-NOPE' }); // no link: nothing to judge
    b.device(l, 'Power Distribution', { display_id: '06M-05', library_type_id: 'not-pulled-yet' }); // not on this iPad
    expect(found(b, [LintTypeGone])).toEqual([
      ['lint.type_gone', a.id, '06M-01: type ERP-OLD was deleted from the library'],
      ['lint.type_gone', c.id, '06M-02: type ERP-NOPE was rejected in the library'],
    ]);
    expect(checkOf('lint.type_gone')).toMatchObject({ id: 'type_gone', title: 'Device of a deleted or rejected type' });
    expect(LINT_RULES).toContain(LintTypeGone);
  });
});
