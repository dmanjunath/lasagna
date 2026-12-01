import { resolveSimInputs } from '../services/resolve-sim-inputs.js';
import { buildRetirementReadiness } from '../services/retirement-readiness.js';
import { buildRetirementSchedule } from '../services/retirement-schedule.js';
import { buildStrategySection } from '../services/strategy-section.js';
import { buildFinancialSnapshot } from '../services/financial-snapshot.js';
import { buildPortfolioSection } from '../services/portfolio-section.js';
import { resolvePersonContext, toCompactGrounding } from '../services/plan-grounding.js';
import { computePropertySaleAdjustment, deriveSimOverrides, type PropertySaleAdjustment } from '../services/plan-assumptions-overrides.js';
import { fetchAccountsWithBalances } from './account-balances.js';
import { isMortgageAccount, resolveDebtAccounts } from './debt-accounts.js';
import { buildLevers, type Lever, type LeverBase } from '../services/what-if-section.js';
import { standInApr } from '@lasagna/core/debt-payoff';
import type { SimInputs } from '../services/retirement-sim.js';
import { retirementFingerprint, type RetirementPart } from './scenario.js';
import type { ScenarioAnswer } from './scenario-prompt.js';
import { purposeKind, type StoredFinancialPlan } from './financial-plan.js';

/**
 * A scenario's "In retirement" part (spec §12), from the retirement report's
 * own engine: the readiness verdict and projected balance, the deterministic
 * year-by-year schedule and the grounded strategy. The scenario reaches the
 * engine only through overrides worked out here by code: the retirement block
 * the writer set, and the monthly retirement saving moved by however much the
 * scenario's investing allocations differ from the Default's.
 */

// Pure, in plan-computed.ts so the page's assumptions can state it too. Re-exported here for the writers.
export { phasedRetirementMonthly, retirementMonthly, type PhaseSpan } from './plan-computed.js';
import { retirementMonthly } from './plan-computed.js';

/**
 * The overrides a scenario runs the simulation on. Saving is measured against
 * the Default every time (never against the previous version), so feedback
 * cannot compound it. `baseMonthlySavings` is the unadjusted simulation's.
 */
export function scenarioAssumptions(
  answer: Pick<ScenarioAnswer, 'retirement'> & {
    allocations: ReadonlyArray<{ purpose: string; amountMonthly: number }>;
    /** The time-weighted saving across the scenario's phases (phasedRetirementMonthly). Its phase 1 allocations' when absent. */
    savingMonthly?: number;
  },
  defaultMonthly: Pick<StoredFinancialPlan, 'allocations'> | null,
  baseMonthlySavings: number,
  start: RetirementPart['assumptions'],
): NonNullable<RetirementPart['assumptions']> {
  const r = answer.retirement ?? {};
  // Everything the starting version assumed (a return, a property sale, ...)
  // carries over. Its saving does not: that is worked out again below, from
  // the Default, so feedback never compounds it.
  const { monthlySavings: _saving, ...carried } = start ?? {};
  void _saving;
  const out: NonNullable<RetirementPart['assumptions']> = { ...carried };
  if (r.retirementAge != null) out.retirementAge = r.retirementAge;
  if (r.monthlySpendInRetirement != null) out.monthlySpend = r.monthlySpendInRetirement;
  if (out.monthlySpend != null) out.monthlySpend = Math.round(out.monthlySpend);
  if (r.includeSocialSecurity === false) out.includeSocialSecurity = false;
  // Included is the engine's default, so it is left out.
  if (r.includeSocialSecurity === true || out.includeSocialSecurity === true) delete out.includeSocialSecurity;
  const delta = (answer.savingMonthly ?? retirementMonthly(answer.allocations)) - retirementMonthly(defaultMonthly?.allocations ?? []);
  if (delta !== 0) out.monthlySavings = Math.max(0, Math.round(baseMonthlySavings + delta));
  return out;
}

/**
 * Whether this scenario has a one-time purchase in it: a new goal it starts
 * (a house, a car, a wedding), or words that name buying something. The
 * simulation is not told about lump sums (plan decision 4), so "In retirement"
 * then says it leaves them out (scenario-view.ts).
 */
const PURCHASE_WORDS = /\b(buy|buying|bought|purchase|purchasing|down ?payment|\d+\s?% down|wedding|tuition|renovat\w*|remodel\w*)\b/i;

export function leavesOutOneTimePurchases(allocations: ReadonlyArray<{ purpose: string }>, text: string): boolean {
  return allocations.some((a) => purposeKind(a.purpose) === 'new-goal') || PURCHASE_WORDS.test(text);
}

function simOverrides(assumptions: RetirementPart['assumptions']) {
  const { overrides, flatReturn } = deriveSimOverrides(assumptions);
  const merged: Partial<SimInputs> = {
    ...overrides,
    ...(assumptions?.monthlySavings !== undefined ? { monthlySavings: assumptions.monthlySavings } : {}),
  };
  return { overrides: merged, flatReturn };
}

/** A carried property sale, as the retirement report applies one (services/plan-assumptions.ts regeneratePlan). */
async function saleFor(tenantId: string, assumptions: RetirementPart['assumptions']): Promise<PropertySaleAdjustment | null> {
  const sold = assumptions?.soldPropertyAccountIds;
  if (!sold || sold.length === 0) return null;
  return computePropertySaleAdjustment(await fetchAccountsWithBalances(tenantId), sold);
}

/** The engine's inputs for these assumptions, and what they were resolved from (the levers rerun on the same). */
async function retirementInputs(tenantId: string, userId: string, assumptions: RetirementPart['assumptions']) {
  const { overrides, flatReturn } = simOverrides(assumptions);
  const sale = await saleFor(tenantId, assumptions);
  const extraInvestable = sale?.netEquity;
  const inputs = await resolveSimInputs(tenantId, userId, overrides, flatReturn, extraInvestable);
  return { inputs, overrides, flatReturn, extraInvestable, sale };
}

/** The levers on the run's own overrides, with the household's mortgages. Never throws: [] on failure. */
async function leversFor(tenantId: string, userId: string, base: LeverBase, successRate: number): Promise<Lever[]> {
  try {
    const mortgages = (await resolveDebtAccounts(tenantId))
      .filter((d) => isMortgageAccount(d) && d.balance > 0 && d.minimumPayment > 0)
      .map((d) => ({ balance: d.balance, apr: standInApr(d), payment: d.minimumPayment }));
    return await buildLevers(tenantId, userId, base, successRate, { mortgages });
  } catch (e) {
    console.error(`[scenario] levers failed for ${tenantId}:`, e instanceof Error ? e.message : e);
    return [];
  }
}

/** A carried part written before the levers gets them, on what it ran on (`ranOn`: the Default's saving, which its stored assumptions leave out). */
async function withLevers(tenantId: string, userId: string, part: RetirementPart, ranOn: RetirementPart['assumptions'] = part.assumptions): Promise<RetirementPart> {
  if (part.levers || !part.readiness.computed) return part;
  const { overrides, flatReturn, extraInvestable } = await retirementInputs(tenantId, userId, ranOn);
  const person = await resolvePersonContext(tenantId, userId, ranOn);
  return { ...part, levers: await leversFor(tenantId, userId, { overrides, flatReturn, extraInvestable, person }, part.readiness.successRate) };
}

/** What a monthly plan funds, as the strategy is told it (so it never advises starting what is already funded). */
export type MonthlyFunding = ReadonlyArray<{ account: string; amountMonthly: number }>;

/** Build "In retirement" on these assumptions. Throws on a deterministic failure, and the strategy never throws (null on failure). */
export async function buildRetirementPart(
  tenantId: string,
  userId: string,
  assumptions: RetirementPart['assumptions'],
  title: string,
  monthly?: MonthlyFunding,
): Promise<RetirementPart> {
  const { inputs, overrides, flatReturn, extraInvestable, sale } = await retirementInputs(tenantId, userId, assumptions);
  const readiness = await buildRetirementReadiness(tenantId, userId, overrides, flatReturn, extraInvestable);
  let schedule: RetirementPart['schedule'] = null;
  let strategy: RetirementPart['strategy'] = null;
  let levers: Lever[] = [];
  if (readiness.computed) {
    const [snapshot, portfolio, person] = await Promise.all([
      buildFinancialSnapshot(tenantId, userId, sale ?? undefined),
      buildPortfolioSection(tenantId),
      resolvePersonContext(tenantId, userId, assumptions),
    ]);
    const built = await buildRetirementSchedule(tenantId, userId, { overrides, flatReturn, extraInvestable, person });
    schedule = built.computed ? built : null;
    if (schedule) {
      const grounding = toCompactGrounding('scenario', title, { snapshot, portfolio, retirement: readiness }, person, assumptions, schedule);
      const monthlyPlan = (monthly ?? []).filter((a) => a.amountMonthly > 0).map((a) => ({ account: a.account, amountMonthly: a.amountMonthly }));
      strategy = await buildStrategySection(tenantId, userId, monthlyPlan.length > 0 ? { ...grounding, monthlyPlan } : grounding);
    }
    levers = await leversFor(tenantId, userId, { overrides, flatReturn, extraInvestable, person }, readiness.successRate);
  }
  const used = assumptions && Object.keys(assumptions).length > 0 ? assumptions : null;
  return {
    assumptions: used,
    assumes: { retirementAge: inputs.retirementAge, monthlySpend: inputs.monthlySpend },
    readiness,
    schedule,
    strategy,
    fingerprint: retirementFingerprint(inputs),
    builtAt: new Date().toISOString(),
    ...(readiness.computed ? { levers } : {}),
  };
}

/** Assumptions compared as the engine reads them: null and {} are the same, key order does not matter. */
function sameAssumptions(a: RetirementPart['assumptions'], b: RetirementPart['assumptions']): boolean {
  const norm = (x: RetirementPart['assumptions']) => JSON.stringify(Object.entries(x ?? {}).filter(([, v]) => v !== undefined).sort(([k1], [k2]) => k1.localeCompare(k2)));
  return norm(a) === norm(b);
}

/**
 * Part reuse on a feedback or fork write (content design §4): the version it
 * starts from ran on the same assumptions and the inputs have not moved
 * (retirementFingerprint), so its "In retirement" stands, strategy included,
 * and the write makes no retirement model call. Null when it must be rebuilt.
 */
export async function reusableRetirementPart(
  tenantId: string,
  userId: string,
  base: RetirementPart | null,
  assumptions: RetirementPart['assumptions'],
): Promise<RetirementPart | null> {
  if (!base || !base.fingerprint || !sameAssumptions(base.assumptions, assumptions)) return null;
  const { inputs } = await retirementInputs(tenantId, userId, assumptions);
  if (retirementFingerprint(inputs) !== base.fingerprint) return null;
  return withLevers(tenantId, userId, base);
}

/**
 * The Default's "In retirement": carried over while the simulation inputs
 * have not moved much (retirementFingerprint), rebuilt when they have, and
 * the previous part kept when a rebuild fails (spec §12, cost control).
 */
export async function systemRetirementPart(
  tenantId: string,
  userId: string,
  previous: RetirementPart | null,
  monthly?: MonthlyFunding,
  /** What the Default's later phases add to (or take from) phase 1's retirement saving, time-weighted (phasedRetirementMonthly). */
  savingDelta = 0,
): Promise<RetirementPart | null> {
  try {
    let saving: RetirementPart['assumptions'] = null;
    if (savingDelta !== 0) {
      const base = await resolveSimInputs(tenantId, userId);
      saving = { monthlySavings: Math.max(0, Math.round(base.monthlySavings + savingDelta)) };
    }
    const inputs = saving ? await resolveSimInputs(tenantId, userId, saving, undefined, undefined) : await resolveSimInputs(tenantId, userId);
    if (previous && previous.fingerprint === retirementFingerprint(inputs)) return await withLevers(tenantId, userId, previous, saving);
    const built = await buildRetirementPart(tenantId, userId, saving, 'Default scenario', monthly);
    // The Default changes nothing the household set: its assumptions stay null.
    return { ...built, assumptions: null };
  } catch (e) {
    console.error(`[scenario] Default retirement part failed for ${tenantId}:`, e instanceof Error ? e.message : e);
    return previous;
  }
}
