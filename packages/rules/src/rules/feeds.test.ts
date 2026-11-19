import { describe, expect, it } from 'vitest';

import { DEFAULT_PARAMS, RuleParams, type RuleParamRow } from '../params';
import { codePlaceholder, codeTexts, fedFromEnd, feedSource, isFeedCode, isSingleRowCode, refillEndTexts, takesFedFrom } from './feeds';
import { fillLibraryCable } from './library';

/** A project's accepted rows over the defaults (its own nomenclature in Rule defaults). */
function projectParams(values: Record<string, unknown>): RuleParams {
  const rows = Object.entries(values).map(([k, value], i) => {
    const [rule_id, key] = k.split('.', 2) as [string, string];
    return { id: `p${i}`, project_id: 'P', rule_id, key, value, state: 'accepted', deleted_at: null } as unknown as RuleParamRow;
  });
  return new RuleParams(rows);
}

describe('power feeds: one notion of a voltage feed (T204, D300 (3), (4))', () => {
  it('120V, 277V, 208V and any <n>V a project adds are feeds; 0-10V is not', () => {
    expect(['120V', '277V', '208V', '480V', '0-10V', 'X', 'P', '', null].map(isFeedCode)).toEqual([true, true, true, true, false, false, false, false, false]);
    expect(['120V', '277V', '208V'].map(feedSource)).toEqual(['120v Power', '277v Power', '208v Power']);
    expect(['P', '0-10V', '277V', 'X', 'D'].map(isSingleRowCode)).toEqual([true, true, true, false, false]);
    expect(['120V', '277V', '208V', '0-10V', 'P', '480V'].map((c) => codePlaceholder(DEFAULT_PARAMS, c))).toEqual(['120v Power', '277v Power', '208v Power', 'Fixtures', null, '480v Power']);
  });

  it('a library feed reads From its source To the device, every feed code alike', () => {
    const fill = (code: string, role: Parameters<typeof fillLibraryCable>[1], name: string) =>
      fillLibraryCable({ code, from: null, to: null, far: null, single_row: true, qty: 1, status: null }, role, DEFAULT_PARAMS, name).cable;
    expect(fill('120V', 'nsps', 'NSPS')).toMatchObject({ from: '120v Power', to: 'P-NSPS-D Power Supply', far: '120v Power' });
    expect(fill('277V', 'equipment_rack', 'Equipment rack')).toMatchObject({ from: '277v Power', to: 'Equipment rack', far: '277v Power' });
    // no To by role: the device itself — never "From EBDK To 120v Power" (D300 (3))
    expect(fill('208V', 'ebdk', 'CT06EBDK')).toMatchObject({ from: '208v Power', to: 'CT06EBDK', far: '208v Power' });
    // a project-added feed code with no setting of its own
    expect(fill('480V', 'other', 'Chiller panel')).toMatchObject({ from: '480v Power', to: 'Chiller panel', far: '480v Power' });
    // the project's own nomenclature wins (Rule defaults)
    const own = projectParams({ 'R2g.from': { '277V': '277V Normal Power' }, 'R2g.far': { '277V': '277V Normal Power' }, 'R2g.to_120v': { ebdk: 'EBDK input' } });
    const c = fillLibraryCable({ code: '277V', from: null, to: null, far: null, single_row: true, qty: 1, status: null }, 'ebdk', own, 'CT06EBDK').cable;
    expect(c).toMatchObject({ from: '277V Normal Power', to: 'EBDK input', far: '277V Normal Power' });
  });

  it('a code change refills the texts the old code generated and keeps typed ones (the refill)', () => {
    const base = { role: 'nsps' as const, deviceText: 'NSPS 03' };
    // 120V → 277V: From, far end follow; the To by role is the same for both feeds
    expect(refillEndTexts({ ...base, was: '120V', now: '277V', from: '120v Power', to: 'P-NSPS-D Power Supply', far: '120v Power' })).toEqual({
      from: '277v Power',
      to: 'P-NSPS-D Power Supply',
      far: '277v Power',
      changed: ['from', 'far'],
    });
    // a From a person typed stays; the far end still follows
    expect(refillEndTexts({ ...base, was: '120V', now: '208V', from: 'LP-2A circuit 14', to: 'P-NSPS-D Power Supply', far: '120v Power' })).toMatchObject({ from: 'LP-2A circuit 14', far: '208v Power', changed: ['far'] });
    // the project's own nomenclature: a text its settings generated is "generated"
    const own = projectParams({ 'R2g.from': { '120V': '120V Emergency' }, 'R2g.far': { '120V': '120V Emergency' }, 'R2g.to_120v': { ebdk: 'EBDK feed' } });
    expect(refillEndTexts({ was: '120V', now: '277V', role: 'ebdk', deviceText: 'CT06EBDK', from: '120V Emergency', to: 'EBDK feed', far: '120V Emergency' }, own)).toEqual({
      from: '277v Power',
      to: 'EBDK feed',
      far: '277v Power',
      changed: ['from', 'far'],
    });
    // a typed To is kept, case and spaces aside the generated one is recognised
    expect(refillEndTexts({ was: '0-10V', now: '120V', role: 'relay_panel', deviceText: 'CT06LCPA', from: 'ct06lcpa ', to: 'Fixtures', far: 'Fixtures' })).toEqual({
      from: '120v Power',
      to: 'CT06LCPA',
      far: '120v Power',
      changed: ['from', 'far', 'to'],
    });
    // the draft accept's "<word> to <far end>" To: the word follows, the far end too when it was the code's placeholder
    const words = { X: 'DMX', N: 'Network', '120V': '120V', '277V': '277V' };
    expect(refillEndTexts({ was: 'X', now: 'N', role: 'relay_panel', deviceText: 'CT06LCPA', from: 'CT06LCPA', to: 'DMX to Level B1 CTB1LCPB', far: 'CTB1LCPB', words })).toMatchObject({ to: 'Network to Level B1 CTB1LCPB', changed: ['to'] });
    expect(refillEndTexts({ was: '120V', now: '277V', role: 'ebdk', deviceText: 'EBDK', from: 'EBDK', to: '120V to 120v Power', far: '120v Power', words }).to).toBe('277V to 277v Power');
    // nothing changes for the same code, or with no old code
    expect(refillEndTexts({ ...base, was: '120V', now: '120V', from: '120v Power', to: 'x', far: null }).changed).toEqual([]);
    expect(refillEndTexts({ ...base, was: null, now: '277V', from: '120v Power', to: 'x', far: null }).changed).toEqual([]);
  });

  it('codeTexts: a feed From its source To the device; any other run From the device', () => {
    expect(codeTexts(DEFAULT_PARAMS, '277V', 'other', 'Gateway')).toEqual({ from: '277v Power', to: 'Gateway', far: '277v Power' });
    expect(codeTexts(DEFAULT_PARAMS, '0-10V', 'relay_panel', 'CT06LCPA')).toEqual({ from: 'CT06LCPA', to: 'Fixtures', far: 'Fixtures' });
    expect(codeTexts(DEFAULT_PARAMS, 'X', 'relay_panel', 'CT06LCPA')).toEqual({ from: 'CT06LCPA', to: null, far: null });
    // panic starts at the EBDK (T206): an input on any other device, From its source To the device
    expect(codeTexts(DEFAULT_PARAMS, 'P', 'relay_panel', 'CT06LCPA')).toEqual({ from: 'Panic source (by others)', to: 'CT06LCPA', far: 'Panic source (by others)' });
    expect(codeTexts(DEFAULT_PARAMS, 'P', 'ebdk', 'EBDK')).toEqual({ from: 'EBDK', to: null, far: null });
  });

  it("a connection's code change to or from panic follows the input's texts by role (T206)", () => {
    const panel = { role: 'relay_panel' as const, deviceText: 'CT06LCPA' };
    // a panel's 0-10V row → P: From the source, To the panel, the far end on the source
    expect(refillEndTexts({ ...panel, was: '0-10V', now: 'P', from: 'CT06LCPA', to: 'Fixtures', far: 'Fixtures' })).toEqual({
      from: 'Panic source (by others)',
      to: 'CT06LCPA',
      far: 'Panic source (by others)',
      changed: ['from', 'far', 'to'],
    });
    // and back: every text the input generated follows the 0-10V settings
    expect(refillEndTexts({ ...panel, was: 'P', now: '0-10V', from: 'Panic source (by others)', to: 'CT06LCPA', far: 'Panic source (by others)' })).toEqual({
      from: 'CT06LCPA',
      to: 'Fixtures',
      far: 'Fixtures',
      changed: ['from', 'far', 'to'],
    });
    // an input whose source a person picked (an EBDK's name) keeps it
    expect(refillEndTexts({ ...panel, was: 'P', now: '0-10V', from: 'EBDK', to: 'CT06LCPA', far: null }).from).toBe('EBDK');
    // the project's own label is what "generated" means
    const own = projectParams({ 'R2g.panic_source': 'Fire alarm (by others)' });
    expect(refillEndTexts({ ...panel, was: 'P', now: '120V', from: 'Fire alarm (by others)', to: 'CT06LCPA', far: 'Fire alarm (by others)' }, own)).toMatchObject({ from: '120v Power', far: '120v Power' });
  });
});

describe('Fed from on a power feed (T205, D307)', () => {
  it('a feed carries it unless it is a panel\'s load circuit to its fixtures (D221); no other code does', () => {
    expect(takesFedFrom('120V', ['power'])).toBe(true);
    expect(takesFedFrom('277V')).toBe(true);
    expect(takesFedFrom('208V', [null, 'custom'])).toBe(true);
    expect(takesFedFrom('120V', ['fixtures'])).toBe(false);
    expect(takesFedFrom('120V', ['fixture_run'])).toBe(false);
    expect(['0-10V', 'P', 'X', null].map((c) => takesFedFrom(c, ['power']))).toEqual([false, false, false, false]);
  });

  it('is read at the device end, side A first, else side A', () => {
    const a = { side: 'A', device_id: 'd1' };
    const b = { side: 'B', device_id: null };
    expect(fedFromEnd([b, a])).toBe(a);
    const turned = { side: 'A', device_id: null };
    const dev = { side: 'B', device_id: 'd2' };
    expect(fedFromEnd([turned, dev])).toBe(dev);
    const both = [{ side: 'B', device_id: 'd3' }, { side: 'A', device_id: 'd4' }];
    expect(fedFromEnd(both)).toBe(both[1]);
    expect(fedFromEnd([b, turned])).toBe(turned);
    expect(fedFromEnd([])).toBeNull();
  });
});
