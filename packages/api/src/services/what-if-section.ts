/**
 * Builds the "What if?" section of a Financial Plan document — deterministic
 * scenario analysis that re-runs the SAME retirement engine with a small set of
 * overrides and reports each scenario's success rate plus the delta vs the base
 * plan. It answers "what happens if I retire earlier / spend more?".
 *
 * REUSES THE CANONICAL /retirement ENGINE — no second simulator, no LLM:
 *  - resolveSimInputs(tenantId, userId, overrides) → the same SimInputs the
 *    dashboard, chat agent, and Retirement Readiness section start from
 *  - runRetirementSim → the same Monte Carlo, same seed → same determinism
 *
 * RECONCILIATION: the base (empty-overrides) run reproduces the SimInputs the
 * stored Retirement Readiness section ran on. The caller passes in that
 * section's already-rounded successRate as `baseSuccessRate`, and every
 * scenario's `deltaVsBase` is computed against it — so the panel's "base" equals
 * the Retirement Readiness verdict exactly.
 */

import { monthsToPayOff } from "@lasagna/core/debt-payoff";
import { resolveSimInputs } from "./resolve-sim-inputs.js";
import { runRetirementSim } from "./retirement-sim.js";
import type { SimInputs } from "./retirement-sim.js";
import { buildRetirementSchedule, type ScheduleSection } from "./retirement-schedule.js";
import type { PersonContext } from "./plan-grounding.js";

// How many years earlier the "retire earlier" scenario pulls the retirement age
// in, and how much more the "spend more" scenario spends. Kept small so the
// panel stays legible and plan-create stays fast (one extra sim run each).
const RETIRE_EARLIER_YEARS = 3;
const SPEND_MORE_FACTOR = 1.2;

export interface WhatIfScenario {
  label: string;
  overrides: {
    retirementAge?: number;
    monthlySpend?: number;
    planThroughAge?: number;
  };
  successRate: number; // 0..100
  medianLastsToAge: number | null;
  /** scenario.successRate − baseSuccessRate, in percentage points. */
  deltaVsBase: number;
}

export interface WhatIfSection {
  section: "what_ifs";
  baseSuccessRate: number; // 0..100, the stored Retirement Readiness success rate
  scenarios: WhatIfScenario[];
  generatedAt: string;
}

// One scenario definition: a human label plus the override to apply, derived
// from the resolved base inputs so each delta is relative to the REAL base.
interface ScenarioSpec {
  label: string;
  overrides: WhatIfScenario["overrides"];
}

/**
 * Run one scenario end-to-end against the SAME engine the base used. Returns
 * null if the run throws, so a single bad scenario never fails plan-create.
 */
async function runScenario(
  tenantId: string,
  userId: string,
  spec: ScenarioSpec,
  baseSuccessRate: number,
  baseOverrides: Partial<SimInputs>,
  flatReturn: number | undefined,
  extraInvestable: number | undefined,
): Promise<WhatIfScenario | null> {
  try {
    // The plan's active assumptions form the base; the scenario's own override
    // sits ON TOP (a scenario field wins when both set the same key), so each
    // delta is measured against the assumptions-adjusted base, not the raw plan.
    const inputs = await resolveSimInputs(
      tenantId,
      userId,
      { ...baseOverrides, ...spec.overrides },
      flatReturn,
      extraInvestable,
    );
    const res = runRetirementSim(inputs);
    const successRate = Math.round(res.successRate * 100);
    return {
      label: spec.label,
      overrides: spec.overrides,
      successRate,
      medianLastsToAge: res.medianLastsToAge,
      deltaVsBase: successRate - baseSuccessRate,
    };
  } catch (e) {
    console.error(`[what-if-section] scenario "${spec.label}" failed:`, e);
    return null;
  }
}

/**
 * Build the What-if section. Reads the base retirement age / monthly spend from
 * the empty-overrides resolve so the scenario deltas are relative to the real
 * base, then runs 2-3 scenarios. `baseSuccessRate` is the stored Retirement
 * Readiness success rate (0..100) so the panel's base reconciles exactly.
 */
export async function buildWhatIfSection(
  tenantId: string,
  userId: string,
  baseSuccessRate: number,
  // The plan's active assumption overrides + flat expected-return, so the base
  // (and every scenario, which sits on top of these) reflects the change rather
  // than the raw plan.
  baseOverrides: Partial<SimInputs> = {},
  flatReturn?: number,
  // Extra investable dollars (reinvested property-sale net equity) folded into
  // every run's starting balance, so the base and each scenario reflect the sale.
  extraInvestable?: number,
): Promise<WhatIfSection> {
  const generatedAt = new Date().toISOString();
  const base: SimInputs = await resolveSimInputs(
    tenantId,
    userId,
    baseOverrides,
    flatReturn,
    extraInvestable,
  );

  // Retire N years earlier, clamped to at least a year from now — an age at or
  // below the current age would be a scenario in the past. When the clamp
  // changes the age, the label names the actual age used; when it leaves no
  // room before the base retirement age, the scenario is skipped entirely.
  const earlierAge = Math.max(base.currentAge + 1, base.retirementAge - RETIRE_EARLIER_YEARS);
  const specs: ScenarioSpec[] = [];
  if (earlierAge < base.retirementAge) {
    specs.push({
      label:
        earlierAge === base.retirementAge - RETIRE_EARLIER_YEARS
          ? `Retire ${RETIRE_EARLIER_YEARS} years earlier`
          : `Retire at ${earlierAge}`,
      overrides: { retirementAge: earlierAge },
    });
  }
  specs.push(
    {
      label: "Spend 20% more",
      overrides: { monthlySpend: Math.round(base.monthlySpend * SPEND_MORE_FACTOR) },
    },
    {
      label: `Retire ${RETIRE_EARLIER_YEARS} years later`,
      overrides: { retirementAge: base.retirementAge + RETIRE_EARLIER_YEARS },
    },
  );

  const results = await Promise.all(
    specs.map((spec) =>
      runScenario(tenantId, userId, spec, baseSuccessRate, baseOverrides, flatReturn, extraInvestable),
    ),
  );

  return {
    section: "what_ifs",
    baseSuccessRate,
    scenarios: results.filter((s): s is WhatIfScenario => s !== null),
    generatedAt,
  };
}

// ── "What moves your odds" (plan document section 6, slice 7e) ──────────────

/**
 * The plan's levers: the same engine rerun with one change each, all code.
 * Retire 3 years later and earlier, spend 10% less in retirement, $300 extra
 * on a mortgage that runs into retirement, and (on the year-by-year schedule,
 * since the odds engine has no draw order) drawing Roth IRAs before 401(k)s.
 */
export type LeverKey = "retire-later" | "retire-earlier" | "spend-less" | "mortgage-extra" | "roth-first";

export interface Lever {
  key: LeverKey;
  label: string;
  /** 0..100. Null for a lever the odds engine cannot measure (the draw order). */
  successRate: number | null;
  /** successRate minus the plan's own odds, in points. */
  delta: number | null;
  /** One code-written sentence, or null ("Paid off at 64, not 71."). */
  detail: string | null;
}

/** What the plan's own run sat on, so every lever reruns on top of it. */
export interface LeverBase {
  overrides: Partial<SimInputs>;
  flatReturn?: number;
  extraInvestable?: number;
  person?: PersonContext | null;
}

export interface MortgageFacts {
  balance: number;
  /** Percent, 6.5 = 6.5%. */
  apr: number;
  payment: number;
}

const LEVER_YEARS = 3;
const SPEND_LESS_FACTOR = 0.9;
export const MORTGAGE_EXTRA = 300;
const ROTH_FIRST = ["taxable", "roth", "deferred", "hsa"] as const;

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const clampOdds = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/**
 * The mortgage lever's two runs. The odds engine spends the same each year of
 * retirement (today's spending, the mortgage payment in it), so the payment
 * stopping is modelled as income of the same size from the age it is paid off:
 * once on today's payment, once with `extra` more. The extra comes out of what
 * is saved until then. Null when the mortgage is paid off before retirement,
 * never, or the run already uses that income slot.
 */
export function mortgageLever(
  inputs: Pick<SimInputs, "currentAge" | "retirementAge" | "planThroughAge" | "monthlySavings" | "otherMonthly">,
  m: MortgageFacts,
  extra: number,
): { baseAge: number; extraAge: number; baseRun: Partial<SimInputs>; leverRun: Partial<SimInputs> } | null {
  if (inputs.otherMonthly > 0 || m.balance <= 0 || m.payment <= 0) return null;
  const baseMonths = monthsToPayOff(m.balance, m.payment, m.apr);
  const extraMonths = monthsToPayOff(m.balance, m.payment + extra, m.apr);
  if (!Number.isFinite(baseMonths) || !Number.isFinite(extraMonths)) return null;
  const baseAge = inputs.currentAge + Math.floor(baseMonths / 12);
  const extraAge = inputs.currentAge + Math.floor(extraMonths / 12);
  if (baseAge <= inputs.retirementAge || extraAge >= baseAge || baseAge > inputs.planThroughAge) return null;
  // Saved less while the extra is paid, and the whole payment saved once it is gone, up to retirement (time-weighted).
  const toRetire = Math.max(1, (inputs.retirementAge - inputs.currentAge) * 12);
  const paying = Math.min(extraMonths, toRetire);
  const freed = Math.max(0, toRetire - extraMonths);
  const saving = Math.max(0, Math.round(inputs.monthlySavings - (extra * paying) / toRetire + ((m.payment + extra) * freed) / toRetire));
  return {
    baseAge,
    extraAge,
    baseRun: { otherMonthly: m.payment, otherStartAge: baseAge },
    leverRun: { otherMonthly: m.payment, otherStartAge: Math.max(extraAge, inputs.retirementAge), monthlySavings: saving },
  };
}

async function oddsOf(tenantId: string, userId: string, base: LeverBase, change: Partial<SimInputs>): Promise<number> {
  const inputs = await resolveSimInputs(tenantId, userId, { ...base.overrides, ...change }, base.flatReturn, base.extraInvestable);
  return runRetirementSim(inputs).successRate * 100;
}

const retiredTax = (s: ScheduleSection) => s.rows.filter((r) => r.phase === "retirement").reduce((sum, r) => sum + r.estimatedTax, 0);

/** The levers, in the mockup's order. A lever whose run fails is left out, never the whole list. */
export async function buildLevers(
  tenantId: string,
  userId: string,
  base: LeverBase,
  baseSuccessRate: number,
  opts: { mortgages?: readonly MortgageFacts[] } = {},
): Promise<Lever[]> {
  const inputs = await resolveSimInputs(tenantId, userId, base.overrides, base.flatReturn, base.extraInvestable);
  const ra = inputs.retirementAge;
  const odds = (key: LeverKey, label: string, change: Partial<SimInputs>, detail: string | null = null): Promise<Lever | null> =>
    oddsOf(tenantId, userId, base, change)
      .then((rate) => ({ key, label, successRate: clampOdds(rate), delta: clampOdds(rate) - baseSuccessRate, detail }))
      .catch((e) => {
        console.error(`[levers] ${key} failed:`, e instanceof Error ? e.message : e);
        return null;
      });

  const runs: Array<Promise<Lever | null>> = [];
  if (ra + LEVER_YEARS < inputs.planThroughAge) runs.push(odds("retire-later", `Retire at ${ra + LEVER_YEARS}`, { retirementAge: ra + LEVER_YEARS }));
  const earlier = Math.max(inputs.currentAge + 1, ra - LEVER_YEARS);
  if (earlier < ra) runs.push(odds("retire-earlier", `Retire at ${earlier}`, { retirementAge: earlier }));
  runs.push(odds("spend-less", "Spend 10% less in retirement", { monthlySpend: Math.round(inputs.monthlySpend * SPEND_LESS_FACTOR) }));

  // The mortgage that runs latest into retirement.
  const plans = (opts.mortgages ?? []).map((m) => mortgageLever(inputs, m, MORTGAGE_EXTRA)).filter((p) => p !== null);
  const mortgage = plans.sort((a, b) => b.baseAge - a.baseAge)[0];
  if (mortgage) {
    runs.push(
      Promise.all([oddsOf(tenantId, userId, base, mortgage.baseRun), oddsOf(tenantId, userId, base, mortgage.leverRun)])
        .then(([without, withExtra]) => {
          const rate = clampOdds(baseSuccessRate + (withExtra - without));
          return { key: "mortgage-extra" as const, label: `Pay ${usd(MORTGAGE_EXTRA)} extra on the mortgage`, successRate: rate, delta: rate - baseSuccessRate, detail: `Paid off at ${mortgage.extraAge}, not ${mortgage.baseAge}.` };
        })
        .catch((e) => {
          console.error("[levers] mortgage-extra failed:", e instanceof Error ? e.message : e);
          return null;
        }),
    );
  }

  // Drawing Roth before 401(k)s: only when there is both at retirement. Said as the tax it changes.
  runs.push(
    (async (): Promise<Lever | null> => {
      try {
        const opts = { overrides: base.overrides, flatReturn: base.flatReturn, extraInvestable: base.extraInvestable, person: base.person ?? null };
        const plain = await buildRetirementSchedule(tenantId, userId, opts);
        const atRetirement = plain.rows.find((r) => r.phase === "retirement");
        if (!plain.computed || !atRetirement || !(atRetirement.buckets.deferred.start > 0) || !(atRetirement.buckets.roth.start > 0)) return null;
        const other = await buildRetirementSchedule(tenantId, userId, { ...opts, order: ROTH_FIRST });
        const diff = Math.round((retiredTax(other) - retiredTax(plain)) / 1000) * 1000;
        const detail = diff === 0 ? "About the same tax over retirement." : `${usd(Math.abs(diff))} ${diff > 0 ? "more" : "less"} tax over retirement.`;
        return { key: "roth-first", label: "Draw Roth IRAs before 401(k)s", successRate: null, delta: null, detail };
      } catch (e) {
        console.error("[levers] roth-first failed:", e instanceof Error ? e.message : e);
        return null;
      }
    })(),
  );
  return (await Promise.all(runs)).filter((l): l is Lever => l !== null);
}
