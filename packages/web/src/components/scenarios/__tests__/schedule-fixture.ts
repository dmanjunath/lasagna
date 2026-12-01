import type { ScheduleRow, ScheduleSection } from '../../../lib/types';

const flow = (end: number, withdrawal = 0) => ({ start: end + withdrawal, growth: 0, contribution: 0, withdrawal, end });

/** A synthetic 40-year schedule: ages 38 to 77, retiring at 62 (2050), two accounts in two buckets, Social Security from 67. */
export function scheduleFixture(): ScheduleSection {
  const rows: ScheduleRow[] = Array.from({ length: 40 }, (_, i) => {
    const age = 38 + i;
    const retired = age >= 62;
    const draw = retired ? 60000 : 0;
    const taxable = Math.max(0, 300000 - (retired ? (age - 61) * 20000 : 0));
    const deferred = 1400000;
    const ss = age >= 67 ? 32400 : 0;
    return {
      age,
      // Years from now, as the engine counts them (services/retirement-schedule.ts).
      year: i,
      phase: retired ? 'retirement' : 'accumulation',
      buckets: { taxable: flow(taxable, draw), deferred: flow(deferred), roth: flow(0), hsa: flow(0) },
      accounts: [
        { id: 'a1', name: 'Synthetic brokerage', bucket: 'taxable', kind: 'investment', ...flow(taxable, draw) },
        { id: 'a2', name: 'Synthetic 401(k)', bucket: 'deferred', kind: 'investment', ...flow(deferred) },
      ],
      realEstate: null,
      spendTarget: 78000,
      guaranteedIncome: { socialSecurity: ss, rental: 0, other: 0 },
      portfolioWithdrawal: draw,
      ordinaryIncome: 0,
      ltcgRealized: 0,
      estimatedTax: retired ? 4100 : 0,
      taxFreeWithdrawal: 0,
      totalPortfolio: taxable + deferred,
      netWorth: taxable + deferred,
      shortfall: 0,
    };
  });
  return {
    section: 'schedule',
    computed: true,
    rows,
    flags: {
      bridge: { fromAge: 62, toAge: 59, covered: true, shortfallTotal: 0 },
      firstShortfallAge: null,
      coastFi: { deferredPlusRothAt59: 900000, deferredPlusRothAtEnd: 1400000 },
      taxFreeCapacityAtRetirement: 96000,
      realEstateEquityAtRetirement: 0,
      rmd: { firstAge: 75, firstAmount: 61000 },
      endingPortfolio: 1400000,
      endingNetWorth: 1400000,
      depleted: false,
    },
    assumptions: { blendedReturn: 0.054, reAppreciation: 0.03, dividendYield: 0.02, costBasisRatio: 0.6, filingStatus: 'married_joint', taxYear: 2026 },
    generatedAt: '2026-11-26T00:00:00.000Z',
  };
}
