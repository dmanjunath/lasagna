import type { PathContext } from './path-context.js';
import { payoffStanding, type DebtAccount } from './debt-accounts.js';
import { emergencyFundMonths } from './path-candidates.js';
import { canMeasureHousehold, emergencyFundTarget } from './path-sizing.js';

/**
 * The financial journey: a fixed ladder of 8 stages, the same for everyone.
 * Data decides where a household is, what is done and the dollar figures. No
 * model call, no stored order. Pure: everything it reads is passed in.
 */

export const STAGE_KEYS = [
  'starter-fund',
  'employer-match',
  'high-interest-debt',
  'emergency-fund',
  'invest-rate',
  'invest-multiple',
  'low-interest-debt',
  'financial-independence',
] as const;
export type StageKey = (typeof STAGE_KEYS)[number];
export type StageStatus = 'done' | 'current' | 'upcoming' | 'ongoing';
export type StageUnit = 'usd' | 'pct';
/**
 * What stage 5's measured rate is. Transfers into investment accounts are not
 * visible (Plaid Transactions does not sync investment accounts, and payroll
 * 401(k) deferrals never appear as a transaction). `'investments'` when they
 * told us their workplace plan contribution: that percent plus net savings.
 * `'savings'` otherwise: net savings alone, take-home pay minus spending, as a
 * share of gross income (path-context.ts `netSavingsRate`).
 */
export type RateSource = 'investments' | 'savings';
/** A user's tick, per stage. Stored in `journey_state.marks`. */
export type StageMarks = Partial<Record<StageKey, { markedAt: string }>>;

export const STARTER_FUND_TARGET = 1000;
export const HIGH_INTEREST_APR = 8;
/** Stage 5's X when the simulation cannot run or cannot be satisfied. A share of the user's own income, match excluded. */
export const DEFAULT_INVEST_RATE_PCT = 25;
/**
 * The lowest X the stage 5 solver tries (retirement-readiness.ts
 * solveSavingsRatePct). X at the floor means the retirement target is reached
 * at almost nothing more, so the stage is worded as keeping the current rate.
 */
export const INVEST_RATE_FLOOR_PCT = 1;
/** Stage 5's line when X is at the floor and they save at least that: the journey page and the plan say it the same way. */
export const INVEST_RATE_ENOUGH = 'You already save enough for your retirement target';

/** Each stage named without figures, for a reader with no household behind it. */
export const STAGE_BASE_TITLES: Record<StageKey, string> = {
  'starter-fund': 'Save a starter emergency fund',
  'employer-match': 'Get your full employer match',
  'high-interest-debt': 'Pay off high-interest debt',
  'emergency-fund': 'Build a full emergency fund',
  'invest-rate': 'Save and invest part of your income each month',
  'invest-multiple': 'Invest a multiple of your annual spending',
  'low-interest-debt': 'Pay off low-interest debt',
  'financial-independence': 'Reach financial independence',
};

/** Position of each stage, 1 based. The order actions are listed in. */
export const JOURNEY_STAGE_ORDER: ReadonlyArray<{ key: StageKey; step: number }> = STAGE_KEYS.map(
  (key, i) => ({ key, step: i + 1 }),
);

export interface JourneyStage {
  key: StageKey;
  /** 1 based. */
  order: number;
  title: string;
  subtitle: string | null;
  /** What `target` and `current` are measured in. Null on a stage with no figure. */
  unit: StageUnit | null;
  target: number | null;
  current: number | null;
  /** 0 to 100, or null when there is no target to measure against. 100 on a done stage. */
  progress: number | null;
  status: StageStatus;
  markedByUser: boolean;
}

export interface JourneyView {
  stages: JourneyStage[];
  currentStageKey: StageKey;
  rateSource: RateSource;
  /** Stage 5's X, whole percent of gross income the user puts in themselves, employer match excluded. */
  investRatePct: number;
  /** Stage 6's withdrawal rate, percent. */
  withdrawalRatePct: number;
}

export function isStageKey(key: string): key is StageKey {
  return (STAGE_KEYS as readonly string[]).includes(key);
}

/** Stage 6's safe withdrawal rate and multiple, by target retirement age. */
export function withdrawalBand(retirementAge: number): { ratePct: number; multiple: number; label: string } {
  if (retirementAge < 45) return { ratePct: 3, multiple: 33, label: '33' };
  if (retirementAge < 55) return { ratePct: 3.5, multiple: 28.6, label: 'about 29' };
  return { ratePct: 4, multiple: 25, label: '25' };
}

/** Invested assets, the same total `pathSummary` reports as totalInvested. */
export function investedTotal(ctx: PathContext): number {
  return ctx.rothIraBalance + ctx.trad401kBalance + ctx.brokerageBalance;
}

function usd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(value);
}

function progressOf(current: number | null, target: number | null): number | null {
  if (current == null || target == null || target <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((current / target) * 100)));
}

/** Payoff-standing debt with a balance, above or below the 8% line. A payoff debt with no rate counts as high. */
function owedOnPlan(ctx: PathContext, high: boolean): { owed: number; count: number } {
  const debts = ctx.debtAccounts.filter(
    (a: DebtAccount) =>
      a.balance > 0 &&
      payoffStanding(a) === 'payoff' &&
      (high ? a.apr == null || a.apr >= HIGH_INTEREST_APR : a.apr != null && a.apr < HIGH_INTEREST_APR),
  );
  return { owed: Math.round(debts.reduce((sum, a) => sum + a.balance, 0)), count: debts.length };
}

interface StageDraft {
  key: StageKey;
  title: string;
  subtitle: string | null;
  /** The subtitle once the stage is done, when the open one no longer holds. */
  doneSubtitle?: string;
  /** The subtitle while the stage shows its bar, which already states the target. */
  barSubtitle?: string;
  unit: StageUnit | null;
  target: number | null;
  current: number | null;
  /** The data condition alone. Marks and order are applied by `evaluateJourney`. */
  met: boolean;
}

/**
 * Whether stage 2 asks for the match details (spec §11): the answer is not No,
 * the employer does match (rate not 0), and the rate or the limit is unknown.
 * Not answered at all counts, since that is where they can say.
 */
export function matchDetailsMissing(ctx: PathContext): boolean {
  if (ctx.hasWorkplacePlan === false || ctx.employerMatchRatePct === 0) return false;
  return ctx.employerMatchRatePct == null || ctx.employerMatchLimitPct == null;
}

function draftStages(ctx: PathContext, investRatePct: number): StageDraft[] {
  const cash = Math.round(ctx.cashTotal);
  // The most the employer adds, rate x limit / 100 of pay. Known only with both numbers.
  const match = ctx.employerMatchPct;
  const limit = ctx.employerMatchLimitPct;
  const matched = ctx.hasWorkplacePlan !== false && (ctx.employerMatchRatePct ?? 0) > 0 && limit != null && match != null;
  const unknown = matchDetailsMissing(ctx) && ctx.hasWorkplacePlan === true;
  const noMatch = ctx.hasWorkplacePlan === false || ctx.employerMatchRatePct === 0;
  const contribution = ctx.workplaceContributionPct;
  const high = owedOnPlan(ctx, true);
  const low = owedOnPlan(ctx, false);
  const fund = Math.round(emergencyFundTarget(ctx));
  const months = emergencyFundMonths(ctx.employmentType);
  // The same basis emergencyFundTarget prices from: spending, else a share of income.
  const spendOnFile = (ctx.stableMonthlyExpenses ?? ctx.monthlyExpenses ?? 0) > 0;
  // Paychecks land net of the workplace contribution, so it adds to net savings.
  // Without spending history there is no rate, whatever they put in at work.
  // A $ answer is stored as a fractional percent, so the sum is rounded.
  const rate =
    contribution != null
      ? ctx.netSavingsRate != null ? Math.round(contribution + ctx.netSavingsRate) : null
      : ctx.netSavingsRate;
  // X at the solver's floor and a rate that meets it: nothing more is asked.
  const enough = investRatePct <= INVEST_RATE_FLOOR_PCT && rate != null && rate >= investRatePct;
  const band = withdrawalBand(ctx.retirementAge);
  // Spending net of what rentals pay for themselves (path-context.ts
  // `rentalMonthlyIncome`), as the retirement schedule counts net rent as
  // guaranteed income: investments only have to cover the rest.
  const annualSpend =
    ctx.stableMonthlyExpenses != null && ctx.stableMonthlyExpenses > 0
      ? Math.max(0, ctx.stableMonthlyExpenses - ctx.rentalMonthlyIncome) * 12
      : null;
  const multipleTarget = annualSpend != null ? Math.round(annualSpend * band.multiple) : null;
  const invested = Math.round(investedTotal(ctx));

  return [
    {
      key: 'starter-fund',
      title: `Save a starter emergency fund of ${usd(STARTER_FUND_TARGET)}`,
      subtitle: 'Cash set aside for the first surprise bill',
      unit: 'usd',
      target: STARTER_FUND_TARGET,
      current: cash,
      met: cash >= STARTER_FUND_TARGET,
    },
    {
      key: 'employer-match',
      title: matched ? `Get your full employer match of ${match}%` : 'Get your full employer match',
      subtitle: matched
        ? `Put in ${limit}% of your pay to get all of it.${contribution != null ? ` You put in ${contribution}% now.` : ''}`
        : unknown
          ? 'Mark this done once you put in enough to get all of it'
          : ctx.hasWorkplacePlan == null && matchDetailsMissing(ctx)
            ? 'Add your match details to track this'
            : 'No match to collect',
      doneSubtitle: matched || unknown ? 'You get the full match' : undefined,
      unit: null,
      target: null,
      current: null,
      // Their own answer for what they put in, against the limit it takes to get
      // all of the match. Without it, or with a number unknown, only a mark finishes it.
      // No workplace plan, or a plan that matches nothing: there is no match to
      // collect, so the stage is done on its own.
      met: noMatch || (matched && contribution != null && contribution >= limit),
    },
    {
      key: 'high-interest-debt',
      title: 'Pay off high-interest debt',
      subtitle: high.count > 0 ? `${usd(high.owed)} at 8% or more` : 'Nothing owed at 8% or more',
      unit: 'usd',
      target: null,
      current: high.owed,
      met: high.count === 0,
    },
    {
      key: 'emergency-fund',
      title: fund > 0 ? `Build a full emergency fund of ${usd(fund)}` : 'Build a full emergency fund',
      subtitle: spendOnFile
        ? `${months} months of what you spend`
        : ctx.annualIncome > 0
          ? `${months} months of expenses, estimated from your income`
          : `${months} months of expenses`,
      unit: 'usd',
      target: fund > 0 ? fund : null,
      current: cash,
      // A $0 target is an absence of data, not a finished fund.
      met: fund > 0 && cash >= fund,
    },
    {
      key: 'invest-rate',
      title: enough ? 'Keep saving at your current rate' : `Save and invest ${investRatePct}% of your income each month`,
      subtitle:
        enough
          ? INVEST_RATE_ENOUGH
          : rate == null
          ? null
          : rate < 0
            ? 'You spend more than you earn now'
            : contribution != null
              ? `You invest ${rate}% now`
              : `You save ${rate}% now`,
      unit: 'pct',
      target: investRatePct,
      current: rate,
      met: rate != null && rate >= investRatePct,
    },
    {
      key: 'invest-multiple',
      title: `Invest until you have ${band.label} times your annual spending`,
      subtitle:
        multipleTarget === 0
          ? 'Your rent covers what you spend'
          : multipleTarget != null
          ? `${usd(multipleTarget)} at a ${band.ratePct}% withdrawal rate`
          : `At a ${band.ratePct}% withdrawal rate`,
      barSubtitle: `At a ${band.ratePct}% withdrawal rate`,
      unit: 'usd',
      target: multipleTarget,
      current: invested,
      met: multipleTarget != null && invested >= multipleTarget,
    },
    {
      key: 'low-interest-debt',
      title: 'Pay off low-interest debt',
      subtitle: low.count > 0 ? `${usd(low.owed)} under 8%` : 'Nothing owed under 8%',
      unit: 'usd',
      target: null,
      current: low.owed,
      met: low.count === 0,
    },
    {
      key: 'financial-independence',
      title: 'Reach financial independence',
      subtitle: 'Your investments cover what you spend',
      unit: 'usd',
      target: null,
      current: invested,
      met: false,
    },
  ];
}

/**
 * Where this household stands. Current stage = the first stage that is neither
 * marked nor met. Stages after it are `upcoming` whatever their condition says,
 * because a stage is only evaluated once reached. Stage 8 never completes: it
 * is `upcoming`, or `ongoing` once reached. Nothing is met for a household with
 * nothing connected (`canMeasureHousehold`).
 */
export function evaluateJourney(input: {
  ctx: PathContext;
  marks: StageMarks;
  investRatePct: number;
}): JourneyView {
  const { ctx, marks, investRatePct } = input;
  const drafts = draftStages(ctx, investRatePct);
  const measurable = canMeasureHousehold(ctx);
  const marked = (key: StageKey) => key !== 'financial-independence' && marks[key] != null;

  // Never -1: stage 8 is never marked and never met.
  const current = drafts.findIndex((d) => !(marked(d.key) || (measurable && d.met)));

  const stages = drafts.map((d, i): JourneyStage => {
    const status: StageStatus =
      i < current ? 'done' : i > current ? 'upcoming' : d.key === 'financial-independence' ? 'ongoing' : 'current';
    return {
      key: d.key,
      order: i + 1,
      title: d.title,
      // The bar shows on the current stage with a target (stageProgress on the clients).
      subtitle:
        status === 'done'
          ? (d.doneSubtitle ?? d.subtitle)
          : status === 'current' && d.target != null
            ? (d.barSubtitle ?? d.subtitle)
            : d.subtitle,
      unit: d.unit,
      target: d.target,
      current: d.current,
      progress: status === 'done' ? 100 : progressOf(d.current, d.target),
      status,
      // Only a mark that counts: a mark on a stage not yet reached is ignored,
      // and a stage its figures also finish is done by them, not by the tick.
      // The tick stays stored, so if the figures drop it holds the stage done
      // again and reports true once more.
      markedByUser: marked(d.key) && i <= current && !(measurable && d.met),
    };
  });

  return {
    stages,
    currentStageKey: drafts[current].key,
    rateSource: ctx.workplaceContributionPct != null ? 'investments' : 'savings',
    investRatePct,
    withdrawalRatePct: withdrawalBand(ctx.retirementAge).ratePct,
  };
}

/** The user may mark the current stage or an earlier one done. Stage 8 never. */
export function canMarkDone(view: JourneyView, key: StageKey): boolean {
  if (key === 'financial-independence') return false;
  return STAGE_KEYS.indexOf(key) <= STAGE_KEYS.indexOf(view.currentStageKey);
}

/** A goal due within this many years unlocks after stage 3. Any other goal, dated or not, after stage 4. */
export const NEAR_GOAL_YEARS = 3;

/**
 * The goals a household has unlocked (spec §5). They belong to the current
 * stage and are listed there. Every stage before the current one is done, so
 * the current stage's position is how many are done.
 */
export function unlockedGoals<G extends { deadline: Date | null }>(
  view: Pick<JourneyView, 'currentStageKey'>,
  goals: G[],
  now: Date,
): G[] {
  const stagesDone = STAGE_KEYS.indexOf(view.currentStageKey);
  const horizon = new Date(now);
  horizon.setUTCFullYear(horizon.getUTCFullYear() + NEAR_GOAL_YEARS);
  return goals.filter((g) =>
    g.deadline != null && g.deadline.getTime() <= horizon.getTime() ? stagesDone >= 3 : stagesDone >= 4,
  );
}
