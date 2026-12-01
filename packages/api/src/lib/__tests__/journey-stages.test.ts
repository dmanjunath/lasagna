import { describe, it, expect } from 'vitest';
import { buildPathContextDefaults, type PathContext } from '../path-context.js';
import type { DebtAccount } from '../debt-accounts.js';
import {
  INVEST_RATE_ENOUGH,
  STAGE_KEYS,
  canMarkDone,
  evaluateJourney,
  isStageKey,
  matchDetailsMissing,
  unlockedGoals,
  withdrawalBand,
  type StageMarks,
} from '../journey-stages.js';

const MARK = { markedAt: '2026-11-01T00:00:00.000Z' };

function debt(over: Partial<DebtAccount>): DebtAccount {
  return {
    id: 'd1', name: 'Card', mask: null, type: 'credit', subtype: null, balance: 3000, apr: 22,
    minimumPayment: 60, minimumPaymentEstimated: true, minimumPaymentAssumedApr: null, termMonths: null,
    originationDate: null, payoffDate: null, propertyAccountId: null, liabilitySource: null,
    liabilityLastSyncedAt: null, lastUpdated: null, lastStatementBalance: null, lastPaymentAmount: null,
    paidInFullMonthly: false, ...over,
  };
}

/** A connected household that clears stages 1, 3 and 4 on its figures. */
function steady(over: Partial<PathContext> = {}): PathContext {
  return buildPathContextDefaults({
    accountCount: 3,
    cashTotal: 30_000,
    annualIncome: 96_000,
    monthlyIncome: 8_000,
    stableMonthlyExpenses: 4_000,
    netSavingsRate: 10,
    ...over,
  });
}

const run = (ctx: PathContext, marks: StageMarks = {}, investRatePct = 18) =>
  evaluateJourney({ ctx, marks, investRatePct });
const stage = (view: ReturnType<typeof run>, key: string) => view.stages.find((s) => s.key === key)!;

describe('the ladder', () => {
  it('is the same 8 stages, in order, for everyone', () => {
    expect(run(buildPathContextDefaults()).stages.map((s) => s.key)).toEqual([...STAGE_KEYS]);
    expect(run(buildPathContextDefaults()).stages.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('puts a household with nothing connected on stage 1 with nothing done', () => {
    const view = run(buildPathContextDefaults());
    expect(view.currentStageKey).toBe('starter-fund');
    expect(view.stages.slice(1).every((s) => s.status === 'upcoming')).toBe(true);
  });

  it('never auto-completes a stage after the current one', () => {
    // No debt at all, but stage 1 is not done, so stage 3 is not done either.
    const view = run(steady({ cashTotal: 200 }));
    expect(view.currentStageKey).toBe('starter-fund');
    expect(stage(view, 'high-interest-debt').status).toBe('upcoming');
    expect(stage(view, 'low-interest-debt').status).toBe('upcoming');
  });
});

describe('stage 1, starter fund', () => {
  it('is done at $1,000 of cash', () => {
    expect(run(steady({ cashTotal: 1000 })).currentStageKey).toBe('employer-match');
    expect(stage(run(steady({ cashTotal: 600 })), 'starter-fund')).toMatchObject({
      status: 'current', target: 1000, current: 600, progress: 60, unit: 'usd',
    });
  });
});

/** A workplace plan whose employer matches `rate`% of what they put in, up to `limit`% of pay (spec §11). */
const plan = (rate: number | null, limit: number | null, contribution: number | null = null): Partial<PathContext> => ({
  hasWorkplacePlan: true,
  employerMatchRatePct: rate,
  employerMatchLimitPct: limit,
  employerMatchPct: rate === 0 ? 0 : rate != null && limit != null ? (rate * limit) / 100 : null,
  workplaceContributionPct: contribution,
});

describe('stage 2, employer match', () => {
  it('is done only when the user marks it', () => {
    expect(run(steady()).currentStageKey).toBe('employer-match');
    expect(run(steady(), { 'employer-match': MARK }).currentStageKey).toBe('invest-rate');
  });

  it('asks an unanswered user for the details, beside the "Add your match details" row', () => {
    expect(stage(run(steady()), 'employer-match').subtitle).toBe('Add your match details to track this');
  });

  it('is done on its own with no workplace plan or a plan that matches nothing, since there is nothing to collect', () => {
    for (const ctx of [steady({ hasWorkplacePlan: false }), steady(plan(0, null)), steady(plan(0, null, 10))]) {
      const view = run(ctx);
      expect(view.currentStageKey).not.toBe('employer-match');
      expect(stage(view, 'employer-match')).toMatchObject({ status: 'done', subtitle: 'No match to collect', markedByUser: false });
    }
  });

  it('says there is no match to collect while an earlier stage is current', () => {
    expect(stage(run(steady({ hasWorkplacePlan: false, cashTotal: 200 })), 'employer-match')).toMatchObject({
      status: 'upcoming', subtitle: 'No match to collect',
    });
  });

  it('still needs a mark or the details when the match is unknown', () => {
    expect(run(steady(plan(null, null))).currentStageKey).toBe('employer-match');
    expect(run(steady(plan(50, null))).currentStageKey).toBe('employer-match');
  });

  it('names the most the employer adds, and the limit to put in', () => {
    const s = stage(run(steady(plan(50, 6))), 'employer-match');
    expect(s.title).toBe('Get your full employer match of 3%');
    expect(s.subtitle).toBe('Put in 6% of your pay to get all of it.');
    expect(stage(run(steady(plan(100, 4))), 'employer-match').title).toBe('Get your full employer match of 4%');
  });

  it('tells the user to mark it while the numbers are unknown, and says the match is theirs once done', () => {
    const ctx = steady(plan(50, null));
    expect(stage(run(ctx), 'employer-match')).toMatchObject({
      title: 'Get your full employer match', subtitle: 'Mark this done once you put in enough to get all of it',
    });
    expect(stage(run(ctx, { 'employer-match': MARK }), 'employer-match')).toMatchObject({
      status: 'done', subtitle: 'You get the full match',
    });
  });
});

describe('stage 2 and the workplace plan contribution', () => {
  it('finishes on its own when the contribution reaches the limit ("50% up to 6%" at 6%)', () => {
    for (const contribution of [6, 7]) {
      const view = run(steady(plan(50, 6, contribution)));
      expect(view.currentStageKey).toBe('invest-rate');
      expect(stage(view, 'employer-match')).toMatchObject({
        status: 'done', subtitle: 'You get the full match', markedByUser: false,
      });
    }
  });

  it('says what they put in while it is short of the limit ("50% up to 6%" at 3%), and a mark still finishes it', () => {
    const ctx = steady(plan(50, 6, 3));
    expect(stage(run(ctx), 'employer-match')).toMatchObject({
      status: 'current', subtitle: 'Put in 6% of your pay to get all of it. You put in 3% now.',
    });
    expect(run(ctx, { 'employer-match': MARK }).currentStageKey).toBe('invest-rate');
  });

  it('counts the limit, not the most the employer adds', () => {
    // 3% covers the 3% the employer adds, but not the 6% it takes to get it.
    expect(run(steady(plan(50, 6, 3))).currentStageKey).toBe('employer-match');
  });

  it('stays mark only with no contribution or a number unknown', () => {
    expect(run(steady(plan(50, 6, null))).currentStageKey).toBe('employer-match');
    expect(run(steady(plan(50, null, 10))).currentStageKey).toBe('employer-match');
    expect(run(steady(plan(null, 6, 10))).currentStageKey).toBe('employer-match');
    expect(run(steady({ workplaceContributionPct: 10 })).currentStageKey).toBe('employer-match');
  });
});

describe('matchDetailsMissing', () => {
  it('is true while a number is unknown and the answer is not No', () => {
    expect(matchDetailsMissing(steady(plan(50, null)))).toBe(true);
    expect(matchDetailsMissing(steady(plan(null, 6)))).toBe(true);
    expect(matchDetailsMissing(steady(plan(null, null)))).toBe(true);
    // Not answered: the row is where they can say.
    expect(matchDetailsMissing(steady())).toBe(true);
  });

  it('is false with both numbers, with no match, and with no plan', () => {
    expect(matchDetailsMissing(steady(plan(50, 6)))).toBe(false);
    expect(matchDetailsMissing(steady(plan(0, null)))).toBe(false);
    expect(matchDetailsMissing(steady({ hasWorkplacePlan: false }))).toBe(false);
  });
});

describe('stage 3, high-interest debt', () => {
  const marked: StageMarks = { 'employer-match': MARK };

  it('holds while a payoff debt at 8% or more remains', () => {
    const view = run(steady({ debtAccounts: [debt({ apr: 22, balance: 3000 })] }), marked);
    expect(view.currentStageKey).toBe('high-interest-debt');
    expect(stage(view, 'high-interest-debt')).toMatchObject({ current: 3000, subtitle: '$3,000 at 8% or more' });
  });

  it('counts a payoff debt with no rate as high-interest', () => {
    const card = debt({ apr: null, carryStatus: 'carries-balance' });
    expect(run(steady({ debtAccounts: [card] }), marked).currentStageKey).toBe('high-interest-debt');
  });

  it('counts a payoff debt at exactly 8% as high-interest', () => {
    const view = run(steady({ debtAccounts: [debt({ apr: 8, balance: 2000 })] }), marked);
    expect(view.currentStageKey).toBe('high-interest-debt');
    expect(stage(view, 'high-interest-debt').current).toBe(2000);
    expect(stage(view, 'low-interest-debt')).toMatchObject({ current: 0, subtitle: 'Nothing owed under 8%' });
  });

  it('ignores cards that clear or are off the plan', () => {
    const debts = [
      debt({ id: 'a', paidInFullMonthly: true }),
      debt({ id: 'b', apr: null }),
      debt({ id: 'c', apr: 22, carryStatus: 'not-sure' }),
    ];
    expect(run(steady({ debtAccounts: debts }), marked).currentStageKey).toBe('invest-rate');
  });
});

describe('stage 4, full emergency fund', () => {
  const marked: StageMarks = { 'employer-match': MARK };

  it('is done at months of spending in cash', () => {
    // 6 months x $4,000.
    expect(stage(run(steady({ cashTotal: 5000 }), marked), 'emergency-fund')).toMatchObject({
      status: 'current', target: 24_000, title: 'Build a full emergency fund of $24,000',
    });
    expect(run(steady({ cashTotal: 24_000 }), marked).currentStageKey).toBe('invest-rate');
  });

  it('says the months are of spending when spending is on file', () => {
    expect(stage(run(steady(), marked), 'emergency-fund').subtitle).toBe('6 months of what you spend');
  });

  it('says the months are estimated from income when no spending is on file', () => {
    const ctx = steady({ stableMonthlyExpenses: null, monthlyExpenses: null, netSavingsRate: null });
    expect(stage(run(ctx, marked), 'emergency-fund').subtitle).toBe('6 months of expenses, estimated from your income');
  });

  it('never completes on a $0 target', () => {
    const ctx = steady({ annualIncome: 0, monthlyIncome: 0, stableMonthlyExpenses: null, monthlyExpenses: null, netSavingsRate: null });
    expect(run(ctx, marked).currentStageKey).toBe('emergency-fund');
  });
});

describe('stage 5, invest rate', () => {
  const marked: StageMarks = { 'employer-match': MARK };

  it('names X in its title and measures the savings rate against it', () => {
    const s = stage(run(steady({ netSavingsRate: 10 }), marked, 18), 'invest-rate');
    expect(s).toMatchObject({ title: 'Save and invest 18% of your income each month', unit: 'pct', target: 18, current: 10, status: 'current' });
    expect(run(steady({ netSavingsRate: 18 }), marked, 18).currentStageKey).toBe('invest-multiple');
  });

  it('says so plainly when they spend more than they earn', () => {
    expect(stage(run(steady({ netSavingsRate: -12 }), marked, 18), 'invest-rate').subtitle).toBe(
      'You spend more than you earn now',
    );
    expect(stage(run(steady({ netSavingsRate: 0 }), marked, 18), 'invest-rate').subtitle).toBe('You save 0% now');
  });

  it('says the rate is already enough when the solver needs no more than its floor', () => {
    // The solver's floor (1%): the retirement target is reached at the lowest rate it tries.
    const s = stage(run(steady({ netSavingsRate: 30 }), marked, 1), 'invest-rate');
    expect(s).toMatchObject({ title: 'Keep saving at your current rate', subtitle: INVEST_RATE_ENOUGH, target: 1, current: 30 });
    expect(INVEST_RATE_ENOUGH).toBe('You already save enough for your retirement target');
    // Under the floor, it still asks for the rate.
    expect(stage(run(steady({ netSavingsRate: 0 }), marked, 1), 'invest-rate').title).toBe('Save and invest 1% of your income each month');
  });

  it('cannot complete with no spending history', () => {
    expect(run(steady({ netSavingsRate: null }), marked, 18).currentStageKey).toBe('invest-rate');
  });

  it('measures net savings (take-home pay less spending) against gross income, not gross income less spending', () => {
    // $8,000 gross less $4,000 spent reads 50%, but only $5,600 lands after tax.
    const ctx = steady({ savingsRate: 50, monthlySurplus: 4_000, netMonthlySavings: 1_600, netSavingsRate: 20 });
    const s = stage(run(ctx, marked, 25), 'invest-rate');
    expect(s).toMatchObject({ current: 20, subtitle: 'You save 20% now' });
  });

  it('says which rate it measured', () => {
    expect(run(steady()).rateSource).toBe('savings');
    expect(run(steady({ workplaceContributionPct: 6 })).rateSource).toBe('investments');
  });

  it('adds the workplace plan contribution to net savings when they told us it', () => {
    const ctx = steady({ workplaceContributionPct: 6, netSavingsRate: 10 });
    expect(stage(run(ctx, marked, 18), 'invest-rate')).toMatchObject({
      current: 16, subtitle: 'You invest 16% now', status: 'current',
    });
    expect(run(steady({ workplaceContributionPct: 8, netSavingsRate: 10 }), marked, 18).currentStageKey).toBe('invest-multiple');
  });

  it('rounds a fractional contribution (a $ answer) to a whole percent', () => {
    const ctx = steady({ workplaceContributionPct: 5.57, netSavingsRate: 10 });
    expect(stage(run(ctx, marked, 16), 'invest-rate')).toMatchObject({ current: 16, subtitle: 'You invest 16% now' });
    expect(run(ctx, marked, 16).currentStageKey).toBe('invest-multiple');
  });

  it('has no measured rate with a contribution but no spending history', () => {
    const ctx = steady({ workplaceContributionPct: 6, netSavingsRate: null });
    expect(stage(run(ctx, marked, 18), 'invest-rate')).toMatchObject({ current: null, subtitle: null, status: 'current' });
  });
});

describe('stage 6, invest a multiple of spending', () => {
  const pastFive: StageMarks = { 'employer-match': MARK, 'invest-rate': MARK };

  it('uses the withdrawal band of the target retirement age', () => {
    expect(withdrawalBand(44)).toEqual({ ratePct: 3, multiple: 33, label: '33' });
    expect(withdrawalBand(45)).toEqual({ ratePct: 3.5, multiple: 28.6, label: 'about 29' });
    expect(withdrawalBand(54)).toEqual({ ratePct: 3.5, multiple: 28.6, label: 'about 29' });
    expect(withdrawalBand(55)).toEqual({ ratePct: 4, multiple: 25, label: '25' });
  });

  it('prices the target from annual spending', () => {
    const s = stage(run(steady({ retirementAge: 50 }), pastFive), 'invest-multiple');
    expect(s).toMatchObject({
      title: 'Invest until you have about 29 times your annual spending',
      target: Math.round(48_000 * 28.6),
      status: 'current',
    });
  });

  it('leaves the dollar target to the bar on the current stage, and names it in the subtitle elsewhere', () => {
    // Current: the bar reads "$67,418 of $1,372,800", so the subtitle does not repeat it.
    expect(stage(run(steady({ retirementAge: 50 }), pastFive), 'invest-multiple').subtitle).toBe('At a 3.5% withdrawal rate');
    // Upcoming: no bar, so the subtitle carries the target.
    expect(stage(run(steady({ retirementAge: 50 })), 'invest-multiple')).toMatchObject({
      status: 'upcoming', subtitle: `$${Math.round(48_000 * 28.6).toLocaleString('en-US')} at a 3.5% withdrawal rate`,
    });
  });

  it('reads no age as 65, so 25 times', () => {
    expect(stage(run(steady(), pastFive), 'invest-multiple').title).toBe('Invest until you have 25 times your annual spending');
  });

  it('shows the multiple without a dollar target and cannot complete without spending', () => {
    // Cash covers stage 4 at its income-based fallback (70% of $8,000 x 6 = $33,600).
    const s = stage(
      run(steady({ stableMonthlyExpenses: null, cashTotal: 100_000, brokerageBalance: 10_000_000 }), pastFive),
      'invest-multiple',
    );
    expect(s.target).toBeNull();
    expect(s.status).toBe('current');
  });

  it('prices the target from spending less what rentals pay for themselves', () => {
    // $4,000 spent, $1,500 of it covered by rent: 12 x $2,500 x 25.
    const s = stage(run(steady({ rentalMonthlyIncome: 1_500 }), pastFive), 'invest-multiple');
    expect(s.target).toBe(Math.round(2_500 * 12 * 25));
  });

  it('is done when rent covers all the spending', () => {
    const view = run(steady({ rentalMonthlyIncome: 5_000 }), pastFive);
    expect(view.currentStageKey).toBe('financial-independence');
    expect(stage(view, 'invest-multiple')).toMatchObject({ status: 'done', subtitle: 'Your rent covers what you spend' });
  });

  it('is done once invested assets reach the target', () => {
    expect(run(steady({ brokerageBalance: 1_200_000 }), pastFive).currentStageKey).toBe('financial-independence');
  });
});

describe('stage 7, low-interest debt, and stage 8', () => {
  const pastSix: StageMarks = { 'employer-match': MARK, 'invest-rate': MARK, 'invest-multiple': MARK };

  it('holds while a debt under 8% remains, mortgage included', () => {
    const mortgage = debt({ id: 'm', type: 'loan', subtype: 'mortgage', apr: 6.1, balance: 250_000 });
    const view = run(steady({ debtAccounts: [mortgage] }), pastSix);
    expect(view.currentStageKey).toBe('low-interest-debt');
    expect(stage(view, 'high-interest-debt').status).toBe('done');
  });

  it('makes stage 8 ongoing once everything before it is done, and never done', () => {
    const view = run(steady(), pastSix);
    expect(view.currentStageKey).toBe('financial-independence');
    expect(stage(view, 'financial-independence').status).toBe('ongoing');
    expect(run(steady(), { ...pastSix, 'financial-independence': MARK }).currentStageKey).toBe('financial-independence');
  });
});

describe('marks', () => {
  it('lets a mark finish a stage the figures have not', () => {
    const view = run(steady({ cashTotal: 200 }), { 'starter-fund': MARK });
    expect(stage(view, 'starter-fund')).toMatchObject({ status: 'done', markedByUser: true, progress: 100 });
  });

  it('reports a mark only where it counts, never on a later stage or stage 8', () => {
    const view = run(steady({ cashTotal: 200 }), { 'invest-rate': MARK, 'financial-independence': MARK });
    expect(view.currentStageKey).toBe('starter-fund');
    expect(stage(view, 'invest-rate').markedByUser).toBe(false);
    expect(stage(view, 'financial-independence').markedByUser).toBe(false);
  });

  it('reports no tick of its own on a stage its figures also finish, so undoing it is never offered', () => {
    // Ticked while short, then the cash arrived: the figures hold it done, and
    // taking the tick away would change nothing while the toast said "not done".
    const view = run(steady({ cashTotal: 5000 }), { 'starter-fund': MARK, 'employer-match': MARK });
    expect(stage(view, 'starter-fund')).toMatchObject({ status: 'done', markedByUser: false });
    expect(stage(view, 'employer-match')).toMatchObject({ status: 'done', markedByUser: true });
  });

  it('allows marking the current stage or an earlier one, never a later one or stage 8', () => {
    const view = run(steady({ cashTotal: 5000 }), { 'employer-match': MARK }); // on emergency-fund
    expect(canMarkDone(view, 'starter-fund')).toBe(true);
    expect(canMarkDone(view, 'emergency-fund')).toBe(true);
    expect(canMarkDone(view, 'invest-rate')).toBe(false);
    expect(canMarkDone(view, 'financial-independence')).toBe(false);
  });

  it('knows its own keys', () => {
    expect(isStageKey('invest-rate')).toBe(true);
    expect(isStageKey('stabilize')).toBe(false);
  });
});

describe('goals unlock by where the household stands', () => {
  const now = new Date('2026-11-26T00:00:00Z');
  const goals = [
    { id: 'near', deadline: new Date('2028-06-01T00:00:00Z') },
    { id: 'edge', deadline: new Date('2029-11-26T00:00:00Z') },
    { id: 'far', deadline: new Date('2032-01-01T00:00:00Z') },
    { id: 'undated', deadline: null },
  ];
  const ids = (currentStageKey: (typeof STAGE_KEYS)[number]) =>
    unlockedGoals({ currentStageKey }, goals, now).map((g) => g.id);

  it('keeps every goal locked until stage 3 is done', () => {
    expect(ids('starter-fund')).toEqual([]);
    expect(ids('employer-match')).toEqual([]);
    expect(ids('high-interest-debt')).toEqual([]);
  });

  it('unlocks goals due within 3 years once stage 3 is done, the 3-year day included', () => {
    expect(ids('emergency-fund')).toEqual(['near', 'edge']);
  });

  it('unlocks later and undated goals once stage 4 is done', () => {
    expect(ids('invest-rate')).toEqual(['near', 'edge', 'far', 'undated']);
    expect(ids('financial-independence')).toEqual(['near', 'edge', 'far', 'undated']);
  });
});
