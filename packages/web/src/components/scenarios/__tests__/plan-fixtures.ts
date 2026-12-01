import type { ScenarioDetailResponse, ScenarioPlanView, ScenarioRetirementView, ScenarioVersionSummary, ScenarioVersionView } from '../../../lib/api';
import type { RetirementReadinessSection } from '../../../lib/types';
import { scheduleFixture } from './schedule-fixture';

// Synthetic figures and copy only. The plan document fixture of the rules test (lib/__tests__/scenarios.test.ts).
export const PLAN = (over: Partial<ScenarioPlanView> = {}): ScenarioPlanView => ({
  healedFrom: 2, summary: 'The house comes first.', currentPhase: 0, legacyTimeline: [],
  phases: [{
    key: 'p1', title: '', focus: '', endsWhen: { kind: 'stage-done', stage: 'emergency-fund' }, startsMonth: '2026-11', endsMonth: null, freeCash: 2900, allocatedMonthly: 2645, endsLine: 'your emergency fund holds $36,000',
    groups: [
      { purpose: 'new-goal:home_purchase', kind: 'new-goal', title: 'House down payment', step: null, totalMonthly: 1500,
        allocations: [{ amountMonthly: 1500, account: 'House fund savings', why: 'Builds $120,000.' }],
        newGoal: { category: 'home_purchase', targetAmount: 120000, wantedBy: '2029-03' } },
      { purpose: 'emergency-fund', kind: 'stage', title: 'Build a full emergency fund', step: 4, totalMonthly: 1145,
        allocations: [{ amountMonthly: 1145, account: 'Joint savings', why: 'Six months by 2031.' }], newGoal: null },
    ],
  }],
  nowSteps: [{ key: 'emergency-fund', purpose: 'emergency-fund', title: 'Send $900 a month to Joint savings', detail: 'Six months.', amountMonthly: 900, source: 'allocation' }],
  progress: [
    { key: 'starter-fund', order: 1, title: 'Save a starter emergency fund of $1,000', status: 'done', evidence: '$70,000 in cash', bar: 100, met: true, phase: null },
    { key: 'employer-match', order: 2, title: 'Get your full employer match', status: 'done', evidence: 'No match to collect', bar: null, met: true, phase: null },
    { key: 'high-interest-debt', order: 3, title: 'Pay off high-interest debt', status: 'done', evidence: 'Nothing owed at 8% or more', bar: null, met: true, phase: null },
    { key: 'emergency-fund', order: 4, title: 'Build a full emergency fund of $36,000', status: 'now', evidence: '$30,000 of $36,000, 83% there', bar: 83, met: false, phase: 1 },
    { key: 'invest-rate', order: 5, title: 'Save and invest 15% of your income each month', status: 'upcoming', evidence: '25% of income saved, 15% is the target', bar: 100, met: true, phase: null },
    { key: 'invest-multiple', order: 6, title: 'Invest until you have 25 times your annual spending', status: 'upcoming', evidence: '$230,000 of $2.67M, 9% there', bar: 9, met: false, phase: null },
    { key: 'low-interest-debt', order: 7, title: 'Pay off low-interest debt', status: 'upcoming', evidence: '$12,400 owed under 8%', bar: null, met: false, phase: null },
    { key: 'financial-independence', order: 8, title: 'Reach financial independence', status: 'upcoming', evidence: '$230,000 invested', bar: null, met: false, phase: null },
  ],
  stand: { takeHomeMonthly: 11800, rentalMonthly: 1500, spendingMonthly: 8900, freeCashMonthly: 2900, netWorth: 287600, assets: [{ key: 'investment', label: 'Investments', value: 230000 }, { key: 'depository', label: 'Cash', value: 70000 }], debts: [{ key: 'loan', label: 'Loans', value: 12400 }] },
  goals: [
    { key: 'goal:g1', kind: 'goal', name: 'Kitchen redo', priority: 1, why: null, target: 25000, saved: 5000, wantedBy: '2028-06', unlockPhase: 0, requiredMonthly: 1053, fundedMonthly: 1000, reachMonth: '2028-11', onTrack: false },
    { key: 'goal:g2', kind: 'goal', name: 'Trip', priority: 2, why: null, target: 4000, saved: 0, wantedBy: '2027-06', unlockPhase: 0, requiredMonthly: 600, fundedMonthly: 700, reachMonth: '2027-05', onTrack: true },
  ],
  risks: [{ key: 'depletion', severity: 'negative', title: 'Money may run out at 84', detail: 'In weak markets the plan runs short at 84.', covered: false, link: { label: 'See In retirement', section: 'readiness' } }],
  assumptions: [
    { key: 'retire-age', label: 'Retire at', value: '62', href: '/profile#financial', info: null },
    { key: 'growth', label: 'Growth', value: '5.5% a year', href: null, info: null },
    { key: 'one-time', label: 'One-time purchases', value: 'Left out', href: null, info: 'A car, a wedding or a big trip are not in the plan. Add them with feedback to see their effect.' },
  ],
  dives: [],
  ...over,
});

export const READINESS: RetirementReadinessSection = {
  section: 'retirement', computed: true, currentAge: 38, retirementAge: 62, planThroughAge: 95, successRate: 79, targetSuccess: 85,
  verdict: 'needs_attention', medianLastsToAge: 91, blendedExpectedReturn: 0.062,
  growth: Array.from({ length: 58 }, (_, i) => ({ age: 38 + i, p25: 100000 + i * 20000, median: 150000 + i * 30000, p75: 200000 + i * 40000, phase: 38 + i < 62 ? 'accumulation' : 'retirement' })) as RetirementReadinessSection['growth'],
  methods: [], recommendedStrategy: 'optimal' as RetirementReadinessSection['recommendedStrategy'],
  drawdownOrder: [
    { bucket: 'taxable', label: 'Taxable brokerage', balance: 310000 },
    { bucket: 'deferred', label: '401(k)s', balance: 1480000 },
  ] as RetirementReadinessSection['drawdownOrder'],
  generatedAt: '2026-11-26T15:00:00Z',
};
export const RETIREMENT: ScenarioRetirementView = {
  notComputable: false, readiness: READINESS, schedule: scheduleFixture(), assumes: { retirementAge: 62, monthlySpend: 6500 },
  thingsToWatch: [{ title: 'Emergency fund', detail: 'The purchase leaves 4 months of spending until February 2031.' }], note: null,
};
export const SHOWN: ScenarioVersionView = {
  version: 3, writtenAt: '2026-11-26T15:00:00Z', reason: 'feedback', feedback: 'Push the purchase to spring 2029.',
  changes: ['Purchase date: March 2029, was June 2028', 'Roth IRAs: $400 a month, was $200'],
  headline: { putToWorkMonthly: 2645, monthlyFreeCash: 2900, successRate: 79, moneyLastsToAge: 91, planThroughAge: 95, balanceAtRetirement: 1_240_000, cautiousLastsToAge: 84 },
  monthly: null,
  retirement: RETIREMENT, legacyHtml: null, plan: PLAN(),
};
const sum = (version: number): ScenarioVersionSummary => ({
  version, status: 'ready', writtenAt: `2026-11-2${version}T15:00:00Z`, reason: version === 1 ? 'first' : 'feedback', feedback: version === 1 ? null : 'x',
  firstChange: null, baseVersion: version - 1 || null,
});
export const USER: ScenarioDetailResponse = {
  id: 'h1', isDefault: false, title: 'What if we buy a house', scenario: 'Somewhere near the office.',
  source: { planId: 'd1', title: 'Default scenario', version: 6, isDefault: true },
  versions: [sum(3), sum(2), sum(1)], shown: SHOWN, writing: null, failed: null,
  defaultHeadline: { putToWorkMonthly: 2645, monthlyFreeCash: 2900, successRate: 86, moneyLastsToAge: null, planThroughAge: 95, balanceAtRetirement: 2_480_000, cautiousLastsToAge: null },
  nextWriteAt: null, canCreate: true,
};
export const DEFAULT: ScenarioDetailResponse = {
  ...USER, id: 'd1', isDefault: true, title: 'Default scenario', scenario: null, source: null,
  versions: [{ ...sum(7), reason: 'monthly' }], shown: { ...SHOWN, version: 7, reason: 'monthly', feedback: null, changes: [] }, defaultHeadline: null,
};
