import { payoffOrder } from '@lasagna/core/debt-payoff';
import { STAGE_KEYS, type StageKey, type StageStatus } from './journey-stages.js';
import type { EndsWhen } from './plan-document.js';

/**
 * The phase projector (content design §4, step 3): code dates every phase of
 * a plan, so the model never writes a date. Pure. Month by month from this
 * month: what each phase's money does to cash, debts, goals and the journey's
 * stages, until the phase's end condition is met. Phase 1 starts now. Each
 * later phase starts in the month the one before it ends, with the minimums of
 * the debts paid off so far added to its free cash. The rules per stage are
 * the plan's decision 4 (slice 7b).
 *
 * Debts follow `@lasagna/core/debt-payoff` `simulatePayoff` exactly (every
 * minimum each month, one extra pool highest rate first, a cleared minimum not
 * rolled in during the phase), so phase 1's end is the Debt page's payoff month.
 */

export interface ProjectionInputs {
  /** "2026-11": the month phase 1 starts. */
  today: string;
  /** What is left each month now (the plan writer's monthlyFreeCash). */
  freeCash: number;
  grossMonthly: number;
  /**
   * Stage 5 as the journey measures it (journey-stages.ts): what they save of
   * gross pay now (their workplace contribution plus net savings, or net
   * savings alone), null when it cannot be measured, against the target. The
   * plan moving money never changes it, so it is met from the start or never.
   */
  investRate: { ratePct: number | null; targetPct: number };
  /** Cash on hand: what the starter and emergency fund stages measure. */
  cash: number;
  stages: ReadonlyArray<{ key: StageKey; status: StageStatus; target: number | null }>;
  /** The debts on the payoff plan, each on its stage. */
  debts: ReadonlyArray<{
    balance: number;
    /** Its rate, or the Debt page's stand-in (`@lasagna/core/debt-payoff` standInApr). */
    apr: number;
    minimumPayment: number;
    stage: 'high-interest-debt' | 'low-interest-debt';
    /**
     * Whether its payment is counted in spending (a loan's payment is: car,
     * mortgage, debt payment categories), so paying it off frees the minimum.
     * A card's payment is a transfer, never spending, so its minimum was never
     * taken out of free cash and paying the card off frees nothing.
     */
    freesMinimum: boolean;
    /** `debt:<account id>`, for a phase that ends when this debt is paid off. */
    key?: string;
  }>;
  goals: ReadonlyArray<{ key: string; target: number; saved: number; wantedBy: string | null }>;
  /** The readiness simulation's median balance by age (index 0 is today), for invest-multiple. */
  median: { currentAge: number; byAge: readonly number[] } | null;
  /** False with no workplace plan or no match: the match stage then asks nothing of the plan, so it passes at once. */
  matchApplies: boolean;
  /** What they put into a workplace plan, percent of gross pay (counts toward the invest rate). 0 or absent: nothing. */
  contributionPct?: number;
}

export interface AnswerPhase {
  title: string;
  endsWhen: EndsWhen;
  allocations: ReadonlyArray<{ purpose: string; amountMonthly: number; targetAmount?: number | null; movedNow?: number | null }>;
}

export interface ProjectedPhase {
  startsMonth: string;
  /** Null on the last phase when it runs on ("ongoing"). */
  endsMonth: string | null;
  /** What is left each month now plus the minimums of the debts paid off before it starts. */
  freeCash: number;
  /** The journey's stage when it starts, and the stages done by then. */
  stageAtStart: StageKey;
  doneAtStart: StageKey[];
  /** Months from today: when it starts and ends (null when it runs on). */
  startIndex: number;
  endIndex: number | null;
}

/** 40 years. A phase not over by then is refused (content design §1). */
export const MAX_MONTHS = 480;
const CENT = 0.005;
const INVEST_PURPOSES: ReadonlySet<string> = new Set(['invest-rate', 'invest-multiple', 'financial-independence']);
const DEBT_STAGES: ReadonlySet<string> = new Set(['high-interest-debt', 'low-interest-debt']);

/** "2026-11" plus n months. */
export function addMonth(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function sumFor(phase: AnswerPhase, test: (purpose: string) => boolean): number {
  return phase.allocations.filter((a) => test(a.purpose)).reduce((s, a) => s + Math.max(0, a.amountMonthly), 0);
}

/** The months from today at which the median path first reaches `target`, interpolated between ages. Null with no simulation or never. */
function medianMonth(median: ProjectionInputs['median'], target: number): number | null {
  if (!median) return null;
  const i = median.byAge.findIndex((b) => b >= target);
  if (i === -1) return null;
  if (i === 0) return 0;
  const lo = median.byAge[i - 1]!;
  const hi = median.byAge[i]!;
  return (i - 1) * 12 + Math.max(1, Math.ceil((12 * (target - lo)) / (hi - lo)));
}

export function projectPhases(phases: readonly AnswerPhase[], inputs: ProjectionInputs): { phases: ProjectedPhase[] } | { error: string } {
  const target = new Map(inputs.stages.map((s) => [s.key, s.target]));
  const done = new Set<StageKey>(inputs.stages.filter((s) => s.status === 'done').map((s) => s.key));
  const ordered = payoffOrder(
    inputs.debts.map((d, i) => ({ id: String(i), balance: d.balance, apr: d.apr, minPayment: d.minimumPayment })),
    'avalanche',
  );
  const debtStage = ordered.map((d) => inputs.debts[Number(d.id)]!.stage);
  const frees = ordered.map((d) => inputs.debts[Number(d.id)]!.freesMinimum);
  const bal = ordered.map((d) => Math.max(0, d.balance));
  const clearedAt: number[] = bal.map((b) => (b <= CENT ? 0 : Infinity));
  let cash = inputs.cash;
  const saved = new Map(inputs.goals.map((g) => [g.key, g.saved]));
  const goalTarget = new Map<string, number | null>(inputs.goals.map((g) => [g.key, g.target]));
  for (const p of phases) {
    for (const a of p.allocations) {
      if (a.purpose.startsWith('new-goal:') && !goalTarget.has(a.purpose)) {
        goalTarget.set(a.purpose, a.targetAmount ?? null);
        saved.set(a.purpose, 0);
      }
    }
  }
  // Cash moved into a goal now (phase 1's movedNow): the goal starts with it, and cash on hand is less by it.
  for (const a of phases[0]?.allocations ?? []) {
    const lump = Math.max(0, a.movedNow ?? 0);
    if (lump > 0 && saved.has(a.purpose)) {
      saved.set(a.purpose, (saved.get(a.purpose) ?? 0) + lump);
      cash -= lump;
    } else if (lump > 0 && DEBT_STAGES.has(a.purpose)) {
      // Cash onto that stage's debts now, highest rate first (the payoff order).
      let left = lump;
      for (let i = 0; i < ordered.length && left > 0; i++) {
        if (debtStage[i] !== a.purpose || bal[i]! <= CENT) continue;
        const pay = Math.min(left, bal[i]!);
        bal[i] = bal[i]! - pay;
        left -= pay;
        if (bal[i]! <= CENT) clearedAt[i] = 0;
      }
      cash -= lump - left;
    }
  }
  let matchFunded = false;
  const rateMet = inputs.investRate.ratePct != null && inputs.investRate.ratePct >= inputs.investRate.targetPct;

  const current = (): StageKey => STAGE_KEYS.find((k) => !done.has(k)) ?? 'financial-independence';
  const met = (k: StageKey, m: number): boolean => {
    switch (k) {
      case 'starter-fund':
      case 'emergency-fund': {
        const t = target.get(k);
        return t != null && t > 0 && cash >= t;
      }
      case 'employer-match':
        return matchFunded || !inputs.matchApplies;
      case 'high-interest-debt':
      case 'low-interest-debt':
        return debtStage.every((s, i) => s !== k || clearedAt[i] !== Infinity);
      case 'invest-rate':
        return rateMet;
      case 'invest-multiple': {
        const t = target.get(k);
        const at = t != null ? medianMonth(inputs.median, t) : null;
        return at !== null && m >= at;
      }
      default:
        return false;
    }
  };
  /** The journey's gating: a stage finishes only once it is the current one. */
  const advance = (m: number) => {
    for (let k = current(); k !== 'financial-independence' && met(k, m); k = current()) done.add(k);
  };
  const ended = (e: EndsWhen): boolean => {
    if (e.kind === 'ongoing') return false;
    if (e.kind === 'stage-done') return done.has(e.stage);
    if (e.kind === 'debt-paid') {
      const i = ordered.findIndex((d) => inputs.debts[Number(d.id)]!.key === e.debt);
      return i !== -1 && clearedAt[i]! !== Infinity;
    }
    const t = goalTarget.get(e.goal);
    return t != null && (saved.get(e.goal) ?? 0) >= t;
  };
  const freedBy = (m: number) =>
    ordered.reduce((s, d, i) => s + (frees[i] && clearedAt[i]! <= m && d.balance > CENT ? Math.max(0, d.minPayment) : 0), 0);

  const out: ProjectedPhase[] = [];
  let m = 0;
  for (let pi = 0; pi < phases.length; pi++) {
    const p = phases[pi]!;
    const startIndex = m;
    const stageAtStart = current();
    const projected: ProjectedPhase = {
      startsMonth: addMonth(inputs.today, m),
      endsMonth: null,
      freeCash: Math.round(inputs.freeCash + freedBy(m)),
      stageAtStart,
      doneAtStart: STAGE_KEYS.filter((k) => done.has(k)),
      startIndex,
      endIndex: null,
    };
    out.push(projected);
    for (const stage of DEBT_STAGES) {
      const has = debtStage.some((s) => s === stage);
      if (sumFor(p, (x) => x === stage) > 0 && has && debtStage.every((s, i) => s !== stage || clearedAt[i]! <= m)) {
        return { error: `Phase ${pi + 1} ("${p.title}") puts money toward ${stage}, but its debts are paid off by then on their minimums. Put that money elsewhere.` };
      }
    }
    if (p.endsWhen.kind === 'ongoing') break;
    const cashIn = sumFor(p, (x) => x === 'starter-fund' || x === 'emergency-fund');
    const pool0 = sumFor(p, (x) => DEBT_STAGES.has(x));
    if (sumFor(p, (x) => x === 'employer-match') > 0) matchFunded = true;
    let end: number | null = null;
    while (m < MAX_MONTHS) {
      m++;
      cash += cashIn;
      for (const a of p.allocations) if (goalTarget.has(a.purpose)) saved.set(a.purpose, (saved.get(a.purpose) ?? 0) + Math.max(0, a.amountMonthly));
      // simulatePayoff's month: interest and the minimum on each debt, then the extra, highest rate first.
      for (let i = 0; i < ordered.length; i++) {
        if (clearedAt[i] !== Infinity) continue;
        const accrued = bal[i]! * (ordered[i]!.apr / 100 / 12);
        bal[i] = bal[i]! + accrued - Math.min(Math.max(0, ordered[i]!.minPayment), bal[i]! + accrued);
      }
      let pool = pool0;
      for (let i = 0; i < ordered.length && pool > 0; i++) {
        if (clearedAt[i] !== Infinity) continue;
        const x = Math.min(pool, bal[i]!);
        bal[i] = bal[i]! - x;
        pool -= x;
      }
      for (let i = 0; i < ordered.length; i++) if (clearedAt[i] === Infinity && bal[i]! <= CENT) clearedAt[i] = m;
      advance(m);
      if (ended(p.endsWhen)) {
        end = m;
        break;
      }
    }
    if (end === null) return { error: `Phase ${pi + 1} ("${p.title}") never ends within 40 years: ${whyNot(p, inputs, done, goalTarget)}` };
    projected.endsMonth = addMonth(inputs.today, end);
    projected.endIndex = end;
  }
  return { phases: out };
}

/** Why a phase's end never came, in words the writer can act on. */
function whyNot(p: AnswerPhase, inputs: ProjectionInputs, done: ReadonlySet<StageKey>, goalTarget: ReadonlyMap<string, number | null>): string {
  const e = p.endsWhen;
  if (e.kind === 'goal-reached') {
    if (goalTarget.get(e.goal) == null) return `${e.goal} has no target amount, so it is never reached.`;
    const amount = sumFor(p, (x) => x === e.goal);
    return amount > 0 ? `${e.goal} is not reached at $${Math.round(amount)} a month.` : `it puts nothing toward ${e.goal}.`;
  }
  if (e.kind !== 'stage-done') return 'it has no end.';
  if (e.stage === 'financial-independence') return 'financial-independence never ends, so only the last phase may work toward it, as "ongoing".';
  const blocker = STAGE_KEYS.find((k) => !done.has(k))!;
  const after = blocker !== e.stage ? `, which comes before ${e.stage} in the journey` : '';
  if (blocker === 'invest-multiple' && !inputs.median) return `invest-multiple cannot be dated without the retirement projection${after}.`;
  if (blocker === 'invest-rate') {
    const { ratePct, targetPct } = inputs.investRate;
    if (ratePct == null || !(inputs.grossMonthly > 0)) return `invest-rate cannot be measured without their income on file${after}. Do not end a phase on invest-rate.`;
    const more = Math.round(((targetPct - ratePct) / 100) * inputs.grossMonthly);
    return `invest-rate is what they save of their gross pay, ${ratePct}% now against ${targetPct}%, and moving money in the plan does not change it ($${more} a month more would have to be saved out of spending)${after}. Do not end a phase on invest-rate.`;
  }
  const amount = sumFor(p, (x) => x === blocker || (DEBT_STAGES.has(blocker) && DEBT_STAGES.has(x)));
  const moneyFunded = blocker === 'invest-multiple' ? sumFor(p, (x) => INVEST_PURPOSES.has(x)) : amount;
  if (moneyFunded <= 0 && blocker !== 'invest-multiple') return `it puts nothing toward ${blocker}${after}.`;
  if (DEBT_STAGES.has(blocker)) {
    const debts = inputs.debts.filter((d) => d.stage === blocker);
    const interest = debts.reduce((s, d) => s + (d.balance * d.apr) / 100 / 12, 0);
    const paid = debts.reduce((s, d) => s + d.minimumPayment, 0) + amount;
    if (paid <= interest) return `its debt payments do not cover the interest${after}.`;
  }
  return `${blocker} is not reached at $${Math.round(moneyFunded)} a month${after}.`;
}
