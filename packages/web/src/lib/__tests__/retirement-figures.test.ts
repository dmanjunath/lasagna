import { describe, it, expect } from 'vitest';
import {
  ageTicks, axisAges, axisTicks, placeMarkerLabels, fanFinding, yearLegend, yearsCaption, fanReadout, leverFigure, niceStep, pointsDelta, shortMoney, yearMarkers, yearRows, yearSay,
} from '../retirement-figures';
import type { ScheduleRow } from '../types';

// Synthetic figures only.
const g = (age: number, median: number, p25 = median * 0.6, p75 = median * 1.4) => ({ age, median, p25, p75, phase: 'retirement' as const });
const bucket = (withdrawal: number, end: number) => ({ start: end + withdrawal, growth: 0, contribution: 0, withdrawal, end });
const row = (age: number, over: Partial<ScheduleRow> & { requiredDistribution?: number } = {}): ScheduleRow => ({
  age, year: age - 38, phase: age >= 62 ? 'retirement' : 'accumulation',
  buckets: { taxable: bucket(30_000, 10_000), deferred: bucket(0, 300_000), roth: bucket(0, 80_000), hsa: bucket(0, 0) },
  realEstate: null, spendTarget: 60_000, guaranteedIncome: { socialSecurity: 0, rental: 0, other: 0 }, portfolioWithdrawal: 30_000,
  ordinaryIncome: 0, ltcgRealized: 0, estimatedTax: 3_000, taxFreeWithdrawal: 0, totalPortfolio: 390_000, netWorth: 390_000, shortfall: 0, ...over,
});

describe('axes', () => {
  it('rounds the step to 1, 2, 2.5 or 5 of a power of ten', () => {
    expect(niceStep(1_900_000)).toBe(500_000);
    expect(niceStep(900_000)).toBe(250_000);
    expect(axisTicks(1_900_000)).toEqual([0, 500_000, 1_000_000, 1_500_000, 2_000_000]);
  });
  it('labels ages every ten years on a desktop, and start, retirement and end on a phone', () => {
    expect(ageTicks(38, 95, 62, false)).toEqual([38, 50, 60, 70, 80, 90, 95]);
    expect(ageTicks(38, 95, 62, true)).toEqual([38, 62, 95]);
  });
  it('writes short money', () => {
    expect([shortMoney(1_240_000), shortMoney(640_400), shortMoney(-38_000), shortMoney(900)]).toEqual(['$1.2M', '$640K', '-$38K', '$900']);
  });
});

describe('fanFinding and fanReadout', () => {
  const growth = [g(88, 900_000), g(89, 700_000), g(90, 500_000)];
  it('says what half of paths hold at 90 and how weak markets end', () => {
    expect(fanFinding(growth, null, 95)).toBe('Half of market paths still hold $500K at 90. Even weak markets last past 95.');
    expect(fanFinding([g(89, 0), g(90, 0)], 84, 95)).toBe('Half of market paths run out before 90. In weak markets money runs out at 84.');
  });
  it('reads an age with its year, the middle half and the baseline', () => {
    expect(fanReadout(growth, 90, 2026, 38, { name: 'Default', growth: [g(90, 650_000)] })).toEqual({
      title: 'Age 90, 2078', lines: ['Median $500K', 'Range $300K to $700K', 'Default $650K'],
    });
  });
});

describe('yearRows, yearMarkers and yearSay', () => {
  const rows = [
    row(61),
    row(62),
    row(63, { buckets: { taxable: bucket(10_000, 0), deferred: bucket(20_000, 280_000), roth: bucket(0, 80_000), hsa: bucket(0, 0) } }),
    row(67, { guaranteedIncome: { socialSecurity: 30_000, rental: 0, other: 0 }, buckets: { taxable: bucket(0, 0), deferred: bucket(30_000, 200_000), roth: bucket(0, 80_000), hsa: bucket(0, 0) } }),
    row(75, { requiredDistribution: 12_000, guaranteedIncome: { socialSecurity: 30_000, rental: 0, other: 0 } }),
    row(90, { shortfall: 8_000, portfolioWithdrawal: 52_000, estimatedTax: 0 }),
  ];
  const years = yearRows({ rows, generatedAt: '2026-11-30T12:00:00Z' });

  it('keeps the years of retirement, Social Security first, then the buckets in draw order', () => {
    expect(years.map((y) => y.age)).toEqual([62, 63, 67, 75, 90]);
    expect(years[0]!.year).toBe(2050);
    expect(years[1]!.parts).toEqual([{ key: 'taxable', value: 10_000 }, { key: 'deferred', value: 20_000 }]);
    expect(years[2]!.parts[0]).toEqual({ key: 'ss', value: 30_000 });
  });

  it('marks retirement, the bridge, Social Security, the first required withdrawal and running out', () => {
    expect(yearMarkers(years, { firstShortfallAge: 90 }).map((m) => [m.age, m.label])).toEqual([
      [62, 'Retire at 62'], [67, 'Social Security at 67'], [75, 'First RMD at 75'], [90, 'Runs out at 90'],
    ]);
    expect(yearMarkers(yearRows({ rows: [row(55, { phase: 'retirement' })], generatedAt: '2026-11-30T12:00:00Z' }), null).map((m) => m.label)).toEqual(['Retire at 55', 'Bridge to 59½ ends']);
  });

  it('reads a shortfall of a few dollars as rounding, with no Runs out marker', () => {
    const tiny = yearRows({ rows: [row(67, { shortfall: 1 }), row(68)], generatedAt: '2026-11-30T12:00:00Z' });
    expect(tiny[0]!.short).toBe(0);
    expect(yearMarkers(tiny, { firstShortfallAge: 67 }).map((m) => m.label).some((l) => l.startsWith('Runs out'))).toBe(false);
  });
  it('marks the year the mortgage is paid off', () => {
    const re = (mortgage: number) => ({ value: 500_000, mortgage, equity: 500_000 - mortgage, netRentalIncome: 0 });
    const withMortgage = [row(64, { realEstate: re(20_000) }), row(65, { realEstate: re(0) })];
    expect(yearMarkers(yearRows({ rows: withMortgage, generatedAt: '2026-11-30T12:00:00Z' }), null, withMortgage).map((m) => m.label)).toContain('Mortgage paid off at 65');
  });

  it('says what happens each year, who pays and what tax takes', () => {
    expect(yearSay(years, 0)).toBe('Your first year of retirement. Paid by your taxable accounts. Tax takes 10% of withdrawals.');
    expect(yearSay(years, 1)).toBe('Your taxable accounts run out this year. Paid by your taxable accounts and your tax-deferred accounts. Tax takes 10% of withdrawals.');
    expect(yearSay(years, 2)).toBe('Social Security starts and covers 50% of spending. Paid by Social Security and your tax-deferred accounts. Tax takes 10% of withdrawals.');
    expect(yearSay(years, 3)).toContain('First year your tax-deferred accounts must pay out, at least $12,000.');
    expect(yearSay(years, 4)).toBe('Savings run out. You are short $8,000 of the $60,000 you need. Paid by your taxable accounts. No tax this year.');
  });
});

describe('leverFigure and pointsDelta', () => {
  it('puts the plan first, then each lever with odds, and says the draw order in words', () => {
    const f = leverFigure(84, [
      { key: 'retire-later', label: 'Retire at 65', successRate: 93, delta: 9, detail: null },
      { key: 'roth-first', label: 'Draw Roth IRAs before 401(k)s', successRate: null, delta: null, detail: '$41,000 more tax over retirement.' },
    ]);
    expect(f).toEqual({
      rows: [{ key: 'base', label: 'As planned', odds: 84, base: true, detail: null, direction: 'same' }, { key: 'retire-later', label: 'Retire at 65', odds: 93, base: false, detail: null, direction: 'gain' }],
      notes: [{ label: 'Draw Roth IRAs before 401(k)s', detail: '$41,000 more tax over retirement.' }],
      same: null,
    });
    expect(leverFigure(84, undefined)).toBeNull();
  });
  it('says in one sentence when no lever moves the odds, instead of a plot of identical dots', () => {
    const at = (label: string) => ({ key: 'retire-later' as const, label, successRate: 100, delta: 0, detail: null });
    expect(leverFigure(100, [at('Retire at 65'), at('Retire at 59'), at('Spend 10% less in retirement')])).toEqual({
      rows: [], notes: [], same: 'Your odds stay at 100% if you retire at 65, retire at 59 or spend 10% less in retirement.',
    });
  });
  it('says a points difference, or the same', () => {
    expect([pointsDelta(79, 86, 'Default'), pointsDelta(89, 86, 'Version 2'), pointsDelta(86, 86, 'Default')]).toEqual([
      '-7 pts against Default', '+3 pts against Version 2', 'Same as Default',
    ]);
  });
});

describe('ui-reviewer fixes (7e fix 1)', () => {
  const G = '2026-11-30T12:00:00Z';
  it('stacks rent and other guaranteed income as their own parts, after Social Security', () => {
    const y = yearRows({ rows: [row(62, { guaranteedIncome: { socialSecurity: 20_000, rental: 12_000, other: 3_000 } })], generatedAt: G })[0]!;
    expect(y.parts.slice(0, 3)).toEqual([{ key: 'ss', value: 20_000 }, { key: 'rental', value: 12_000 }, { key: 'other', value: 3_000 }]);
    expect([y.rental, y.other]).toEqual([12_000, 3_000]);
    expect(yearSay([y], 0)).toContain('Paid by Social Security, your rent, other income and your taxable accounts.');
  });
  it('builds the legend from what pays in any year, the drawdown order first, a new account by its own name', () => {
    const rows = yearRows({
      rows: [row(62, {
        guaranteedIncome: { socialSecurity: 0, rental: 9_000, other: 0 },
        buckets: { taxable: bucket(10_000, 0), deferred: bucket(5_000, 1_000), roth: bucket(0, 0), hsa: bucket(0, 0) },
        accounts: [{ id: 'new-deferred-savings', name: 'New retirement savings', bucket: 'deferred', kind: 'investment', start: 0, growth: 0, contribution: 0, withdrawal: 5_000, end: 1_000 }],
      })],
      generatedAt: G,
    });
    expect(yearLegend(rows, [{ bucket: 'taxable', label: 'Taxable', balance: 40_000 }])).toEqual([
      { key: 'taxable', n: 1, label: 'Taxable', balance: 40_000 },
      { key: 'deferred', n: 2, label: 'New retirement savings', balance: null },
      { key: 'rental', n: null, label: 'Rent', balance: null },
    ]);
  });
  it('names each marker with its age, and the bars’ run-out age says what path it is on', () => {
    const rows = yearRows({ rows: [row(62), row(67, { guaranteedIncome: { socialSecurity: 30_000, rental: 0, other: 0 } }), row(80, { shortfall: 9_000 })], generatedAt: G });
    expect(yearMarkers(rows, { firstShortfallAge: 80 }).map((m) => m.label)).toEqual(['Retire at 62', 'Social Security at 67', 'Runs out at 80']);
    // Money lasts to is the earlier age. The caption says which path set it.
    expect(yearsCaption(rows, 83)).toBe('Counting tax, at the average return, savings run out at 80. That is the age Money lasts to shows, earlier than the weak-markets 83 in the projection, which leaves tax out.');
    expect(yearsCaption(rows, 78)).toBe('Counting tax, at the average return, savings run out at 80. In weak markets they run out sooner, at 78, the age Money lasts to shows.');
    expect(yearsCaption(rows, null)).toBe('Counting tax, at the average return, savings run out at 80, the age Money lasts to shows. Weak markets alone last longer, because the projection leaves tax out.');
    expect(yearsCaption(rows, 80)).toBe('Counting tax, at the average return, savings run out at 80.');
    expect(yearsCaption(yearRows({ rows: [row(62)], generatedAt: G }), null)).toBeNull();
  });
  it('keeps each lever’s detail on its row and says which way it moves', () => {
    const f = leverFigure(80, [
      { key: 'mortgage-extra', label: 'Pay $300 extra on the mortgage', successRate: 84, delta: 4, detail: 'Paid off at 64, not 72.' },
      { key: 'retire-earlier', label: 'Retire at 59', successRate: 70, delta: -10, detail: null },
    ])!;
    expect(f.rows.map((r) => [r.key, r.detail, r.direction])).toEqual([
      ['base', null, 'same'], ['mortgage-extra', 'Paid off at 64, not 72.', 'gain'], ['retire-earlier', null, 'loss'],
    ]);
  });
  it('never puts two axis ages where a marker sits, and lists each once', () => {
    expect(axisAges([62, 70, 80, 90, 90], [62, 67], 1)).toEqual([70, 80, 90]);
  });
});

describe('placeMarkerLabels (7e fix 2)', () => {
  const crosses = (marks: Array<{ x: number; w: number }>, placed: ReturnType<typeof placeMarkerLabels>) =>
    marks.some((m, i) => placed.some((p, j) => j !== i && p.row < placed[i]!.row && m.x > p.left && m.x < p.right));
  it('never lets a marker line cross another label, nor two labels overlap', () => {
    // A phone: Retire at 60, Social Security at 67 and First RMD at 75 close together.
    const marks = [{ x: 60, w: 80 }, { x: 110, w: 125 }, { x: 170, w: 100 }];
    const placed = placeMarkerLabels(marks, 330);
    expect(crosses(marks, placed)).toBe(false);
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i]!, b = placed[j]!;
      if (a.row === b.row) expect(a.right < b.left || b.right < a.left).toBe(true);
    }
  });
  it('keeps markers that are far apart on one row, and hangs a label left at the edge', () => {
    expect(placeMarkerLabels([{ x: 20, w: 60 }, { x: 200, w: 60 }], 700).map((p) => p.row)).toEqual([0, 0]);
    expect(placeMarkerLabels([{ x: 300, w: 60 }], 320)[0]).toMatchObject({ end: true, left: 240, right: 300 });
  });
});
