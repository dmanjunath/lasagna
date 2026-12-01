import { createHash } from "node:crypto";
import { monthsToPayOff } from "@lasagna/core/debt-payoff";
import { describe, it, expect } from "vitest";
import { buildPathContextDefaults, type PathContext } from "../path-context.js";
import { evaluateJourney, type JourneyView } from "../journey-stages.js";
import { protectionChecklist } from "../protection.js";
import type { DebtAccount } from "../debt-accounts.js";
import {
  allowedPurposes,
  checkPlan,
  cleanPlan,
  highInterestExtra,
  lastDueDate,
  PLAN_DEBOUNCE_MS,
  pendingStatus,
  planDueDay,
  legacyPlanFingerprint,
  planFingerprint,
  planIsDue,
  planIsStale,
  planView,
  planWaitingOn,
  purposeKind,
  type PlanAnswer,
  type StoredFinancialPlan,
} from "../financial-plan.js";
import { buildPlanPayload, PLAN_SYSTEM_PROMPT, planCheckContext, projectionInputs, readPlanAnswerV3 } from "../financial-plan-prompt.js";
import { basisFigures } from "../plan-agent-answer.js";
import { simulatePayoff } from "@lasagna/core/debt-payoff";
import { projectPhases } from "../phase-projector.js";
import { checkPlanV3, phaseAllowedPurposes, type PlanAnswerV3 } from "../financial-plan.js";

const NOW = new Date("2026-11-26T17:30:00.000Z");
const GOAL_NEAR = "00000000-0000-4000-8000-0000000000a1";
const GOAL_FAR = "00000000-0000-4000-8000-0000000000a2";

function debt(over: Partial<DebtAccount>): DebtAccount {
  return {
    id: "00000000-0000-4000-8000-0000000000d1",
    name: "Synthetic Rewards Card",
    mask: "4321",
    type: "credit",
    subtype: "credit card",
    balance: 4200,
    apr: 24.9,
    minimumPayment: 120,
    minimumPaymentEstimated: false,
    minimumPaymentAssumedApr: null,
    termMonths: null,
    originationDate: null,
    payoffDate: null,
    propertyAccountId: null,
    liabilitySource: "manual",
    liabilityLastSyncedAt: null,
    lastUpdated: null,
    lastStatementBalance: null,
    lastPaymentAmount: null,
    paidInFullMonthly: false,
    carryByUser: true,
    ...over,
  };
}

/** A household on stage 4 (emergency fund): starter fund met, match ticked, no high-interest debt. */
function household(over: Partial<PathContext> = {}): { ctx: PathContext; view: JourneyView } {
  const ctx = buildPathContextDefaults({
    accountCount: 3,
    annualIncome: 96_000,
    monthlyIncome: 8_000,
    stableMonthlyExpenses: 6_000,
    monthlyExpenses: 6_000,
    monthlySurplus: 2_000,
    savingsRate: 25,
    // What lands after tax and payroll deductions: $8,000 gross, $6,900 take-home.
    takeHomeMonthlyIncome: 6_900,
    takeHomeSource: "deposits",
    netMonthlySavings: 900,
    netSavingsRate: 11,
    cashTotal: 5_000,
    employerMatchPct: 4,
    dependentCount: 1,
    goals: [
      { id: GOAL_NEAR, name: "Synthetic house fund", category: "home", targetAmount: 40_000, currentAmount: 2_000, deadline: new Date("2028-06-01T00:00:00Z"), monthlyContribution: 300, details: null },
      { id: GOAL_FAR, name: "Synthetic boat", category: "custom", targetAmount: 30_000, currentAmount: 0, deadline: null, monthlyContribution: null, details: null },
    ],
    ...over,
  });
  const view = evaluateJourney({ ctx, marks: { "employer-match": { markedAt: "2026-11-01T00:00:00.000Z" } }, investRatePct: 18 });
  return { ctx, view };
}

const protection = protectionChecklist({ dependentCount: 1, netWorth: 50_000, hasInvestmentAccount: true }, new Set(["will"]));

function answer(over: Partial<PlanAnswer> = {}): PlanAnswer {
  return {
    summary: "Finish the emergency fund first while the near goal gets a steady amount.",
    allocations: [
      { amountMonthly: 1200, purpose: "emergency-fund", account: "a high yield savings account", why: "Gets you to six months of spending by next autumn." },
      { amountMonthly: 500, purpose: `goal:${GOAL_NEAR}`, account: "a high yield savings account", why: "Keeps the house fund on pace for 2028." },
      { amountMonthly: 40, purpose: "protection:term-life", account: "a term life policy", why: "Covers the person who relies on your income." },
    ],
    timeline: [{ when: "September 2027", milestone: "The emergency fund is full." }],
    ...over,
  };
}

describe("the household is on stage 4 in these fixtures", () => {
  it("stands on emergency-fund", () => {
    expect(household().view.currentStageKey).toBe("emergency-fund");
  });
});

describe("allowedPurposes", () => {
  it("is the stages not done, the unlocked goals and the protection items still open", () => {
    const { view } = household();
    const allowed = allowedPurposes(view, [GOAL_NEAR], protection);
    expect(allowed.has("starter-fund")).toBe(false);
    expect(allowed.has("employer-match")).toBe(false);
    expect(allowed.has("emergency-fund")).toBe(true);
    expect(allowed.has("invest-rate")).toBe(true);
    expect(allowed.has(`goal:${GOAL_NEAR}`)).toBe(true);
    expect(allowed.has(`goal:${GOAL_FAR}`)).toBe(false);
    expect(allowed.has("protection:term-life")).toBe(true);
    expect(allowed.has("protection:will")).toBe(false);
  });
});

describe("checkPlan", () => {
  const allowed = new Set(["emergency-fund", `goal:${GOAL_NEAR}`, "protection:term-life"]);

  it("passes a plan at or under the money left each month", () => {
    expect(checkPlan(answer(), 1740, allowed)).toBeNull();
    expect(checkPlan(answer(), 2000, allowed)).toBeNull();
  });

  it("refuses a plan that spends more than is left, and says by how much", () => {
    const error = checkPlan(answer(), 1700, allowed);
    expect(error).toContain("$1740");
    expect(error).toContain("$1700");
  });

  it("allows nothing when nothing is left", () => {
    expect(checkPlan(answer({ allocations: [] }), -300, allowed)).toBeNull();
    expect(checkPlan(answer(), -300, allowed)).toContain("$0");
  });

  it("refuses a purpose it was not given", () => {
    const error = checkPlan(
      answer({ allocations: [{ amountMonthly: 100, purpose: "debt:abc", account: "x", why: "y" }] }),
      2000,
      allowed,
    );
    expect(error).toContain("debt:abc");
  });

  it("refuses a negative amount", () => {
    expect(
      checkPlan(answer({ allocations: [{ amountMonthly: -50, purpose: "emergency-fund", account: "x", why: "y" }] }), 2000, allowed),
    ).toContain("zero or more");
  });
});

describe("cleanPlan", () => {
  it("rounds to whole dollars, drops zero rows, and takes out dashes, middots and semicolons", () => {
    const out = cleanPlan(
      answer({
        summary: "Fund the cushion — then invest; keep going · steadily.",
        allocations: [
          { amountMonthly: 400.4, purpose: "emergency-fund", account: " a savings account ", why: "Six months — soon." },
          { amountMonthly: 0, purpose: "invest-rate", account: "x", why: "y" },
        ],
      }),
    );
    expect(out.summary).toBe("Fund the cushion, then invest, keep going, steadily.");
    expect(out.allocations).toEqual([{ amountMonthly: 400, purpose: "emergency-fund", account: "A savings account", why: "Six months, soon." }]);
  });

  it("starts every account line with a capital letter", () => {
    const out = cleanPlan(
      answer({
        allocations: [
          { amountMonthly: 300, purpose: "invest-rate", account: "your workplace retirement plan", why: "w" },
          { amountMonthly: 100, purpose: "invest-rate", account: "a Roth IRA", why: "w" },
        ],
      }),
    );
    expect(out.allocations.map((a) => a.account)).toEqual(["Your workplace retirement plan", "A Roth IRA"]);
  });
});

describe("planFingerprint", () => {
  it("ignores order and small income changes, and moves on what the spec lists", () => {
    const { ctx } = household({ debtAccounts: [debt({ id: "d1" }), debt({ id: "d2" })] });
    const base = planFingerprint(ctx);
    expect(planFingerprint({ ...ctx, debtAccounts: [...ctx.debtAccounts].reverse() })).toBe(base);
    expect(planFingerprint({ ...ctx, annualIncome: 96_900 })).toBe(base);
    expect(planFingerprint({ ...ctx, annualIncome: 110_000 })).not.toBe(base);
    expect(planFingerprint({ ...ctx, debtAccounts: [debt({ id: "d1" })] })).not.toBe(base);
    expect(planFingerprint({ ...ctx, goals: ctx.goals.slice(1) })).not.toBe(base);
    expect(planFingerprint({ ...ctx, dependentCount: 2 })).not.toBe(base);
    expect(planFingerprint({ ...ctx, employerMatchPct: 6 })).not.toBe(base);
    expect(planFingerprint({ ...ctx, retirementAge: 60, retirementAgeSet: true })).not.toBe(base);
  });

  it("no longer moves when the stage moves: the phase they are in is read, not rewritten (slice 7c)", () => {
    const { ctx, view } = household();
    expect(legacyPlanFingerprint(ctx, { ...view, currentStageKey: "invest-rate" })).not.toBe(legacyPlanFingerprint(ctx, view));
    expect(planFingerprint(ctx)).not.toBe(legacyPlanFingerprint(ctx, view));
  });
});

describe("planFingerprint and the workplace plan contribution", () => {
  it("keeps the fingerprint every plan before slice 7c was written with as the legacy one, so none is rewritten for it", () => {
    const { ctx, view } = household({ workplaceContributionPct: null });
    const before = createHash("sha256").update(JSON.stringify({
      debts: ctx.debtAccounts.map((a) => a.id).sort(),
      goals: ctx.goals.map((g) => g.id).sort(),
      income: Math.round(ctx.annualIncome / 5000),
      dependents: ctx.dependentCount,
      match: ctx.employerMatchPct,
      retirementAge: ctx.retirementAgeSet ? ctx.retirementAge : null,
      stage: view.currentStageKey,
    })).digest("hex");
    expect(legacyPlanFingerprint(ctx, view)).toBe(before);
  });

  it("moves when they give or change their contribution", () => {
    const { ctx } = household({ workplaceContributionPct: null });
    const base = planFingerprint(ctx);
    expect(planFingerprint({ ...ctx, workplaceContributionPct: 6 })).not.toBe(base);
    expect(planFingerprint({ ...ctx, workplaceContributionPct: 8 })).not.toBe(planFingerprint({ ...ctx, workplaceContributionPct: 6 }));
  });
});

describe("the monthly rewrite is staggered", () => {
  it("gives every household a fixed day of the month from 1 to 28", () => {
    const days = ["a", "b", "c", "d", "e", "f", "g", "h"].map((c) => planDueDay(`00000000-0000-4000-8000-00000000000${c}`));
    for (const d of days) {
      expect(d).toBeGreaterThanOrEqual(1);
      expect(d).toBeLessThanOrEqual(28);
    }
    expect(planDueDay("00000000-0000-4000-8000-00000000000a")).toBe(days[0]);
    expect(new Set(days).size).toBeGreaterThan(1);
  });

  it("finds the latest due date on or before now", () => {
    expect(lastDueDate(NOW, 26).toISOString()).toBe("2026-11-26T00:00:00.000Z");
    expect(lastDueDate(NOW, 10).toISOString()).toBe("2026-11-10T00:00:00.000Z");
    expect(lastDueDate(NOW, 27).toISOString()).toBe("2026-10-27T00:00:00.000Z");
    expect(lastDueDate(new Date("2026-01-05T00:00:00Z"), 20).toISOString()).toBe("2025-12-20T00:00:00.000Z");
  });
});

describe("planIsDue", () => {
  const at = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString();
  const DAY = 24 * 60 * 60 * 1000;

  it("is due with no plan", () => {
    expect(planIsDue({ stored: null, fingerprint: "f", now: NOW, dueDay: 1 })).toBe(true);
  });
  it("is not due inside the debounce, whatever changed", () => {
    expect(planIsDue({ stored: { writtenAt: at(PLAN_DEBOUNCE_MS - 1000), fingerprint: "old" }, fingerprint: "new", now: NOW, dueDay: 26 })).toBe(false);
  });
  it("is due after the debounce when the fingerprint changed", () => {
    expect(planIsDue({ stored: { writtenAt: at(PLAN_DEBOUNCE_MS + 1000), fingerprint: "old" }, fingerprint: "new", now: NOW, dueDay: 1 })).toBe(true);
  });
  it("is due once its day of the month has passed since it was written", () => {
    // Written Nov 5, due day 20: due again from Nov 20.
    expect(planIsDue({ stored: { writtenAt: "2026-11-05T17:31:00.000Z", fingerprint: "f" }, fingerprint: "f", now: NOW, dueDay: 20 })).toBe(true);
    // Written Nov 21, due day 20: not until Dec 20.
    expect(planIsDue({ stored: { writtenAt: "2026-11-21T17:31:00.000Z", fingerprint: "f" }, fingerprint: "f", now: NOW, dueDay: 20 })).toBe(false);
    expect(planIsDue({ stored: { writtenAt: at(3 * DAY), fingerprint: "f" }, fingerprint: "f", now: NOW, dueDay: 1 })).toBe(false);
  });
  it("reads a plan written with the legacy fingerprint as unchanged while that one still holds (slice 7c)", () => {
    const stored = { writtenAt: at(3 * DAY), fingerprint: "legacy" };
    expect(planIsDue({ stored, fingerprint: "new", legacyFingerprint: "legacy", now: NOW, dueDay: 1 })).toBe(false);
    expect(planIsDue({ stored, fingerprint: "new", legacyFingerprint: "legacy-on-another-stage", now: NOW, dueDay: 1 })).toBe(true);
  });
  it("is due when the plan is stale, but never inside the debounce", () => {
    expect(planIsDue({ stored: { writtenAt: at(3 * DAY), fingerprint: "f" }, fingerprint: "f", stale: true, now: NOW, dueDay: 1 })).toBe(true);
    expect(planIsDue({ stored: { writtenAt: at(PLAN_DEBOUNCE_MS - 1000), fingerprint: "f" }, fingerprint: "f", stale: true, now: NOW, dueDay: 1 })).toBe(false);
  });
});

describe("planIsStale", () => {
  const a = (purpose: string, amountMonthly: number) => ({ amountMonthly, purpose, account: "a", why: "w" });
  it("is stale when the phase they are in puts money somewhere but nothing toward the stage they are on", () => {
    expect(planIsStale([a("emergency-fund", 900)], "invest-rate")).toBe(true);
    expect(planIsStale([a("emergency-fund", 900), a("invest-rate", 300)], "invest-rate")).toBe(false);
    expect(planIsStale([a("invest-rate", 0), a("emergency-fund", 900)], "invest-rate")).toBe(true);
  });
  it("is never stale on a phase that funds nothing, or on the match stage, which may cost nothing", () => {
    expect(planIsStale([], "invest-rate")).toBe(false);
    expect(planIsStale([a("emergency-fund", 0)], "invest-rate")).toBe(false);
    expect(planIsStale([a("emergency-fund", 900)], "employer-match")).toBe(false);
  });
});

describe("planWaitingOn", () => {
  it("names what is missing before a plan can be written", () => {
    expect(planWaitingOn(buildPathContextDefaults())).toBe("needs-accounts");
    expect(planWaitingOn(buildPathContextDefaults({ accountCount: 2 }))).toBe("needs-spending");
    expect(planWaitingOn(household().ctx)).toBeNull();
    // Waits on spending history, the net figure's only missing input.
    expect(planWaitingOn(household({ netMonthlySavings: null }).ctx)).toBe("needs-spending");
  });
});

describe("after a failed write (owner decision 2026-11-26)", () => {
  it("promises a plan within a day only while no write has failed", () => {
    expect(pendingStatus(0)).toBe("pending");
    expect(pendingStatus(1)).toBe("delayed");
    expect(pendingStatus(5)).toBe("delayed");
  });
});

describe("buildPlanPayload", () => {
  it("hands over the facts, the stages, debts by standing, goals by unlock, and the purposes, with no name in it", () => {
    const { ctx, view } = household({ debtAccounts: [debt({ apr: 6.5, carryByUser: true })] });
    const payload = buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW });
    // Take-home pay less spending, never gross income less spending, less the $120 minimum on the card they carry.
    expect(payload.monthlyFreeCash).toBe(780);
    expect(payload.today).toBe("2026-11");
    expect(payload.journey.currentStageKey).toBe("emergency-fund");
    expect(payload.journey.stages).toHaveLength(8);
    expect(payload.debts).toEqual([
      expect.objectContaining({ balance: 4200, apr: 6.5, standing: "payoff", stage: "low-interest-debt" }),
    ]);
    expect(payload.goals.map((g) => [g.key, g.unlocked])).toEqual([
      [`goal:${GOAL_NEAR}`, true],
      [`goal:${GOAL_FAR}`, false],
    ]);
    expect(payload.allowedPurposes).toContain(`goal:${GOAL_NEAR}`);
    expect(payload.allowedPurposes).not.toContain(`goal:${GOAL_FAR}`);
    expect("steps" in payload.facts).toBe(false);
    const wire = JSON.stringify(payload);
    expect(wire).not.toContain("Synthetic");
    expect(wire).not.toContain("4321");
  });
});

describe("buildPlanPayload free cash", () => {
  it("is never below zero, so spending above take-home pay reads as nothing left, not a negative amount", () => {
    const { ctx, view } = household({ monthlySurplus: 400, netMonthlySavings: -800 });
    expect(buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW }).monthlyFreeCash).toBe(0);
  });

  it("states the cash flow on take-home pay, so no figure in the facts offers the gross surplus", () => {
    const { ctx, view } = household();
    const { cashFlow } = buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW }).facts;
    expect(cashFlow).toEqual({
      grossMonthlyIncome: 8000,
      annualIncome: 96000,
      takeHomeMonthlyIncome: 6900,
      takeHomeIs: "a typical month of their paychecks and deposits over the last 6 full months (the highest and lowest months left out)",
      monthlySpending: 6000,
      leftAfterSpending: 900,
      spendingMoreThanTakeHome: false,
      netSavingsRatePercentOfGross: 11,
      workplaceContributionPercentOfGross: "not on file",
      leftAfterCardMinimums: 900,
      cardMinimumsMonthly: 0,
      shortEachMonthWithCardMinimums: 0,
      workplaceContributionWorks: expect.stringContaining("before tax"),
    });
    const estimated = household({ takeHomeSource: "estimate" });
    expect(buildPlanPayload({ ...estimated, readiness: null, protection, now: NOW }).facts.cashFlow.takeHomeIs).toBe(
      "an estimate of income after federal income tax and payroll taxes, since no paychecks or deposits are on file",
    );
  });
});

describe("buildPlanPayload and rental income", () => {
  it("states the rent that is in take-home pay", () => {
    const { ctx, view } = household({ rentalMonthlyIncome: 3300 });
    const { cashFlow } = buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW }).facts;
    expect(cashFlow).toMatchObject({
      rentalIncomeMonthly: 3300,
      takeHomeIs: "a typical month of their paychecks and deposits over the last 6 full months (the highest and lowest months left out), plus the rent from their rental properties less what the rentals cost (rentalIncomeMonthly)",
    });
  });
});

describe("buildPlanPayload and the workplace plan contribution", () => {
  it("states the contribution as a percent of gross pay, and free cash stays take-home pay less spending", () => {
    const { ctx, view } = household({ workplaceContributionPct: 6 });
    const payload = buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW });
    expect(payload.facts.cashFlow.workplaceContributionPercentOfGross).toBe(6);
    expect(payload.monthlyFreeCash).toBe(900);
    const estimated = household({ takeHomeSource: "estimate", workplaceContributionPct: 6 });
    expect(buildPlanPayload({ ...estimated, readiness: null, protection, now: NOW }).facts.cashFlow.takeHomeIs).toBe(
      "an estimate of income after federal income tax, payroll taxes and their workplace plan contribution, since no paychecks or deposits are on file",
    );
  });

  it("carries the employer match in their words and as numbers, each 'unknown' when missing (spec §11)", () => {
    const known = household({
      hasWorkplacePlan: true, employerMatchText: "50% up to 6%", employerMatchRatePct: 50, employerMatchLimitPct: 6, employerMatchPct: 3,
    });
    expect(buildPlanPayload({ ...known, readiness: null, protection, now: NOW }).facts.employerMatch).toEqual({
      hasWorkplacePlan: true,
      description: "50% up to 6%",
      matchesPercentOfWhatTheyPutIn: 50,
      upToPercentOfPay: 6,
      mostEmployerAddsPercentOfPay: 3,
    });
    const partial = household({ hasWorkplacePlan: true, employerMatchText: null, employerMatchRatePct: 50, employerMatchLimitPct: null, employerMatchPct: null });
    expect(buildPlanPayload({ ...partial, readiness: null, protection, now: NOW }).facts.employerMatch).toEqual({
      hasWorkplacePlan: true,
      description: "not on file",
      matchesPercentOfWhatTheyPutIn: 50,
      upToPercentOfPay: "unknown",
      mostEmployerAddsPercentOfPay: "unknown",
    });
    const none = household({ hasWorkplacePlan: false });
    expect(buildPlanPayload({ ...none, readiness: null, protection, now: NOW }).facts.employerMatch).toEqual({ hasWorkplacePlan: "no workplace plan" });
  });

  it("tells the writer to send them to their benefits portal when the match is unknown", () => {
    expect(PLAN_SYSTEM_PROMPT).toContain("Check your benefits portal for your employer match");
  });

  it("tells the writer, in code-written facts, that workplace contributions come out before tax", () => {
    const { ctx, view } = household();
    const note = buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW }).facts.cashFlow.workplaceContributionWorks;
    expect(note).toContain("before tax");
    expect(note).toContain("lowers take-home pay by less than the amount");
    expect(note).toContain("Roth 401(k)");
  });

  it("gives the planning rules as facts from the rules table, and keeps domain rules out of the prompt (owner, 2026-11-30)", () => {
    const { ctx, view } = household({ employmentType: "self_employed" });
    const rulesFact = buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW }).facts.planningRules;
    expect(rulesFact.order[0]).toBe("starter-fund");
    expect(rulesFact.accountsThatFitHowTheyWork).toContain("SEP IRA");
    expect(rulesFact.highInterestAprPercent).toBe(8);
    expect(PLAN_SYSTEM_PROMPT).toContain("Follow the rules and limits the facts and get_rules give you");
    for (const domain of ["24,500", "7,500", "Roth 401(k)", "tax-advantaged accounts first", "6 months"]) expect(PLAN_SYSTEM_PROMPT).not.toContain(domain);
  });
});

describe("planView", () => {
  const stored: StoredFinancialPlan = {
    version: 1,
    ...answer({
      allocations: [
        { amountMonthly: 40, purpose: "protection:term-life", account: "a term life policy", why: "Covers your child." },
        { amountMonthly: 500, purpose: `goal:${GOAL_NEAR}`, account: "a high yield savings account", why: "On pace for 2028." },
        { amountMonthly: 300, purpose: "invest-rate", account: "your workplace retirement plan", why: "Keeps the match." },
        { amountMonthly: 900, purpose: "emergency-fund", account: "a high yield savings account", why: "Six months by autumn." },
        { amountMonthly: 100, purpose: "invest-rate", account: "a Roth IRA", why: "Tax free growth." },
        { amountMonthly: 200, purpose: `goal:${GOAL_FAR}`, account: "a savings account", why: "A goal since removed." },
      ],
    }),
    monthlyFreeCash: 2000,
    fingerprint: "f",
    model: "~anthropic/claude-opus-latest",
    writtenAt: NOW.toISOString(),
  };

  it("groups by purpose: stages in journey order, then goals, then protection, and drops a goal that is gone", () => {
    const journey = household().view;
    const view = planView(stored, new Map([[GOAL_NEAR, "Synthetic house fund"]]), journey);
    // The stage titles the journey shows for this household, figures and all.
    expect(view.groups.map((g) => [g.purpose, g.title, g.step, g.totalMonthly])).toEqual([
      ["emergency-fund", "Build a full emergency fund of $36,000", 4, 900],
      ["invest-rate", "Save and invest 18% of your income each month", 5, 400],
      [`goal:${GOAL_NEAR}`, "Synthetic house fund", null, 500],
      ["protection:term-life", "Get term life insurance", null, 40],
    ]);
    expect(view.groups[1].allocations.map((a) => a.account)).toEqual(["your workplace retirement plan", "a Roth IRA"]);
    expect(view.allocatedMonthly).toBe(1840);
    expect(view.monthlyFreeCash).toBe(2000);
    expect(view.timeline).toEqual(stored.timeline);
  });
});

describe("highInterestExtra", () => {
  it("is the plan's high-interest-debt money, or null when it has none", () => {
    const base = { version: 1 as const, summary: "s", timeline: [], monthlyFreeCash: 900, fingerprint: "f", model: "m", writtenAt: NOW.toISOString() };
    expect(highInterestExtra({ ...base, allocations: [
      { amountMonthly: 350, purpose: "high-interest-debt", account: "the card with the highest rate", why: "w" },
      { amountMonthly: 50, purpose: "high-interest-debt", account: "the store card", why: "w" },
      { amountMonthly: 100, purpose: "emergency-fund", account: "savings", why: "w" },
    ] })).toBe(400);
    expect(highInterestExtra({ ...base, allocations: [{ amountMonthly: 100, purpose: "emergency-fund", account: "savings", why: "w" }] })).toBeNull();
  });

  it("is all the money above the minimums, low-interest debt too: the one pool the projector pays highest rate first", () => {
    const base = { version: 1 as const, summary: "s", timeline: [], monthlyFreeCash: 900, fingerprint: "f", model: "m", writtenAt: NOW.toISOString() };
    expect(highInterestExtra({ ...base, allocations: [
      { amountMonthly: 300, purpose: "high-interest-debt", account: "the card", why: "w" },
      { amountMonthly: 150, purpose: "low-interest-debt", account: "the car loan", why: "w" },
    ] })).toBe(450);
  });
});

describe("new-goal purposes", () => {
  const storedPlan = (allocations: StoredFinancialPlan["allocations"]): StoredFinancialPlan => ({
    version: 1, summary: "s", allocations, timeline: [], monthlyFreeCash: 2900, fingerprint: "f", model: "m", writtenAt: NOW.toISOString(),
  });

  it("knows the kind and only the categories it allows", () => {
    expect(purposeKind("new-goal:home_purchase")).toBe("new-goal");
    expect(purposeKind("new-goal:retirement")).toBeNull();
    expect(purposeKind("new-goal:")).toBeNull();
  });

  it("keeps the goal's name, target and date through the clean-up", () => {
    const cleaned = cleanPlan({
      summary: "s",
      allocations: [{ amountMonthly: 1500.4, purpose: "new-goal:home_purchase", account: "a high yield savings account", why: "w", name: "House down payment", targetAmount: 120000, wantedBy: "2029-03" }],
      timeline: [],
    });
    expect(cleaned.allocations[0]).toMatchObject({ amountMonthly: 1500, name: "House down payment", targetAmount: 120000, wantedBy: "2029-03" });
  });

  it("groups a new goal under its own name, after the goals", () => {
    const journey = household().view;
    const plan = storedPlan([
      { amountMonthly: 1500, purpose: "new-goal:home_purchase", account: "A high yield savings account", why: "w", name: "House down payment", targetAmount: 120000, wantedBy: "2029-03" },
      { amountMonthly: 700, purpose: "emergency-fund", account: "A savings account", why: "w" },
    ]);
    const view = planView(plan, new Map(), journey);
    expect(view.groups.map((g) => [g.kind, g.title])).toEqual([
      ["stage", journey.stages.find((s) => s.key === "emergency-fund")!.title],
      ["new-goal", "House down payment"],
    ]);
    expect(view.groups[0]).toMatchObject({ newGoal: null });
    expect(view.groups[1]).toMatchObject({ newGoal: { category: "home_purchase", targetAmount: 120000, wantedBy: "2029-03" } });
    expect(view.allocatedMonthly).toBe(2200);
  });

  it("drops a new goal with no name", () => {
    const view = planView(storedPlan([{ amountMonthly: 100, purpose: "new-goal:car", account: "A", why: "w" }]), new Map(), household().view);
    expect(view.groups).toEqual([]);
  });
});

// ── Schema 3: phases (slice 7b) ─────────────────────────────────────────────

describe("checkPlanV3", () => {
  // Stage 4 (emergency fund), $900 left each month, $5,000 cash. Synthetic.
  const { ctx, view } = household();
  const payload = buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW });
  const check = planCheckContext(payload, null, ctx);
  const efTarget = view.stages.find((s) => s.key === "emergency-fund")!.target!;
  const phase = (over: Partial<PlanAnswerV3["phases"][number]> = {}): PlanAnswerV3["phases"][number] => ({
    title: "Build the cushion",
    focus: "Cash first, so a surprise bill never goes on a card.",
    endsWhen: { kind: "stage-done", stage: "emergency-fund" },
    allocations: [
      { amountMonthly: 800, purpose: "emergency-fund", account: "A high yield savings account", why: "Fills the cushion." },
      { amountMonthly: 40, purpose: "protection:term-life", account: "A term life policy", why: "Covers the person who relies on your income." },
    ],
    ...over,
  });
  const later = (over: Partial<PlanAnswerV3["phases"][number]> = {}) =>
    phase({
      title: "Invest and save for the house",
      focus: "With the cushion full, the money goes to investing and the house.",
      endsWhen: { kind: "ongoing" },
      allocations: [
        { amountMonthly: 500, purpose: "invest-rate", account: "A Roth IRA", why: "Builds retirement savings." },
        { amountMonthly: 300, purpose: `goal:${GOAL_NEAR}`, account: "A high yield savings account", why: "Saves for the house." },
      ],
      ...over,
    });
  const steps = [
    { purpose: "emergency-fund", title: "Move money to savings", detail: "Set up an automatic transfer." },
    { purpose: "protection:term-life", title: "Get a term life quote", detail: "Compare two or three quotes." },
    { purpose: "protection:trust", title: "Ask about a trust", detail: "A lawyer can say if you need one." },
    { purpose: "protection:beneficiaries", title: "Name your beneficiaries", detail: "Check each account." },
    { purpose: "protection:disability-insurance", title: "Check your disability cover", detail: "See what your employer offers." },
    { purpose: "protection:health-insurance", title: "Check your health cover", detail: "Make sure everyone is on it." },
  ];
  const v3 = (over: Partial<PlanAnswerV3> = {}): PlanAnswerV3 => ({
    summary: "The plan fills the emergency fund first. Then it invests and saves for the house.",
    goalPriority: [
      { key: `goal:${GOAL_NEAR}`, why: "It has a date." },
      { key: `goal:${GOAL_FAR}`, why: "It has no date." },
    ],
    phases: [phase(), later()],
    nowSteps: steps,
    ...over,
  });
  const err = (a: PlanAnswerV3) => {
    const r = checkPlanV3(a, check);
    return "error" in r ? r.error : null;
  };

  it("passes a clean plan and dates its phases by code", () => {
    const r = checkPlanV3(v3(), check);
    if ("error" in r) throw new Error(r.error);
    const months = Math.ceil((efTarget - 5000) / 800);
    expect(r.phases.map((p) => [p.startsMonth, p.freeCash])).toEqual([["2026-11", 900], [r.phases[0]!.endsMonth, 900]]);
    expect(r.phases[0]!.endIndex).toBe(months);
    expect(r.phases[1]!.endsMonth).toBeNull();
  });

  it("takes at most 5 phases", () => {
    const six = Array.from({ length: 6 }, () => later());
    expect(err(v3({ phases: six }))).toBe("The plan has 6 phases. Use at most 5.");
  });

  it("makes the last phase run on, so the plan never stops after its last condition (live run 2, 2026-11-28)", () => {
    expect(err(v3({ phases: [phase()] }))).toBe(
      'The last phase must be { "kind": "ongoing" }: the plan runs on after phase 1 ends. Add a last phase that is "ongoing", or make phase 1 "ongoing".',
    );
  });

  it("lets only the last phase run on, and every end name a real stage or goal", () => {
    expect(err(v3({ phases: [later(), later()] }))).toBe('Only the last phase may be "ongoing". Phase 1 is "ongoing" and is not the last.');
    expect(err(v3({ phases: [phase({ endsWhen: { kind: "stage-done", stage: "debt" as never } }), later()] }))).toBe(
      'Phase 1 ends on stage "debt", which is not a stage key. Use a key from journey.stages.',
    );
    expect(err(v3({ phases: [phase({ endsWhen: { kind: "goal-reached", goal: "goal:nope" } }), later()] }))).toBe(
      "Phase 1 ends when goal:nope is reached, which is not one of their goals or a new goal the plan funds.",
    );
  });

  it("keeps the phases in journey order, never on a stage already done", () => {
    expect(err(v3({ phases: [phase({ endsWhen: { kind: "stage-done", stage: "starter-fund" } }), later()] }))).toBe(
      "Phase 1 ends on starter-fund, which is already done.",
    );
    const backwards = [
      phase({ endsWhen: { kind: "stage-done", stage: "invest-rate" } }),
      later({ endsWhen: { kind: "stage-done", stage: "emergency-fund" } }),
      later(),
    ];
    expect(err(v3({ phases: backwards }))).toBe(
      "Phase 2 ends on emergency-fund, which comes before invest-rate where phase 1 ends. Put the phases in journey order.",
    );
  });

  it("checks phase 1 as this month's split", () => {
    const over = phase({ allocations: [{ amountMonthly: 1000, purpose: "emergency-fund", account: "A savings account", why: "w." }] });
    expect(err(v3({ phases: [over, later()] }))).toMatch(/^Phase 1: The allocations add up to \$1000 a month, more than the \$900/);
    const none = phase({ allocations: [{ amountMonthly: 300, purpose: "protection:term-life", account: "A policy", why: "w." }] });
    expect(err(v3({ phases: [none, later()], nowSteps: steps.slice(1) }))).toBe(
      "Phase 1 puts nothing toward emergency-fund, the stage they are on (journey.currentStageKey). Give it money.",
    );
  });

  it("passes on the projector's reason when a phase never ends", () => {
    const stuck = phase({ endsWhen: { kind: "goal-reached", goal: `goal:${GOAL_NEAR}` } });
    expect(err(v3({ phases: [stuck, later()] }))).toBe(`Phase 1 ("Build the cushion") never ends within 40 years: it puts nothing toward goal:${GOAL_NEAR}.`);
  });

  it("funds in a later phase only what is open when it starts, within its money", () => {
    const again = later({ allocations: [{ amountMonthly: 300, purpose: "emergency-fund", account: "A savings account", why: "w." }] });
    expect(err(v3({ phases: [phase(), again] }))).toMatch(/^Phase 2 funds emergency-fund, which is already done by the time phase 2 starts\. Phase 2 may fund: /);
    const rich = later({ allocations: [{ amountMonthly: 1200, purpose: "invest-rate", account: "A Roth IRA", why: "w." }] });
    expect(err(v3({ phases: [phase(), rich] }))).toBe(
      "Phase 2 adds up to $1200 a month, more than the $900 it has (what is left each month plus the minimums of the debts paid off before it). Bring it to $900 or less.",
    );
  });

  it("makes every later phase fund the stage it starts on, so the journey and the current phase always agree", () => {
    // Phase 1 ends when the near goal is saved, while the emergency fund is still the stage: phase 2 must keep funding it.
    const goalFirst = phase({ endsWhen: { kind: "goal-reached", goal: `goal:${GOAL_NEAR}` }, allocations: [
      { amountMonthly: 500, purpose: "emergency-fund", account: "A savings account", why: "w." },
      { amountMonthly: 340, purpose: `goal:${GOAL_NEAR}`, account: "A savings account", why: "w." },
    ] });
    const r = checkPlanV3(v3({ phases: [goalFirst, later()] }), { ...check, goals: check.goals.map((g) => ({ ...g, wantedBy: "2027-06" })), inputs: { ...check.inputs, goals: check.inputs.goals.map((g) => ({ ...g, target: 3000 })) } });
    expect("error" in r && r.error).toBe("Phase 2 starts on emergency-fund, the stage they will be on then, and puts nothing toward it. Give it money.");
  });

  it("lists every goal once in goalPriority", () => {
    expect(err(v3({ goalPriority: [{ key: `goal:${GOAL_NEAR}`, why: "w." }] }))).toBe(
      `goalPriority must list each of these keys once: goal:${GOAL_NEAR}, goal:${GOAL_FAR}.`,
    );
  });

  it("gives every phase 1 allocation and every open protection item one step, at most 8", () => {
    expect(err(v3({ nowSteps: steps.filter((x) => x.purpose !== "protection:disability-insurance") }))).toBe(
      "nowSteps has no step for protection:disability-insurance. Every phase 1 allocation and every open protection item gets one step.",
    );
    expect(err(v3({ nowSteps: [...steps, { purpose: "invest-rate", title: "Open a Roth IRA", detail: "d." }] }))).toBe(
      "nowSteps has a step for invest-rate, which phase 1 does not fund and is not an open protection item.",
    );
    expect(err(v3({ nowSteps: [...steps, steps[0]!] }))).toBe("nowSteps has two steps for emergency-fund. Give each purpose one step.");
  });

  it("refuses a date in the model's words, since code dates every phase", () => {
    expect(err(v3({ summary: "The cushion is full by March 2031." }))).toBe(
      'These state a date: "The cushion is full by March 2031.". Code dates every phase, so write no month, year or date.',
    );
    expect(err(v3({ phases: [phase({ focus: "Done in 2031." }), later()] }))).toContain('"Done in 2031."');
  });

  it("allows a year code worked out, and refuses a goal promised by a year the plan misses (eval 2026-11-29)", () => {
    const toHouse = later({ endsWhen: { kind: "goal-reached", goal: `goal:${GOAL_NEAR}` } });
    const plan = v3({ phases: [phase(), toHouse, later({ allocations: [{ amountMonthly: 800, purpose: "invest-rate", account: "Your workplace retirement plan", why: "w." }] })] });
    const ok = checkPlanV3(plan, check);
    if ("error" in ok) throw new Error(ok.error);
    const reach = ok.phases[1]!.endsMonth!;
    expect(reach > "2028-06").toBe(true);
    const year = reach.slice(0, 4);
    expect(err({ ...plan, summary: "Your house fund is ready by 2028." })).toBe(
      `summary: it says 2028, but the plan reaches goal:${GOAL_NEAR} in ${year}, later than the 2028-06 they want it by. Say plainly that it comes later than they hoped, or change the amounts so it is reached in time.`,
    );
    // Saying both, the miss and the year code worked out, is fine.
    expect(err({ ...plan, summary: `Your house fund is ready in ${year}, later than the 2028 you hoped for.` })).toBeNull();
  });

  it("merges a repeated now-step before the check, without touching any amount", () => {
    const twice = v3({ nowSteps: [...steps, { ...steps[0]!, title: "Again" }] });
    const r = readPlanAnswerV3(JSON.stringify(twice), check);
    if ("error" in r) throw new Error(r.error);
    expect(r.answer.nowSteps.filter((n) => n.purpose === "emergency-fund")).toEqual([steps[0]]);
    expect(r.answer.phases).toEqual(twice.phases);
  });

  it("takes a multiple of spending only from code", () => {
    expect(err(v3({ summary: "Invest until you have 30 times your yearly spending." }))).toBe(
      "summary: it says 30 times their spending. The target is 25 times their yearly spending, as howPhasesEnd.investMultiple.describedAs says. Use those words, never a multiple of your own.",
    );
    expect(err(v3({ summary: "Invest until you have 25 times your yearly spending." }))).toBeNull();
  });

  it("takes the minimums on carried cards out of the money left each month, and frees them once a card is paid off (loop 3 fix)", () => {
    const carrying = household({ debtAccounts: [debt({ minimumPayment: 200, balance: 1000 })] });
    const p = buildPlanPayload({ ctx: carrying.ctx, view: carrying.view, readiness: null, protection, now: NOW });
    expect(p.monthlyFreeCash).toBe(700);
    expect(p.facts.cashFlow.leftAfterSpending).toBe(900);
    expect(p.facts.cashFlow.leftAfterCardMinimums).toBe(700);
    expect(projectionInputs(p, null, carrying.ctx).debts[0]!.freesMinimum).toBe(true);
    expect(basisFigures(carrying.ctx, carrying.view).freeCashMonthly).toBe(700);
  });

  it("moves idle cash onto a debt now, and the debt is paid off sooner (loop 3 fix)", () => {
    const flush = household({ cashTotal: 60_000, debtAccounts: [debt({ minimumPayment: 120, balance: 20_000 })] });
    const p = buildPlanPayload({ ctx: flush.ctx, view: flush.view, readiness: null, protection, now: NOW });
    const c = planCheckContext(p, null, flush.ctx);
    const free = p.monthlyFreeCash;
    const plan = (movedNow?: number) => v3({
      phases: [
        phase({ endsWhen: { kind: "stage-done", stage: "high-interest-debt" }, allocations: [{ amountMonthly: free, purpose: "high-interest-debt", account: "The card with the highest rate", why: "It charges the most.", ...(movedNow != null ? { movedNow } : {}) }] }),
        later({ allocations: [{ amountMonthly: free + 120, purpose: "invest-rate", account: "Your workplace retirement plan", why: "w." }] }),
      ],
      nowSteps: [{ purpose: "high-interest-debt", title: "Pay the card", detail: "Set it up." }, ...steps.filter((x) => x.purpose.startsWith("protection:"))],
    });
    const slow = checkPlanV3(plan(), c);
    const fast = checkPlanV3(plan(10_000), c);
    if ("error" in slow) throw new Error(slow.error);
    if ("error" in fast) throw new Error(fast.error);
    expect(fast.phases[0]!.endIndex!).toBeLessThan(slow.phases[0]!.endIndex!);
  });

  it("counts the card minimums they must pay in the gap (loop 2)", () => {
    // $150 left after spending, but a carried card's $200 minimum comes out of it: they are $50 short.
    const tight = household({ netMonthlySavings: 150, debtAccounts: [debt({ minimumPayment: 200 })] });
    const p = buildPlanPayload({ ctx: tight.ctx, view: tight.view, readiness: null, protection, now: NOW });
    expect(p.facts.cashFlow).toMatchObject({ cardMinimumsMonthly: 200, shortEachMonthWithCardMinimums: 50 });
    expect(planCheckContext(p, null, tight.ctx).spendingGap).toBe(true);
    expect(payload.facts.cashFlow.shortEachMonthWithCardMinimums).toBe(0);
    expect(check.spendingGap).toBe(false);
  });

  it("asks a household that spends more than it takes home for steps to close the gap", () => {
    const short = household({ netMonthlySavings: -300, stableMonthlyExpenses: 7_200 });
    const p = buildPlanPayload({ ctx: short.ctx, view: short.view, readiness: null, protection, now: NOW });
    const c = planCheckContext(p, null, short.ctx);
    const open = protection.filter((x) => !x.done).map((x) => ({ purpose: x.key, title: "Do it", detail: "d." }));
    const none = v3({ summary: "Nothing is left each month.", phases: [phase({ title: "Close the gap", endsWhen: { kind: "ongoing" }, allocations: [] })], nowSteps: open });
    const r = checkPlanV3(none, c);
    expect("error" in r && r.error).toBe(
      'They spend more than they take home. Add at least one nowSteps step with purpose "spending-gap": a concrete cut this month, naming the category or merchant and the amount from the spending data.',
    );
    const gap = { purpose: "spending-gap", title: "Cut dining out by $150 this month", detail: "Dining out was $334 last month." };
    expect(checkPlanV3({ ...none, nowSteps: [gap, ...open] }, c)).not.toHaveProperty("error");
    // A household with money left gets no such step.
    expect(err(v3({ nowSteps: [...steps, gap] }))).toBe("nowSteps has a step for spending-gap, which phase 1 does not fund and is not an open protection item.");
  });

  it("keeps each account type within its yearly contribution limit, and gives the limits as facts (loop 2)", () => {
    expect(payload.facts.contributionRoom).toMatchObject({ ira: { yearlyLimit: 7500, monthlyMax: 625 }, workplacePlan: { yearlyLimit: 24500 } });
    const big = later({ allocations: [
      { amountMonthly: 700, purpose: "invest-rate", account: "A Roth IRA", why: "Builds retirement savings." },
      { amountMonthly: 100, purpose: `goal:${GOAL_NEAR}`, account: "A high yield savings account", why: "Saves for the house." },
    ] });
    expect(err(v3({ phases: [phase(), big] }))).toBe(
      "Phase 2 puts $700 a month into an IRA, more than the $625 a month its yearly limit of $7,500 allows (facts.contributionRoom). Put the rest in the next account in line: more into the workplace plan while it has room, then a taxable brokerage account.",
    );
    // A self-employed plan (SEP IRA, solo 401(k)) has its own, larger limits: not checked here.
    const sep = later({ allocations: [{ amountMonthly: 800, purpose: "invest-rate", account: "A SEP IRA", why: "Builds retirement savings." }] });
    expect(err(v3({ phases: [phase(), sep] }))).toBeNull();
  });

  it("never calls a target what they have (loop 2: a target read as invested)", () => {
    const target = payload.howPhasesEnd.investMultiple.target!;
    const t = `$${target.toLocaleString("en-US")}`;
    expect(err(v3({ summary: `You already have ${t} invested.` }))).toBe(
      `summary: it calls ${t} what they have now, but ${t} is a target. They have $${payload.howPhasesEnd.investMultiple.investedNow.toLocaleString("en-US")} invested now (howPhasesEnd.investMultiple.investedNow).`,
    );
    expect(err(v3({ summary: `Invest until you have ${t}.` }))).toBeNull();
    // Loop 2 false alarms: a sentence with both what they have and a target, each named right.
    const cash = payload.howPhasesEnd.cashOnHand.toLocaleString("en-US");
    expect(err(v3({ summary: `Your $${cash} in cash grows toward ${t}, and you have $${cash} now.` }))).toBeNull();
    expect(err(v3({ summary: `You have $${cash} left over, and the cushion needs ${t}.` }))).toBeNull();
  });

  it("refuses a length of time code did not work out (loop 2: \"in about two months\" for a three month phase)", () => {
    const r = checkPlanV3(v3(), check);
    if ("error" in r) throw new Error(r.error);
    const months = r.phases[0]!.endIndex!;
    expect(err(v3({ phases: [phase({ focus: `The cushion is full in ${months + 7} months.` }), later()] }))).toBe(
      `phases[0].focus: it says ${months + 7} months, which is not how long any phase runs. Code dates the phases: say how long only as a phase runs (${r.phases.map((p) => p.endIndex == null ? null : p.endIndex - p.startIndex).filter((n) => n != null).join(", ")} months).`,
    );
    expect(err(v3({ phases: [phase({ focus: `The cushion is full in ${months} months.` }), later()] }))).toBeNull();
    expect(err(v3({ phases: [phase({ focus: "Save 6 months of spending first." }), later()] }))).toBeNull();
  });

  it("keeps a Roth IRA to households under its income limit, and says what to use instead (loop 3)", () => {
    const rich = household({ annualIncome: 300_000, monthlyIncome: 25_000, filingStatus: "single" });
    const p = buildPlanPayload({ ctx: rich.ctx, view: rich.view, readiness: null, protection, now: NOW });
    expect(p.facts.contributionRoom.ira.roth).toMatch(/^over the income limit/);
    const c = planCheckContext(p, null, rich.ctx);
    const into = (account: string) => checkPlanV3(v3({ phases: [phase(), later({ allocations: [{ amountMonthly: 500, purpose: "invest-rate", account, why: "w." }, { amountMonthly: 300, purpose: `goal:${GOAL_NEAR}`, account: "A savings account", why: "w." }] })] }), c);
    const roth = into("A Roth IRA");
    expect("error" in roth && roth.error).toBe(
      "Phase 2 puts money into a Roth IRA, but their income is over the Roth IRA limit (facts.contributionRoom.ira.roth). Use a traditional IRA, or a backdoor Roth IRA (a traditional IRA contribution moved into a Roth), and say which.",
    );
    expect(into("A backdoor Roth IRA")).not.toHaveProperty("error");
    expect(into("A traditional IRA")).not.toHaveProperty("error");
    // Under the limit, or with no filing status on file, a Roth IRA is fine.
    expect(payload.facts.contributionRoom.ira.roth).toBe("allowed");
  });

  it("names the target only as the basis it is checked on has it (loop 3: a target from before the corrections)", () => {
    expect(err(v3({ summary: "Invest until you have $1,000,000, which is 25 times your yearly spending." }))).toBe(
      `summary: it names $1,000,000 with the target, but on the money this plan is checked on the target is ${payload.howPhasesEnd.investMultiple.describedAs}. Use those figures.`,
    );
    expect(err(v3({ summary: `Invest until you have ${payload.howPhasesEnd.investMultiple.describedAs}.` }))).toBeNull();
    // Loop 3 false alarms: other figures in the same sentence are not the target.
    const im = payload.howPhasesEnd.investMultiple.describedAs;
    expect(err(v3({ summary: `The plan puts the $900 you have left each month into investing until you reach ${im}, plus the $900 freed later.` }))).toBeNull();
  });

  it("checks every target figure against the targets on the basis the plan is checked on (loop 4 fix)", () => {
    const ef = view.stages.find((x) => x.key === "emergency-fund")!.target!;
    const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
    expect(err(v3({ summary: `Save until your cushion reaches ${usd(ef + 2500)}. Then invest.` }))).toBe(
      `summary: it names ${usd(ef + 2500)} as a target, but no target on the money this plan is checked on is ${usd(ef + 2500)}. The targets are ${[...new Set(check.figures!.targets)].map((x) => usd(x)).join(", ")}.`,
    );
    expect(err(v3({ summary: `Save until your cushion reaches ${usd(ef)}. Then invest.` }))).toBeNull();
    expect(err(v3({ summary: "Put $800 a month toward your cushion until it is full." }))).toBeNull();
  });

  it("moves idle cash into a goal now, within the cash above the emergency fund, and dates the goal with it (loop 3)", () => {
    const flush = household({ cashTotal: 60_000 });
    const p = buildPlanPayload({ ctx: flush.ctx, view: flush.view, readiness: null, protection, now: NOW });
    const c = planCheckContext(p, null, flush.ctx);
    const spare = 60_000 - flush.view.stages.find((x) => x.key === "emergency-fund")!.target!;
    const toHouse = (movedNow?: number) => v3({
      phases: [
        phase({ endsWhen: { kind: "goal-reached", goal: `goal:${GOAL_NEAR}` }, allocations: [
          { amountMonthly: 400, purpose: "invest-rate", account: "Your workplace retirement plan", why: "Keeps investing." },
          { amountMonthly: 500, purpose: `goal:${GOAL_NEAR}`, account: "A high yield savings account", why: "Saves for the house.", ...(movedNow != null ? { movedNow } : {}) },
        ] }),
        later({ allocations: [{ amountMonthly: 900, purpose: "invest-rate", account: "Your workplace retirement plan", why: "w." }] }),
      ],
      nowSteps: [{ purpose: "invest-rate", title: "Raise your contribution", detail: "In your benefits portal." }, { purpose: `goal:${GOAL_NEAR}`, title: "Save for the house", detail: "Set up a transfer." }, ...steps.filter((x) => x.purpose.startsWith("protection:"))],
    });
    const without = checkPlanV3(toHouse(), c);
    const withLump = checkPlanV3(toHouse(10_000), c);
    if ("error" in without) throw new Error(without.error);
    if ("error" in withLump) throw new Error(withLump.error);
    expect(withLump.phases[0]!.endIndex!).toBeLessThan(without.phases[0]!.endIndex!);
    const tooMuch = checkPlanV3(toHouse(spare + 1000), c);
    expect("error" in tooMuch && tooMuch.error).toBe(
      `Phase 1 moves $${(spare + 1000).toLocaleString("en-US")} of cash now (movedNow), more than the $${spare.toLocaleString("en-US")} of cash above the emergency fund target. Move at most $${spare.toLocaleString("en-US")}.`,
    );
  });

  it("fills in what code can without a model call: a missing protection step, investing filed under a done step (loop 3)", () => {
    // Missing protection step: code adds the checklist's own step.
    const r = readPlanAnswerV3(JSON.stringify(v3({ nowSteps: steps.filter((x) => x.purpose !== "protection:trust") })), check);
    if ("error" in r) throw new Error(r.error);
    expect(r.answer.nowSteps.find((n) => n.purpose === "protection:trust")).toEqual({ purpose: "protection:trust", title: "Set up a trust", detail: "Passes what you own on without probate." });
    // invest-rate is reached when its turn comes, so a later phase keeps investing under invest-multiple: code moves the same amount there.
    const saver = household({ netSavingsRate: 30 });
    const p = buildPlanPayload({ ctx: saver.ctx, view: saver.view, readiness: null, protection, now: NOW });
    const c = planCheckContext(p, null, saver.ctx);
    const answer = v3({ phases: [phase(), later({ allocations: [{ amountMonthly: 900, purpose: "invest-rate", account: "Your workplace retirement plan", why: "Builds retirement savings." }] })] });
    const raw = checkPlanV3(answer, c);
    expect("error" in raw && raw.error).toMatch(/^Phase 2 funds invest-rate, which is already done/);
    const fixed = readPlanAnswerV3(JSON.stringify(answer), c);
    if ("error" in fixed) throw new Error(fixed.error);
    expect(fixed.answer.phases[1]!.allocations.map((a) => [a.purpose, a.amountMonthly])).toEqual([["invest-multiple", 900]]);
  });

  it("holds each piece of text to 4 sentences", () => {
    expect(err(v3({ summary: "One. Two. Three. Four. Five." }))).toBe('summary has 5 sentences. Write at most 4: join two of them or cut one. It starts "One. Two. Three. Four. Five.".');
    expect(err(v3({ phases: [phase({ focus: "One. Two. Three. Four. Five." }), later()] }))).toBe('phases[0].focus has 5 sentences. Write at most 4: join two of them or cut one. It starts "One. Two. Three. Four. Five.".');
  });

  it("reads a fenced JSON answer into the plan and its code-dated phases", () => {
    const read = readPlanAnswerV3("```json\n" + JSON.stringify(v3()) + "\n```", check);
    expect("answer" in read && read.phases.map((p) => p.startsMonth)[0]).toBe("2026-11");
    expect(readPlanAnswerV3("no plan today", check)).toEqual({ error: expect.stringContaining("JSON") });
    expect(readPlanAnswerV3(JSON.stringify({ summary: "x" }), check)).toEqual({ error: expect.stringContaining("phases") });
  });

  it("puts each phase's money to work: no more than max($100, 5%) unassigned (owner run, 2026-11-29)", () => {
    const thin = phase({ allocations: [{ amountMonthly: 600, purpose: "emergency-fund", account: "A high yield savings account", why: "Fills the cushion." }] });
    expect(err(v3({ phases: [thin, later()], nowSteps: [steps[0]!, ...steps.slice(1)] }))).toBe(
      "Phase 1 leaves $300 a month of the $900 it has unassigned. Put it to work in this phase: at most $100 may stay unassigned.",
    );
    const idle = later({ allocations: [{ amountMonthly: 500, purpose: "invest-rate", account: "A Roth IRA", why: "Builds retirement savings." }] });
    expect(err(v3({ phases: [phase(), idle] }))).toBe(
      "Phase 2 leaves $400 a month of the $900 it has unassigned. Put it to work in this phase: at most $100 may stay unassigned.",
    );
  });

  it("sends back model text that says stage, a numbered step or a purpose key (owner, 2026-11-29)", () => {
    expect(err(v3({ phases: [phase({ focus: "This stage fills your cushion." }), later()] }))).toBe(
      'phases[0].focus: it says "stage", which the household will not know. Name the thing itself in plain words, such as "your emergency savings", "paying off your 24.99% card" or "investing for retirement".',
    );
    expect(err(v3({ phases: [phase({ title: "Step 4: the cushion" }), later()] }))).toMatch(/^phases\[0\]\.title: it says "Step 4"/);
    expect(err(v3({ summary: "First emergency-fund, then invest-rate." }))).toMatch(/^summary: it says "emergency-fund"/);
  });

  it("keeps investing going once invest-rate is done, so a long debt phase cannot stop it (owner run, 2026-11-29)", () => {
    // invest-rate done, at a 15% target with nothing going into a workplace plan: the plan keeps 15% of gross pay investing, at most half a phase's money.
    const done = { ...check, inputs: { ...check.inputs, stages: check.inputs.stages.map((x) => (x.key === "invest-rate" ? { ...x, status: "done" as const } : x)), investRate: { ratePct: 16, targetPct: 15 }, contributionPct: 0 } };
    const cushion = phase({ allocations: [
      { amountMonthly: 860, purpose: "emergency-fund", account: "A high yield savings account", why: "Fills the cushion." },
      { amountMonthly: 40, purpose: "protection:term-life", account: "A term life policy", why: "Covers the person who relies on your income." },
    ] });
    const invest = later({ allocations: [
      { amountMonthly: 500, purpose: "invest-multiple", account: "A Roth IRA", why: "Builds retirement savings." },
      { amountMonthly: 300, purpose: `goal:${GOAL_NEAR}`, account: "A high yield savings account", why: "Saves for the house." },
    ] });
    const r = checkPlanV3(v3({ phases: [cushion, invest] }), done);
    expect("error" in r ? r.error : null).toBe(
      "Phase 1 puts $0 a month into retirement investing. invest-rate is done, so keep at least $450 a month going to retirement (invest-multiple, financial-independence) in every phase from here on.",
    );
    // With a workplace plan already at the target, nothing more is needed from the plan.
    const covered = checkPlanV3(v3({ phases: [cushion, invest] }), { ...done, inputs: { ...done.inputs, contributionPct: 15 } });
    expect("error" in covered ? covered.error : null).toBeNull();
  });
});

describe("checkPlanV3, from the first live run (2026-11-28)", () => {
  const { ctx, view } = household();
  const payload = buildPlanPayload({ ctx, view, readiness: null, protection: [], now: NOW });
  const check = planCheckContext(payload, null, ctx);
  const p1 = {
    title: "Build the cushion", focus: "Cash first.", endsWhen: { kind: "stage-done" as const, stage: "emergency-fund" },
    allocations: [
      { amountMonthly: 700, purpose: "emergency-fund", account: "A savings account", why: "Fills the cushion." },
      { amountMonthly: 200, purpose: "invest-rate", account: "A Roth IRA", why: "Keeps investing." },
    ],
  };
  const p2 = (purpose: string) => ({
    title: "Invest", focus: "Then invest.", endsWhen: { kind: "ongoing" as const },
    allocations: [{ amountMonthly: 900, purpose, account: "Your workplace retirement plan", why: "Builds retirement savings." }],
  });
  const answer = (over: Partial<PlanAnswerV3> = {}): PlanAnswerV3 => ({
    summary: "Cushion first, then invest.",
    goalPriority: [{ key: `goal:${GOAL_NEAR}`, why: "Dated." }, { key: `goal:${GOAL_FAR}`, why: "Not dated." }],
    phases: [p1, p2("invest-rate")],
    nowSteps: [
      { purpose: "emergency-fund", title: "Move money to savings", detail: "Set up a transfer." },
      { purpose: "invest-rate", title: "Keep investing", detail: "Leave it running." },
    ],
    ...over,
  });
  const err = (a: PlanAnswerV3, c = check) => {
    const r = checkPlanV3(a, c);
    return "error" in r ? r.error : null;
  };

  it("lets a contribution an earlier phase funds keep going after its stage is done", () => {
    // They save 11% against a 1% target: stage 5 passes as soon as the cushion is full.
    const low = { ...check, inputs: { ...check.inputs, investRate: { ratePct: 11, targetPct: 1 } } };
    const both = answer({ phases: [p1, { ...p2("invest-rate"), allocations: [...p2("invest-rate").allocations.map((a) => ({ ...a, amountMonthly: 600 })), { amountMonthly: 300, purpose: "invest-multiple", account: "A brokerage account", why: "Builds the pot." }] }] });
    const r = checkPlanV3(both, low);
    if ("error" in r) throw new Error(r.error);
    expect(r.phases[1]!.doneAtStart).toContain("invest-rate");
  });

  it("says a stage a later phase funds is already done by the time it starts", () => {
    expect(err(answer({ phases: [p1, p2("emergency-fund")] }))).toMatch(/^Phase 2 funds emergency-fund, which is already done by the time phase 2 starts\. Phase 2 may fund: /);
  });

  it("reads an amount as an amount, never a year", () => {
    expect(err(answer({ summary: "Put $2025 a month toward the cushion." }))).toBeNull();
    expect(err(answer({ summary: "The card takes 2025 a month until it is gone." }))).toBeNull();
    expect(err(answer({ summary: "It needs 1950 dollars more." }))).toBeNull();
    expect(err(answer({ summary: "The cushion is full in 2027." }))).toContain("These state a date");
  });

  it("lets the Default name the year one of their goals is wanted by", () => {
    const { ctx, view } = household();
    const p = buildPlanPayload({ ctx, view, readiness: null, protection: [], now: NOW });
    const withGoal = planCheckContext(p, null, ctx);
    expect(withGoal.givenYears!.has("2028")).toBe(true);
  });

  it("allows a year the household named, and refuses any other", () => {
    const given = { ...check, givenYears: new Set(["2028"]) };
    expect(err(answer({ summary: "The house comes in 2028, after the cushion." }), given)).toBeNull();
    expect(err(answer({ summary: "The cushion is full by 2027." }), given)).toContain("These state a date");
  });
});

describe("buildPlanPayload, when each phase can end", () => {
  it("says when each debt clears on its minimum alone, and when the median path reaches the invest-multiple target", () => {
    const { ctx, view } = household({ debtAccounts: [debt({ balance: 4800, apr: 7.5, minimumPayment: 96, type: "loan", subtype: "auto" })] });
    const readiness = { currentAge: 30, medianByAge: Array.from({ length: 40 }, (_, i) => 100_000 + i * 60_000) } as never;
    const p = buildPlanPayload({ ctx, view, readiness, protection: [], now: NOW });
    expect(p.howPhasesEnd.debtsPaidOffByMinimumsAlone).toEqual([{ kind: "auto", stage: "low-interest-debt", months: monthsToPayOff(4800, 96, 7.5) }]);
    const target = view.stages.find((s) => s.key === "invest-multiple")!.target!;
    expect(p.howPhasesEnd.investMultipleReachedInMonths).toBe(Math.ceil((target - 100_000) / 60_000) * 12);
  });
});

describe("projectionInputs, from the household's own figures", () => {
  it("dates a card with no rate as the Debt page does: the 21.99% stand-in, unrounded figures", () => {
    const card = debt({ balance: 6000.4, apr: null, minimumPayment: 150 });
    const { ctx, view } = household({ debtAccounts: [card], cashTotal: 5000.6 });
    const payload = buildPlanPayload({ ctx, view, readiness: null, protection: [], now: NOW });
    const inputs = projectionInputs(payload, null, ctx);
    expect(inputs.debts).toEqual([{ key: expect.stringMatching(/^debt:/), balance: 6000.4, apr: 21.99, minimumPayment: 150, stage: "high-interest-debt", freesMinimum: true }]);
    expect(inputs.cash).toBe(5000.6);
    // $150 minimum plus $300 extra: the projector's month is the Debt page's.
    const months = simulatePayoff([{ id: "c", balance: 6000.4, apr: 21.99, minPayment: 150 }], "avalanche", 300).months;
    const r = projectPhases(
      [{ title: "Card", endsWhen: { kind: "stage-done", stage: "high-interest-debt" }, allocations: [{ purpose: "high-interest-debt", amountMonthly: 300 }] }, { title: "Then", endsWhen: { kind: "ongoing" }, allocations: [] }],
      { ...inputs, stages: inputs.stages.map((x) => (x.key === "high-interest-debt" ? { ...x, status: "current" } : STAGE_KEYS_BEFORE_HI.includes(x.key) ? { ...x, status: "done" } : { ...x, status: "upcoming" })) },
    );
    if ("error" in r) throw new Error(r.error);
    expect(r.phases[0]!.endIndex).toBe(months);
  });

  it("frees every paid-off debt's minimum: a loan's from spending, a carried card's from the committed minimums (loop 3 fix)", () => {
    const { ctx, view } = household({ debtAccounts: [debt({ id: "c1" }), debt({ id: "l1", type: "loan", subtype: "auto", apr: 9, balance: 3000, minimumPayment: 120 })] });
    const inputs = projectionInputs(buildPlanPayload({ ctx, view, readiness: null, protection: [], now: NOW }), null, ctx);
    expect(inputs.debts.map((d) => d.freesMinimum)).toEqual([true, true]);
  });

  it("measures invest-rate exactly as the journey's stage 5 does", () => {
    for (const over of [{ netSavingsRate: 11 }, { netSavingsRate: 11, workplaceContributionPct: 6 }, { netSavingsRate: null }]) {
      const { ctx, view } = household(over as never);
      const inputs = projectionInputs(buildPlanPayload({ ctx, view, readiness: null, protection: [], now: NOW }), null, ctx);
      const stage = view.stages.find((x) => x.key === "invest-rate")!;
      expect(inputs.investRate).toEqual({ ratePct: stage.current, targetPct: stage.target });
    }
  });
});
const STAGE_KEYS_BEFORE_HI: string[] = ["starter-fund", "employer-match"];

describe("phaseAllowedPurposes", () => {
  it("unlocks a goal due within 3 years of the phase's start, not of today", () => {
    const { ctx, view } = household();
    const check = planCheckContext(buildPlanPayload({ ctx, view, readiness: null, protection: [], now: NOW }), null, ctx);
    const goals = [{ key: "goal:x", wantedBy: "2030-06" }];
    const at = (startsMonth: string) =>
      phaseAllowedPurposes({ startsMonth, stageAtStart: "emergency-fund", doneAtStart: ["starter-fund", "employer-match", "high-interest-debt"] } as never, { ...check, goals });
    // 3 stages done: a goal 3 years or less away from the phase's start unlocks, one further away waits for the fourth.
    expect(at("2027-07").has("goal:x")).toBe(true);
    expect(at("2026-11").has("goal:x")).toBe(false);
  });
});

describe("the prompt and payload say how invest-rate and freed minimums really work (review, 2026-11-28)", () => {
  it("states invest-rate as the journey measures it, and frees only loan minimums", () => {
    const { ctx, view } = household();
    const p = buildPlanPayload({ ctx, view, readiness: null, protection: [], now: NOW });
    const stage = view.stages.find((x) => x.key === "invest-rate")!;
    expect(p.howPhasesEnd.investRate).toEqual({ savesPercentOfGrossNow: stage.current, targetPercent: stage.target, reachedWhenItsTurnComes: (stage.current ?? -1) >= stage.target! });
    expect(p.howPhasesEnd.investRateWorks).toContain("moving money in the plan does not change it");
    expect(p.howPhasesEnd.laterPhaseMoney).toContain("minimum payments of debts paid off in earlier phases");
  });
});
