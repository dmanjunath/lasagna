import { GOAL_PREFIX } from './action-keys.js';
import { isMortgageAccount, payoffStanding, type DebtAccount } from './debt-accounts.js';
import { NEW_GOAL_PREFIX, type PlanGroup } from './financial-plan.js';
import { HIGH_INTEREST_APR, INVEST_RATE_ENOUGH, INVEST_RATE_FLOOR_PCT, type JourneyStage, type JourneyView, type RateSource } from './journey-stages.js';
import type { PathGoal } from './path-context.js';
import type { AssumptionLine, GoalLine, NowStep, PlanPhase, Risk } from './plan-document.js';
import type { ProtectionEntry } from './protection.js';
import type { NetWorthFact } from './facts.js';
import { MARKET_MODEL } from '../services/market-assumptions.js';
import type { PortfolioSection } from '../services/portfolio-section.js';
import type { RetirementReadinessSection } from '../services/retirement-readiness.js';
import type { ScheduleFlags, ScheduleRow } from '../services/retirement-schedule.js';

/**
 * The parts of a scenario's plan document that code computes (content design
 * §1): month arithmetic, how long the money lasts on the cautious path, the
 * goals with their on-track dates, the now-steps a healed plan is given, the
 * risks, the assumptions and where the household stands. Pure. The live
 * inputs are read in plan-inputs.ts, the view assembled in plan-view.ts.
 */

/** "2026-11" for a date, in UTC. */
export function monthOf(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function toIndex(month: string): number {
  const [y, m] = month.split('-').map(Number);
  return y! * 12 + (m! - 1);
}

export function addMonths(month: string, n: number): string {
  const t = toIndex(month) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

export function monthsBetween(from: string, to: string): number {
  return toIndex(to) - toIndex(from);
}

/**
 * How long the money lasts in weak markets (owner decision 2026-11-28): the
 * first retirement age the simulation's 25th percentile path is spent. Null
 * when it lasts through the plan or nothing was computed.
 */
export function cautiousLastsToAge(r: Pick<RetirementReadinessSection, 'computed' | 'growth'> | null): number | null {
  if (!r?.computed) return null;
  const out = r.growth.find((g) => g.phase === 'retirement' && g.p25 <= 0);
  return out ? out.age : null;
}

/** Below this a schedule year's shortfall is the engine's rounding (the web's year bars read it the same way). */
export const SHORTFALL_FLOOR = 100;

/** The first age the deterministic year-by-year schedule (taxes counted, average return) is really short, or null. */
export function taxedRunOutAge(schedule: { computed?: boolean; rows: ReadonlyArray<{ age: number; phase: string; shortfall: number }> } | null | undefined): number | null {
  if (!schedule || schedule.computed === false) return null;
  return schedule.rows.find((r) => r.phase === 'retirement' && r.shortfall >= SHORTFALL_FLOOR)?.age ?? null;
}

/**
 * "Money lasts to" on the plan document (owner decision 2026-12-01): the more
 * cautious of the weak-markets age (cautiousLastsToAge, which leaves tax out)
 * and the taxed year-by-year age. Null when both last through the plan.
 */
export function moneyLastsTo(weakMarkets: number | null, taxed: number | null): number | null {
  if (weakMarkets === null) return taxed;
  if (taxed === null) return weakMarkets;
  return Math.min(weakMarkets, taxed);
}

/**
 * The journey stages whose money funds a goal of each category: a debt payoff
 * goal is paid by the plan's debt payoff, a retirement goal by its investing,
 * an emergency fund goal by its emergency fund. Any other goal is funded only
 * by its own `goal:<id>` purpose.
 */
const CATEGORY_PURPOSES: Record<string, readonly string[]> = {
  debt_payoff: ['high-interest-debt', 'low-interest-debt'],
  retirement: ['employer-match', 'invest-rate', 'invest-multiple'],
  emergency_fund: ['starter-fund', 'emergency-fund'],
};

/** The readiness projection's median path, to date a retirement goal (its balance grows, so a straight line would be wrong). */
export interface GoalProjection {
  currentAge: number;
  growth: ReadonlyArray<{ age: number; median: number }>;
}

function funded(phase: PlanPhase | null, purposes: readonly string[]): number {
  return (phase?.allocations ?? []).filter((a) => purposes.includes(a.purpose)).reduce((s, a) => s + a.amountMonthly, 0);
}

/** The phases from the current one on, with the plan's priority (schema 3). Absent on a healed plan: phase 1's money alone. */
interface PhaseWalk {
  phases: readonly PlanPhase[];
  current: number;
  why: ReadonlyMap<string, string>;
}

/**
 * When the money of every phase from the current one on reaches `left`: each
 * phase adds its monthly money for the months it runs (from now for the current
 * one), the last one without end. Null when it never does.
 */
function reachAcross(walk: PhaseWalk, purposes: readonly string[], left: number, now: string): string | null {
  let rest = left;
  for (let i = walk.current; i < walk.phases.length; i++) {
    const p = walk.phases[i]!;
    const monthly = funded(p, purposes);
    const start = i === walk.current || p.startsMonth < now ? now : p.startsMonth;
    const months = p.endsMonth ? Math.max(0, monthsBetween(start, p.endsMonth)) : Infinity;
    if (monthly > 0 && monthly * months >= rest) return addMonths(start, Math.ceil(rest / monthly));
    if (monthly > 0) rest -= monthly * months;
  }
  return null;
}

function lineFor(
  key: string, kind: GoalLine['kind'], name: string, target: number, saved: number, wantedBy: string | null,
  phase: PlanPhase | null, now: string, purposes: readonly string[], projected: string | null = null, walk: PhaseWalk | null = null,
): Omit<GoalLine, 'priority'> {
  const fundedMonthly = funded(phase, purposes);
  const left = Math.max(0, target - saved);
  const reachMonth =
    left === 0 ? now : projected ?? (walk ? reachAcross(walk, purposes, left, now) : fundedMonthly > 0 ? addMonths(now, Math.ceil(left / fundedMonthly)) : null);
  const months = wantedBy ? Math.max(1, monthsBetween(now, wantedBy)) : null;
  const stored = walk?.why.get(key) ?? phase?.allocations.find((a) => purposes.includes(a.purpose))?.why ?? null;
  const unlock = walk ? walk.phases.findIndex((p, i) => i >= walk.current && funded(p, purposes) > 0) : fundedMonthly > 0 ? 0 : -1;
  return {
    key, kind, name, target, saved, wantedBy,
    why: goalWhy(stored, { target, fundedMonthly, reachMonth, wantedBy }),
    unlockPhase: unlock >= 0 ? unlock : null,
    requiredMonthly: left > 0 && months ? Math.ceil(left / months) : null,
    fundedMonthly,
    reachMonth,
    onTrack: reachMonth && wantedBy ? reachMonth <= wantedBy : left === 0 ? true : null,
  };
}

/**
 * A goal's reason line. The model's, unless the computed date contradicts it:
 * the goal lands after its wanted-by date, or the reason names a year other
 * than the year the plan reaches it. Then what the plan's money does, by code.
 */
function goalWhy(stored: string | null, g: { target: number; fundedMonthly: number; reachMonth: string | null; wantedBy: string | null }): string | null {
  if (!g.reachMonth || g.fundedMonthly <= 0) return stored;
  const late = !!g.wantedBy && g.reachMonth > g.wantedBy;
  const years = stored?.match(/\b20\d\d\b/g) ?? [];
  if (!late && !years.some((y) => y !== g.reachMonth!.slice(0, 4))) return stored;
  return `${usd(g.fundedMonthly)} a month reaches ${usd(g.target)} about ${monthWords(g.reachMonth)}.`;
}

/** The month the projection's median first holds `target`, or null when it never does. */
function projectedMonth(p: GoalProjection | null | undefined, target: number, now: string): string | null {
  const at = p?.growth.find((g) => g.age >= p.currentAge && g.median >= target);
  return at && p ? addMonths(now, (at.age - p.currentAge) * 12) : null;
}

/**
 * The household's goals in priority order with their dates (content design
 * §1 row 4): funded goals in the plan's order, then the rest by wanted date.
 * A goal's reach month is code's, from phase 1's money. The model never says
 * whether a goal is on track.
 */
export function goalLines(input: {
  goals: readonly PathGoal[];
  phase: PlanPhase | null;
  now: Date;
  projection?: GoalProjection | null;
  /** Every phase and the current one (schema 3): a goal's date then counts the money of every phase from now on. */
  phases?: readonly PlanPhase[];
  current?: number;
  /** The plan's goal priority (schema 3): the order and each goal's reason. */
  priority?: ReadonlyArray<{ key: string; why: string }>;
}): GoalLine[] {
  const now = monthOf(input.now);
  const walk: PhaseWalk | null = input.phases && input.phases.length > 0
    ? { phases: input.phases, current: input.current ?? 0, why: new Map((input.priority ?? []).map((g) => [g.key, g.why])) }
    : null;
  const byKey = new Map<string, Omit<GoalLine, 'priority'>>();
  const purposesOf = new Map<string, readonly string[]>();
  for (const g of input.goals) {
    if (!(g.targetAmount > 0)) continue;
    const key = `${GOAL_PREFIX}${g.id}`;
    const purposes = [key, ...(CATEGORY_PURPOSES[g.category] ?? [])];
    purposesOf.set(key, purposes);
    const projected = g.category === 'retirement' ? projectedMonth(input.projection, g.targetAmount, now) : null;
    byKey.set(key, lineFor(key, 'goal', g.name, g.targetAmount, g.currentAmount, g.deadline ? monthOf(g.deadline) : null, input.phase, now, purposes, projected, walk));
  }
  const order: string[] = [];
  const funding = walk ? walk.phases.slice(walk.current).flatMap((p) => p.allocations) : (input.phase?.allocations ?? []);
  for (const a of funding) {
    if (a.purpose.startsWith(NEW_GOAL_PREFIX) && a.name && (a.targetAmount ?? 0) > 0) {
      if (order.includes(a.purpose)) continue;
      byKey.set(a.purpose, lineFor(a.purpose, 'new-goal', a.name, a.targetAmount!, 0, a.wantedBy ?? null, input.phase, now, [a.purpose], null, walk));
      order.push(a.purpose);
      continue;
    }
    for (const [key, purposes] of purposesOf) if (purposes.includes(a.purpose) && !order.includes(key)) order.push(key);
  }
  const rest = [...byKey.keys()]
    .filter((k) => !order.includes(k))
    .sort((x, y) => (byKey.get(x)!.wantedBy ?? '9999-99').localeCompare(byKey.get(y)!.wantedBy ?? '9999-99'));
  // The plan's own priority first when it has one (schema 3), then code's order for anything it leaves out.
  const ranked = (input.priority ?? []).map((g) => g.key).filter((k) => byKey.has(k));
  const keys = [...new Set([...ranked, ...order, ...rest])];
  return keys.map((k, i) => ({ ...byKey.get(k)!, priority: i + 1 }));
}

export const MAX_NOW_STEPS = 8;

function usd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

/** "Your workplace plan" reads "your workplace plan" after "to" (cleanPlan capitalizes the account line). */
function inSentence(account: string): string {
  return /^(A|An|The|Your)\b/.test(account) ? account.charAt(0).toLowerCase() + account.slice(1) : account;
}

function joinAnd(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * What a healed (schema 2) plan says to do this month, written by code
 * (content design §3): one step per purpose phase 1 funds, then the
 * protection items that need only a tick, then the data the plan is missing.
 * Schema 3 plans carry the model's own steps instead (7b).
 */
export function templatedNowSteps(input: {
  groups: readonly PlanGroup[];
  protection: readonly ProtectionEntry[];
  matchMissing: boolean;
  notSureCards: ReadonlyArray<{ id: string; name: string }>;
}): NowStep[] {
  const steps: NowStep[] = input.groups
    .filter((g) => g.totalMonthly > 0)
    .map((g) => ({
      key: g.purpose,
      purpose: g.purpose,
      title: `Send ${usd(g.totalMonthly)} a month to ${joinAnd([...new Set(g.allocations.map((a) => inSentence(a.account)))])}`,
      detail: [...new Set(g.allocations.map((a) => a.why))].join(' '),
      amountMonthly: g.totalMonthly,
      source: 'allocation' as const,
    }));
  const funded = new Set(input.groups.map((g) => g.purpose));
  for (const p of input.protection) {
    if (p.done || funded.has(p.key)) continue;
    steps.push({ key: p.key, purpose: p.key, title: p.title, detail: `${p.detail}.`, amountMonthly: null, source: 'protection' });
  }
  if (input.matchMissing) {
    steps.push({
      key: 'gap:employer-match', purpose: 'employer-match', title: 'Add your employer match details',
      detail: 'The plan needs your match rate and limit to know how much to put in.', amountMonthly: null, source: 'data-gap',
    });
  }
  for (const c of input.notSureCards) {
    steps.push({
      key: `gap:card:${c.id}`, purpose: 'high-interest-debt', title: `Tell us if ${c.name} carries a balance`,
      detail: 'The plan counts it as debt until you say you pay it in full each month.', amountMonthly: null, source: 'data-gap',
    });
  }
  return steps.slice(0, MAX_NOW_STEPS);
}

const CONCENTRATED_CLASS_PCT = 60;

/**
 * What could go wrong that the plan does or does not cover (content design
 * §1 row 8), from flags only. Each links to where it is handled. Not covered
 * first, then negative before caution.
 */
export function planRisks(input: {
  readiness: Pick<RetirementReadinessSection, 'computed'> | null;
  scheduleFlags: Pick<ScheduleFlags, 'bridge'> | null;
  cautiousLastsTo: number | null;
  fundedPurposes: ReadonlySet<string>;
  stages: Pick<JourneyView, 'stages'>['stages'];
  debts: readonly DebtAccount[];
  matchMissing: boolean;
  notSureCards: ReadonlyArray<{ id: string; name: string }>;
  portfolio: PortfolioSection | null;
  watchouts: ReadonlyArray<{ title: string; detail: string }>;
  /** The step keys (pathStepKey) of the household's open actions. */
  actionKeys: ReadonlySet<string>;
}): Risk[] {
  const out: Risk[] = [];
  // A risk is covered when the current phase funds its step or an open action serves it.
  const handled = (purposes: readonly string[]) => purposes.some((p) => input.fundedPurposes.has(p) || input.actionKeys.has(p));
  const status = (k: string) => input.stages.find((s) => s.key === k)?.status;
  if (input.cautiousLastsTo !== null) {
    out.push({
      key: 'depletion', severity: 'negative', covered: false, title: `Money may run out at ${input.cautiousLastsTo}`,
      detail: `In weak markets, or once tax is counted year by year, the plan runs short at ${input.cautiousLastsTo}.`, link: { label: 'See In retirement', section: 'readiness' },
    });
  }
  const bridge = input.scheduleFlags?.bridge;
  if (bridge) {
    out.push({
      key: 'bridge', severity: bridge.covered ? 'caution' : 'negative', covered: bridge.covered,
      title: bridge.covered ? 'Bridge to 59½' : `Short ${usd(bridge.shortfallTotal)} before 59½`,
      detail: bridge.covered
        ? `Taxable savings cover the years from ${bridge.fromAge} to 59½.`
        : `Retiring at ${bridge.fromAge} leaves years before retirement accounts unlock that taxable savings do not cover.`,
      link: { label: 'See In retirement', section: 'readiness' },
    });
  }
  // A stage after the current one reads 'upcoming' even when its figures are met, so its progress decides.
  const ef = input.stages.find((s) => s.key === 'emergency-fund');
  if (ef && ef.status !== 'done' && (ef.progress ?? 0) < 100) {
    const covered = handled(['emergency-fund', 'starter-fund']);
    out.push({
      key: 'emergency-fund', severity: 'caution', covered, title: 'No full emergency fund yet',
      detail: covered ? 'The plan builds it now.' : 'A surprise bill would land on a card or your investments.',
      link: { label: 'See your emergency savings', href: '/financial-level?step=emergency-fund' },
    });
  }
  // The journey's own test: a card paid in full costs no interest, and a mortgage is stage 7, never this risk.
  const hi = input.debts.filter((d) => !isMortgageAccount(d) && payoffStanding(d) === 'payoff' && (d.apr ?? 0) >= HIGH_INTEREST_APR);
  if (hi.length > 0 && status('high-interest-debt') !== 'done') {
    const total = hi.reduce((s, d) => s + d.balance, 0);
    const covered = handled(['high-interest-debt']);
    const rates = hi.map((d) => d.apr ?? HIGH_INTEREST_APR).sort((a, b) => a - b);
    const rate = rates[0] === rates[rates.length - 1] ? `${rates[0]}%` : `${rates[0]}% to ${rates[rates.length - 1]}%`;
    out.push({
      key: 'high-interest-debt', severity: 'negative', covered, title: 'High-interest debt',
      detail: covered ? `${usd(total)} at ${rate}, which the plan pays down now.` : `${usd(total)} at ${rate}.`,
      link: { label: 'Open Debt', href: '/debt' },
    });
  }
  if (input.matchMissing) {
    out.push({
      key: 'match-unknown', severity: 'caution', covered: input.actionKeys.has('employer-match'), title: 'Employer match unknown',
      detail: 'Without the match rate and limit the plan may leave free money on the table.', link: { label: 'Add match details', href: '/profile#financial' },
    });
  }
  for (const c of input.notSureCards) {
    out.push({
      key: `card-not-sure:${c.id}`, severity: 'caution', covered: false, title: `Not sure ${c.name} is paid in full`,
      detail: 'The plan counts it as debt until you tell us.', link: { label: 'Open Debt', href: '/debt' },
    });
  }
  // By asset class only: the portfolio section's categories are fund styles
  // ("Total Market", "Large Cap"), not holdings, so a broad index fund would
  // read as concentrated. A single holding's share needs per-holding data (7d).
  const klass = input.portfolio?.classes.find((k) => k.name !== 'Cash' && k.weight > CONCENTRATED_CLASS_PCT);
  if (klass) {
    out.push({
      key: 'concentration', severity: 'caution', covered: false, title: `${klass.name} is ${Math.round(klass.weight)}% of your portfolio`,
      detail: 'A fall in one market moves most of your money.', link: { label: 'Open Portfolio', href: '/portfolio' },
    });
  }
  // A healed strategy's watchouts are model text. One that says there is no exposure is dropped. One
  // tied to a step is covered when the plan funds it or an action serves it (and then said shortly);
  // one tied to none is a plain note (covered null), with no badge and not counted.
  input.watchouts.forEach((w, i) => {
    const text = `${w.title} ${w.detail}`.toLowerCase();
    if (NO_EXPOSURE.test(text)) return;
    const purposes = WATCH_PURPOSES.filter(([re]) => re.test(text)).flatMap(([, p]) => p);
    const covered = purposes.length > 0 ? handled(purposes) : null;
    out.push({
      key: `watch:${i}`, severity: 'caution', covered, title: tidyNumbers(w.title),
      detail: covered ? 'The plan sets it up now.' : firstSentences(tidyNumbers(w.detail), 1), link: null,
    });
  });
  const rank = (r: Risk) => (r.covered === null ? 4 : r.covered ? 2 : 0) + (r.severity === 'negative' ? 0 : 1);
  return out.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
}

const PROFILE_HREF = '/profile#financial';
const ONE_TIME_INFO = 'A car, a wedding or a big trip are not in the plan. Add them with feedback to see their effect.';

const PHASED_SAVING_INFO =
  "Each phase's retirement saving is weighted by how long it runs. The projection uses that one monthly figure, so it does not see when the money goes in, and money saved early gets no extra years of growth.";

const RETIREMENT_PURPOSES: ReadonlySet<string> = new Set(['employer-match', 'invest-rate', 'invest-multiple', 'financial-independence']);

/** The money a split puts into retirement accounts each month. */
export function retirementMonthly(allocations: ReadonlyArray<{ purpose: string; amountMonthly: number }>): number {
  return allocations.filter((a) => RETIREMENT_PURPOSES.has(a.purpose)).reduce((sum, a) => sum + a.amountMonthly, 0);
}

/** A phase as the saving is weighted over it: months from today (lib/phase-projector.ts), null when it runs on. */
export interface PhaseSpan {
  startIndex: number;
  endIndex: number | null;
  allocations: ReadonlyArray<{ purpose: string; amountMonthly: number }>;
}

/**
 * The retirement saving a plan in phases makes, as one monthly figure (content
 * design §4: time-weighted across phases): each phase's retirement money
 * weighted by the months it runs before retirement, the last phase running on
 * to retirement. Phase 1's figure when no months are left (or none are known).
 */
export function phasedRetirementMonthly(phases: readonly PhaseSpan[], horizonMonths: number): number {
  if (phases.length === 0) return 0;
  if (!(horizonMonths > 0)) return retirementMonthly(phases[0]!.allocations);
  let weighted = 0;
  for (const [i, p] of phases.entries()) {
    const end = i === phases.length - 1 ? horizonMonths : Math.min(p.endIndex ?? horizonMonths, horizonMonths);
    const months = Math.max(0, end - Math.min(p.startIndex, horizonMonths));
    weighted += retirementMonthly(p.allocations) * months;
  }
  return Math.round(weighted / horizonMonths);
}

export function assumptionLines(input: {
  assumes: { retirementAge: number; monthlySpend: number } | null;
  readiness: Pick<RetirementReadinessSection, 'computed' | 'blendedExpectedReturn' | 'planThroughAge'> | null;
  scheduleRows: ReadonlyArray<Pick<ScheduleRow, 'age' | 'guaranteedIncome'>>;
  takeHomeMonthly: number;
  takeHomeSource: 'deposits' | 'estimate';
  /** The rent in `takeHomeMonthly` (PathContext.rentalMonthlyIncome), 0 or absent with no rental. */
  rentalMonthly?: number;
  /** The retirement saving averaged over a plan of more than one phase (phasedRetirementMonthly), or none. */
  phasedSaving?: number | null;
}): AssumptionLine[] {
  const out: AssumptionLine[] = [];
  const line = (key: string, label: string, value: string, href: string | null = null, info: string | null = null) => out.push({ key, label, value, href, info });
  if (input.assumes) {
    line('retire-age', 'Retire at', String(input.assumes.retirementAge), PROFILE_HREF);
    if (input.assumes.monthlySpend > 0) line('spend', 'Spending in retirement', `${usd(input.assumes.monthlySpend)} a month`, PROFILE_HREF);
  }
  if (input.readiness?.computed) {
    line('growth', 'Growth', `${(input.readiness.blendedExpectedReturn * 100).toFixed(1).replace(/\.0$/, '')}% a year`);
    line('inflation', 'Inflation', `${Math.round(MARKET_MODEL.inflation.mean * 100)}% a year`);
  }
  const ss = input.scheduleRows.find((r) => r.guaranteedIncome.socialSecurity > 0);
  if (ss) {
    // The schedule's rows are inflated from the retirement age (retirement-schedule.ts), so the row is in that
    // year's dollars. Every other line is today's money: take the inflation back out (owner run, 2026-11-29).
    const retireAge = input.assumes?.retirementAge ?? null;
    const years = retireAge != null ? Math.max(0, ss.age - retireAge) : 0;
    line('ss', 'Social Security', `${usd(ss.guaranteedIncome.socialSecurity / Math.pow(1 + MARKET_MODEL.inflation.mean, years))} a year from ${ss.age}`);
  }
  if (input.readiness?.computed) line('through', 'Plan through', `Age ${input.readiness.planThroughAge}`);
  if (input.takeHomeMonthly > 0) {
    const rent = Math.round(input.rentalMonthly ?? 0);
    const source = input.takeHomeSource === 'deposits'
      ? rent > 0 ? `from paychecks and ${usd(rent)} of rent after the rental costs` : 'from paychecks'
      : rent > 0 ? `estimated from income, with ${usd(rent)} of rent after the rental costs` : 'estimated from income';
    line('take-home', 'Take-home', `${usd(input.takeHomeMonthly)} a month, ${source}`,
      input.takeHomeSource === 'estimate' ? PROFILE_HREF : null);
  }
  if (input.phasedSaving != null) {
    line('saving', 'Saving for retirement', `${usd(input.phasedSaving)} a month, averaged over the phases`, null, PHASED_SAVING_INFO);
  }
  line('one-time', 'One-time purchases', 'Left out', null, ONE_TIME_INFO);
  return out;
}

/** Home's figures by type (facts.ts NetWorthFact.byType), with the account type each stands for. Largest first in the view. */
const WORTH_TYPES: ReadonlyArray<{ fact: keyof NetWorthFact['byType']; key: string; label: string; kind: 'asset' | 'debt' }> = [
  { fact: 'cash', key: 'depository', label: 'Cash', kind: 'asset' },
  { fact: 'investments', key: 'investment', label: 'Investments', kind: 'asset' },
  { fact: 'realEstate', key: 'real_estate', label: 'Real estate', kind: 'asset' },
  { fact: 'alternative', key: 'alternative', label: 'Alternatives', kind: 'asset' },
  { fact: 'creditCards', key: 'credit', label: 'Cards', kind: 'debt' },
  { fact: 'loans', key: 'loan', label: 'Loans', kind: 'debt' },
];

export interface StandView {
  /** Paychecks plus rent: the rent is `rentalMonthly`. */
  takeHomeMonthly: number;
  rentalMonthly: number;
  spendingMonthly: number | null;
  freeCashMonthly: number;
  netWorth: number;
  /** What they own and owe, each rounded once from Home's figure (facts.ts), never a sum of rounded parts. */
  assetsTotal: number;
  debtsTotal: number;
  assets: Array<{ key: string; label: string; value: number }>;
  debts: Array<{ key: string; label: string; value: number }>;
}

export function standView(input: {
  worth: Pick<NetWorthFact, 'assets' | 'debt' | 'netWorth' | 'byType'>;
  takeHomeMonthly: number;
  spendingMonthly: number | null;
  freeCashMonthly: number;
  rentalMonthly?: number;
}): StandView {
  const named = (kind: 'asset' | 'debt') =>
    WORTH_TYPES.filter((t) => t.kind === kind && input.worth.byType[t.fact].total > 0)
      .map((t) => ({ key: t.key, label: t.label, value: Math.round(input.worth.byType[t.fact].total) }))
      .sort((a, b) => b.value - a.value);
  return {
    takeHomeMonthly: Math.round(input.takeHomeMonthly),
    rentalMonthly: Math.round(input.rentalMonthly ?? 0),
    spendingMonthly: input.spendingMonthly === null ? null : Math.round(input.spendingMonthly),
    freeCashMonthly: Math.round(input.freeCashMonthly),
    netWorth: Math.round(input.worth.netWorth),
    assetsTotal: Math.round(input.worth.assets),
    debtsTotal: Math.round(input.worth.debt),
    assets: named('asset'),
    debts: named('debt'),
  };
}

export interface ProgressRow {
  key: string;
  order: number;
  title: string;
  status: 'done' | 'now' | 'upcoming';
  /** The step's own measure, in figures: "8 months of spending saved". */
  evidence: string;
  /** 0 to 100 on a step with a target, else null. */
  bar: number | null;
  /** The step's own figures meet its target, whatever its place on the journey. */
  met: boolean;
  /** The plan phase (1 based) that funds it, from the current phase on. Null when done or unfunded. */
  phase: number | null;
}

/** "$6.17M" from a million up, else "$64,000". */
function bigMoney(n: number): string {
  return Math.abs(n) >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : usd(n);
}

function pctOf(current: number, target: number): number {
  return Math.max(0, Math.min(100, Math.round((current / target) * 100)));
}

/**
 * Every journey step with its own measure (the Where you are section). The
 * status is the journey's own (it advances one step at a time), but each
 * step's figures are its own, so a later step shows how far along it already
 * is. Read from the same view the journey page and Home use.
 */
export function journeyProgress(input: {
  stages: readonly JourneyStage[];
  rateSource?: RateSource;
  spendingMonthly: number | null;
  freeCashMonthly: number | null;
  debts: readonly DebtAccount[];
  /** The match limit (percent of pay it takes) and what they put in, when known. */
  match?: { limitPct: number | null; contributionPct: number | null };
  phases: ReadonlyArray<{ groups: ReadonlyArray<Pick<PlanGroup, 'purpose' | 'totalMonthly'>> }>;
  currentPhase?: number;
}): ProgressRow[] {
  const from = input.currentPhase ?? 0;
  const multiple = input.stages.find((s) => s.key === 'invest-multiple');
  const covered = multiple?.target != null && multiple.current != null && multiple.current >= multiple.target;
  return input.stages.map((s) => {
    const status: ProgressRow['status'] = s.status === 'done' ? 'done' : s.status === 'upcoming' ? 'upcoming' : 'now';
    const cur = s.current;
    const tgt = s.target;
    let evidence: string;
    let bar: number | null = null;
    let met = false;
    if (s.markedByUser) {
      evidence = 'You marked this done';
    } else if (s.key === 'starter-fund' || s.key === 'emergency-fund') {
      const cash = cur ?? 0;
      met = tgt != null && tgt > 0 && cash >= tgt;
      if (tgt == null || tgt <= 0) evidence = `${usd(cash)} in cash`;
      else {
        bar = pctOf(cash, tgt);
        const spend = input.spendingMonthly;
        evidence = !met
          ? `${usd(cash)} of ${usd(tgt)}, ${bar}% there`
          : s.key === 'emergency-fund' && spend != null && spend > 0
            ? `${Math.floor(cash / spend)} months of spending saved`
            : `${usd(cash)} in cash`;
      }
    } else if (s.key === 'invest-rate') {
      if (cur == null || tgt == null) evidence = 'Not measured yet';
      else if (cur < 0) {
        bar = 0;
        evidence = input.freeCashMonthly != null && input.freeCashMonthly < 0
          ? `Spending is ${usd(-input.freeCashMonthly)} a month over income`
          : 'You spend more than you earn';
      } else {
        met = cur >= tgt;
        bar = tgt > 0 ? pctOf(cur, tgt) : 100;
        // Stage 5 measures a share of GROSS income (path-context.ts netSavingsRate), so the label names its base.
        evidence = met && tgt <= INVEST_RATE_FLOOR_PCT
          ? INVEST_RATE_ENOUGH
          : `${cur}% of gross income ${input.rateSource === 'investments' ? 'invested' : 'saved'}, ${tgt}% is the target`;
      }
    } else if (s.key === 'invest-multiple') {
      const invested = cur ?? 0;
      if (tgt == null) evidence = `${bigMoney(invested)} invested`;
      else if (tgt === 0) { met = true; bar = 100; evidence = 'Your rent covers what you spend'; }
      else {
        met = invested >= tgt;
        bar = pctOf(invested, tgt);
        evidence = met ? `${bigMoney(invested)} invested, past the ${bigMoney(tgt)} target` : `${bigMoney(invested)} of ${bigMoney(tgt)}, ${bar}% there`;
      }
    } else if (s.key === 'high-interest-debt' || s.key === 'low-interest-debt') {
      const owed = cur ?? 0;
      met = owed <= 0;
      const high = s.key === 'high-interest-debt';
      if (met) evidence = high ? 'Nothing owed at 8% or more' : 'Nothing owed under 8%';
      else if (high) evidence = `${bigMoney(owed)} at 8% or more`;
      else {
        // The journey's own test for stage 7: payoff debt with a rate under the line.
        const low = input.debts.filter((d) => d.balance > 0 && payoffStanding(d) === 'payoff' && d.apr != null && d.apr < HIGH_INTEREST_APR);
        evidence = low.length > 0 && low.every((d) => isMortgageAccount(d)) ? `${bigMoney(owed)} of mortgages under 8%` : `${bigMoney(owed)} owed under 8%`;
      }
    } else if (s.key === 'financial-independence') {
      // Its own measure: how much of what they spend the investments cover, at stage 6's withdrawal rate.
      if (multiple?.target === 0) { bar = 100; evidence = 'Your rent covers what you spend'; }
      else if (multiple?.target == null || multiple.current == null) evidence = 'Not measured yet';
      else if (covered) { bar = 100; evidence = 'Your investments cover what you spend'; }
      else { bar = pctOf(multiple.current, multiple.target); evidence = `Investments cover ${bar}% of what you spend`; }
    } else {
      // The employer match. Done, or without a known limit, the journey's own line says it.
      const limit = input.match?.limitPct ?? null;
      const put = input.match?.contributionPct ?? null;
      if (s.status !== 'done' && limit != null && limit > 0) {
        if (put == null) evidence = 'What you put in is not on file';
        else {
          met = put >= limit;
          bar = pctOf(put, limit);
          evidence = `You put in ${put}% of the ${limit}% it takes`;
        }
      } else evidence = (s.subtitle ?? '').replace(/\.$/, '');
    }
    let phase: number | null = null;
    if (status !== 'done') {
      const i = input.phases.findIndex((p, j) => j >= from && p.groups.some((g) => g.purpose === s.key && g.totalMonthly > 0));
      phase = i >= 0 ? i + 1 : null;
    }
    return { key: s.key, order: s.order, title: s.title, status, evidence, bar, met: met || s.status === 'done', phase };
  });
}

/** A watchout that says the household has no such exposure ("there is no early-retirement bridge"). */
const NO_EXPOSURE = /\bno (early-retirement )?bridge\b|no bridge (is )?needed|\bnot exposed\b|\bno exposure\b/;

/** Which steps a healed strategy's watchout is about, from the words it uses. */
const WATCH_PURPOSES: ReadonlyArray<[RegExp, readonly string[]]> = [
  [/employer match/, ['employer-match']],
  [/emergency fund/, ['emergency-fund', 'starter-fund']],
  [/credit card|card debt|high-interest debt/, ['high-interest-debt']],
  [/cash drag|idle cash/, ['invest-rate', 'invest-multiple']],
];

// ── Sentences (owner decision 2026-11-28: a section's text is at most 4 sentences) ──

/** Split points: a . ! or ? followed by a space and a capital, not after a known abbreviation or inside a number. */
const ABBREV = /(?:\b(?:e\.g|i\.e|vs|etc|U\.S|Mr|Mrs|Ms|Dr|St|approx)\.)$/i;

export function sentenceList(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  const re = /[.!?](?=\s+[A-Z0-9$])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const end = m.index + 1;
    if (ABBREV.test(text.slice(start, end))) continue;
    out.push(text.slice(start, end).trim());
    start = end;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** The first `n` sentences of model text. The page never shows more than the rule allows. */
export function firstSentences(text: string, n: number): string {
  return sentenceList(text).slice(0, n).join(' ');
}

/** Model text with whole dollars and whole percents where it gave two decimals ("$38,710.50", "36.48%"). */
export function tidyNumbers(text: string): string {
  return text
    .replace(/\$([\d,]+)\.(\d{2})\b/g, (_, d: string, c: string) => `$${Math.round(Number(`${d.replace(/,/g, '')}.${c}`)).toLocaleString('en-US')}`)
    .replace(/(\d+\.\d{2})%/g, (_, d: string) => `${Math.round(Number(d))}%`);
}

// ── The lede ─────────────────────────────────────────────────────────────────

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthWords = (ym: string) => `${MONTH_ABBR[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/**
 * The Summary's lede: the plan's own summary, at most four sentences, unless
 * it dates a goal the computed date contradicts (it names the wanted year of a
 * goal that lands in a later year). Then a lede written by code from the
 * computed facts, so the page never says two things.
 */
/** A sentence about cash on hand or a fund held in it. */
const FUND_WORDS = /\b(emergency fund|starter fund|cash|cushion|safety net|rainy[- ]day)\b/i;

export function checkedLede(
  summary: string,
  goals: readonly GoalLine[],
  facts: {
    allocatedMonthly: number;
    groups: ReadonlyArray<{ kind: string; title: string; totalMonthly: number }>;
    endsLine: string | null;
    /** Today's cash and fund figures (the emergency fund target, the starter target, cash on hand). A sentence naming a fund or cash figure more than 5% off all of them is dropped. */
    fundFigures?: readonly number[];
  },
): string {
  const late = goals.filter((g) => g.onTrack === false && g.wantedBy && g.reachMonth && g.reachMonth.slice(0, 4) !== g.wantedBy.slice(0, 4));
  const contradicted = late.some((g) => new RegExp(`\\b${g.wantedBy!.slice(0, 4)}\\b`).test(summary));
  const known = (facts.fundFigures ?? []).filter((n) => n > 0);
  const stale = (sentence: string) => {
    if (known.length === 0 || !FUND_WORDS.test(sentence)) return false;
    const amounts = [...sentence.matchAll(/\$(\d[\d,]*(?:\.\d+)?)/g)].map((m) => Number(m[1]!.replace(/,/g, '')));
    return amounts.some((a) => !known.some((k) => Math.abs(a - k) / k <= 0.05));
  };
  const kept = contradicted ? [] : sentenceList(summary).filter((x) => !stale(x));
  if (kept.length > 0) return firstSentences(kept.join(' '), 4);
  // What the plan does with the money. Dates are the takeaways' to say.
  const parts = facts.groups
    .filter((g) => g.totalMonthly > 0)
    .slice(0, 4)
    .map((g) => (g.kind === 'stage' || g.kind === 'protection'
      ? `${usd(g.totalMonthly)} to ${g.title.charAt(0).toLowerCase()}${g.title.slice(1)}`
      : `${usd(g.totalMonthly)} toward your ${g.title.charAt(0).toLowerCase()}${g.title.slice(1)}`));
  const out = [`The plan puts ${usd(facts.allocatedMonthly)} a month to work${parts.length ? `: ${joinAnd(parts)}` : ''}.`];
  if (facts.endsLine) out.push(`This holds until ${facts.endsLine}.`);
  return out.join(' ');
}

// ── When a phase ends ────────────────────────────────────────────────────────

/** A phase's end in words, from the stage's own done condition ("your full 4% match is set up"). Null when it runs on. */
export function endsWhenText(
  e: { kind: 'stage-done'; stage: string } | { kind: 'goal-reached'; goal: string } | { kind: 'debt-paid'; debt: string; label?: string } | { kind: 'ongoing' },
  stages: ReadonlyArray<{ key: string; target: number | null }>,
  goals: ReadonlyArray<{ key: string; name: string }>,
  matchPct: number | null,
): string | null {
  if (e.kind === 'ongoing') return null;
  if (e.kind === 'debt-paid') return `your ${e.label ?? 'loan'} is paid off`;
  if (e.kind === 'goal-reached') {
    const g = goals.find((x) => x.key === e.goal);
    return g ? `${g.name} is reached` : null;
  }
  const target = stages.find((s) => s.key === e.stage)?.target ?? null;
  switch (e.stage) {
    case 'starter-fund': return `you have ${usd(target ?? 1000)} saved for surprises`;
    case 'employer-match': return matchPct != null ? `your full ${matchPct}% match is set up` : 'your full employer match is set up';
    case 'high-interest-debt': return 'your high-interest debt is paid off';
    case 'emergency-fund': return target ? `your emergency fund holds ${usd(target)}` : 'your emergency fund is full';
    case 'invest-rate': return target != null && target <= INVEST_RATE_FLOOR_PCT ? 'you save enough for your retirement target' : target ? `you invest ${target}% of your income` : 'you invest the rate the plan sets';
    case 'invest-multiple': return target ? `you have ${usd(target)} invested` : 'your investments reach their target';
    case 'low-interest-debt': return 'your remaining debt is paid off';
    default: return null;
  }
}

/** What became of a suggestion the plan used, from its items: waiting while any is, else approved, else said no to (a stale item reads as no). */
function guessStatus(statuses: readonly string[]): 'pending' | 'approved' | 'dismissed' | 'stale' {
  if (statuses.includes('pending')) return 'pending';
  if (statuses.includes('approved')) return 'approved';
  return statuses.includes('dismissed') ? 'dismissed' : 'stale';
}

const OBSERVATION_LABELS: Record<string, string> = {
  'one-time-spending': 'One-time spending',
  'one-time-income': 'One-time income',
  'rent-deposit': 'Rent',
  'set-aside': 'Set aside',
  'not-their-account': 'Not their account',
  'wrong-account-type': 'Account type',
  'ended-bill': 'Ended bill',
  'missing-income': 'Missing income',
  other: 'Note',
};

/**
 * The Assumptions lines for what the agent's plan relied on (spec §7.2): one
 * line per suggestion it used, marked as a guess with its items, and one note
 * per observation. Lines for items not found (deleted rows) are left out.
 */
export function suggestionLines(input: {
  used: readonly string[];
  observations: readonly string[];
  mode: 'apply-then-tell' | 'ask-first';
  items: ReadonlyArray<{ id: string; suggestionId: string; status: string; reason: string; display: { subject: string; change: string; href: string; done?: string } }>;
  notes: ReadonlyArray<{ id: string; type: string; text: string }>;
}): AssumptionLine[] {
  const used = new Set(input.used);
  const bySuggestion = new Map<string, typeof input.items[number][]>();
  for (const it of input.items) if (used.has(it.id)) bySuggestion.set(it.suggestionId, [...(bySuggestion.get(it.suggestionId) ?? []), it]);
  const lines: AssumptionLine[] = [...bySuggestion.entries()].map(([suggestionId, group]) => {
    const first = group[0]!;
    return {
      key: `suggestion:${suggestionId}`,
      label: group.length > 1 ? `${group.length} transactions like ${first.display.subject}` : first.display.subject,
      value: first.display.change,
      href: first.display.href,
      info: first.reason,
      guess: {
        suggestionId,
        pendingItemIds: group.filter((g) => g.status === 'pending').map((g) => g.id),
        itemIds: group.map((g) => g.id),
        status: guessStatus(group.map((g) => g.status)),
        mode: input.mode,
        ...(first.display.done ? { done: first.display.done } : {}),
      },
    };
  });
  const noteIds = new Set(input.observations);
  for (const n of input.notes) {
    if (noteIds.has(n.id)) lines.push({ key: `note:${n.id}`, label: OBSERVATION_LABELS[n.type] ?? 'Note', value: n.text, href: null, info: null, note: true });
  }
  return lines;
}

/** "a, b, and c" (a list of things they have). */
function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

/**
 * Where the household stands, in plain words with the figures (owner,
 * 2026-11-29: "dont mention stages because people wont remember what they
 * are"): what is already in place, then what comes next and what it takes
 * each month. Built from the journey view's own evidence. Never a stage, a
 * step number or a purpose key.
 */
export function plainPosition(input: {
  stages: ReadonlyArray<Pick<JourneyStage, 'key' | 'status' | 'target' | 'current'>>;
  spendingMonthly: number | null;
  /** What the current phase puts toward what comes next, a month. */
  nextMonthly: number;
  /** A match they can get (a workplace plan that matches). */
  matchApplies: boolean;
}): string | null {
  const months = (cash: number | null) => (cash != null && input.spendingMonthly && input.spendingMonthly > 0 ? Math.floor(cash / input.spendingMonthly) : null);
  const have: string[] = [];
  let next: string | null = null;
  for (const s of input.stages) {
    if (s.status === 'done') {
      switch (s.key) {
        case 'starter-fund': have.push('a cash cushion'); break;
        case 'employer-match': if (input.matchApplies) have.push('your full employer match'); break;
        case 'high-interest-debt': have.push('no high-interest debt'); break;
        case 'emergency-fund': {
          const m = months(s.current);
          have.push(m != null && s.current != null ? `${m} months of spending saved (${usd(s.current)})` : 'an emergency fund');
          break;
        }
        case 'invest-rate': have.push(s.current != null ? `${s.current}% of your income going to investments` : 'steady investing'); break;
        case 'invest-multiple': have.push(s.current != null ? `${bigMoney(s.current)} invested` : 'a solid amount invested'); break;
        case 'low-interest-debt': have.push('no other debt'); break;
      }
    } else if (s.status === 'current' && next === null) {
      switch (s.key) {
        case 'starter-fund': next = s.target ? `build a ${usd(s.target)} cash cushion` : 'build a small cash cushion'; break;
        case 'employer-match': next = 'put enough into your workplace retirement plan to get the full employer match'; break;
        case 'high-interest-debt': next = 'pay off your high-interest debt'; break;
        case 'emergency-fund': {
          const m = s.target != null ? months(s.target) : null;
          next = s.target ? `save ${usd(s.target)} for emergencies${m ? ` (${m} months of spending)` : ''}` : 'save for emergencies';
          break;
        }
        case 'invest-rate': next = s.target ? `invest ${s.target}% of your income` : 'invest more of your income'; break;
        case 'invest-multiple': next = s.target ? `grow your investments to ${bigMoney(s.target)}` : 'grow your investments'; break;
        case 'low-interest-debt': next = 'pay down your remaining loans'; break;
        case 'financial-independence': next = 'keep investing until your investments can cover what you spend'; break;
      }
    }
  }
  const lead = have.length > 0 ? `You have ${listOf(have)}.` : '';
  const tail = next ? `Next: ${next}${input.nextMonthly > 0 ? `, about ${usd(input.nextMonthly)} a month` : ''}.` : '';
  const line = [lead, tail].filter(Boolean).join(' ');
  return line || null;
}
