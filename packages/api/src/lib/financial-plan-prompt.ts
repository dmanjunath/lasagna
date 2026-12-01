import { isTypedGoalCategory } from '@lasagna/core';
import type { PathContext } from './path-context.js';
import type { PathReadiness } from '../services/retirement-readiness.js';
import { needsRateReason, payoffStanding } from './debt-accounts.js';
import { monthsToPayOff, standInApr } from '@lasagna/core/debt-payoff';
import { canFullyFundRothIra, classifyDebtKind, hasEmployerPlan } from './path-candidates.js';
import { rules } from './financial-rules.js';
import { buildJourneyCatalog, buildJourneyPayload, parseJourneyJson } from './journey-v2.js';
import { HIGH_INTEREST_APR, investedTotal, unlockedGoals, withdrawalBand, type JourneyView } from './journey-stages.js';
import type { ProtectionEntry } from './protection.js';
import { GOAL_PREFIX } from './action-keys.js';
import { PROTECTION_COPY, isProtectionItem } from './protection.js';
import { allowedPurposes, checkPlanV3, cleanPlanV3, planAnswerSchemaV3, type PlanAnswerV3, type PlanCheckContext } from './financial-plan.js';
import type { ProjectedPhase, ProjectionInputs } from './phase-projector.js';
import type { StageKey } from './journey-stages.js';
import { textViolations } from '../services/strategy-section.js';
import { mentionsTaxSavingAmount } from './insights-engine.js';

/**
 * What the system plan's writer is given and told, and how its answer is read
 * (spec §3). Pure. Separate from lib/financial-plan.ts because it builds on the
 * v2 journey's payload (journey-v2.ts), whose imports reach the agent graph.
 */

// ── What the writer is given ─────────────────────────────────────────────────

export interface PlanInputs {
  ctx: PathContext;
  view: JourneyView;
  readiness: PathReadiness | null;
  protection: ProtectionEntry[];
  now: Date;
}

/**
 * The writer's prompt. The facts are the v2 journey's (`buildJourneyPayload`)
 * without its step list, which the fixed stages replace. On top: the money left
 * each month, the stages with where they stand, every debt with its standing
 * (the card balance check's answer reaches here through `payoffStanding`), every
 * goal with whether it has unlocked, the protection items, and the purposes the
 * plan may use. No name of any kind: accounts by kind and rate, goals by id and
 * category. So the writer passes an empty alias map (see journey-v2.ts
 * `proposeJourney` for why a JSON payload of bare figures must not be scrubbed).
 */
function employerMatchFacts(ctx: PathContext) {
  if (ctx.hasWorkplacePlan === false) return { hasWorkplacePlan: 'no workplace plan' as const };
  return {
    hasWorkplacePlan: ctx.hasWorkplacePlan ?? ('not on file' as const),
    description: ctx.employerMatchText ?? 'not on file',
    matchesPercentOfWhatTheyPutIn: ctx.employerMatchRatePct ?? ('unknown' as const),
    upToPercentOfPay: ctx.employerMatchRatePct === 0 ? ('no match' as const) : (ctx.employerMatchLimitPct ?? ('unknown' as const)),
    mostEmployerAddsPercentOfPay: ctx.employerMatchPct ?? ('unknown' as const),
  };
}

/** Months from now until the median path is worth `target`, a year at a time (the projector interpolates). Null with no simulation or never. */
function medianMonths(readiness: PathReadiness | null, target: number | null): number | null {
  if (!readiness || target == null) return null;
  const at = readiness.medianByAge.findIndex((b) => b >= target);
  return at === -1 ? null : at * 12;
}

const usd0 = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** The invest-multiple target as code computes and words it (journey-stages.ts): a multiple of the yearly spending investments must cover. */
export function investMultipleFacts(ctx: PathContext, view: JourneyView) {
  const band = withdrawalBand(ctx.retirementAge);
  const target = view.stages.find((s) => s.key === 'invest-multiple')?.target ?? null;
  const spend = ctx.stableMonthlyExpenses != null && ctx.stableMonthlyExpenses > 0 ? ctx.stableMonthlyExpenses * 12 : null;
  const rent = Math.max(0, ctx.rentalMonthlyIncome) * 12;
  const covered = spend != null ? Math.max(0, spend - rent) : null;
  const netOfRent = rent > 0;
  const phrase = netOfRent ? `${band.label} times the yearly spending their rent does not cover` : `${band.label} times their yearly spending`;
  const describedAs =
    target == null || covered == null
      ? phrase
      : netOfRent
        ? `${usd0(target)}, which is ${band.label} times the ${usd0(covered)} a year of spending your rent does not cover (${usd0(spend!)} of spending less ${usd0(rent)} of rent)`
        : `${usd0(target)}, which is ${band.label} times your ${usd0(covered)} of yearly spending`;
  // What they have invested now, so a target is never read as what they have (loop 2: near-FI's target called "invested").
  const investedNow = Math.round(investedTotal(ctx));
  return { multiple: band.multiple, target, investedNow, investedNowDescribedAs: `${usd0(investedNow)} invested now`, yearlySpendingItCovers: covered != null ? Math.round(covered) : null, netOfRent, phrase, describedAs };
}

/**
 * The yearly contribution limits as facts (path-candidates.ts holds the IRS figures for CONTRIBUTION_TAX_YEAR),
 * with the workplace plan's room left after what they put in now, and each as a monthly most. Null where they
 * have no such account: no workplace plan, no high deductible plan.
 */
function contributionRoomFacts(ctx: PathContext) {
  const r = rules();
  const age = ctx.age ?? 0;
  const couple = ctx.filingStatus === 'married_joint';
  const iraRule = r.get('limit.ira');
  const iraYearly = (iraRule.base + (age >= 50 ? iraRule.catchUp50 : 0)) * (couple ? 2 : 1);
  // A Roth IRA only under its income limit (path-candidates.ts canFullyFundRothIra). With no filing status on file, nothing is said against it.
  const roth = ctx.filingStatus === null || canFullyFundRothIra(ctx) ? 'allowed' : 'over the income limit: use a traditional IRA, or a backdoor Roth IRA (a traditional IRA contribution moved into a Roth)';
  const ira = { yearlyLimit: iraYearly, monthlyMax: Math.floor(iraYearly / 12), roth, ...(couple ? { for: 'the two of you, one IRA each' } : {}) };
  const w = r.get('limit.workplace');
  const k401 = w.elective + (age >= 60 && age <= 63 ? w.catchUp60to63 : age >= 50 ? w.catchUp50 : 0);
  const putInNow = Math.round(((ctx.workplaceContributionPct ?? 0) / 100) * ctx.annualIncome);
  const workplacePlan = hasEmployerPlan(ctx)
    ? { yearlyLimit: k401, putInNowYearly: putInNow, roomLeftYearly: Math.max(0, k401 - putInNow), monthlyMax: Math.floor(Math.max(0, k401 - putInNow) / 12) }
    : null;
  const h = r.get('limit.hsa');
  const hsaLimit = h.self + (age >= 55 ? h.catchUp55 : 0);
  const hsa = ctx.hasHDHP === true ? { yearlyLimit: hsaLimit, monthlyMax: Math.floor(hsaLimit / 12), note: 'the self-only limit' } : null;
  // Self-employed: a SEP IRA (a share of their pay) or a solo 401(k) (the employee limit plus the employer share), under one cap (loop 3).
  const selfEmployed = ctx.employmentType === 'self_employed' || ctx.employmentType === '1099';
  const sep = r.get('limit.sep_ira');
  const solo = r.get('limit.solo_401k');
  const pay = Math.min(ctx.annualIncome, sep.compensationCap);
  const sepYearly = Math.min(sep.cap, Math.round((sep.pctOfCompensation / 100) * pay));
  const soloYearly = Math.min(solo.totalCap + (age >= 50 ? solo.catchUp50 : 0), solo.employeeElective + (age >= 50 ? solo.catchUp50 : 0) + Math.round((solo.employerPctOfCompensation / 100) * pay));
  const selfEmployedPlans = selfEmployed && !hasEmployerPlan(ctx)
    ? { sepIra: { yearlyLimit: sepYearly, monthlyMax: Math.floor(sepYearly / 12) }, solo401k: { yearlyLimit: soloYearly, monthlyMax: Math.floor(soloYearly / 12) }, note: 'a planning estimate on gross pay: the real limit is on net self-employment earnings' }
    : null;
  return { taxYear: r.meta('limit.ira').year, ira, workplacePlan, hsa, selfEmployedPlans, overflowGoesTo: 'a taxable brokerage account, once these are full' };
}

/** How the workplace contribution reads in the facts (code-written, so the prompt carries no tax rule). */
const WORKPLACE_CONTRIBUTION_WORKS =
  'workplaceContributionPercentOfGross is the percent of gross pay they put into their workplace plan now. It comes out of pay before tax, so it is already out of take-home pay and out of monthlyFreeCash. Raising it lowers take-home pay by less than the amount, because it also lowers their income tax, except a Roth 401(k) contribution, which comes out after tax. An allocation toward a higher contribution is what it takes out of take-home pay, and its why says the plan itself gets more than that.';

/** The planning rules from the rules table (lib/financial-rules.ts), as the writer reads them. */
function planningRulesFacts(ctx: PathContext) {
  const r = rules();
  const work = ctx.employmentType === 'self_employed' || ctx.employmentType === '1099' ? ctx.employmentType : ctx.employmentType === 'retired' ? 'retired' : ctx.annualIncome > 0 ? 'employed' : 'none';
  const byWork = r.get('planning.accounts_by_employment') as Record<string, string[]>;
  return {
    order: r.get('planning.order').steps,
    taxAdvantagedBeforeTaxable: r.get('planning.tax_advantaged_before_taxable').order,
    accountsThatFitHowTheyWork: byWork[work] ?? byWork.employed ?? [],
    highInterestAprPercent: r.get('planning.high_interest_apr_pct'),
    emergencyFundMonths: work === 'self_employed' || work === '1099' ? r.get('planning.emergency_fund_months')[work] : r.get('planning.emergency_fund_months').default,
  };
}

/** The money left each month for the plan: take-home less spending less the minimums on carried cards, never below 0. */
export function freeCashAfterCardMinimums(ctx: Pick<PathContext, 'netMonthlySavings' | 'debtAccounts'>): number {
  return Math.max(0, Math.round((ctx.netMonthlySavings ?? 0) - cardMinimums(ctx)));
}

/** The minimum payments of the cards they carry a balance on (on the payoff plan), a month. */
export function cardMinimums(ctx: Pick<PathContext, 'debtAccounts'>): number {
  return Math.round(ctx.debtAccounts.filter((a) => a.type === 'credit' && a.balance > 0 && payoffStanding(a) === 'payoff').reduce((s, a) => s + a.minimumPayment, 0));
}

export function buildPlanPayload(i: PlanInputs) {
  const { steps, ...facts } = buildJourneyPayload(i.ctx, buildJourneyCatalog(i.ctx), i.readiness);
  void steps;
  const unlocked = unlockedGoals(i.view, i.ctx.goals, i.now).map((g) => g.id);
  const unlockedSet = new Set(unlocked);
  const net = i.ctx.netMonthlySavings;
  return {
    today: i.now.toISOString().slice(0, 7),
    facts: {
      ...facts,
      // On take-home pay. The journey's own cash flow is gross income less
      // spending, which leaves taxes and payroll deductions in: a plan written
      // from it split money the household never receives.
      cashFlow: {
        grossMonthlyIncome: Math.round(i.ctx.monthlyIncome),
        annualIncome: Math.round(i.ctx.annualIncome),
        takeHomeMonthlyIncome: Math.round(i.ctx.takeHomeMonthlyIncome),
        takeHomeIs:
          (i.ctx.takeHomeSource === 'deposits'
            ? 'a typical month of their paychecks and deposits over the last 6 full months (the highest and lowest months left out)'
            : i.ctx.workplaceContributionPct != null
              ? 'an estimate of income after federal income tax, payroll taxes and their workplace plan contribution, since no paychecks or deposits are on file'
              : 'an estimate of income after federal income tax and payroll taxes, since no paychecks or deposits are on file') +
          (i.ctx.rentalMonthlyIncome !== 0 ? ', plus the rent from their rental properties less what the rentals cost (rentalIncomeMonthly)' : ''),
        // Already in takeHomeMonthlyIncome. Their rental mortgages stay debts in the low-interest debt stage.
        ...(i.ctx.rentalMonthlyIncome !== 0 ? { rentalIncomeMonthly: Math.round(i.ctx.rentalMonthlyIncome) } : {}),
        monthlySpending: i.ctx.stableMonthlyExpenses !== null ? Math.round(i.ctx.stableMonthlyExpenses) : 'no history',
        leftAfterSpending: net !== null ? Math.round(net) : 'no history',
        // The minimums on cards they carry are committed money (a card payment is a transfer, not spending): monthlyFreeCash is what is left after them.
        leftAfterCardMinimums: net !== null ? Math.round(net - cardMinimums(i.ctx)) : 'no history',
        spendingMoreThanTakeHome: net !== null && net < 0,
        netSavingsRatePercentOfGross: i.ctx.netSavingsRate,
        // Their own answer. Already out of take-home pay (rule 11 of the prompt).
        workplaceContributionPercentOfGross: i.ctx.workplaceContributionPct ?? 'not on file',
        // A card's payment is a transfer, never spending, so a carried card's minimum still comes out of what is left (loop 2).
        cardMinimumsMonthly: cardMinimums(i.ctx),
        shortEachMonthWithCardMinimums: Math.max(0, Math.round(cardMinimums(i.ctx) - (net ?? 0))),
        workplaceContributionWorks: WORKPLACE_CONTRIBUTION_WORKS,
      },
      contributionRoom: contributionRoomFacts(i.ctx),
      planningRules: planningRulesFacts(i.ctx),
      // In their own words and as the two numbers read from them (spec §11).
      // A missing number is 'unknown', which rule 12 acts on.
      employerMatch: employerMatchFacts(i.ctx),
    },
    // Take-home pay less spending. Spending above it leaves nothing to split, never a negative amount.
    monthlyFreeCash: freeCashAfterCardMinimums(i.ctx),
    journey: {
      currentStageKey: i.view.currentStageKey,
      investRatePercent: i.view.investRatePct,
      withdrawalRatePercent: i.view.withdrawalRatePct,
      stages: i.view.stages.map((s) => ({
        key: s.key,
        step: s.order,
        title: s.title,
        subtitle: s.subtitle,
        status: s.status,
        unit: s.unit,
        target: s.target,
        current: s.current,
      })),
    },
    debts: i.ctx.debtAccounts
      .filter((a) => a.balance > 0)
      .map((a) => {
        const standing = payoffStanding(a);
        return {
          // A phase may end when this debt is paid off ({ "kind": "debt-paid", "debt": key }).
          ...(standing === 'payoff' ? { key: `debt:${a.id}` } : {}),
          kind: classifyDebtKind(a).replace(/_/g, ' '),
          balance: Math.round(a.balance),
          apr: a.apr,
          minimumPayment: Math.round(a.minimumPayment),
          // 'payoff' is on the payoff plan, 'clears-monthly' is paid in full each
          // month, 'needs-rate' is off the plan (offPlanBecause says why).
          standing,
          offPlanBecause: needsRateReason(a),
          stage:
            standing !== 'payoff'
              ? null
              : a.apr == null || a.apr >= HIGH_INTEREST_APR
                ? 'high-interest-debt'
                : 'low-interest-debt',
        };
      }),
    goals: i.ctx.goals.map((g) => ({
      key: `${GOAL_PREFIX}${g.id}`,
      // Only the typed categories are named: anything else is the household's own words.
      kind: isTypedGoalCategory(g.category) ? g.category.replace(/_/g, ' ') : 'savings',
      target: Math.round(g.targetAmount),
      saved: Math.round(g.currentAmount),
      wantedBy: g.deadline ? g.deadline.toISOString().slice(0, 7) : null,
      plannedMonthly: g.monthlyContribution ?? null,
      unlocked: unlockedSet.has(g.id),
    })),
    protection: i.protection.map((p) => ({ key: p.key, what: p.title, done: p.done })),
    allowedPurposes: [...allowedPurposes(i.view, unlocked, i.protection)],
    // What code dates the phases from (lib/phase-projector.ts), so the writer
    // knows which ends can be reached. It never writes a date itself.
    howPhasesEnd: {
      cashOnHand: Math.round(i.ctx.cashTotal),
      // Stage 5 as the journey measures it: what they save of gross pay now. Moving money in the plan does not change it.
      investRate: (() => {
        const st = i.view.stages.find((s) => s.key === 'invest-rate');
        return { savesPercentOfGrossNow: st?.current ?? null, targetPercent: st?.target ?? i.view.investRatePct, reachedWhenItsTurnComes: (st?.current ?? -1) >= (st?.target ?? i.view.investRatePct) };
      })(),
      // The invest-multiple target in code's words: the model names it only this way (owner run 2026-11-29 called a net-of-rent target "25 times what you spend").
      investMultiple: investMultipleFacts(i.ctx, i.view),
      investRateWorks: 'invest-rate is what they save of their gross pay as the journey measures it, and moving money in the plan does not change it: a phase ends on it only when reachedWhenItsTurnComes is true.',
      laterPhaseMoney: 'A later phase has monthlyFreeCash plus the minimum payments of debts paid off in earlier phases (the payment of a loan is in their spending, the minimum of a carried card is already out of monthlyFreeCash). Money toward a debt is the extra on top of its minimum payment.',
      investMultipleCanBeDated: !!i.readiness,
      // When the retirement projection's median path reaches stage 6's target, in months from now.
      investMultipleReachedInMonths: medianMonths(i.readiness, i.view.stages.find((s) => s.key === 'invest-multiple')?.target ?? null),
      // A debt is paid off by its minimum alone in this many months, so a later phase may find it already paid.
      debtsPaidOffByMinimumsAlone: i.ctx.debtAccounts
        .filter((a) => a.balance > 0 && payoffStanding(a) === 'payoff')
        .map((a) => ({
          kind: classifyDebtKind(a).replace(/_/g, ' '),
          stage: a.apr == null || a.apr >= HIGH_INTEREST_APR ? 'high-interest-debt' : 'low-interest-debt',
          months: Number.isFinite(monthsToPayOff(a.balance, a.minimumPayment, a.apr)) ? monthsToPayOff(a.balance, a.minimumPayment, a.apr) : null,
        })),
    },
  };
}
export type PlanPayload = ReturnType<typeof buildPlanPayload>;

export const PLAN_SYSTEM_PROMPT = `You write one household's financial plan: where the money they have left each month goes, in phases, and why in that order.

You are given what we know about their money ("facts"), the money they have left each month after taxes, payroll deductions and their spending ("monthlyFreeCash"), the 8 stages of the journey they work through in order and where they stand on each ("journey"), their debts, their goals, the protection items that apply to them, today's month ("today"), the purposes phase 1 may put money toward ("allowedPurposes"), and the figures code dates the phases from ("howPhasesEnd").

Answer with one JSON object and nothing else, in this shape:
{
  "summary": "two or three sentences: what the plan does first and why, and what comes after",
  "goalPriority": [{ "key": "a key from goals", "why": "one sentence: why it comes in this place" }],
  "phases": [{
    "title": "a few words for the phase, such as Pay off the card",
    "focus": "one or two sentences: what this phase does and why it comes here",
    "endsWhen": { "kind": "stage-done", "stage": "a stage key" },
    "allocations": [{ "amountMonthly": 400, "purpose": "a purpose key", "account": "where the money goes, in plain words", "why": "one sentence about this household", "movedNow": "optional, phase 1 only, on a goal or a debt: dollars moved in once now from cash above the emergency fund" }]
  }],
  "nowSteps": [{ "purpose": "a purpose key", "title": "what to do this month, as an instruction", "detail": "one or two sentences: how" }]
}

Rules:
1. A phase is a span of time with its own monthly split. Phase 1 starts now. Write 1 to 5 phases in journey order. Each ends on { "kind": "stage-done", "stage": "<a stage key>" }, { "kind": "goal-reached", "goal": "<a goal key>" }, or { "kind": "debt-paid", "debt": "<a key from debts>" } when one loan is paid off and its payment should go to work that month, and only the last is { "kind": "ongoing" }. Code dates every phase from howPhasesEnd, so never write a date, a month, a year or a length of time of your own, except a year the household named.
2. Every phase puts all its money to work: monthlyFreeCash in phase 1, and what howPhasesEnd.laterPhaseMoney says for a later phase. When monthlyFreeCash is 0, phase 1 has no allocations and the plan is one "ongoing" phase whose summary says what would free up money.
3. Purposes are keys copied exactly. Phase 1 uses only allowedPurposes and funds journey.currentStageKey. A phase never funds a stage that is done by the time it starts. A goal whose "unlocked" is false gets nothing in phase 1.
4. Follow the rules and limits the facts and get_rules give you: the order money goes and the accounts that fit how they work (facts.planningRules), the contribution limits and the Roth IRA income limit (facts.contributionRoom), the workplace plan and the match (facts.cashFlow.workplaceContributionWorks, facts.employerMatch). When hasWorkplacePlan is true and a match number is "unknown", the summary tells them to "Check your benefits portal for your employer match". Name a target or a limit only with the figures given for it, such as howPhasesEnd.investMultiple.describedAs.
5. A protection item gets an allocation only when it costs money each month. nowSteps has one step for each purpose phase 1 funds and one for each open protection item phase 1 does not fund, at most 8, one per purpose. When they are short each month (facts.cashFlow.spendingMoreThanTakeHome, or shortEachMonthWithCardMinimums above 0), add a step with purpose "spending-gap": a concrete cut that names a category or merchant and its amount from their spending.
6. goalPriority lists every key in "goals" once (and every new goal the plan funds), most important first.
7. "account" names a kind of account, never an account name, a bank, a fund or a ticker.
8. Every dollar figure in your words is one you were given or one of the plan's own amounts.
9. Never state or estimate an amount of tax saved, avoided or deferred.
10. Write plainly for someone who has never seen this app and reads each piece on its own: short complete sentences, at most 4 in any piece of text, no em dashes, en dashes, middots or semicolons. Never write "stage", "step 4" or a key in your words: name the specific thing with its number and say why it matters.

Before you answer, count the sentences in every text (at most 4), and add up each phase's allocations against the money it has (all of it put to work).`;

/**
 * What the agent writer is told on top of the plan prompt (spec §4): the
 * tools, the refs and where its figures may come from. The scenario writer
 * appends it to its own prompt the same way. The writer proposes no
 * suggestions: those come from their own job (lib/suggestions-job.ts). It
 * still writes observations, and the payload already counts the suggestions
 * waiting for the household's answer ("apply, then tell").
 */
export const PLAN_AGENT_ADDENDUM = `Before you answer you may look deeper with read-only tools. The payload above is what we know. The tools show the rows behind it: categories and their months, transactions, deposits, properties and the rent that arrives, debts with payoff months, accounts and what they count toward, goals, the journey's evidence, a retirement what-if and the money basis.

Tools:
A. The first message also has what list_categories, get_accounts_basis, get_debts_with_payoff, get_properties and transactions_worth_a_look returned. Check the data the plan rests on there first. In transactions_worth_a_look, a single large payment is an observation (one-time-spending), and so is a one-time deposit (one-time-income). Then look deeper with the other tools only where something looks wrong or could change the plan, several tools in one step when you can. You have at most 6 steps of tool calls and 16 calls in all, then you must answer.
B. Rows are named by refs such as t3 (a transaction), c2 (a category), cg1 (a category group), a4 (an account), g1 (a goal) and s1 (a scenario). Use a ref only as a tool input. Never write a ref in any text the household reads.
C. Every dollar figure in your words comes from the payload, a tool result, or the plan's own amounts. Never work out a new figure yourself. get_rules gives the limits and rules with their sources. get_interest_rates and get_inflation give today's Treasury yields and inflation: use them when you compare a savings rate or assume inflation, and say the date they are as of.
D. When you are done, answer with the one JSON object and nothing else.

Observations:
E. monthlyFreeCash and the payload already count the corrections to their data that are waiting for the household's answer. Plan on those figures. Corrections are not yours to make: never put "suggestions" in the answer.
F. Add "observations" for what no field holds: [{ "type": "...", "text": "one or two sentences for the household", "refs": ["refs it is about"] }], type one of one-time-spending, one-time-income, rent-deposit, set-aside, not-their-account, wrong-account-type, ended-bill, missing-income or other (other says what in its text). Such as one big purchase in a month, a bonus, or an account kept for one purpose like college or taxes. At most 5 observations, each one once. A note names no ref and follows rule 10.`;

// ── Reading a schema 3 answer (slice 7b) ─────────────────────────────────────

/**
 * What the phase projector needs: the stages, goals and free cash from the
 * writer's payload, and the debts and cash from the household's own figures,
 * unrounded (the payload's are rounded for the model), so a payoff month is
 * the Debt page's to the month.
 */
export function projectionInputs(payload: PlanPayload, readiness: PathReadiness | null, ctx: PathContext): ProjectionInputs {
  const rate = payload.journey.stages.find((s) => s.key === 'invest-rate');
  return {
    today: payload.today,
    freeCash: payload.monthlyFreeCash,
    grossMonthly: ctx.monthlyIncome,
    // The journey's own measure (journey-stages.ts stage 5), so the projected stage and the read-time current phase agree.
    investRate: { ratePct: rate?.current ?? null, targetPct: rate?.target ?? payload.journey.investRatePercent },
    cash: ctx.cashTotal,
    stages: payload.journey.stages.map((s) => ({ key: s.key, status: s.status, target: s.target })),
    debts: ctx.debtAccounts
      .filter((a) => a.balance > 0 && payoffStanding(a) === 'payoff')
      .map((a) => ({
        key: `debt:${a.id}`,
        balance: a.balance,
        apr: standInApr({ apr: a.apr, type: a.type, subtype: a.subtype, name: a.name }),
        minimumPayment: a.minimumPayment,
        stage: a.apr == null || a.apr >= HIGH_INTEREST_APR ? ('high-interest-debt' as const) : ('low-interest-debt' as const),
        // A card's payment is a transfer, never spending (transaction-sync.ts), so its minimum frees nothing.
        // Every paid-off debt frees its minimum: a loan's is in spending, a carried card's is out of monthlyFreeCash.
        freesMinimum: true,
      })),
    goals: payload.goals.map((g) => ({ key: g.key, target: g.target, saved: g.saved, wantedBy: g.wantedBy })),
    median: readiness ? { currentAge: readiness.currentAge, byAge: readiness.medianByAge } : null,
    matchApplies: payload.facts.employerMatch.hasWorkplacePlan === true && payload.facts.employerMatch.matchesPercentOfWhatTheyPutIn !== 0,
    contributionPct: ctx.workplaceContributionPct ?? 0,
  };
}

/** Every number in the payload, which a dollar figure in the model's text must come from (strategy-section.ts textViolations). */
function payloadNumbers(value: unknown, out: Set<number> = new Set()): Set<number> {
  if (typeof value === 'number' && Number.isFinite(value)) out.add(Math.abs(value));
  else if (Array.isArray(value)) for (const v of value) payloadNumbers(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) payloadNumbers(v, out);
  return out;
}

export type PlanReadContext = PlanCheckContext & { grounding: ReadonlySet<number> };

/** The v3 check's context for this payload. `newGoals` on a scenario write. */
export function planCheckContext(payload: PlanPayload, readiness: PathReadiness | null, ctx: PathContext, opts: { newGoals?: boolean } = {}): PlanReadContext {
  return {
    allowed: new Set(payload.allowedPurposes),
    freeCash: payload.monthlyFreeCash,
    currentStage: payload.journey.currentStageKey as StageKey,
    goals: payload.goals.map((g) => ({ key: g.key, wantedBy: g.wantedBy })),
    protection: payload.protection,
    newGoals: opts.newGoals ?? false,
    inputs: projectionInputs(payload, readiness, ctx),
    grounding: payloadNumbers(payload),
    givenYears: givenYears(payload),
    spendingGap: payload.facts.cashFlow.spendingMoreThanTakeHome === true || payload.facts.cashFlow.shortEachMonthWithCardMinimums > 0,
    investMultiple: payload.howPhasesEnd.investMultiple,
    contributionCaps: contributionCaps(payload.facts.contributionRoom),
    rothAllowed: payload.facts.contributionRoom.ira.roth === 'allowed',
    emergencyFundTarget: payload.journey.stages.find((st) => st.key === 'emergency-fund')?.target ?? null,
    figures: figureLabels(payload),
    knownSpans: knownSpans(payload, ctx),
    debtKeys: Object.fromEntries(payload.debts.flatMap((d) => ('key' in d && d.key ? [[d.key, d.kind]] : []))),
  };
}

type Room = ReturnType<typeof contributionRoomFacts>;

/** Each account type's monthly most, as the check reads an allocation's account words. */
function contributionCaps(room: Room): NonNullable<PlanCheckContext['contributionCaps']> {
  const usd = (n: number) => `$${n.toLocaleString('en-US')}`;
  return [
    { type: 'ira' as const, label: 'an IRA', monthlyMax: room.ira.monthlyMax, yearly: usd(room.ira.yearlyLimit), next: 'more into the workplace plan while it has room, then a taxable brokerage account' },
    ...(room.workplacePlan ? [{ type: 'workplace' as const, label: 'the workplace plan', monthlyMax: room.workplacePlan.monthlyMax, yearly: `${usd(room.workplacePlan.yearlyLimit)} (${usd(room.workplacePlan.roomLeftYearly)} left after what they put in now)`, next: 'an IRA while it has room, then a taxable brokerage account' }] : []),
    ...(room.hsa ? [{ type: 'hsa' as const, label: 'a health savings account', monthlyMax: room.hsa.monthlyMax, yearly: usd(room.hsa.yearlyLimit), next: 'an IRA or the workplace plan, then a taxable brokerage account' }] : []),
    ...(room.selfEmployedPlans ? [
      { type: 'sep' as const, label: 'a SEP IRA', monthlyMax: room.selfEmployedPlans.sepIra.monthlyMax, yearly: usd(room.selfEmployedPlans.sepIra.yearlyLimit), next: 'an IRA, then a taxable brokerage account' },
      { type: 'solo' as const, label: 'a solo 401(k)', monthlyMax: room.selfEmployedPlans.solo401k.monthlyMax, yearly: usd(room.selfEmployedPlans.solo401k.yearlyLimit), next: 'an IRA, then a taxable brokerage account' },
    ] : []),
  ];
}

/** What they have now and what the targets are, so a target is never described as theirs. */
function figureLabels(payload: PlanPayload): NonNullable<PlanCheckContext['figures']> {
  const im = payload.howPhasesEnd.investMultiple;
  return {
    investedNow: im.investedNow,
    current: [im.investedNow, payload.howPhasesEnd.cashOnHand, ...payload.goals.map((g) => g.saved), ...payload.debts.map((d) => d.balance)],
    targets: [
      ...payload.journey.stages.filter((st) => st.unit === 'usd' && st.target != null).map((st) => st.target as number),
      ...payload.goals.map((g) => g.target),
      ...(im.target != null ? [im.target] : []),
    ],
  };
}

/** Lengths of time code knows: debts paid off by their minimums, the invest-multiple date, the years to retirement. */
function knownSpans(payload: PlanPayload, ctx: PathContext): { months: number[]; years: number[] } {
  const months = [
    ...payload.howPhasesEnd.debtsPaidOffByMinimumsAlone.map((d) => d.months).filter((m): m is number => m != null),
    ...(payload.howPhasesEnd.investMultipleReachedInMonths != null ? [payload.howPhasesEnd.investMultipleReachedInMonths] : []),
  ];
  return { months, years: ctx.age != null ? [ctx.retirementAge - ctx.age] : [] };
}

/** The years the household named: the dates their goals are wanted by, and a scenario's own words and feedback. */
function givenYears(payload: PlanPayload): Set<string> {
  const scenario = (payload as { scenario?: { describedByUser?: unknown; feedbackOnLastVersion?: unknown } }).scenario;
  const text = [...payload.goals.map((g) => g.wantedBy ?? ''), String(scenario?.describedByUser ?? ''), String(scenario?.feedbackOnLastVersion ?? '')].join(' ');
  return new Set(text.match(/\b(19|20)\d{2}\b/g) ?? []);
}

/**
 * The model's text as a schema 3 plan that passes the check, with its phases
 * dated by code, or what is wrong with it. Every dollar figure in its words
 * must come from the payload or the plan's own amounts (a month or a year of
 * them), and none may price a tax saving (rule 9).
 */
export function readPlanAnswerV3<T extends PlanAnswerV3 = PlanAnswerV3>(
  text: string,
  ctx: PlanReadContext,
  schema: { safeParse: (raw: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } } } = planAnswerSchemaV3 as never,
  /** A caller's own rules (a scenario's), run before the plan check. */
  first?: (answer: T) => string | null,
): { answer: T; phases: ProjectedPhase[] } | { error: string } {
  const raw = parseJourneyJson(text);
  if (raw === null) return { error: 'The answer was not one JSON object.' };
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: `The answer did not match the shape asked for: ${issue?.path.map(String).join('.') || 'root'} ${issue?.message ?? ''}.` };
  }
  const answer = cleanPlanV3(parsed.data);
  const ownProblem = first?.(answer) ?? null;
  if (ownProblem) return { error: ownProblem };
  const own = answer.phases.flatMap((p) => p.allocations.flatMap((a) => [a.amountMonthly, a.amountMonthly * 12, ...(a.targetAmount != null ? [a.targetAmount] : [])]));
  const grounded = new Set<number>([...ctx.grounding, ...own]);
  // A new goal's own date is the household's too (a scenario names it).
  const years = new Set([...(ctx.givenYears ?? []), ...answer.phases.flatMap((p) => p.allocations.flatMap((a) => (a.wantedBy ? [a.wantedBy.slice(0, 4)] : [])))]);
  const checkCtx: PlanCheckContext = {
    ...ctx,
    givenYears: years,
    textGate: (t) => {
      if (mentionsTaxSavingAmount(t)) return 'it puts a figure on a tax saving. Never state or estimate an amount of tax saved (rule 9).';
      const bad = textViolations(t, grounded);
      return bad.length > 0 ? `it states ${bad.join(', ')}, which is not in the facts or the plan. Use only figures you were given or the plan's own amounts.` : null;
    },
  };
  // Code's pre-flight (loop 3): fixes that need no model call and never change an amount, then the check again.
  let fixed = answer;
  for (let pass = 0; pass < 6; pass++) {
    const result = checkPlanV3(fixed, checkCtx);
    if (!('error' in result)) return { answer: withDebtLabels(fixed, ctx.debtKeys), phases: result.phases };
    const next = preflightFix(fixed, result.error);
    if (!next) return result;
    fixed = next;
  }
  const last = checkPlanV3(fixed, checkCtx);
  return 'error' in last ? last : { answer: fixed, phases: last.phases };
}

/** A debt-paid phase end with its debt named in words (code-written, for the page). */
function withDebtLabels<T extends PlanAnswerV3>(answer: T, keys: Readonly<Record<string, string>> | undefined): T {
  const words = (kind: string) => (kind === 'auto' ? 'car loan' : kind === 'student' ? 'student loan' : /loan|mortgage|card|line/.test(kind) ? kind : `${kind} loan`);
  return {
    ...answer,
    phases: answer.phases.map((p) => (p.endsWhen.kind === 'debt-paid' && keys?.[p.endsWhen.debt] ? { ...p, endsWhen: { ...p.endsWhen, label: words(keys[p.endsWhen.debt]!) } } : p)),
  };
}

/**
 * One fix code can make to an answer without a model call, for the check's
 * message, or null. Never an amount: an open protection item with no step
 * gets the checklist's own step (protection.ts PROTECTION_COPY), and money a
 * later phase puts toward invest-rate after it is done moves, unchanged, to
 * invest-multiple when that is open (the same retirement investing).
 */
export function preflightFix<T extends PlanAnswerV3>(answer: T, error: string): T | null {
  const step = /^nowSteps has no step for (protection:([a-z-]+))\./.exec(error);
  if (step && isProtectionItem(step[2]!) && answer.nowSteps.length < 8) {
    const copy = PROTECTION_COPY[step[2]! as keyof typeof PROTECTION_COPY];
    return { ...answer, nowSteps: [...answer.nowSteps, { purpose: step[1]!, title: copy.title, detail: `${copy.detail}.` }] };
  }
  const done = /^Phase (\d+) funds ([^,]+), which is already done by the time phase \d+ starts\. Phase \d+ may fund: (.*)\.$/.exec(error);
  if (done) {
    const bad = done[2]!.split(', ').map((x) => x.trim());
    const allowed = new Set(done[3]!.split(', ').map((x) => x.trim()));
    if (bad.length !== 1 || bad[0] !== 'invest-rate' || !allowed.has('invest-multiple')) return null;
    const i = Number(done[1]) - 1;
    return {
      ...answer,
      phases: answer.phases.map((p, k) => (k === i ? { ...p, allocations: p.allocations.map((a) => (a.purpose === 'invest-rate' ? { ...a, purpose: 'invest-multiple' } : a)) } : p)),
    };
  }
  return null;
}
