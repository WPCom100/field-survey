/**
 * Unit tests per rule (T34), over hand-built snapshots: exact phrases (CLAUDE.md §3), keys and
 * payloads, and what each rule leaves alone. Pure: `evaluate` only, nothing written.
 */

import { describe, expect, it } from 'vitest';

import { evaluate } from '../evaluate';
import { inputsHash, proposalKey, type Rule } from '../rule';
import { indexSnapshot, type UnisonLandingRow } from '../snapshot';
import { Build } from '../testing/build';
import { Acc, E5 } from './e5';
import { R1 } from './r1';
import { RuleParams, type RuleParamRow } from '../params';
import { CABLE_CODES, R2g, addressNeeds, cableCodes, cablesOfDevice, fillLibraryCable, needsNeuronId, parseLibraryCables } from './library';
import { R2a, R2b, R2c, R2d, R2e, R2f } from './r2';
import { LintCableNeedsAccessory, LintFarEnd, LintVocab } from './lint';
import { R3a, R3b, R3c, R3d, R3f } from './r3';
import { R4a, R4b, R4d } from './r4';
import { RULES } from './index';

const NOW = '2026-10-15T12:00:00.000Z';
const run = (b: Build, rules: readonly Rule[]) => evaluate(b.snap, rules, undefined, { now: NOW });
const items = (b: Build, rules: readonly Rule[]) => run(b, rules).proposals.map((p) => p.payload.item ?? p.payload.part ?? p.payload.now);
const messages = (b: Build, rules: readonly Rule[]) => run(b, rules).findings.map((f) => f.message);
/** An accepted project value of a rule parameter. */
const paramRow = (projectId: string, rule: string, key: string, value: unknown): RuleParamRow => ({ id: `rp-${rule}-${key}`, project_id: projectId, rule_id: rule, key, value, state: 'accepted', deleted_at: null });
/** The library's live types as the rules index them. */
const typesOf = (b: Build) => indexSnapshot(b.snap).libraryType;

/** A floor with a surveyed date, a relay panel and the Fixtures / bus / power placeholders. */
function floor(b: Build, code = '06M') {
  const level = b.level(code, { surveyed: '2026-10-13' });
  const panel = b.device(level, 'Relay panel', { display_id: `${code}-01`, device: 'CT06LCPA', panel_name: 'CT06LCPA' });
  const fixtures = b.placeholder('Fixtures', 'fixtures');
  const bus = b.placeholder('Stations & Sensors', 'station_bus');
  const power = b.placeholder('120v Power', 'power');
  return { level, panel, fixtures, bus, power };
}

describe('R1 device status findings', () => {
  it('flags Installed, untested with outstanding wiring and Issue without an open item; Complete is an ordinary status (T210)', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    panel.status = 'Installed, untested';
    const far = b.device(level, 'Relay panel', { display_id: '06M-02', status: 'Issue' });
    b.cable('X', { device: panel, status: 'Not installed' }, { device: far });
    b.device(level, 'Station', { display_id: '06M-S1', status: 'Complete' });
    const ok = b.device(level, 'Station', { display_id: '06M-S2', status: 'Issue' });
    b.punch(level, { device_id: ok.id, item: 'Fix it', type: 'Wiring' });
    const out = run(b, [R1]);
    expect(out.findings.map((f) => [f.lint_id, f.subject.entity_id, f.message])).toEqual([
      ['R1.untested', panel.id, 'Installed, untested with outstanding wiring/termination → Issue (suggested)'],
      ['R1.no_item', far.id, 'Issue device with no open punch item'],
    ]);
    expect(out.proposals).toEqual([]);
    // R1.complete is retired (D300 (1)) but still owned, so a stored finding of it resolves
    expect(out.lintIds).toEqual(new Set(['R1', 'R1.untested', 'R1.no_item', 'R1.complete']));
    expect(R1.lints).not.toContain('R1.complete');
    expect(R1.text).not.toMatch(/Complete/);
  });

  it('is quiet when nothing is outstanding or an open item exists; a Complete device raises nothing, whatever the project settings hold', () => {
    for (const settings of [undefined, { completion_phase: false }]) {
      const b = new Build(undefined, settings);
      const { level, panel } = floor(b);
      panel.status = 'Installed, untested';
      b.cable('X', { device: panel, status: 'Installed, untested' }, null);
      b.punch(level, { device_id: panel.id, item: 'Closed one', type: 'Wiring', tracking_status: 'Closed' });
      const done = b.device(level, 'Station', { display_id: '06M-S1', status: 'Complete' });
      b.punch(level, { device_id: done.id, item: 'Closed too', type: 'Wiring', tracking_status: 'Closed' });
      expect(run(b, [R1]).findings).toEqual([]);
    }
  });
});

describe('R2a note / status mismatch (lint only, D172)', () => {
  it('flags the three contradictions and never proposes a note', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    const far = b.device(level, 'Relay panel', { display_id: '06M-02' });
    b.cable('X', { device: panel, display_id: 'C-01', status: 'Not installed', note: 'Run, not terminated' }, { device: far });
    b.cable('X', { device: panel, display_id: 'C-02', status: 'Issue', note: 'Not run' }, { device: far });
    b.cable('U', { device: panel, display_id: 'C-03', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far });
    b.cable('X', { device: panel, display_id: 'C-04', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far });
    b.cable('X', { device: panel, display_id: 'C-05', status: 'Not installed', note: null }, { device: far });
    // T103 (D213): network takes kits by default; a cable's own setting overrides its code
    b.cable('N', { device: panel, display_id: 'C-06', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far });
    b.cable('X', { device: panel, display_id: 'C-07', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far }, { term_kit: false });
    b.cable('U', { device: panel, display_id: 'C-08', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far }, { term_kit: true });
    const out = run(b, [R2a]);
    expect(out.proposals).toEqual([]);
    expect(out.findings.map((f) => f.message)).toEqual([
      'C-01: the note says "Run, not terminated" but the end is Not installed',
      'C-02: the note says "Not run" but the end is Issue',
      'C-03: the note says "no term kit" but this U cable takes no termination kits',
      'C-07: the note says "no term kit" but this X cable takes no termination kits',
    ]);
  });
});

describe('R2b To ≠ riser', () => {
  it('flags the A end whose To text does not say what the riser label says', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    const far = b.device(level, 'Relay panel', { display_id: '06M-02' });
    b.cable('N', { device: panel, display_id: 'C-11', to_text: 'Network to Level 07 rack' }, { device: far }, { riser_to_label: 'NETWORK TO LEVEL 07 RACK' });
    const bad = b.cable('U', { device: panel, display_id: 'C-15', to_text: 'Stations & Sensors' }, { device: far }, { riser_to_label: 'UNISON TO 06M STATIONS' });
    b.cable('X', { device: panel, display_id: 'C-16', to_text: null }, { device: far }, { riser_to_label: 'DMX TO LEVEL 03' });
    const out = run(b, [R2b]);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({ subject: { entity_kind: 'cable_end', entity_id: bad.a.id, level_id: level.id }, message: 'C-15: To "Stations & Sensors" does not match the riser "UNISON TO 06M STATIONS"' });
  });
});

describe('no cable by role (T199, D289, D290)', () => {
  it('being a relay panel, an NSPS or a rack gives a device no cable: no draft, no finding', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    b.device(level, 'EBDK', { display_id: '06M-03', device: 'EBDK', panel_name: 'CT06LCPA' });
    const nsps = b.device(level, 'NSPS', { display_id: '06M-05', device: 'P-NSPS-D-KIT' });
    const rack = b.device(level, 'Equipment rack', { display_id: '06M-06', device: 'Equipment rack' });
    const out = run(b, RULES);
    expect(out.problems).toEqual([]);
    // nobody runs a Unison here (no station, no sensor, no required U), so nothing hosts one either
    expect(out.proposals.filter((p) => p.kind === 'cable')).toEqual([]);
    expect(out.findings.filter((x) => [panel.id, nsps.id, rack.id].includes(x.subject.entity_id)).map((x) => x.lint_id)).toEqual([]);
    // R2c and R2d stay registered and draft nothing; their lints are gone
    expect(run(b, [R2c, R2d])).toMatchObject({ proposals: [], findings: [] });
    expect(RULES.map((r) => r.id).filter((id) => /power_120v|relay_cables/.test(id))).toEqual([]);
  });
});

describe('R2e Unison: one connection per station and sensor, one generic row per source device (T208, D300 (8), D314)', () => {
  const ends = (p: { payload: Record<string, unknown> }) => p.payload.ends as Record<string, unknown>[];
  const hostDraft = (levelId: string | null, p: Partial<UnisonLandingRow['host']> = {}): UnisonLandingRow['host'] => ({ level_id: levelId, name: null, category: 'Equipment', qty: 1, role: 'nsps', state: 'accepted', ...p });

  /** B2's NSPS, placed from the riser's host draft, takes B2's chain and B1's (T211's landings). */
  function basement(b: Build) {
    const bus = b.placeholder('Stations & Sensors', 'station_bus');
    const b2 = b.level('B2', { surveyed: '2026-10-13' });
    const b1 = b.level('B1', { surveyed: '2026-10-13' });
    const nsps = b.device(b2, 'NSPS', { display_id: 'B2-03', device: 'P-NSPS-D', baseline_ref_id: 'draft-nsps' });
    b.snap.unisonLandings = [
      { draft_id: 'draft-nsps', level_id: b2.id, level_code: 'B2', host: hostDraft(b2.id) },
      // the chain's level by its code alone (the import resolved no id)
      { draft_id: 'draft-nsps', level_id: null, level_code: 'B1', host: hostDraft(b2.id) },
    ];
    return { bus, b2, b1, nsps };
  }

  it('drafts one single-row U per station and sensor: From model, tag and room, To the host the riser lands its level on', () => {
    const b = new Build();
    const { bus, b2, b1, nsps } = basement(b);
    const station = b.device(b2, 'Station', { display_id: 'B2-S1', device: 'PI1002', room_location: 'Elevator Lobby B XXB2-C003, east' });
    const sensor = b.device(b1, 'Sensor', { display_id: 'B1-D1', device: 'P-DOC-W', room_location: 'Corridor XXB1-C009' });
    const fresh = b.device(b1, 'Station', { device: 'PI1104' }); // added offline: no ID yet, no room
    const out = run(b, [R2e]);
    expect(out.problems).toEqual([]);
    expect(out.findings).toEqual([]);
    expect(out.proposals.map((p) => [p.rule_id, p.subject.entity_kind, p.subject.entity_id, p.discriminator, p.kind])).toEqual([
      ['R2e', 'device', station.id, 'U', 'cable'],
      ['R2e', 'device', sensor.id, 'U', 'cable'],
      ['R2e', 'device', fresh.id, 'U', 'cable'],
      ['R2e', 'device', nsps.id, 'bus', 'cable'],
    ]);
    // one record, two ends (D2): the station's end is the row, the host's end the same cable's far end
    expect(out.proposals[0]!.payload).toEqual({
      why: "B2-S1 runs its Unison to B2-03, where the riser lands Level B2's Unison.",
      cable: { cable: 'U', qty: null, origin: 'library', single_row: true, endpoint_confirmed: true },
      ends: [
        { side: 'A', endpoint_kind: 'device', device_id: station.id, level_id: b2.id, from_text: 'PI1002 S1 - Elevator Lobby B XXB2-C003, east', to_text: 'P-NSPS-D' },
        { side: 'B', endpoint_kind: 'device', device_id: nsps.id, level_id: b2.id, from_text: 'P-NSPS-D', to_text: null },
      ],
    });
    expect(out.proposals[0]!.why).toBe("B2-S1 runs its Unison to B2-03, where the riser lands Level B2's Unison.");
    // from another floor the To names the host's level; a station with no ID yet reads without its tag
    expect(ends(out.proposals[1]!)[0]).toMatchObject({ level_id: b1.id, from_text: 'P-DOC-W D1 - Corridor XXB1-C009', to_text: 'Level B2 P-NSPS-D' });
    expect(ends(out.proposals[1]!)[1]).toMatchObject({ device_id: nsps.id, level_id: b2.id });
    expect(ends(out.proposals[2]!)[0]).toMatchObject({ from_text: 'PI1104', to_text: 'Level B2 P-NSPS-D' });
    // the source device: one generic row To Stations & Sensors, whatever floors land on it
    expect(out.proposals[3]!.payload).toEqual({
      why: 'B2-03 takes the Unison of Levels B2, B1: one row for its end (Stations & Sensors).',
      cable: { cable: 'U', qty: null, origin: 'library', single_row: true, endpoint_confirmed: true },
      ends: [
        { side: 'A', endpoint_kind: 'device', device_id: nsps.id, level_id: b2.id, from_text: 'P-NSPS-D', to_text: 'Stations & Sensors' },
        { side: 'B', endpoint_kind: 'placeholder', placeholder_id: bus.id, level_id: null, from_text: 'Stations & Sensors', to_text: null },
      ],
    });
    expect(out.proposals[3]!.why).toBe('B2-03 takes the Unison of Levels B2, B1: one row for its end (Stations & Sensors).');
  });

  it('the punch item is per station: an unpulled run reads "Run Unison to <host>", one each', () => {
    const b = new Build();
    const { b2, b1, nsps } = basement(b);
    const s1 = b.device(b2, 'Station', { display_id: 'B2-S1', device: 'PI1002' });
    const s2 = b.device(b1, 'Station', { display_id: 'B1-S1', device: 'PI1002' });
    b.cable('U', { device: s1, from_text: 'PI1002 S1', to_text: 'P-NSPS-D', status: 'Not installed', note: 'Not run' }, { device: nsps }, { single_row: true });
    b.cable('U', { device: s2, from_text: 'PI1002 S1', to_text: 'Level B2 P-NSPS-D', status: 'Not installed', note: 'Not run' }, { device: nsps }, { single_row: true });
    expect(run(b, [R3a]).proposals.map((p) => [p.payload.device_id, p.payload.item, p.payload.type, p.payload.owner])).toEqual([
      [s1.id, 'Run Unison to P-NSPS-D', 'Cable not run', 'EC'],
      [s2.id, 'Run Unison to Level B2 P-NSPS-D', 'Cable not run', 'EC'],
    ]);
    // each has its run, so R2e drafts no second; the host still lacks its generic row
    expect(run(b, [R2e]).proposals.map((p) => [p.subject.entity_id, p.discriminator])).toEqual([[nsps.id, 'bus']]);
  });

  it('a host holds one generic row: none is drafted once it has one, the master\'s stored pair included', () => {
    const b = new Build();
    const { bus, b2, nsps } = basement(b);
    b.device(b2, 'Station', { display_id: 'B2-S1', device: 'PI1002' });
    const generic = b.cable('U', { device: nsps, from_text: 'P-NSPS-D', to_text: 'Stations & Sensors' }, { placeholder: bus }, { single_row: true });
    expect(run(b, [R2e]).proposals.map((p) => p.discriminator)).toEqual(['U']);
    // the master's pair (D302: left as stored): the placeholder on side A, the host on side B
    generic.cable.deleted_at = '2026-10-14T00:00:00.000Z';
    expect(run(b, [R2e]).proposals.map((p) => p.discriminator)).toEqual(['U', 'bus']);
    b.cable('U', { placeholder: bus, level: b2, from_text: 'Stations & sensors' }, { device: nsps, from_text: 'P-NSPS-D', to_text: 'Unison from stations & sensors' });
    expect(run(b, [R2e]).proposals.map((p) => p.discriminator)).toEqual(['U']);
  });

  it('the host is the device a person picked, over the riser; a level with neither is asked once, a landing not placed yet waits', () => {
    const b = new Build();
    const { b2, nsps } = basement(b);
    const l01 = b.level('01');
    const rack = b.device(l01, 'Equipment rack', { display_id: '01-05', device: 'Equipment rack' });
    // 03 is answered by hand: its stations run to 01's rack
    const l03 = b.level('03', { unison_host_id: rack.id });
    const s03 = b.device(l03, 'Station', { display_id: '03-S1', device: 'PI1002' });
    // 04: the riser shows nothing and nobody answered
    const l04 = b.level('04');
    b.device(l04, 'Sensor', { display_id: '04-D1', device: 'P-DOC-C-LR' });
    // 06: the riser lands it on a draft nobody has placed yet
    const l06 = b.level('06');
    b.device(l06, 'Station', { display_id: '06-S1', device: 'PI1002' });
    b.snap.unisonLandings!.push({ draft_id: 'draft-rack-06m', level_id: l06.id, level_code: '06', host: hostDraft(null, { role: 'equipment_rack', category: 'Equipment Rack' }) });
    // 07: its host draft was rejected, so nothing will ever be placed from it
    const l07 = b.level('07');
    b.device(l07, 'Station', { display_id: '07-S1', device: 'PI1002' });
    b.snap.unisonLandings!.push({ draft_id: 'draft-gone', level_id: l07.id, level_code: '07', host: hostDraft(l07.id, { state: 'rejected' }) });
    // 09 is out of scope: its station gets nothing and is not asked about
    const l09 = b.level('09', { in_scope: false });
    b.device(l09, 'Station', { display_id: '09-S1', device: 'PI1002' });
    const out = run(b, [R2e]);
    expect(out.proposals.map((p) => [p.subject.entity_id, p.discriminator])).toEqual([
      [s03.id, 'U'],
      [nsps.id, 'bus'],
      [rack.id, 'bus'],
    ]);
    expect(ends(out.proposals[0]!)[0]).toMatchObject({ from_text: 'PI1002 S1', to_text: 'Level 01 Equipment rack' });
    expect(out.proposals[0]!.why).toBe("03-S1 runs its Unison to 01-05, where Level 03's Unison was set to land.");
    expect(out.findings.map((f) => [f.lint_id, f.subject.entity_kind, f.subject.entity_id, f.level_id, f.message])).toEqual([
      ['lint.unison_host', 'level', l04.id, l04.id, 'Level 04: no Unison host for its stations and sensors: pick the device their Unison lands on'],
      ['lint.unison_host', 'level', l07.id, l07.id, 'Level 07: no Unison host for its stations and sensors: pick the device their Unison lands on'],
    ]);
    // a pick wins over the riser's landing: B2's stations now run to the rack
    b2.unison_host_id = rack.id;
    const s = b.device(b2, 'Station', { display_id: 'B2-S1', device: 'PI1002' });
    const moved = run(b, [R2e]).proposals.find((p) => p.subject.entity_id === s.id)!;
    expect(ends(moved)[1]).toMatchObject({ device_id: rack.id });
    // a pick whose device was deleted is no host: the riser's landing reads again
    rack.deleted_at = '2026-10-14T00:00:00.000Z';
    expect(ends(run(b, [R2e]).proposals.find((p) => p.subject.entity_id === s.id)!)[1]).toMatchObject({ device_id: nsps.id });
    // placing the 06M rack from its draft answers 06 with no question
    const l06m = b.level('06M');
    const rack6 = b.device(l06m, 'Equipment rack', { display_id: '06M-01', device: 'Equipment rack', baseline_ref_id: 'draft-rack-06m' });
    const after = run(b, [R2e]);
    expect(after.proposals.filter((p) => p.subject.level_id === l06.id).map((p) => ends(p)[1]!.device_id)).toEqual([rack6.id]);
    expect(after.findings.map((f) => f.subject.entity_id)).toEqual([l03.id, l04.id, l07.id]); // 03's picked rack is gone too
  });

  it('two landings on two devices name no host: the finding says which, and a pick settles it', () => {
    const b = new Build();
    b.placeholder('Stations & Sensors', 'station_bus');
    const l02 = b.level('02');
    const a = b.device(l02, 'NSPS', { display_id: '02-03', device: 'P-NSPS-D', baseline_ref_id: 'draft-a' });
    const c = b.device(l02, 'NSPS', { display_id: '02-04', device: 'P-NSPS-D', baseline_ref_id: 'draft-c' });
    b.device(l02, 'Station', { display_id: '02-S1', device: 'PI1002' });
    b.snap.unisonLandings = [
      { draft_id: 'draft-c', level_id: l02.id, level_code: '02', host: hostDraft(l02.id) },
      { draft_id: 'draft-a', level_id: l02.id, level_code: '02', host: hostDraft(l02.id) },
    ];
    const out = run(b, [R2e]);
    expect(out.proposals).toEqual([]);
    expect(out.findings.map((f) => f.message)).toEqual(['Level 02: the riser lands its Unison on 02-03 and 02-04: pick the one its stations and sensors run to']);
    l02.unison_host_id = c.id;
    expect(run(b, [R2e])).toMatchObject({ findings: [], proposals: [{ discriminator: 'U' }, { subject: { entity_id: c.id }, discriminator: 'bus' }] });
    expect(a.deleted_at).toBeNull();
  });

  it('a level with several hosts: each station runs To the host its own riser chain lands on (T223, D329)', () => {
    const b = new Build();
    b.placeholder('Stations & Sensors', 'station_bus');
    const l02 = b.level('02');
    const l04 = b.level('04');
    const l05 = b.level('05');
    // Concourse: an NSPS kit for areas 44 and 45, a DIN28 for area 46; Parking L5's chain lands on L4's kit
    const kit = b.device(l02, 'NSPS', { display_id: '02-03', device: 'P-NSPS-D', baseline_ref_id: 'draft-kit' });
    const din = b.device(l02, 'Equipment Rack', { display_id: '02-04', device: 'DIN28', panel_name: 'DIN28 Area 46', baseline_ref_id: 'draft-din' });
    const kit4 = b.device(l04, 'NSPS', { display_id: '04-01', device: 'P-NSPS-D', baseline_ref_id: 'draft-kit4' });
    const cell = (area: string) => `CONCOURSE LVL - AREA ${area}`;
    b.snap.unisonLandings = [
      { draft_id: 'draft-kit', level_id: l02.id, level_code: '02', cell: cell('44'), host: hostDraft(l02.id) },
      { draft_id: 'draft-kit', level_id: l02.id, level_code: '02', cell: cell('45'), host: hostDraft(l02.id) },
      { draft_id: 'draft-din', level_id: l02.id, level_code: '02', cell: cell('46'), host: hostDraft(l02.id, { role: 'equipment_rack', category: 'Equipment Rack', name: 'DIN28 Area 46' }) },
      // a chain whose host nobody has placed yet
      { draft_id: 'draft-later', level_id: l02.id, level_code: '02', cell: cell('63'), host: hostDraft(l02.id, { state: 'proposed' }) },
      { draft_id: 'draft-kit4', level_id: l05.id, level_code: '05', cell: 'PARKING L5 LVL - AREA 46', host: hostDraft(l04.id) },
      { draft_id: 'draft-kit4b', level_id: l05.id, level_code: '05', cell: 'PARKING L5 LVL - AREA 66', host: hostDraft(l04.id, { state: 'proposed' }) },
    ];
    b.snap.draftCells = { 's44': cell('44'), 's46': cell('46'), 's63': cell('63'), 's99': cell('99'), 'p46': 'PARKING L5 LVL - AREA 46' };
    const s44 = b.device(l02, 'Station', { display_id: '02-S1', device: 'PI1002', baseline_ref_id: 's44' });
    const s46 = b.device(l02, 'Sensor', { display_id: '02-D1', device: 'P-DOC-C-SR', baseline_ref_id: 's46' });
    const s63 = b.device(l02, 'Station', { display_id: '02-S2', device: 'PI1002', baseline_ref_id: 's63' }); // its host is still a draft
    const s99 = b.device(l02, 'Station', { display_id: '02-S3', device: 'PI1002', baseline_ref_id: 's99' }); // a cell with no landing
    const hand = b.device(l02, 'Station', { display_id: '02-S4', device: 'PI1002' }); // added by hand: on no chain
    const p46 = b.device(l05, 'Station', { display_id: '05-S1', device: 'PI1002', baseline_ref_id: 'p46' });
    const out = run(b, [R2e]);
    expect(out.problems).toEqual([]);
    const runs = out.proposals.filter((p) => p.discriminator === 'U').map((p) => [p.subject.entity_id, ends(p)[1]!.device_id, ends(p)[0]!.to_text, p.payload.why]);
    expect(runs).toEqual([
      [s44.id, kit.id, 'P-NSPS-D', '02-S1 runs its Unison to 02-03, where the riser lands the Unison of CONCOURSE LVL - AREA 44.'],
      [s46.id, din.id, 'DIN28 Area 46', '02-D1 runs its Unison to 02-04, where the riser lands the Unison of CONCOURSE LVL - AREA 46.'],
      [p46.id, kit4.id, 'Level 04 P-NSPS-D', '05-S1 runs its Unison to 04-01, where the riser lands the Unison of PARKING L5 LVL - AREA 46.'],
    ]);
    // every host one of the chains lands on has its one generic row; a host never runs to a host
    expect(out.proposals.filter((p) => p.discriminator === 'bus').map((p) => p.subject.entity_id).sort()).toEqual([kit.id, din.id, kit4.id].sort());
    // no level question: the devices no landing covers are asked by themselves; a pending host is waited for
    expect(out.findings.map((f) => [f.lint_id, f.subject.entity_kind, f.subject.entity_id, f.message])).toEqual([
      ['lint.unison_host', 'device', s99.id, '02-S3: Level 02 has several Unison hosts and the riser shows no Unison landing for CONCOURSE LVL - AREA 99: pick its host on its card'],
      ['lint.unison_host', 'device', hand.id, '02-S4: Level 02 has several Unison hosts and it is on no Unison chain of the riser: pick its host on its card'],
    ]);
    expect(out.findings.some((f) => f.subject.entity_id === s63.id)).toBe(false);
    // the level's own pick does not stand in on such a level: the device is asked, and answered on its card
    l02.unison_host_id = kit.id;
    expect(run(b, [R2e]).findings.map((f) => f.subject.entity_id)).toEqual([s99.id, hand.id]);
    hand.unison_host_id = din.id;
    s44.unison_host_id = din.id; // a correction of the riser's landing
    const after = run(b, [R2e]);
    expect(after.findings.map((f) => f.subject.entity_id)).toEqual([s99.id]);
    const picked = after.proposals.filter((p) => p.discriminator === 'U' && [hand.id, s44.id].includes(p.subject.entity_id));
    expect(picked.map((p) => [ends(p)[1]!.device_id, p.payload.why])).toEqual([
      [din.id, '02-S1 runs its Unison to 02-04, where its Unison was set to land.'],
      [din.id, '02-S4 runs its Unison to 02-04, where its Unison was set to land.'],
    ]);
    // the host placed: its chain's station gets its run with no one asked
    b.device(l02, 'NSPS', { display_id: '02-05', device: 'P-NSPS-D', baseline_ref_id: 'draft-later' });
    expect(run(b, [R2e]).proposals.some((p) => p.subject.entity_id === s63.id && p.discriminator === 'U')).toBe(true);
  });

  it('a device\'s own pick works on a level with one host too, and its host gets the generic row (T223)', () => {
    const b = new Build();
    const { b2, b1, nsps } = basement(b);
    const other = b.device(b1, 'Equipment rack', { display_id: 'B1-01', device: 'Equipment rack' });
    const station = b.device(b2, 'Station', { display_id: 'B2-S1', device: 'PI1002', unison_host_id: other.id });
    const rest = b.device(b2, 'Station', { display_id: 'B2-S2', device: 'PI1002' });
    const out = run(b, [R2e]);
    expect(out.findings).toEqual([]);
    expect(out.proposals.filter((p) => p.discriminator === 'U').map((p) => [p.subject.entity_id, ends(p)[1]!.device_id, ends(p)[0]!.to_text])).toEqual([
      [station.id, other.id, 'Level B1 Equipment rack'],
      [rest.id, nsps.id, 'P-NSPS-D'],
    ]);
    expect(out.proposals.filter((p) => p.discriminator === 'bus').map((p) => p.subject.entity_id).sort()).toEqual([nsps.id, other.id].sort());
    // a pick of a device that is gone is no pick: back to the level's host
    station.unison_host_id = 'nobody';
    expect(run(b, [R2e]).proposals.find((p) => p.subject.entity_id === station.id)).toMatchObject({ payload: { ends: [{}, { device_id: nsps.id }] } });
  });

  it('by role, and by required cables: a required U runs to the host; an NSPS, a rack and a level\'s host never get one', () => {
    const b = new Build();
    const { b2, nsps } = basement(b);
    const u = { code: 'U' };
    // an Echo relay panel whose accepted type requires U (EchoConnect, D199): named as every library run names it
    const echo = b.libraryType('ERP-FT', 'Relay panel', { default_cables: [u] });
    const panel = b.device(b2, 'Relay panel', { display_id: 'B2-01', device: 'ERP-FT', panel_name: 'CTB2LCPB', library_type_id: echo.id });
    // a station whose type also lists U gets one run, not two; a type that lists two gets two
    const keypad = b.libraryType('PI1002', 'Station', { default_cables: [u] });
    const station = b.device(b2, 'Station', { display_id: 'B2-S1', device: 'PI1002', library_type_id: keypad.id });
    const twin = b.libraryType('TWIN', 'Station', { default_cables: [u, u] });
    const two = b.device(b2, 'Station', { display_id: 'B2-S2', device: 'TWIN', library_type_id: twin.id });
    // an optional U, and a draft type's U, draft nothing (D292 (3)); a sensor wired UV only still gets one by role
    const opt = b.libraryType('GW', 'Equipment', { optional_cables: [u] });
    b.device(b2, 'Equipment', { display_id: 'B2-05', device: 'GW', library_type_id: opt.id });
    const uv = b.libraryType('UHCI-WM', 'Sensor', { default_cables: [{ code: 'UV' }] });
    const partition = b.device(b2, 'Sensor', { display_id: 'B2-07', device: 'UHCI-WM', library_type_id: uv.id });
    // hosts: an NSPS whose type lists U, a rack, and a processor a level names as its host
    const kit = b.libraryType('P-NSPS-D', 'NSPS', { default_cables: [u] });
    nsps.library_type_id = kit.id;
    const l03 = b.level('03');
    b.device(l03, 'Equipment rack', { display_id: '03-01', device: 'Equipment rack' });
    const acp = b.libraryType('P-ACP', 'Equipment', { default_cables: [u] });
    const proc = b.device(l03, 'Equipment', { display_id: '03-02', device: 'P-ACP', library_type_id: acp.id });
    l03.unison_host_id = proc.id;
    const s03 = b.device(l03, 'Station', { display_id: '03-S1', device: 'PI1002' });
    const out = run(b, [R2e, R2g]);
    expect(out.proposals.map((p) => [p.rule_id, p.subject.entity_id, p.discriminator])).toEqual([
      ['R2e', panel.id, 'U'],
      ['R2e', station.id, 'U'],
      ['R2e', two.id, 'U'],
      ['R2e', two.id, 'U#2'],
      ['R2e', partition.id, 'U'],
      ['R2e', s03.id, 'U'],
      ['R2e', nsps.id, 'bus'],
      ['R2e', proc.id, 'bus'],
      ['R2g', partition.id, 'UV'], // R2g still leaves every U to R2e
    ]);
    expect(ends(out.proposals[0]!)[0]).toMatchObject({ from_text: 'CTB2LCPB', to_text: 'P-NSPS-D' });
    expect(ends(out.proposals[5]!)).toMatchObject([{ to_text: 'P-ACP' }, { device_id: proc.id }]);
    // a rejected draft stays rejected while the device and its host hold (the UHCI-WM, wired UV)
    const key = out.proposals[4]!;
    expect(key.inputs_hash).toBe(inputsHash({ device: partition.id, host: nsps.id }));
    partition.room_location = 'Conf XX04-3108A/B';
    expect(run(b, [R2e]).proposals.find((p) => p.key === key.key)!.inputs_hash).toBe(key.inputs_hash);
  });

  it('the starting status and the host row\'s To are the project\'s (R2e.status, R2e.host.to), listed on the drafts', () => {
    const b = new Build();
    const { b2 } = basement(b);
    b.device(b2, 'Station', { display_id: 'B2-S1', device: 'PI1002' });
    b.snap.ruleParams = [
      paramRow(b.snap.projectId, 'R2e', 'status', 'Not started'),
      paramRow(b.snap.projectId, 'R2e', 'host.to', 'Unison from stations & sensors'),
    ];
    const [own, generic] = run(b, [R2e]).proposals;
    expect(ends(own!)[0]).toMatchObject({ status: 'Not started', status_source: 'derived' });
    expect(ends(own!)[1]).not.toHaveProperty('status');
    expect(ends(generic!)[0]).toMatchObject({ to_text: 'Unison from stations & sensors', status: 'Not started' });
    // the wordings of the per-level pair went with it
    expect(() => new RuleParams().get('R2e', 'bus.to_nsps')).toThrow(/Unknown rule parameter/);
  });

  it('a station accepted before it had its ID: once it has one, From is offered with the tag, while it still reads what the rule wrote', () => {
    const b = new Build();
    const { b2, nsps } = basement(b);
    const station = b.device(b2, 'Station', { display_id: 'B2-S1', device: 'PI1002', room_location: 'Lobby' });
    const own = b.cable('U', { device: station, from_text: 'PI1002 - Lobby', to_text: 'P-NSPS-D' }, { device: nsps }, { single_row: true });
    const tag = () => run(b, [R2e]).proposals.filter((p) => p.discriminator === 'from');
    expect(tag().map((p) => [p.subject.entity_kind, p.subject.entity_id, p.kind, p.payload])).toEqual([
      ['cable_end', own.a.id, 'note', { field: 'from_text', now: 'PI1002 S1 - Lobby', text: 'From: PI1002 S1 - Lobby', why: 'B2-S1 has its ID now: From can name it (it reads "PI1002 - Lobby").' }],
    ]);
    expect(tag()[0]!.why).toBe('B2-S1 has its ID now: From can name it (it reads "PI1002 - Lobby").');
    // accepted, or typed by a person (D32), or the ID not there yet: nothing is offered
    own.a.from_text = 'PI1002 S1 - Lobby';
    expect(tag()).toEqual([]);
    own.a.from_text = 'Lobby keypad';
    expect(tag()).toEqual([]);
    own.a.from_text = 'PI1002 - Lobby';
    station.display_id = null;
    expect(tag()).toEqual([]);
  });
});

describe('R2g device-type library cables (T48, D183)', () => {
  const tenV = { code: '0-10V', to: 'Fixtures', far: 'Fixtures', single_row: true, qty: 1 };
  it('an accepted type offers its default cables to every device of the type, by id or by model / alias', () => {
    const b = new Build();
    const { level, panel, fixtures } = floor(b);
    const type = b.libraryType('ERP-FT-241P', 'Relay panel', { aliases: ['CT06LCPA'], default_cables: [tenV, { code: 'X', to: 'DMX to Fixtures', far: 'Gateway' }, { code: 'X', to: 'DMX 2' }, { code: 'U', to: 'bus' }] });
    const linked = b.device(level, 'Relay panel', { display_id: '06M-02', device: 'Other', library_type_id: type.id });
    const out = run(b, [R2g]);
    // the panel matches by alias (its Device text), the second by id; U is R2e's (to the level's host), never R2g's
    expect(out.proposals.map((p) => [p.subject.entity_id, p.discriminator])).toEqual([
      [panel.id, '0-10V'], [panel.id, 'X'], [panel.id, 'X#2'],
      [linked.id, '0-10V'], [linked.id, 'X'], [linked.id, 'X#2'],
    ]);
    expect(out.proposals[0]!.payload).toMatchObject({
      cable: { cable: '0-10V', qty: 1, single_row: true, origin: 'library', endpoint_confirmed: true },
      ends: [
        { side: 'A', endpoint_kind: 'device', device_id: panel.id, from_text: 'CT06LCPA', to_text: 'Fixtures' },
        { side: 'B', endpoint_kind: 'placeholder', placeholder_id: fixtures.id, from_text: 'Fixtures' },
      ],
    });
    // no placeholder named "Gateway": the far end is text only
    expect((out.proposals[1]!.payload.ends as Record<string, unknown>[])[1]).toMatchObject({ endpoint_kind: null, from_text: 'Gateway', level_id: level.id });
    expect(out.proposals[0]!.why).toBe('06M-01 is a ERP-FT-241P (library: 0-10V → Fixtures).');
    // one X run present → only the second X is still offered on the panel
    b.cable('X', { device: panel, to_text: 'DMX to Fixtures' });
    expect(run(b, [R2g]).proposals.filter((p) => p.subject.entity_id === panel.id).map((p) => p.discriminator)).toEqual(['0-10V', 'X#2']);
  });

  it('only an accepted type\'s default cables are required: a draft type and an optional cable draft nothing (D183 (2), D292 (3))', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    const nsps = b.device(level, 'NSPS', { display_id: '06M-05', device: 'P-NSPS-D-KIT' });
    const draft = b.libraryType('CT06LCPA', 'Relay panel', { state: 'draft', default_cables: [tenV] });
    // the import writes a type's rows undecided: optional, nothing required (D292 (1))
    const empty = b.libraryType('P-NSPS-D-KIT', 'NSPS', { optional_cables: [{ code: '120V', single_row: true, qty: 1 }, { code: 'N' }] });
    expect(run(b, [R2g]).proposals).toEqual([]);
    // a draft type's rows, and an accepted type's optional ones, are offered on the card only
    expect(cablesOfDevice(typesOf(b), panel).optional.map((r) => r.cable.code)).toEqual(['0-10V']);
    expect(cablesOfDevice(typesOf(b), nsps)).toMatchObject({ required: [], optional: [{ cable: { code: '120V' }, via: null }, { cable: { code: 'N' }, via: null }] });
    // accepting the draft, and answering Required for the NSPS's 120V, makes both runs R2g's
    draft.state = 'accepted';
    empty.optional_cables = [{ code: 'N' }];
    empty.default_cables = [{ code: '120V', from: '120v Power', to: 'P-NSPS-D Power Supply', far: '120v Power', single_row: true, qty: 1 }];
    const out = run(b, [R2g]);
    expect(out.proposals.map((p) => [p.subject.entity_id, p.discriminator])).toEqual([[panel.id, '0-10V'], [nsps.id, '120V']]);
    // editing the template changes the inputs, so the open draft is re-proposed with the new text
    const before = out.proposals[1]!.inputs_hash;
    empty.default_cables = [{ code: '120V', from: '120v Power', to: 'NSPS power', far: '120v Power', single_row: true, qty: 1 }];
    const after = run(b, [R2g]).proposals[1]!;
    expect(after.inputs_hash).not.toBe(before);
    expect((after.payload.ends as Record<string, unknown>[])[0]).toMatchObject({ to_text: 'NSPS power' });
    // a rejected type is never matched by model
    empty.state = 'rejected';
    expect(run(b, [R2g]).proposals.map((p) => p.subject.entity_id)).toEqual([panel.id]);
  });

  it("a type's row is never hidden by a code the project's list lacks; the code lint flags it there (T196, D287 (5))", () => {
    const b = new Build();
    const { panel } = floor(b);
    b.libraryType('CT06LCPA', 'Relay panel', { default_cables: [tenV, { code: 'DX', to: 'DALI-2 bus', far: 'Fixtures' }, { to: 'no code' }] });
    // the project's Rules give DX no signal word: the run is drafted all the same
    expect(cableCodes()).toEqual(CABLE_CODES);
    const out = run(b, [R2g]);
    expect(out.proposals.map((p) => [p.subject.entity_id, p.discriminator])).toEqual([[panel.id, '0-10V'], [panel.id, 'DX']]);
    expect(out.proposals[1]!.payload).toMatchObject({ cable: { cable: 'DX' } });
    // a row with no code is the only one dropped
    expect(parseLibraryCables([{ code: 'DX' }, { code: 'X' }, { code: '' }, { to: 'x' }]).map((c) => c.code)).toEqual(['DX', 'X']);
    // the project's list is what the cable-code lint reads: DX is flagged until its Rules name it (T117)
    b.cable('DX', { device: panel });
    expect(run(b, [LintVocab]).findings.map((f) => f.subject.discriminator)).toEqual(['cable=DX']);
    const row: RuleParamRow = { id: 'rp', project_id: b.snap.projectId, rule_id: 'R3', key: 'signal', value: { DX: 'DALI-2' }, state: 'accepted', deleted_at: null };
    b.snap.ruleParams = [row];
    expect(cableCodes(new RuleParams([row]))).toEqual([...CABLE_CODES, 'DX']);
    expect(run(b, [LintVocab]).findings).toEqual([]);
  });
});

describe('R2f no copied status (D171)', () => {
  it('never copies a surveyed status to the other end; offers Not started for runs to or on an out-of-scope level', () => {
    const b = new Build();
    const { panel } = floor(b);
    const l03 = b.level('03', { surveyed: '2026-10-13' });
    const l09 = b.level('09', { in_scope: false });
    const far = b.device(l03, 'Relay panel', { display_id: '03-01' });
    const rack9 = b.device(l09, 'Equipment rack', { display_id: '09-01' });
    // surveyed here, unsurveyed there, both in scope: nothing
    b.cable('X', { device: panel, display_id: 'C-01', status: 'Issue', note: 'Run, not terminated', surveyed_at: NOW }, { device: far });
    // far end on an out-of-scope level: both ends offered Not started
    const up = b.cable('N', { device: panel, display_id: 'C-20', to_text: 'Network to Level 09' }, { device: rack9 });
    // placeholder "Level 10 (not in scope)"
    const lvl10 = b.placeholder('Level 10', 'level_not_in_scope');
    const ph = b.cable('N', { device: panel, display_id: 'C-21', to_text: 'Network to Level 10' }, { placeholder: lvl10 });
    // already Not started: nothing
    b.cable('N', { device: panel, display_id: 'C-22', status: 'Not started' }, { placeholder: lvl10 });
    const out = run(b, [R2f]);
    expect(out.proposals.map((p) => [p.subject.entity_id, p.kind, p.payload.now, p.why])).toEqual([
      [up.a.id, 'status', 'Not started', 'C-20: The far end is on Level 09, out of scope.'],
      [up.b!.id, 'status', 'Not started', '09-01 network end: Level 09 is out of scope; it will not be surveyed.'],
      [ph.a.id, 'status', 'Not started', 'C-21: The far end "Level 10" is out of scope.'],
    ]);
    expect(out.proposals[0]!.payload.extra).toEqual({ status_source: 'derived' });
    for (const e of b.snap.cableEnds) if (e.status == null && e.cable_id === b.snap.cableEnds[1]!.cable_id) expect(out.proposals.some((p) => p.subject.entity_id === e.id)).toBe(false);
  });
});

describe('R3a Cable not run / Termination', () => {
  it('names the run from the To text, the far device or the placeholder, with the master\'s wording per code', () => {
    const b = new Build();
    const { level, panel, bus, fixtures } = floor(b);
    const l03 = b.level('03', { surveyed: '2026-10-13' });
    const far = b.device(l03, 'Relay panel', { display_id: '03-01' });
    const here = b.device(level, 'Foundry panel', { display_id: '06M-07', device: 'UFMP4' });
    b.cable('X', { device: panel, display_id: 'C-01', to_text: 'DMX to Level 03 CT03LCPA', status: 'Not installed' }, { device: far });
    b.cable('X', { device: panel, display_id: 'C-02', status: 'Not installed' }, { device: far });
    b.cable('X', { device: panel, display_id: 'C-03', status: 'Not installed' }, { device: here });
    b.cable('U', { device: panel, display_id: 'C-04', status: 'Not installed' }, { placeholder: bus });
    b.cable('0-10V', { device: panel, display_id: 'C-05', to_text: 'Fixtures', status: 'Not installed' }, { placeholder: fixtures }, { single_row: true });
    b.cable('N', { device: panel, display_id: 'C-06', to_text: 'Network to Level 03', status: 'Not installed' }, null);
    const out = run(b, [R3a]);
    expect(out.proposals.map((p) => p.payload.item)).toEqual([
      'Run DMX to Level 03 CT03LCPA',
      'Run DMX to Level 03 03-01',
      'Run DMX to 06M-07',
      'Run Unison to Stations & Sensors',
      'Run and land 0-10V control wiring',
      'Run network to Level 03',
    ]);
    const first = out.proposals[0]!;
    expect(first).toMatchObject({ kind: 'punch', subject: { entity_kind: 'cable_end', level_id: level.id }, discriminator: null });
    expect(first.payload).toMatchObject({ type: 'Cable not run', owner: 'EC', device_id: panel.id, level_id: level.id });
    expect(first.payload).not.toHaveProperty('device_text');
    expect(first.why).toBe('C-01 (DMX to Level 03 CT03LCPA) is Not installed: the wire has not been pulled.');
  });

  it('turns into a Termination item once the wire is run but not terminated; a DMX "no term kit" end is R3b\'s', () => {
    const b = new Build();
    const { level, panel, fixtures } = floor(b);
    const far = b.device(level, 'Equipment rack', { display_id: '06M-09' });
    b.cable('N', { device: panel, display_id: 'C-01', to_text: 'Network to Level 02', status: 'Issue', note: 'Net run, not terminated' }, { device: far });
    b.cable('F', { device: panel, display_id: 'C-02', to_text: 'Equipment rack Level 06', status: 'Issue', note: 'Run, not terminated' }, { device: far });
    b.cable('X', { device: panel, display_id: 'C-03', to_text: 'DMX to CT01LCPB', status: 'Issue', note: 'Run, not terminated at rack' }, { device: far });
    b.cable('X', { device: panel, display_id: 'C-04', to_text: 'DMX to Level B1', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far });
    b.cable('0-10V', { device: panel, display_id: 'C-05', to_text: 'Fixtures', status: 'Issue', note: 'Not landed' }, { placeholder: fixtures }, { single_row: true });
    b.cable('120V', { device: far, display_id: 'C-06', from_text: '120v Power', to_text: 'Equipment rack', status: 'Issue', note: 'Needs landing' }, null, { single_row: true });
    b.cable('U', { device: panel, display_id: 'C-07', status: 'Issue', note: '2 runs outside conduit' }, { device: far });
    const out = run(b, [R3a, R3b]);
    expect(out.proposals.map((p) => [p.rule_id, p.payload.item, p.payload.type, p.payload.owner])).toEqual([
      ['R3a', 'Terminate network to Level 02', 'Termination', 'ETC'],
      ['R3a', 'Terminate fiber to 06M-09', 'Termination', 'EC/ETC'],
      ['R3a', 'Terminate DMX to CT01LCPB', 'Termination', 'EC/ETC'],
      ['R3a', 'Land 0-10V control wiring', 'Termination', 'EC'],
      ['R3a', 'Land 120V power', 'Termination', 'EC'],
      ['R3b', 'Terminate DMX to Level B1', 'Missing part', 'EC/ETC'],
    ]);
    expect(out.proposals[0]!.discriminator).toBe('terminate');
  });

  it('R5: waits for the floor\'s survey; an open item with the same text already there means no draft', () => {
    const b = new Build();
    const { panel } = floor(b);
    const l03 = b.level('03'); // no Surveyed date
    const far = b.device(l03, 'Relay panel', { display_id: '03-01' });
    const c = b.cable('X', { device: panel, display_id: 'C-01', to_text: 'DMX to Level 03', status: 'Not installed' }, { device: far, to_text: 'DMX to Level 06M', status: 'Not installed' });
    expect(items(b, [R3a])).toEqual(['Run DMX to Level 03']); // the 03 end waits
    c.b!.surveyed_at = NOW; // someone surveyed it on an iPad → no longer waits; one item per wire, on side A
    expect(items(b, [R3a])).toEqual(['Run DMX to Level 03']);
    c.a.status = 'Installed, untested'; // only the far end is still unpulled → it carries the item
    expect(items(b, [R3a])).toEqual(['Run DMX to Level 06M']);
    b.punch(l03, { device_id: far.id, item: 'Run DMX to Level 06M', type: 'Cable not run' });
    expect(items(b, [R3a])).toEqual([]);
  });

  it('T119 (D218): an end holding an open item of the same kind gets no second, whatever its wording; a closed one or another kind does not count', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    const far = b.device(level, 'Relay panel', { display_id: '06M-02' });
    const run1 = b.cable('F', { device: panel, display_id: 'C-01', to_text: 'Equipment rack Level 28', status: 'Not installed' }, null);
    const term = b.cable('N', { device: panel, display_id: 'C-02', to_text: 'ERn4 Level 16', status: 'Issue', note: 'Run, not terminated' }, null);
    const kit = b.cable('X', { device: panel, display_id: 'C-03', to_text: 'DMX to Level 01', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far });
    expect(items(b, [R3a, R3b])).toEqual(['Run fiber to Equipment rack Level 28', 'Terminate network to ERn4 Level 16', 'Terminate DMX to Level 01']);
    // the master's wording, imported onto the ends (T119)
    const closed = b.punch(level, { device_id: panel.id, cable_end_id: run1.a.id, item: 'Run fiber to rack', type: 'Cable not run', tracking_status: 'Closed' });
    b.punch(level, { device_id: panel.id, cable_end_id: term.a.id, item: 'Secure the jack', type: 'Wiring' }); // another kind
    expect(items(b, [R3a, R3b])).toHaveLength(3);
    closed.tracking_status = 'Open';
    b.punch(level, { device_id: panel.id, cable_end_id: term.a.id, item: 'Terminate 2x network runs to ERn4 Level 16', type: 'Termination' });
    b.punch(level, { device_id: panel.id, cable_end_id: kit.a.id, item: 'Terminate DMX from Level 01', type: 'Missing part', notes: 'Waiting on DMX Termination Kits' });
    expect(items(b, [R3a, R3b])).toEqual([]);
  });

  it('raises one Run item per wire (D177): on the start of the run (side A), even a placeholder end; a Run item the rule made on the other end stands for the wire', () => {
    const b = new Build();
    const { level, panel, bus } = floor(b);
    const rack = b.device(level, 'Equipment rack', { display_id: '06M-09' });
    const nsps = b.device(level, 'NSPS', { display_id: '06M-05' });
    // both ends surveyed Not installed → side A, the start of the run
    b.cable('X', { device: panel, display_id: 'C-01', to_text: 'DMX to equipment rack', status: 'Not installed' }, { device: rack, display_id: 'C-02', to_text: 'DMX to CT06LCPA', status: 'Not installed' });
    // the run starts at the stations (a placeholder end): the item sits there, with no device
    b.cable('U', { placeholder: bus, level, display_id: 'C-03', to_text: 'Devices to P-NSPS-D', status: 'Not installed' }, { device: nsps, display_id: 'C-04', to_text: 'Unison from stations & sensors', status: 'Not installed' });
    // the rule's own item on the B end (accepted before A was surveyed) keeps A quiet
    const c = b.cable('N', { device: panel, display_id: 'C-05', to_text: 'Network to equipment rack', status: 'Not installed' }, { device: rack, display_id: 'C-06', to_text: 'Network to CT06LCPA', status: 'Not installed' });
    b.punch(level, { device_id: rack.id, cable_end_id: c.b!.id, item: 'Run network to CT06LCPA', type: 'Cable not run', rule_id: 'R3a' });
    const out = run(b, [R3a]);
    expect(out.proposals.map((p) => [p.payload.item, p.payload.device_id])).toEqual([
      ['Run DMX to equipment rack', panel.id],
      ['Run Unison to P-NSPS-D', null],
    ]);
  });

  it('names a single row\'s far end by its To text: a 120V run reads "Run 120V to P-NSPS-D Power Supply", never the power placeholder', () => {
    const b = new Build();
    const { level, power } = floor(b);
    const nsps = b.device(level, 'NSPS', { display_id: '06M-05' });
    const rack = b.device(level, 'Equipment rack', { display_id: '06M-09' });
    b.cable('120V', { device: nsps, display_id: 'C-01', from_text: '120v Power', to_text: 'P-NSPS-D Power Supply', status: 'Not installed', note: 'Not run' }, { placeholder: power }, { single_row: true });
    b.cable('120V', { device: rack, display_id: 'C-02', from_text: '120v Power', to_text: 'Equipment rack', status: 'Not installed', note: 'Not run' }, { placeholder: power }, { single_row: true });
    expect(items(b, [R3a])).toEqual(['Run 120V to P-NSPS-D Power Supply', 'Run 120V to Equipment rack']);
  });
});

describe('R3b termination kit item', () => {
  it('is a device-level Missing part item for EC/ETC with the master\'s note, keyed on the end', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    const far = b.device(level, 'Relay panel', { display_id: '06M-02' });
    const c = b.cable('X', { device: panel, display_id: 'C-01', to_text: 'DMX to Level 03 UFMP4s', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far });
    b.cable('U', { device: panel, display_id: 'C-02', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far }); // Unison takes no kits
    const out = run(b, [R3b]);
    expect(out.proposals).toHaveLength(1);
    expect(out.proposals[0]).toMatchObject({
      kind: 'punch',
      subject: { entity_kind: 'device', entity_id: panel.id, level_id: level.id },
      discriminator: c.a.id,
      payload: { item: 'Terminate DMX to Level 03 UFMP4s', type: 'Missing part', owner: 'EC/ETC', notes: 'Waiting on DMX Termination Kits', device_id: panel.id, cable_end_id: c.a.id, level_id: level.id },
    });
  });

  it('T103 (D213): every code that takes kits (X, F, N, NG by default), worded per code; a cable\'s own setting overrides its code', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    const far = b.device(level, 'Equipment rack', { display_id: '06M-09' });
    const issue = (display_id: string) => ({ device: panel, display_id, status: 'Issue' as const, note: 'Run, not terminated; no term kit' });
    b.cable('F', issue('C-01'), { device: far });
    b.cable('N', issue('C-02'), { device: far });
    b.cable('NG', issue('C-03'), { device: far });
    b.cable('X', issue('C-04'), { device: far }, { term_kit: false }); // this cable: no kits
    b.cable('D', issue('C-05'), { device: far }, { term_kit: true }); // DALI is off by code; this one takes kits
    b.cable('U', issue('C-06'), { device: far });
    expect(run(b, [R3b]).proposals.map((p) => [p.payload.item, p.payload.notes, p.payload.owner])).toEqual([
      ['Terminate fiber to 06M-09', 'Waiting on Fiber Termination Kits', 'EC/ETC'],
      ['Terminate network to 06M-09', 'Waiting on Network Termination Kits', 'EC/ETC'],
      ['Terminate network & ground to 06M-09', 'Waiting on Network Termination Kits', 'EC/ETC'],
      ['Terminate DALI to 06M-09', 'Waiting on DALI Termination Kits', 'EC/ETC'],
    ]);
    // the cables that take no kits get R3a's Termination item instead
    expect(run(b, [R3a]).proposals.map((p) => p.payload.item)).toEqual(['Terminate DMX to 06M-09', 'Terminate Unison to 06M-09']);
  });
});

describe('R3c address items per floor: Missing all / some Device Neuron IDs / IP addresses / DMX addresses (D49, D170, D245, D246, D258)', () => {
  /**
   * One numbering group (06 + 06M): an NSPS hosting the Unison pair (U end, no Neuron chip), two
   * stations riding the bus (Neuron) and one with its ID captured, a gateway with a network run and
   * a DMX run (IP and DMX), a relay panel on the DMX run (DMX) that carries a Neuron ID it does not
   * need, and a rack with only its 120V feed (nothing). 06 holds the NSPS, the panel and the rack.
   */
  function group() {
    const b = new Build();
    const l06 = b.level('06', { numbering_group_id: 'g6', floor_order: 7 });
    const l06m = b.level('06M', { numbering_group_id: 'g6', floor_order: 8 });
    const bus = b.placeholder('Stations & Sensors', 'station_bus');
    const nsps = b.device(l06, 'NSPS', { display_id: '06-02', device: 'P-NSPS-D' });
    b.cable('U', { device: nsps, status: 'Not installed' }, { placeholder: bus });
    const s10 = b.device(l06m, 'Station', { display_id: '06M-S10' });
    const s2 = b.device(l06m, 'Station', { display_id: '06M-S2' });
    const s1 = b.device(l06m, 'Station', { display_id: '06M-S1', neuron_id: '00A1B2C3D4E6' });
    const gw = b.device(l06m, 'Equipment', { display_id: '06M-03', device: 'RSN-DMX8-R' });
    b.cable('N', { device: gw, status: 'Not installed' }, null);
    const panel = b.device(l06, 'Relay panel', { display_id: '06-01', neuron_id: '00A1B2C3D4E5' });
    b.cable('X', { device: panel }, { device: gw });
    const rack = b.device(l06, 'Equipment rack', { display_id: '06-04' });
    b.cable('120V', { device: rack }, null, { single_row: true });
    const lv = (levelId: unknown) => (levelId === l06.id ? '06' : levelId === l06m.id ? '06M' : '?');
    const rp = (key: string, value: unknown): RuleParamRow => ({ id: `rp-${key}`, project_id: b.snap.projectId, rule_id: 'R3c', key, value, state: 'accepted', deleted_at: null });
    return { b, l06, l06m, nsps, s10, s2, s1, gw, panel, rack, lv, rp };
  }

  it('proposes one sort_last Information item per floor and kind: "all" with the Notes phrase when none has the address, "some" with the floor\'s list (T169)', () => {
    const { b, lv } = group();
    b.level('01', { numbering_group_id: 'g1' }); // a floor with no devices: nothing
    const out = run(b, [R3c]);
    expect(out.proposals.map((p) => [lv(p.payload.level_id), p.discriminator, p.payload.item, p.payload.owner, p.payload.device_text, p.payload.notes, p.why])).toEqual([
      ['06', 'dmx', 'Missing all Device DMX addresses', 'EC', 'All devices', 'All devices on this floor', 'The one device on Level 06 that needs a DMX address has none.'],
      ['06M', null, 'Missing some Device Neuron IDs', 'EC', 'See notes', '06M-S2, 06M-S10', '2 of the 3 devices on Level 06M that need a Neuron ID have none.'],
      ['06M', 'ip', 'Missing all Device IP addresses', 'ETC', 'All devices', 'All devices on this floor', 'The one device on Level 06M that needs an IP address has none.'],
      ['06M', 'dmx', 'Missing all Device DMX addresses', 'EC', 'All devices', 'All devices on this floor', 'The one device on Level 06M that needs a DMX address has none.'],
    ]);
    for (const p of out.proposals) {
      // the floors of a shared group (06 / 06M, D33) are each their own subject
      expect(p).toMatchObject({ kind: 'punch', subject: { entity_kind: 'level', entity_id: p.payload.level_id, level_id: p.payload.level_id } });
      expect(p.payload).toMatchObject({ type: 'Information', tracking_status: 'Open', sort_last: true });
    }
    expect(out.upkeep).toEqual([]);
    // the same output on every run (deterministic ids)
    expect(run(b, [R3c]).proposals.map((p) => p.id)).toEqual(out.proposals.map((p) => p.id));
  });

  it('a floor alone in its numbering group keeps T34\'s subject, key and inputs, so its accepted or rejected drafts stay where they were', () => {
    const b = new Build();
    const l = b.level('07', { numbering_group_id: 'g7' });
    b.device(l, 'Station', { display_id: '07-S1' });
    b.device(l, 'Station', { display_id: '07-S2' });
    const out = run(b, [R3c]);
    expect(out.proposals).toHaveLength(1);
    const subject = { entity_kind: 'numbering_group' as const, entity_id: 'g7', level_id: l.id };
    expect(out.proposals[0]).toMatchObject({ key: proposalKey('R3c', subject, null), subject, discriminator: null, inputs_hash: inputsHash({ group: 'g7' }) });
    expect(out.proposals[0]!.payload).toMatchObject({ item: 'Missing all Device Neuron IDs', notes: 'All devices on this floor', device_text: 'All devices' });
  });

  it('keeps an accepted item: Notes and the all / some wording follow the floor, Closed when every device has one, reopened on a new device (D170, D258)', () => {
    const { b, l06m, s10, s2, s1, gw, lv } = group();
    const neuron = b.punch(l06m, { item: 'Missing all Device Neuron IDs', type: 'Information', sort_last: true, device_text: 'All devices', proposal_id: 'prop-1' });
    const ip = b.punch(l06m, { item: 'Missing all Device IP addresses', type: 'Information', sort_last: true });
    let out = run(b, [R3c]);
    expect(out.proposals.map((p) => [lv(p.payload.level_id), p.discriminator])).toEqual([['06', 'dmx'], ['06M', 'dmx']]); // the DMX items are still to be made
    expect(out.upkeep).toEqual([
      { rule_id: 'R3c', entity: 'punch_item', id: neuron.id, fields: { notes: '06M-S2, 06M-S10', item: 'Missing some Device Neuron IDs', device_text: 'See notes' }, proposal_id: 'prop-1', why: '2 devices still without a Neuron ID' },
      { rule_id: 'R3c', entity: 'punch_item', id: ip.id, fields: { notes: 'All devices on this floor', item: 'Missing all Device IP addresses', device_text: 'All devices' }, proposal_id: null, why: '1 device still without an IP address' },
    ]);
    const apply = () => {
      for (const u of out.upkeep) Object.assign(b.snap.punchItems.find((p) => p.id === u.id)!, u.fields);
    };
    apply();
    expect(run(b, [R3c]).upkeep.map((u) => u.fields)).toEqual(out.upkeep.map((u) => u.fields)); // the same values: the engine writes nothing
    // the floor's one captured ID is cleared: none has one, the item reads "all" again
    s1.neuron_id = null;
    out = run(b, [R3c]);
    expect(out.upkeep[0]!.fields).toEqual({ notes: 'All devices on this floor', item: 'Missing all Device Neuron IDs', device_text: 'All devices' });
    apply();
    // every device gets its address: Closed, the wording left as it reads
    s10.neuron_id = '000000000002';
    s2.neuron_id = '000000000003';
    s1.neuron_id = '000000000004';
    gw.ip_address = '10.101.4.23';
    out = run(b, [R3c]);
    expect(out.upkeep.map((u) => u.fields)).toEqual([
      { notes: null, item: 'Missing all Device Neuron IDs', device_text: 'All devices', tracking_status: 'Closed', date_closed: '2026-10-15' },
      { notes: null, item: 'Missing all Device IP addresses', device_text: 'All devices', tracking_status: 'Closed', date_closed: '2026-10-15' },
    ]);
    apply();
    // a new sensor reopens the Neuron item, worded "some" (three of the four have theirs); the IP item stays closed
    b.device(l06m, 'Sensor', { display_id: '06M-D1' });
    out = run(b, [R3c]);
    expect(out.upkeep.map((u) => u.fields)).toEqual([
      { notes: '06M-D1', item: 'Missing some Device Neuron IDs', device_text: 'See notes', tracking_status: 'Open', date_closed: null },
      { notes: null, item: 'Missing all Device IP addresses', device_text: 'All devices' },
    ]);
  });

  it('an item kept for the whole group before T169 stays on its floor: it closes when that floor has none missing, and the other floor gets its own draft', () => {
    const { b, l06, lv } = group();
    const neuron = b.punch(l06, { item: 'Missing all Device Neuron IDs', type: 'Information', sort_last: true, device_text: 'All devices', notes: '06M-S2, 06M-S10', rule_id: 'R3c', proposal_id: 'prop-1' });
    const out = run(b, [R3c]);
    expect(out.upkeep).toEqual([
      { rule_id: 'R3c', entity: 'punch_item', id: neuron.id, fields: { notes: null, item: 'Missing all Device Neuron IDs', device_text: 'All devices', tracking_status: 'Closed', date_closed: '2026-10-15' }, proposal_id: 'prop-1', why: 'Every device has its Neuron ID' },
    ]);
    expect(out.proposals.filter((p) => p.discriminator === null).map((p) => [lv(p.payload.level_id), p.payload.item, p.payload.notes])).toEqual([['06M', 'Missing some Device Neuron IDs', '06M-S2, 06M-S10']]);
  });

  it('an R3c item is told from the others by its proposal\'s discriminator, else by its text; one worded otherwise keeps its Item and Device', () => {
    const { b, l06m, lv, rp } = group();
    b.snap.ruleParams = [rp('ip.item', 'Missing all IP addresses')];
    // an accepted IP item under the project's wording, and a rule-made item whose proposal says "dmx" though its text was edited
    const ip = b.punch(l06m, { item: 'Missing all IP addresses', type: 'Information', sort_last: true });
    b.snap.proposals.push({ id: 'prop-dmx', project_id: b.snap.projectId, rule_id: 'R3c', subject: { entity_kind: 'level', entity_id: l06m.id }, discriminator: 'dmx', kind: 'punch', payload: null, inputs_hash: null, state: 'accepted', decided_by_id: null, decided_at: null, deleted_at: null });
    const dmx = b.punch(l06m, { item: 'DMX addresses still to capture', device_text: 'Gateways', type: 'Information', sort_last: true, rule_id: 'R3c', proposal_id: 'prop-dmx' });
    const out = run(b, [R3c]);
    expect(out.proposals.map((p) => [lv(p.payload.level_id), p.discriminator])).toEqual([['06', 'dmx'], ['06M', null]]);
    expect(out.upkeep.map((u) => [u.id, u.fields])).toEqual([
      [ip.id, { notes: 'All devices on this floor', item: 'Missing all IP addresses', device_text: 'All devices' }],
      [dmx.id, { notes: 'All devices on this floor' }],
    ]);
  });

  it('the "some" wording, its Device text and the "all" Notes phrase are parameters; an item on the built-in wording takes the project\'s', () => {
    const { b, l06m, lv, rp } = group();
    b.snap.ruleParams = [rp('some.item', 'Neuron IDs still to capture'), rp('some.device_text', 'Listed in Notes'), rp('all.notes', 'None captured yet')];
    const out = run(b, [R3c]);
    expect(out.proposals.filter((p) => lv(p.payload.level_id) === '06M').map((p) => [p.discriminator, p.payload.item, p.payload.device_text, p.payload.notes])).toEqual([
      [null, 'Neuron IDs still to capture', 'Listed in Notes', '06M-S2, 06M-S10'],
      ['ip', 'Missing all Device IP addresses', 'All devices', 'None captured yet'],
      ['dmx', 'Missing all Device DMX addresses', 'All devices', 'None captured yet'],
    ]);
    const item = b.punch(l06m, { item: 'Missing some Device Neuron IDs', device_text: 'See notes', type: 'Information', sort_last: true });
    expect(run(b, [R3c]).upkeep).toMatchObject([{ id: item.id, fields: { notes: '06M-S2, 06M-S10', item: 'Neuron IDs still to capture', device_text: 'Listed in Notes' } }]);
  });

  it('a type\'s flag overrides the wires both ways; the rules\' code maps are parameters (D245 (1), D247)', () => {
    const { b, l06, l06m, nsps, panel, lv, rp } = group();
    // the NSPS type says Needed: the host is listed; a station type says Not needed: its devices drop
    b.libraryType('P-NSPS-D', 'NSPS', { needs_neuron_id: true });
    const station = b.libraryType('PI1002', 'Station', { needs_neuron_id: false, needs_ip_address: true });
    b.device(l06m, 'Station', { display_id: '06M-S7', library_type_id: station.id, ip_address: '10.101.4.7' });
    // the panel's type says no DMX address though a DMX run lands on it
    const erp = b.libraryType('ERP24-FT', 'Relay panel', { needs_dmx_address: false });
    panel.library_type_id = erp.id;
    let out = run(b, [R3c]);
    expect(out.proposals.map((p) => [lv(p.payload.level_id), p.discriminator, p.payload.notes])).toEqual([
      ['06', null, 'All devices on this floor'], // the NSPS, alone on 06
      ['06M', null, '06M-S2, 06M-S10'],
      ['06M', 'ip', '06M-03'], // "some": the station type's IP need counts 06M-S7, which has one
      ['06M', 'dmx', 'All devices on this floor'],
    ]);
    expect(nsps.display_id).toBe('06-02');
    // the project says a DALI run (D) needs a DMX address too, and its IP item belongs to EC/ETC
    b.snap.ruleParams = [rp('dmx_codes', { D: true }), rp('ip.owner', 'EC/ETC')];
    const dali = b.device(l06, 'Equipment', { display_id: '06-05', device: 'DALI gateway' });
    b.cable('D', { device: dali }, null);
    out = run(b, [R3c]);
    expect(out.proposals.filter((p) => p.discriminator === 'dmx').map((p) => [lv(p.payload.level_id), p.payload.notes])).toEqual([
      ['06', 'All devices on this floor'],
      ['06M', 'All devices on this floor'],
    ]);
    expect(out.proposals.find((p) => p.discriminator === 'ip')!.payload.owner).toBe('EC/ETC');
  });

  it('proposes nothing for a floor whose devices need no address', () => {
    const b = new Build();
    const l = b.level('07', { numbering_group_id: 'g7' });
    const rack = b.device(l, 'Equipment rack', { display_id: '07-01' });
    b.cable('120V', { device: rack }, null, { single_row: true });
    const nsps = b.device(l, 'NSPS', { display_id: '07-02' });
    b.cable('U', { device: nsps }, { placeholder: b.placeholder('Stations & Sensors', 'station_bus') });
    b.device(l, 'Relay panel', { display_id: '07-03' }); // no cable record, no type: nothing is known of its wires
    expect(run(b, [R3c]).proposals).toEqual([]);
  });

  it('R3f leaves the address items alone, whatever the project\'s punch_item vocabulary holds (the engine rewords them)', () => {
    const { b, l06m } = group();
    b.vocab('punch_item', 'Missing all Device Neuron IDs');
    b.punch(l06m, { item: 'Missing some Device Neuron IDs', type: 'Information', sort_last: true });
    const hand = b.punch(l06m, { item: 'Missing some labels', type: 'Information' });
    expect(run(b, [R3f]).findings.map((f) => f.subject.entity_id)).toEqual([hand.id]);
  });
});

describe('addressNeeds (T146, D245): what a device needs is read off the wires it gets', () => {
  const station = { category: 'Station' };
  const any = { category: 'Equipment' };
  it('U → Neuron ID, N / NG → IP address, X → DMX address; other codes nothing', () => {
    expect(addressNeeds(null, any, ['U'])).toEqual({ neuron: true, ip: false, dmx: false });
    expect(addressNeeds(null, any, ['N'])).toEqual({ neuron: false, ip: true, dmx: false });
    expect(addressNeeds(null, any, ['NG'])).toEqual({ neuron: false, ip: true, dmx: false });
    expect(addressNeeds(null, any, ['X'])).toEqual({ neuron: false, ip: false, dmx: true });
    expect(addressNeeds(null, any, ['X', 'N', 'U'])).toEqual({ neuron: true, ip: true, dmx: true });
    expect(addressNeeds(null, any, ['P', '0-10V', '120V', 'F', 'UV', 'D'])).toEqual({ neuron: false, ip: false, dmx: false });
    expect(addressNeeds(null, { category: 'Relay panel' }, [])).toEqual({ neuron: false, ip: false, dmx: false });
    expect(needsNeuronId(null, { category: 'Power Distribution' }, ['U'])).toBe(true);
  });
  it('a device with no cable record reads its accepted type\'s default cables; a draft type\'s count for nothing', () => {
    const type = { category: 'Touchscreen', state: 'accepted', default_cables: [{ code: 'N' }, { code: 'X' }] };
    expect(addressNeeds(type, any, [])).toEqual({ neuron: false, ip: true, dmx: true });
    expect(addressNeeds(type, any, null)).toEqual({ neuron: false, ip: true, dmx: true });
    expect(addressNeeds({ ...type, state: 'draft' }, any, [])).toEqual({ neuron: false, ip: false, dmx: false });
    // the device's own ends win over the type's templates
    expect(addressNeeds(type, any, ['U'])).toEqual({ neuron: true, ip: false, dmx: false });
  });
  it('a station or sensor rides the Stations & Sensors bus: Neuron ID with no ends of its own (D50, R2e)', () => {
    expect(addressNeeds(null, station, [])).toEqual({ neuron: true, ip: false, dmx: false });
    expect(addressNeeds(null, { category: 'Sensor' }, null)).toEqual({ neuron: true, ip: false, dmx: false });
    expect(addressNeeds({ category: 'Equipment', role: 'station' }, any, ['N'])).toEqual({ neuron: true, ip: true, dmx: false });
  });
  it('an NSPS or rack hosting the Unison pair needs no Neuron ID (D185), but an IP or DMX address when such a run lands on it', () => {
    expect(addressNeeds(null, { category: 'NSPS' }, ['U', '120V'])).toEqual({ neuron: false, ip: false, dmx: false });
    expect(addressNeeds(null, { category: 'Equipment Panels' }, ['U', 'N', 'X'])).toEqual({ neuron: false, ip: true, dmx: true });
    expect(addressNeeds({ category: 'Equipment', role: 'nsps' }, any, ['U'])).toEqual({ neuron: false, ip: false, dmx: false });
  });
  it('the type\'s explicit flag overrides both ways; null is by the wires', () => {
    expect(addressNeeds({ needs_neuron_id: true, category: 'NSPS' }, any, ['U'])).toEqual({ neuron: true, ip: false, dmx: false });
    expect(addressNeeds({ needs_neuron_id: false, category: 'Station' }, station, [])).toEqual({ neuron: false, ip: false, dmx: false });
    expect(addressNeeds({ needs_ip_address: true, needs_dmx_address: true }, any, [])).toEqual({ neuron: false, ip: true, dmx: true });
    expect(addressNeeds({ needs_ip_address: false, needs_dmx_address: false }, any, ['N', 'X', 'U'])).toEqual({ neuron: true, ip: false, dmx: false });
    expect(addressNeeds({ needs_neuron_id: null, needs_ip_address: null, needs_dmx_address: null }, any, ['N'])).toEqual({ neuron: false, ip: true, dmx: false });
  });
  it('reads the code maps from the project\'s parameters', () => {
    const params = new RuleParams([{ id: 'rp', project_id: 'p', rule_id: 'R3c', key: 'ip_codes', value: { N: false, F: true }, state: 'accepted', deleted_at: null }]);
    expect(addressNeeds(null, any, ['N'], params)).toEqual({ neuron: false, ip: false, dmx: false });
    expect(addressNeeds(null, any, ['F'], params)).toEqual({ neuron: false, ip: true, dmx: false });
    expect(addressNeeds(null, any, ['NG'], params).ip).toBe(true);
  });
});

describe('R3d / R3f item text lints', () => {
  it('flags test/commission items and, when the vocabulary exists, hand-typed items outside it', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    const t = b.punch(level, { device_id: panel.id, item: 'Test the panel', type: 'Information' });
    b.punch(level, { device_id: panel.id, item: 'Commissioning walk', type: 'Information', tracking_status: 'Closed' });
    const odd = b.punch(level, { device_id: panel.id, item: 'Something odd', type: 'Wiring' });
    b.punch(level, { device_id: panel.id, item: 'Run DMX to Level 03', type: 'Cable not run', rule_id: 'R3a' });
    b.punch(level, { device_id: panel.id, item: 'Land 0-10V control wiring', type: 'Termination' });
    expect(messages(b, [R3d, R3f])).toEqual(['Item mentions testing or commissioning: "Test the panel"']);
    b.vocab('punch_item', 'Land 0-10V control wiring', 'Test the panel');
    const out = run(b, [R3d, R3f]);
    expect(out.findings.map((f) => [f.lint_id, f.subject.entity_id])).toEqual([
      ['R3d', t.id],
      ['R3f', odd.id],
    ]);
  });
});

describe('R4 missing parts', () => {
  it('R4b: a DMX-kit item without a sourced part gets its kit, named after the run, sourced to the item', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    const far = b.device(level, 'Relay panel', { display_id: '06M-02' });
    const c = b.cable('X', { device: panel, display_id: 'C-01', to_text: 'DMX to Level 03', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far });
    const accepted = b.punch(level, { device_id: panel.id, cable_end_id: c.a.id, item: 'Terminate DMX to Level 03', type: 'Missing part', owner: 'EC/ETC', notes: 'Waiting on DMX Termination Kits', rule_id: 'R3b', proposal_id: 'p1' });
    const imported = b.punch(level, { device_id: panel.id, item: 'Terminate DMX', type: 'Missing part', owner: 'EC/ETC', notes: 'Waiting on DMX Termination Kits' });
    const sourced = b.punch(level, { device_id: panel.id, item: 'Terminate DMX to Level 01', type: 'Missing part', owner: 'EC/ETC', notes: 'Waiting on DMX Termination Kits' });
    b.part(level, { device_id: panel.id, part: 'DMX termination kit - Level 01 run' }, [{ target_kind: 'punch', target_id: sourced.id }]);
    b.punch(level, { device_id: panel.id, item: 'Terminate DMX to Level 04', type: 'Missing part', owner: 'EC/ETC', notes: 'Waiting on DMX Termination Kits', tracking_status: 'Closed' });
    const out = run(b, [R4b]);
    expect(out.proposals.map((p) => [p.discriminator, p.payload.part])).toEqual([
      [accepted.id, 'DMX termination kit - Level 03 run'],
      [imported.id, 'DMX termination kit - missing run'],
    ]);
    expect(out.proposals[0]).toMatchObject({
      kind: 'part',
      subject: { entity_kind: 'device', entity_id: panel.id, level_id: level.id },
      payload: { qty: 1, owner: 'EC', part_status: 'Needed', notes: 'Need to be ordered', device_id: panel.id, level_id: level.id, sources: [{ target_kind: 'punch', target_id: accepted.id }] },
    });
    expect(out.proposals[0]!.why).toBe(`#${accepted.number} "Terminate DMX to Level 03" waits on a DMX termination kit: one kit per end (R4b).`);
  });

  it('R4b (T103, D213): an accepted Run item gets a kit at each device end — the item\'s end sourced to the item, the far end to its end', () => {
    const b = new Build();
    const { level, panel, fixtures } = floor(b);
    const l03 = b.level('03', { surveyed: '2026-10-10' });
    const far = b.device(l03, 'Relay panel', { display_id: '03-01' });
    const c = b.cable('X', { device: panel, display_id: 'C-01', to_text: 'DMX to Level 03 CT03LCPA', status: 'Not installed' }, { device: far, display_id: 'C-04', to_text: 'DMX to Level 06M CT06LCPA' });
    const run1 = b.punch(level, { device_id: panel.id, cable_end_id: c.a.id, item: 'Run DMX to Level 03 CT03LCPA', type: 'Cable not run', rule_id: 'R3a', proposal_id: 'p1' });
    // a placeholder far end (fixtures) gets none; a network run takes kits too
    const fx = b.cable('X', { device: panel, display_id: 'C-02', to_text: 'DMX to B3A Canyon', status: 'Not installed' }, { placeholder: fixtures });
    const run2 = b.punch(level, { device_id: panel.id, cable_end_id: fx.a.id, item: 'Run DMX to B3A Canyon', type: 'Cable not run' });
    const n = b.cable('N', { device: panel, display_id: 'C-03', status: 'Not installed' }, { device: far, display_id: 'C-05' });
    const run3 = b.punch(level, { device_id: panel.id, cable_end_id: n.a.id, item: 'Run network to Level 03 03-01', type: 'Cable not run' });
    // Unison takes no kits; a closed Run item asks for nothing
    const u = b.cable('U', { device: panel, display_id: 'C-06', status: 'Not installed' }, { device: far });
    b.punch(level, { device_id: panel.id, cable_end_id: u.a.id, item: 'Run Unison to 03-01', type: 'Cable not run' });
    const done = b.cable('X', { device: panel, display_id: 'C-07', status: 'Installed, untested' }, { device: far });
    b.punch(level, { device_id: panel.id, cable_end_id: done.a.id, item: 'Run DMX to 03-01', type: 'Cable not run', tracking_status: 'Closed' });
    const out = run(b, [R4b]);
    expect(out.proposals.map((p) => [p.discriminator, p.payload.part, p.payload.level_id, p.payload.device_id, p.payload.sources])).toEqual([
      [run1.id, 'DMX termination kit - Level 03 CT03LCPA run', level.id, panel.id, [{ target_kind: 'punch', target_id: run1.id }]],
      [`${run1.id}:${c.b!.id}`, 'DMX termination kit - Level 06M CT06LCPA run', l03.id, far.id, [{ target_kind: 'cable_end', target_id: c.b!.id }]],
      [run2.id, 'DMX termination kit - B3A Canyon run', level.id, panel.id, [{ target_kind: 'punch', target_id: run2.id }]],
      [run3.id, 'Network termination kit - Level 03 03-01 run', level.id, panel.id, [{ target_kind: 'punch', target_id: run3.id }]],
      [`${run3.id}:${n.b!.id}`, 'Network termination kit - Level 06M 06M-01 run', l03.id, far.id, [{ target_kind: 'cable_end', target_id: n.b!.id }]],
    ]);
    expect(out.proposals[0]).toMatchObject({ kind: 'part', subject: { entity_kind: 'device', entity_id: panel.id }, payload: { qty: 1, owner: 'EC', part_status: 'Needed', notes: 'Need to be ordered' } });
    expect(out.proposals[1]!.why).toBe(`#${run1.number} "Run DMX to Level 03 CT03LCPA": the DMX run takes a termination kit at its far end too, C-04 (R4b).`);

    // the kits accepted, the wire pulled: the kit item that follows on either end adds no second kit
    b.part(level, { device_id: panel.id, part: 'DMX termination kit - Level 03 CT03LCPA run', rule_id: 'R4b' }, [{ target_kind: 'punch', target_id: run1.id }]);
    b.part(l03, { device_id: far.id, part: 'DMX termination kit - Level 06M CT06LCPA run', rule_id: 'R4b' }, [{ target_kind: 'cable_end', target_id: c.b!.id }]);
    run1.tracking_status = 'Closed';
    b.punch(level, { device_id: panel.id, cable_end_id: c.a.id, item: 'Terminate DMX to Level 03 CT03LCPA', type: 'Missing part', owner: 'EC/ETC', notes: 'Waiting on DMX Termination Kits', rule_id: 'R3b' });
    b.punch(l03, { device_id: far.id, cable_end_id: c.b!.id, item: 'Terminate DMX to Level 06M CT06LCPA', type: 'Missing part', owner: 'EC/ETC', notes: 'Waiting on DMX Termination Kits', rule_id: 'R3b' });
    expect(run(b, [R4b]).proposals.map((p) => p.discriminator)).toEqual([run2.id, run3.id, `${run3.id}:${n.b!.id}`]);
  });

  it('R4b (T103): the far end waits for its floor\'s survey (R5), and gets no kit on an out-of-scope level; a cable or code with kits off gets none', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    const l03 = b.level('03'); // not surveyed
    const l09 = b.level('09', { in_scope: false, surveyed: '2026-10-01' });
    const far03 = b.device(l03, 'Relay panel', { display_id: '03-01' });
    const far09 = b.device(l09, 'Relay panel', { display_id: '09-01' });
    const a = b.cable('X', { device: panel, display_id: 'C-01', status: 'Not installed' }, { device: far03 });
    const r1 = b.punch(level, { device_id: panel.id, cable_end_id: a.a.id, item: 'Run DMX to Level 03 03-01', type: 'Cable not run' });
    const c = b.cable('F', { device: panel, display_id: 'C-02', status: 'Not installed' }, { device: far09 });
    const r2 = b.punch(level, { device_id: panel.id, cable_end_id: c.a.id, item: 'Run fiber to Level 09 09-01', type: 'Cable not run' });
    const off = b.cable('X', { device: panel, display_id: 'C-03', status: 'Not installed' }, { device: far03 }, { term_kit: false });
    b.punch(level, { device_id: panel.id, cable_end_id: off.a.id, item: 'Run DMX to Level 03 03-01', type: 'Cable not run' });
    expect(run(b, [R4b]).proposals.map((p) => [p.discriminator, p.payload.part])).toEqual([
      [r1.id, 'DMX termination kit - Level 03 03-01 run'],
      [r2.id, 'Fiber termination kit - Level 09 09-01 run'],
    ]);
    l03.surveyed = '2026-10-16';
    expect(run(b, [R4b]).proposals.map((p) => p.discriminator)).toEqual([r1.id, `${r1.id}:${a.b!.id}`, r2.id]);
  });

  it('R4a / R4d: owner other than EC, re-pulled wire and network kits are findings', () => {
    const b = new Build();
    const { level, panel } = floor(b);
    b.part(level, { device_id: panel.id, part: 'DMX termination kit - Level 03 run', owner: 'ETC' });
    b.part(level, { device_id: panel.id, part: 'Belden 8471 re-pull' });
    b.part(level, { device_id: panel.id, part: 'Network termination kit' });
    b.part(level, { device_id: panel.id, part: 'ERP-FT-LVD' });
    // T103 (D213): network kits are parts while N / NG take kits (the default) …
    expect(messages(b, [R4a, R4d])).toEqual([
      "Owner ETC: missing parts are the EC's",
      'Re-pulled wire is not a part: "Belden 8471 re-pull"',
    ]);
    // … and, sourced to a cable, only when that cable takes them
    const far = b.device(level, 'Equipment rack', { display_id: '06M-09' });
    const c = b.cable('N', { device: panel, display_id: 'C-01' }, { device: far }, { term_kit: false });
    b.part(level, { device_id: panel.id, part: 'Network termination kit - 06M-09 run', rule_id: 'R4b' }, [{ target_kind: 'cable_end', target_id: c.a.id }]);
    expect(messages(b, [R4d])).toEqual(['Re-pulled wire is not a part: "Belden 8471 re-pull"', 'Network termination kits are not parts: "Network termination kit - 06M-09 run"']);
    b.snap.ruleParams = [{ id: 'rp', project_id: b.snap.projectId, rule_id: 'R4b', key: 'kit', value: { N: false, NG: false }, state: 'accepted', deleted_at: null }];
    expect(messages(b, [R4d])).toEqual([
      'Re-pulled wire is not a part: "Belden 8471 re-pull"',
      'Network termination kits are not parts: "Network termination kit"',
      'Network termination kits are not parts: "Network termination kit - 06M-09 run"',
    ]);
  });
});

describe('E5 and the accessory finding', () => {
  it('offers the 0-10V end Issue "Not landed" and the panel "Land 0-10V control wiring"; any short accessory is a finding', () => {
    const b = new Build();
    const { level, panel, fixtures } = floor(b);
    b.accessory(panel, 'ERP-FT-LVD', 2, 1);
    b.accessory(panel, 'ERP-RTO', 1, 1);
    const other = b.device(level, 'NSPS', { display_id: '06M-05' });
    b.accessory(other, 'Power supply', 1, 0);
    const c = b.cable('0-10V', { device: panel, display_id: 'C-08', to_text: 'Fixtures', status: 'Installed, untested' }, { placeholder: fixtures }, { single_row: true });
    const out = run(b, [E5, Acc]);
    expect(out.proposals.map((p) => [p.kind, p.subject.entity_id, p.discriminator, p.payload.now ?? p.payload.item])).toEqual([
      ['status', c.a.id, 'E5', 'Issue'],
      ['punch', panel.id, 'E5', 'Land 0-10V control wiring'],
    ]);
    expect(out.proposals[0]!.payload.extra).toEqual({ note: 'Not landed', status_source: 'derived' });
    expect(out.proposals[1]!.payload).toMatchObject({ type: 'Wiring', owner: 'EC', device_id: panel.id, cable_end_id: c.a.id, level_id: level.id });
    expect(out.findings.map((f) => [f.subject.entity_id, f.message])).toEqual([
      [panel.id, 'ERP-FT-LVD: found 1 of 2'],
      [other.id, 'Power supply: found 0 of 1'],
    ]);
    // the end accepted as Issue "Not landed": the status draft goes, R3a's Termination item is the one "Land …" draft
    c.a.status = 'Issue';
    c.a.note = 'Not landed';
    const both = run(b, [E5, R3a]);
    expect(both.proposals.map((p) => [p.rule_id, p.payload.item])).toEqual([['R3a', 'Land 0-10V control wiring']]);
  });
});

describe('the registry', () => {
  it('runs every rule without a problem, deterministically, and leaves an empty project alone', () => {
    const b = new Build();
    const { level, panel, fixtures, bus } = floor(b);
    const far = b.device(level, 'Equipment rack', { display_id: '06M-09', status: 'Issue' });
    b.cable('X', { device: panel, display_id: 'C-03', to_text: 'DMX to 06M-09', status: 'Issue', note: 'Run, not terminated; no term kit' }, { device: far });
    b.cable('0-10V', { device: panel, display_id: 'C-08', to_text: 'Fixtures', status: 'Issue', note: 'Not landed' }, { placeholder: fixtures }, { single_row: true });
    b.cable('U', { device: panel, to_text: 'Stations & Sensors', status: 'Not installed' }, { placeholder: bus });
    b.accessory(panel, 'ERP-FT-LVD', 2, 1);
    const a = run(b, RULES);
    const c = run(b, RULES);
    expect(a.problems).toEqual([]);
    expect(a.proposals.map((p) => p.id)).toEqual(c.proposals.map((p) => p.id));
    expect(a.proposals.map((p) => `${p.rule_id} ${p.payload.item ?? p.payload.part ?? p.payload.now ?? (p.payload.cable as { cable: string }).cable}`).sort()).toEqual(
      [
        'R3a Land 0-10V control wiring',
        'R3a Run Unison to Stations & Sensors',
        'R3b Terminate DMX to 06M-09',
        'R3c Missing all Device Neuron IDs',
        'R3c Missing all Device DMX addresses',
      ].sort(),
    );
    // the T36 lints name what the drafts would add: the Neuron and DMX items (no cable by role any more, T199)
    expect(a.findings.map((f) => f.lint_id).sort()).toEqual(['Acc', 'R1.no_item', 'lint.neuron_item', 'lint.dmx_item'].sort());
    expect(RULES.map((r) => r.id)).toEqual([
      'R1', 'R2a', 'R2b', 'R2c', 'R2d', 'R2e', 'R2f', 'R2g', 'R3a', 'R3b', 'R3c', 'R3d', 'R3f', 'R4a', 'R4b', 'R4d', 'E5', 'Acc',
      'lint.cable_needs_accessory', 'lint.item_owner', 'lint.neuron_item', 'lint.vocab', 'lint.type_category', 'lint.type_gone', 'lint.far_end', 'lint.fed_from', 'lint.end_status',
      'lint.neuron_dup', 'lint.ip_dup', 'lint.id_dup', 'lint.deleted_link', 'lint.pin_sheet', 'lint.locked_drafts', 'lint.accessory_group', 'ruling',
    ]);
    const empty = run(new Build(), RULES);
    expect(empty).toMatchObject({ proposals: [], findings: [], upkeep: [], problems: [] });
  });
});

describe('roles (T112, D201): R2e\'s hosts and stations, the 120V To text and the Neuron ID exception read the device role, not the category string', () => {
  it("a type's role governs; the D196 categories with no type imply a role only where one is named", () => {
    const b = new Build();
    const { level, power } = floor(b);
    // an NSPS of the D196 `Equipment` category: its type says what it is, and requires a 120V feed
    const feed = { code: '120V', single_row: true, qty: 1 };
    const nspsType = b.libraryType('P-NSPS-D-KIT', 'Equipment', { role: 'nsps', default_cables: [feed] });
    const nsps = b.device(level, 'Equipment', { display_id: '06M-05', device: 'P-NSPS-D-KIT', library_type_id: nspsType.id });
    // a gateway of the same category, its type naming no role: no To by role, so the feed reads To the device
    const gwType = b.libraryType('RSN-DMX8-R', 'Equipment', { default_cables: [feed] });
    const gateway = b.device(level, 'Equipment', { display_id: '06M-06', device: 'RSN-DMX8-R', library_type_id: gwType.id });
    // a rack shell in Equipment Panels: the category names the role
    const rackType = b.libraryType('Equipment Rack 18U', 'Equipment Panels', { default_cables: [feed] });
    const rack = b.device(level, 'Equipment Panels', { display_id: '06M-07', device: 'Equipment Rack 18U' });
    const out = run(b, [R2g]);
    expect(out.proposals.map((p) => [p.subject.entity_id, ...(['from_text', 'to_text'] as const).map((k) => (p.payload.ends as Record<string, unknown>[])[0]![k])])).toEqual([
      [nsps.id, '120v Power', 'P-NSPS-D Power Supply'],
      [gateway.id, '120v Power', 'RSN-DMX8-R'], // a feed with no To by role runs To the device itself (T204)
      [rack.id, '120v Power', 'Equipment rack'],
    ]);
    expect(out.proposals[0]!.why).toBe('06M-05 is a P-NSPS-D-KIT (library: 120V → P-NSPS-D Power Supply).');
    expect(out.proposals.every((p) => (p.payload.ends as Record<string, unknown>[])[1]!.placeholder_id === power.id)).toBe(true);
    expect(rackType.role).toBeNull();
    // R2e reads roles too: an `Equipment` device whose type says station runs its Unison to the level's
    // host, and the NSPS (by its type's role) gets none of its own, only its generic row
    const keypad = b.libraryType('PI1002', 'Equipment', { role: 'station' });
    const station = b.device(level, 'Equipment', { display_id: '06M-S1', device: 'PI1002', library_type_id: keypad.id });
    level.unison_host_id = nsps.id;
    expect(run(b, [R2e]).proposals.map((p) => [p.subject.entity_id, p.discriminator, (p.payload.ends as Record<string, unknown>[])[0]!.from_text])).toEqual([
      [station.id, 'U', 'PI1002 S1'],
      [nsps.id, 'bus', 'P-NSPS-D-KIT'],
    ]);
  });

  it('addressNeeds: the Neuron exception reads the role of the type (its role, else its category), else the device category', () => {
    expect(needsNeuronId({ needs_neuron_id: null, category: 'Equipment', role: 'nsps' }, { category: 'Equipment' }, ['U'])).toBe(false);
    expect(needsNeuronId({ needs_neuron_id: null, category: 'Equipment', role: 'other' }, { category: 'NSPS' }, ['U'])).toBe(true);
    expect(needsNeuronId({ needs_neuron_id: null, category: 'Equipment', role: null }, { category: 'NSPS' }, ['U'])).toBe(true); // Equipment names no role
    expect(needsNeuronId({ needs_neuron_id: true, category: null, role: 'equipment_rack' }, { category: 'Equipment Panels' }, [])).toBe(true);
    expect(needsNeuronId(null, { category: 'Equipment Panels' }, ['U'])).toBe(false);
    expect(needsNeuronId(null, { category: 'Power Distribution' }, ['U'])).toBe(true);
    // a station type of a category naming no role still rides the bus by its role
    expect(needsNeuronId({ needs_neuron_id: null, category: 'Equipment', role: 'station' }, { category: 'Equipment' }, [])).toBe(true);
  });
});

describe("a device's cables come from the library: accessories add theirs (T199, D288–D294)", () => {
  const ends = (p: { payload: Record<string, unknown> }) => p.payload.ends as Record<string, unknown>[];
  const cableOf = (p: { payload: Record<string, unknown> }) => p.payload.cable as Record<string, unknown>;

  /** An Echo relay panel type: DMX and panic of its own, a 0-10V option-card slot and a DALI kit slot. */
  function echo(b: Build) {
    const f = floor(b);
    const card = b.libraryType('ERP-FT-LVD', 'Power Distribution', { aliases: ['0-10V Option Kit - FT (24 CH)'], default_cables: [{ code: '0-10V', single_row: true, qty: 24 }] });
    const dali = b.libraryType('ERP-FT-DALI', 'Power Distribution', { default_cables: [{ code: 'D', single_row: true, qty: 24 }] });
    const type = b.libraryType('ERP24-FT', 'Power Distribution', {
      role: 'relay_panel',
      aliases: ['CT06LCPA'],
      default_cables: [{ code: 'X' }],
      optional_accessories: [
        { model: 'ERP-FT-LVD', expected_qty: null, max_quantity: 2 },
        { model: 'ERP-FT-DALI', expected_qty: null, max_quantity: 2 },
      ],
    });
    return { ...f, card, dali, type };
  }

  it('golden case: no 0-10V card → no 0-10V draft, no offer, and a 0-10V end is a finding; card added → the run is drafted (required) or offered (optional), × the card count; card row deleted → the finding, the cable untouched', () => {
    const b = new Build();
    const { panel, fixtures, card } = echo(b);
    // no card: the panel takes X only; 0-10V is neither drafted nor offered (D288 (4), D289 (1))
    let plan = cablesOfDevice(typesOf(b), panel, []);
    expect(plan.required.map((r) => r.cable.code)).toEqual(['X']);
    expect(plan.optional).toEqual([]);
    expect(plan.absent).toEqual([{ model: 'ERP-FT-LVD', codes: ['0-10V'] }, { model: 'ERP-FT-DALI', codes: ['D'] }]);
    expect(run(b, [R2g]).proposals.map((p) => p.discriminator)).toEqual(['X']);
    expect(run(b, [LintCableNeedsAccessory]).findings).toEqual([]);
    // a 0-10V end on it: the finding names the accessory; nothing is changed
    const run10 = b.cable('0-10V', { device: panel, to_text: 'Fixtures' }, { placeholder: fixtures }, { single_row: true });
    const flagged = run(b, [R2g, LintCableNeedsAccessory]);
    expect(flagged.findings.map((x) => [x.lint_id, x.subject.entity_id, x.subject.discriminator, x.message])).toEqual([['lint.cable_needs_accessory', panel.id, '0-10V', '06M-01: 0-10V needs ERP-FT-LVD']]);
    expect(flagged.upkeep).toEqual([]);
    run10.cable.deleted_at = NOW; // set the run aside for the draft checks below

    // two cards (the row's expected quantity): the card's required run is the panel's, one row of 2 × 24
    const row = b.accessory(panel, '0-10V Option Kit - FT (24 CH)', 2, null); // named by its alias, as a BOM line does
    plan = cablesOfDevice(typesOf(b), panel, b.snap.accessories);
    expect(plan.carried.map((c) => [c.model, c.count, c.forced])).toEqual([['ERP-FT-LVD', 2, false]]);
    expect(plan.required.map((r) => [r.cable.code, r.cable.qty, r.via])).toEqual([['X', null, null], ['0-10V', 48, 'ERP-FT-LVD']]);
    const drafted = run(b, [R2g]).proposals.find((p) => p.discriminator === '0-10V')!;
    expect(drafted.payload).toMatchObject({
      cable: { cable: '0-10V', qty: 48, single_row: true, origin: 'library' },
      ends: [
        { side: 'A', device_id: panel.id, from_text: 'CT06LCPA', to_text: 'Fixtures' },
        { side: 'B', endpoint_kind: 'placeholder', placeholder_id: fixtures.id, from_text: 'Fixtures' },
      ],
    });
    expect(drafted.why).toBe('06M-01 carries ERP-FT-LVD (library: 0-10V → Fixtures).');
    // found counts where nothing is expected; a row with neither still counts once (found or not)
    row.expected_qty = null;
    row.found_qty = 1;
    expect(cablesOfDevice(typesOf(b), panel, b.snap.accessories).required[1]!.cable.qty).toBe(24);
    row.found_qty = 0;
    expect(cablesOfDevice(typesOf(b), panel, b.snap.accessories).carried[0]!.count).toBe(1);
    row.expected_qty = 2;

    // "just because a panel has a card does not mean it has to have a 0-10V run" (D292 (1)): the
    // card's row answered Optional is offered, never drafted
    card.optional_cables = card.default_cables;
    card.default_cables = null;
    plan = cablesOfDevice(typesOf(b), panel, b.snap.accessories);
    expect(plan.optional.map((r) => [r.cable.code, r.cable.qty, r.via])).toEqual([['0-10V', 48, 'ERP-FT-LVD']]);
    expect(run(b, [R2g]).proposals.map((p) => p.discriminator)).toEqual(['X']);
    // a draft card type's rows are offered only, default ones too (D288 (2))
    card.default_cables = card.optional_cables;
    card.optional_cables = null;
    card.state = 'draft';
    expect(cablesOfDevice(typesOf(b), panel, b.snap.accessories)).toMatchObject({ required: [{ cable: { code: 'X' } }], optional: [{ cable: { code: '0-10V', qty: 48 } }] });
    card.state = 'accepted';

    // with the card and the run there, all is quiet; delete the card row: the finding, the cable untouched
    run10.cable.deleted_at = null;
    expect(run(b, [R2g, LintCableNeedsAccessory])).toMatchObject({ findings: [], proposals: [{ discriminator: 'X' }] });
    (row as { deleted_at: string | null }).deleted_at = NOW;
    const after = run(b, [R2g, LintCableNeedsAccessory]);
    expect(after.findings.map((x) => x.message)).toEqual(['06M-01: 0-10V needs ERP-FT-LVD']);
    expect(after.proposals.map((p) => p.discriminator)).toEqual(['X']);
    expect(after.upkeep).toEqual([]);
    expect(run10.cable.deleted_at).toBeNull();
  });

  it('a DALI option kit adds D × 24, one row per device (two kits: 48); a run that is not single-row comes once per accessory; a code no slot could give is not the lint\'s business', () => {
    const b = new Build();
    const { panel, level } = echo(b);
    b.accessory(panel, 'ERP-FT-DALI', 1, null);
    let out = run(b, [R2g]);
    expect(out.proposals.map((p) => [p.discriminator, cableOf(p).qty, cableOf(p).single_row])).toEqual([['X', null, false], ['D', 24, true]]);
    // D has no far end among the settings: the row's far end is left for a person
    expect(ends(out.proposals[1]!)).toMatchObject([{ device_id: panel.id, to_text: null }, { endpoint_kind: null, from_text: null }]);
    b.snap.accessories[0]!.expected_qty = 2;
    expect(run(b, [R2g]).proposals.map((p) => [p.discriminator, cableOf(p).qty])).toEqual([['X', null], ['D', 48]]);
    // a network module ×2 with one N port each: two runs, after the type's own
    const net = b.libraryType('ERn-Net', 'Equipment', { default_cables: [{ code: 'N' }] });
    const rackType = b.libraryType('ERn2', 'Equipment Panels', { default_cables: [{ code: 'N' }], optional_accessories: [{ model: 'ERn-Net', expected_qty: null, max_quantity: 2 }] });
    const rack = b.device(level, 'Equipment Panels', { display_id: '06M-09', library_type_id: rackType.id });
    b.accessory(rack, 'ERn-Net', 2, null);
    out = run(b, [R2g]);
    expect(out.proposals.filter((p) => p.subject.entity_id === rack.id).map((p) => [p.discriminator, (p.inputs_hash ? p.why : '')])).toEqual([
      ['N', '06M-09 is a ERn2 (library: N → its far end).'],
      ['N#2', '06M-09 carries ERn-Net (library: N → its far end).'],
      ['N#3', '06M-09 carries ERn-Net (library: N → its far end).'],
    ]);
    expect(net.state).toBe('accepted');
    // a fiber end on the rack: no slot of its type gives F, so this lint says nothing
    b.cable('F', { device: rack });
    expect(run(b, [LintCableNeedsAccessory]).findings).toEqual([]);
  });

  it("the NSPS kit's forced supply counts without a row: its 120V is the kit's, once (D288 (3)); a choose-among alternative does not", () => {
    const b = new Build();
    const { level, power } = floor(b);
    const supply = b.libraryType('P-NSPS-D Power Supply', 'Power Supplies', { accessory_only: true, default_cables: [{ code: '120V', single_row: true, qty: 1 }] } as never);
    const boxA = b.libraryType('Back box A', 'Wall Plates', { default_cables: [{ code: 'NG' }] });
    const kit = b.libraryType('P-NSPS-D-KIT', 'Equipment', {
      role: 'nsps',
      default_cables: [{ code: 'N' }],
      optional_accessories: [
        { model: 'P-NSPS-D Power Supply', expected_qty: 1, max_quantity: 1 },
        // one of these back boxes (D202): an alternative has no expected quantity of its own
        { model: 'Back box A', expected_qty: null, max_quantity: 1, group: { label: 'Back boxes', min: 1, max: 1 } },
      ],
    });
    const nsps = b.device(level, 'Equipment', { display_id: '06M-05', device: 'P-NSPS-D-KIT', library_type_id: kit.id });
    const plan = cablesOfDevice(typesOf(b), nsps, []);
    expect(plan.carried.map((c) => [c.model, c.count, c.forced])).toEqual([['P-NSPS-D Power Supply', 1, true]]);
    expect(plan.absent).toEqual([{ model: 'Back box A', codes: ['NG'] }]);
    const out = run(b, [R2g]);
    expect(out.proposals.map((p) => p.discriminator)).toEqual(['N', '120V']);
    // the feed reads From 120v Power, To by what it feeds (an NSPS, D52), the far end the placeholder
    expect(out.proposals[1]!.payload).toMatchObject({
      cable: { cable: '120V', qty: 1, single_row: true },
      ends: [
        { side: 'A', device_id: nsps.id, from_text: '120v Power', to_text: 'P-NSPS-D Power Supply' },
        { side: 'B', endpoint_kind: 'placeholder', placeholder_id: power.id, from_text: '120v Power' },
      ],
    });
    // the supply's own row on the device changes nothing (a row wins over its slot): still once
    b.accessory(nsps, 'P-NSPS-D Power Supply', 1, 0);
    expect(run(b, [R2g]).proposals.map((p) => [p.discriminator, cableOf(p).qty])).toEqual([['N', null], ['120V', 1]]);
    expect(supply.state).toBe('accepted');
    expect(boxA.state).toBe('accepted');
    // a forced slot inside a group still counts (the ERn2's processor is one of its "two ERn modules")
    kit.optional_accessories = [{ model: 'Back box A', expected_qty: 1, max_quantity: 1, group: { label: 'Modules', min: 2, max: 2 } }];
    expect(cablesOfDevice(typesOf(b), nsps, []).carried.map((c) => [c.model, c.count, c.forced])).toEqual([['Back box A', 1, true]]);
  });

  /** A floor with a relay panel and an EBDK whose types take P (the DaVinci import's rows: the EBDK's three outputs on one single row). */
  function panic(b: Build) {
    const f = floor(b);
    b.libraryType('CT06LCPA', 'Power Distribution', { role: 'relay_panel', default_cables: [{ code: 'P', single_row: true, qty: 1 }] });
    b.libraryType('EBDK', 'Emergency Equipment', { role: 'ebdk', default_cables: [{ code: 'P', single_row: true, qty: 3 }] });
    const ebdk = b.device(f.level, 'Emergency Equipment', { display_id: '06M-03', device: 'EBDK' });
    return { ...f, ebdk };
  }
  const drafted = (b: Build) => run(b, [R2g]).proposals.map((p) => [p.subject.entity_id, p.discriminator]);

  it("panic starts at the EBDK (T206, D300 (6)): a panel's panic run is an input From the panic source To the panel; the EBDK's own run goes to a device a person picks, never assumed (D294)", () => {
    const b = new Build();
    const { panel, ebdk } = panic(b);
    const source = b.placeholder('Panic source (by others)', 'external');
    const out = run(b, [R2g]).proposals;
    const of = (id: string) => out.find((p) => p.subject.entity_id === id)!;
    // the panel receives panic from a third party: From the source placeholder, never its own name, To the panel
    expect(of(panel.id).payload).toMatchObject({
      cable: { cable: 'P', single_row: true, qty: 1, origin: 'library' },
      ends: [
        { side: 'A', device_id: panel.id, from_text: 'Panic source (by others)', to_text: 'CT06LCPA', status: 'Installed, untested', status_source: 'derived' },
        { side: 'B', endpoint_kind: 'placeholder', placeholder_id: source.id, from_text: 'Panic source (by others)', to_text: null },
      ],
    });
    expect(JSON.stringify(of(panel.id).payload)).not.toContain(ebdk.id); // the level's one EBDK is not assumed either
    expect(of(panel.id).why).toBe('06M-01 is a CT06LCPA (library: P → CT06LCPA).');
    // the EBDK creates the output: From the EBDK, its To and far end left for a person to pick
    expect(of(ebdk.id).payload).toMatchObject({
      cable: { cable: 'P', single_row: true, qty: 3 },
      ends: [
        { side: 'A', device_id: ebdk.id, from_text: 'EBDK', to_text: null, status: 'Installed, untested', status_source: 'derived' },
        { side: 'B', endpoint_kind: null, from_text: null, to_text: null },
      ],
    });
    expect(JSON.stringify(of(ebdk.id).payload)).not.toContain(panel.id);
    expect(of(ebdk.id).why).toBe('06M-03 is a EBDK (library: P → its far end).');
    // accepted as it stands, the EBDK's run has no far end until a person picks the device; the
    // panel's input, with its source placeholder, is complete
    b.cable('P', { device: ebdk }, {}, { single_row: true });
    b.cable('P', { device: panel, from_text: 'Panic source (by others)', to_text: 'CT06LCPA' }, { placeholder: source, from_text: 'Panic source (by others)' }, { single_row: true });
    expect(run(b, [R2g]).proposals).toEqual([]);
    expect(run(b, [LintFarEnd]).findings.map((x) => x.message)).toEqual(['06M-03 panic end: panic cable, the far end names no device or placeholder']);
  });

  it('a project without the panic source placeholder: the input names the source as text, and the far-end lint asks for it once made; the label is a project setting (T206)', () => {
    const b = new Build();
    const { panel } = panic(b);
    const p = run(b, [R2g]).proposals.find((x) => x.subject.entity_id === panel.id)!;
    expect(ends(p)).toMatchObject([{ from_text: 'Panic source (by others)', to_text: 'CT06LCPA' }, { endpoint_kind: null, from_text: 'Panic source (by others)' }]);
    expect(ends(p)[1]!.placeholder_id).toBeUndefined();
    // the project's own label (Rule defaults) re-words the draft; a blank one keeps the default, never the device's name
    b.snap.ruleParams = [{ id: 'x', project_id: b.snap.projectId, rule_id: 'R2g', key: 'panic_source', value: 'Fire alarm (by others)', state: 'accepted', deleted_at: null }];
    const fire = b.placeholder('Fire alarm (by others)', 'external');
    const mine = run(b, [R2g]).proposals.find((x) => x.subject.entity_id === panel.id)!;
    expect(ends(mine)).toMatchObject([{ from_text: 'Fire alarm (by others)', to_text: 'CT06LCPA' }, { endpoint_kind: 'placeholder', placeholder_id: fire.id }]);
    expect(mine.inputs_hash).not.toBe(p.inputs_hash);
    b.snap.ruleParams[0]!.value = '  ';
    expect(ends(run(b, [R2g]).proposals.find((x) => x.subject.entity_id === panel.id)!)[0]!.from_text).toBe('Panic source (by others)');
    // accepted as text only, the far end names nothing: the lint flags it until a person picks the source
    b.snap.ruleParams = [];
    b.cable('P', { device: panel, from_text: 'Panic source (by others)', to_text: 'CT06LCPA' }, { from_text: 'Panic source (by others)' }, { single_row: true });
    expect(run(b, [LintFarEnd]).findings.map((x) => x.message)).toEqual(['06M-01 panic end: panic cable, the far end "Panic source (by others)" names no device or placeholder']);
  });

  it("the no-duplicate case: an EBDK picked as a device's panic source is that EBDK's own run — one cable, and R2g drafts a second for neither (T206)", () => {
    const b = new Build();
    const { level, panel, ebdk } = panic(b);
    const source = b.placeholder('Panic source (by others)', 'external');
    const panel2 = b.device(level, 'Relay panel', { display_id: '06M-02', device: 'CT06LCPA', panel_name: 'CT06LCPB' });
    expect(drafted(b)).toEqual([[panel.id, 'P'], [ebdk.id, 'P'], [panel2.id, 'P']]);
    // the panel's input accepted on its source placeholder: the EBDK's own run is still to draft
    const input = b.cable('P', { device: panel, from_text: 'Panic source (by others)', to_text: 'CT06LCPA' }, { placeholder: source, from_text: 'Panic source (by others)' }, { single_row: true });
    expect(drafted(b)).toEqual([[ebdk.id, 'P'], [panel2.id, 'P']]);
    // a person picks the EBDK as its source (the end editor): the same cable now ends on the EBDK —
    // it is the EBDK's run, so the EBDK drafts nothing, and the panel still has its one run
    Object.assign(input.b!, { endpoint_kind: 'device', placeholder_id: null, device_id: ebdk.id, level_id: level.id, from_text: 'EBDK', to_text: 'Panic to CT06LCPA' });
    input.a.from_text = 'EBDK';
    expect(drafted(b)).toEqual([[panel2.id, 'P']]);
    expect(b.snap.cables.filter((c) => c.cable === 'P' && !c.deleted_at)).toHaveLength(1);
    // the EBDK's run accepted the other way round (a riser draft: From the EBDK, its side A): the same for the second panel
    b.cable('P', { device: ebdk, from_text: 'EBDK', to_text: 'Panic to CT06LCPB' }, { device: panel2, from_text: 'CT06LCPB', to_text: 'Panic to EBDK' }, { single_row: true });
    expect(drafted(b)).toEqual([]);
    // a stored master row (the panel From its tag To "EBDK panic wire", the EBDK its far end) counts for both too (D32: its text kept)
    input.cable.deleted_at = NOW;
    b.cable('P', { device: panel, from_text: 'CT06LCPA', to_text: 'EBDK panic wire' }, { device: ebdk }, { single_row: true, origin: 'seed' });
    expect(drafted(b)).toEqual([]);
  });

  it('the texts a row leaves empty are per-code settings, listed on the draft; a text typed on the row wins (D290 (3), D293)', () => {
    const blank = { code: '0-10V', from: null, to: null, far: null, single_row: true, qty: 1, status: null };
    expect(fillLibraryCable(blank, 'relay_panel')).toEqual({
      cable: { ...blank, to: 'Fixtures', far: 'Fixtures' },
      params: [['R2g', 'from', '0-10V'], ['R2g', 'to', '0-10V'], ['R2g', 'far', '0-10V'], ['R2g', 'status', '0-10V']],
    });
    // panic (T206): an EBDK's run reads no default To or far end; any other device's is an input From the panic source
    expect(fillLibraryCable({ ...blank, code: 'P' }, 'ebdk').cable).toMatchObject({ from: null, to: null, far: null, status: 'Installed, untested' });
    expect(fillLibraryCable({ ...blank, code: 'P' }, 'relay_panel', undefined, 'CT06LCPA')).toEqual({
      cable: { ...blank, code: 'P', from: 'Panic source (by others)', to: 'CT06LCPA', far: 'Panic source (by others)', status: 'Installed, untested' },
      params: [['R2g', 'panic_source'], ['R2g', 'status', 'P']],
    });
    expect(fillLibraryCable({ ...blank, code: 'P', from: 'Fire alarm panel', to: 'Panic in' }, 'nsps', undefined, 'P-NSPS-D-KIT').cable).toMatchObject({ from: 'Fire alarm panel', to: 'Panic in', far: 'Panic source (by others)' });
    expect(fillLibraryCable({ ...blank, code: '120V' }, 'equipment_rack').cable).toMatchObject({ from: '120v Power', to: 'Equipment rack', far: '120v Power', status: null });
    expect(fillLibraryCable({ ...blank, code: '120V' }, 'relay_panel').cable).toMatchObject({ from: '120v Power', to: null, far: '120v Power' });
    expect(fillLibraryCable({ ...blank, code: 'X' }, 'other').cable).toEqual({ ...blank, code: 'X' });
    // the row's own texts win, and then no setting is read for them
    const own = fillLibraryCable({ ...blank, code: '120V', from: 'Panel LP-2', to: 'NSPS PS', far: 'LP-2', status: 'Not started' }, 'nsps');
    expect(own).toEqual({ cable: { ...blank, code: '120V', from: 'Panel LP-2', to: 'NSPS PS', far: 'LP-2', status: 'Not started' }, params: [] });
    // a project's own values: the list by role is Landry's to extend (D293 (3)); a changed setting re-words the draft
    const row = (key: string, value: unknown): RuleParamRow => ({ id: key, project_id: 'p', rule_id: 'R2g', key, value, state: 'accepted', deleted_at: null });
    const mine = new RuleParams([row('to_120v', { relay_panel: 'Relay panel feed' }), row('to', { '0-10V': 'Fixture loads' }), row('status', { P: '' })]);
    expect(fillLibraryCable({ ...blank, code: '120V' }, 'relay_panel', mine).cable.to).toBe('Relay panel feed');
    expect(fillLibraryCable({ ...blank, code: '120V' }, 'nsps', mine).cable.to).toBe('P-NSPS-D Power Supply');
    expect(fillLibraryCable(blank, 'relay_panel', mine).cable.to).toBe('Fixture loads');
    expect(fillLibraryCable({ ...blank, code: 'P' }, 'relay_panel', mine).cable.status).toBeNull();
    const b = new Build();
    floor(b);
    b.libraryType('CT06LCPA', 'Power Distribution', { default_cables: [blank] });
    const before = run(b, [R2g]).proposals[0]!;
    b.snap.ruleParams = [{ id: 'x', project_id: b.snap.projectId, rule_id: 'R2g', key: 'to', value: { '0-10V': 'Fixture loads' }, state: 'accepted', deleted_at: null }];
    const after = run(b, [R2g]).proposals[0]!;
    expect(ends(after)[0]!.to_text).toBe('Fixture loads');
    expect(after.inputs_hash).not.toBe(before.inputs_hash);
  });

  it("the addresses a device needs read its required cables, a carried accessory's with its type's (D245, D288 (2))", () => {
    const b = new Build();
    const { level } = floor(b);
    const net = b.libraryType('ERn-Net', 'Equipment', { default_cables: [{ code: 'N' }] });
    const type = b.libraryType('ERn2', 'Equipment Panels', { default_cables: [{ code: 'X' }], optional_accessories: [{ model: 'ERn-Net', expected_qty: null }] });
    const rack = b.device(level, 'Equipment Panels', { display_id: '06M-09', library_type_id: type.id });
    const needs = (rows: Parameters<typeof cablesOfDevice>[2]) => addressNeeds(type, rack, [], undefined, cablesOfDevice(typesOf(b), rack, rows).required.map((r) => r.cable.code));
    expect(needs([])).toEqual({ neuron: false, ip: false, dmx: true });
    expect(needs([{ model: 'ERn-Net', expected_qty: 1 }])).toEqual({ neuron: false, ip: true, dmx: true });
    // an optional run is no wire the device gets until it is there
    net.optional_cables = net.default_cables;
    net.default_cables = null;
    expect(needs([{ model: 'ERn-Net', expected_qty: 1 }])).toEqual({ neuron: false, ip: false, dmx: true });
    // without the list, the type's own default cables as before
    expect(addressNeeds(type, rack, [])).toEqual({ neuron: false, ip: false, dmx: true });
  });
});
