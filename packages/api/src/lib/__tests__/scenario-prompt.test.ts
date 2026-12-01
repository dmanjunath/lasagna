import { describe, it, expect } from "vitest";
import { buildPathContextDefaults } from "../path-context.js";
import { evaluateJourney } from "../journey-stages.js";
import { protectionChecklist } from "../protection.js";
import { NEW_GOAL_CATEGORIES, type StoredFinancialPlan } from "../financial-plan.js";
import { buildPlanPayload, PLAN_SYSTEM_PROMPT, planCheckContext } from "../financial-plan-prompt.js";
import { NEW_GOAL_EXAMPLE, SCENARIO_SYSTEM_PROMPT, buildScenarioPayload, readScenarioAnswer, startingPlanOf, type StartingPlan } from "../scenario-prompt.js";

const NOW = new Date("2026-11-26T17:30:00.000Z");

function base() {
  const ctx = buildPathContextDefaults({
    accountCount: 3,
    annualIncome: 96_000,
    monthlyIncome: 8_000,
    stableMonthlyExpenses: 6_000,
    monthlyExpenses: 6_000,
    takeHomeMonthlyIncome: 6_900,
    takeHomeSource: "deposits",
    netMonthlySavings: 900,
    cashTotal: 5_000,
    employerMatchPct: 4,
  });
  // The match ticked, so the household stands on the emergency fund.
  const view = evaluateJourney({ ctx, marks: { "employer-match": { markedAt: "2026-11-01T00:00:00.000Z" } }, investRatePct: 18 });
  const protection = protectionChecklist({ dependentCount: 0, netWorth: 50_000, hasInvestmentAccount: true }, new Set());
  return buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW });
}
const baseCtx = buildPathContextDefaults({ accountCount: 3, annualIncome: 96_000, monthlyIncome: 8_000, stableMonthlyExpenses: 6_000, monthlyExpenses: 6_000, takeHomeMonthlyIncome: 6_900, takeHomeSource: "deposits", netMonthlySavings: 900, cashTotal: 5_000, employerMatchPct: 4 });

const stored: StoredFinancialPlan = {
  version: 1,
  summary: "Build the emergency fund first.",
  allocations: [{ amountMonthly: 500, purpose: "emergency-fund", account: "A savings account", why: "Six months of spending." }],
  timeline: [{ when: "May 2027", milestone: "The emergency fund is full." }],
  monthlyFreeCash: 900,
  fingerprint: "f",
  model: "m",
  writtenAt: "2026-11-01T00:00:00.000Z",
};

const scenario = "We buy a synthetic house in 2028";
const starting: StartingPlan = startingPlanOf(stored, "emergency-fund");

describe("buildScenarioPayload", () => {
  it("keeps the base payload and adds new-goal purposes and the scenario block", () => {
    const b = base();
    const p = buildScenarioPayload(b, { scenario, feedback: null, startingFrom: starting, startingAssumptions: null, currentRetirementAge: 62 });
    for (const key of Object.keys(b)) expect(p).toHaveProperty(key);
    expect(p.allowedPurposes).toEqual([...b.allowedPurposes, ...NEW_GOAL_CATEGORIES.map((c) => `new-goal:${c}`)]);
    expect(NEW_GOAL_CATEGORIES).toHaveLength(9);
    expect(p.scenario).toEqual({
      describedByUser: scenario,
      feedbackOnLastVersion: "none",
      startingFrom: {
        summary: stored.summary,
        goalPriority: [],
        phases: [{ title: "", focus: "", endsWhen: { kind: "stage-done", stage: "emergency-fund" }, allocations: stored.allocations }],
        nowSteps: [],
      },
      startingRetirement: { retirementAge: 62, monthlySpendInRetirement: "as today", includeSocialSecurity: true },
    });
  });

  it("carries the feedback and the base version's retirement assumptions", () => {
    const p = buildScenarioPayload(base(), {
      scenario,
      feedback: "Push it to 2029",
      startingFrom: starting,
      startingAssumptions: { retirementAge: 58, monthlySpend: 6000 },
      currentRetirementAge: 62,
    });
    expect(p.scenario.feedbackOnLastVersion).toBe("Push it to 2029");
    expect(p.scenario.startingRetirement).toEqual({ retirementAge: 58, monthlySpendInRetirement: 6000, includeSocialSecurity: true });
  });

  it("says nothing yet when there is no plan to start from", () => {
    const p = buildScenarioPayload(base(), { scenario, feedback: null, startingFrom: null, startingAssumptions: null, currentRetirementAge: 62 });
    expect(p.scenario.startingFrom).toBe("nothing yet");
  });
});

// Schema 3 answers (slice 7b), checked against the scenario payload above.
const payload = buildScenarioPayload(base(), { scenario, feedback: null, startingFrom: starting, startingAssumptions: null, currentRetirementAge: 62 });
const check = planCheckContext(payload, null, baseCtx, { newGoals: true });
const house = { purpose: "new-goal:home_purchase", account: "a high yield savings account", why: "The down payment.", name: "House down payment", targetAmount: 120000, wantedBy: "2029-03" };
const steps = ["emergency-fund", "new-goal:home_purchase", "protection:will", "protection:beneficiaries", "protection:disability-insurance", "protection:health-insurance"].map(
  (purpose) => ({ purpose, title: "Do this", detail: "Like this." }),
);

function answerJson(over: Record<string, unknown> = {}, allocations?: unknown[]): string {
  return JSON.stringify({
    summary: "Save for the house while the emergency fund finishes.",
    goalPriority: [{ key: "new-goal:home_purchase", why: "It is the scenario." }],
    phases: [
      {
        title: "Cushion and house",
        focus: "Both at once.",
        endsWhen: { kind: "stage-done", stage: "emergency-fund" },
        allocations: allocations ?? [{ ...house, amountMonthly: 300 }, { amountMonthly: 500, purpose: "emergency-fund", account: "a savings account", why: "Six months of spending." }],
      },
      { title: "The house", focus: "Most of it to the house.", endsWhen: { kind: "ongoing" }, allocations: [{ ...house, amountMonthly: 700 }, { amountMonthly: 100, purpose: "invest-rate", account: "a Roth IRA", why: "Keeps investing." }] },
    ],
    nowSteps: steps,
    retirement: { retirementAge: 60 },
    title: "What if we buy a house in 2029 — a longer title that goes on past the sixty character limit",
    ...over,
  });
}

describe("readScenarioAnswer", () => {
  it("returns a valid answer cleaned, with the title cut to 60 characters and free of dashes, and its phases dated", () => {
    const r = readScenarioAnswer(answerJson(), check, 38);
    if (!("answer" in r)) throw new Error(r.error);
    expect(r.answer.title!.length).toBeLessThanOrEqual(60);
    expect(r.answer.title).toMatch(/^What if we buy a house in 2029, a longer/);
    expect(r.answer.title).not.toMatch(/[—–]/);
    expect(r.answer.retirement).toEqual({ retirementAge: 60 });
    expect(r.answer.phases[0]!.allocations[0]).toMatchObject({ purpose: "new-goal:home_purchase", name: "House down payment", targetAmount: 120000, wantedBy: "2029-03" });
    expect(r.phases.map((p) => p.startsMonth)[0]).toBe("2026-11");
  });

  const errorOf = (text: string, age: number | null = 38) => {
    const r = readScenarioAnswer(text, check, age);
    return "error" in r ? r.error : null;
  };
  it("refuses a new-goal allocation without a name", () => {
    expect(errorOf(answerJson({}, [{ amountMonthly: 500, purpose: "emergency-fund", account: "a", why: "w." }, { amountMonthly: 100, purpose: "new-goal:car", account: "a savings account", why: "w." }]))).toContain(
      "Every new-goal allocation needs a name",
    );
  });

  it("refuses two names on one new-goal purpose, across phases too", () => {
    const renamed = answerJson({
      phases: [
        JSON.parse(answerJson()).phases[0],
        { title: "The house", focus: "f.", endsWhen: { kind: "ongoing" }, allocations: [{ ...house, name: "A bigger house", amountMonthly: 800 }] },
      ],
    });
    expect(errorOf(renamed)).toContain("is one goal");
  });

  it("refuses a retirement age that is not after their age now, or out of range", () => {
    expect(errorOf(answerJson({ retirement: { retirementAge: 37 } }))).toContain("retirementAge must be after their age now");
    expect(errorOf(answerJson({ retirement: { retirementAge: 81 } }))).toContain("between 30 and 80");
  });

  it("refuses a monthly spend in retirement of 0", () => {
    expect(errorOf(answerJson({ retirement: { monthlySpendInRetirement: 0 } }))).toContain("monthlySpendInRetirement");
  });

  it("refuses a new goal's date that is not YYYY-MM, or a negative target", () => {
    const goal = (over: Record<string, unknown>) => [{ amountMonthly: 500, purpose: "emergency-fund", account: "a", why: "w." }, { ...house, amountMonthly: 300, ...over }];
    expect(errorOf(answerJson({}, goal({ wantedBy: "March 2029" })))).toContain("wantedBy");
    expect(errorOf(answerJson({}, goal({ wantedBy: "2029-13" })))).toContain("wantedBy");
    expect(errorOf(answerJson({}, goal({ targetAmount: -5 })))).toContain("targetAmount");
  });

  it("refuses a summary or a phase that states the odds or how long the money lasts", () => {
    expect(errorOf(answerJson({ summary: "Your odds of retiring rise to 85%." }))).toContain("odds");
    expect(errorOf(answerJson({ summary: "This plan raises your success rate." }))).toContain("odds");
    expect(errorOf(answerJson({ summary: "The money lasts to age 92." }))).toContain("odds");
    const focus = JSON.parse(answerJson()).phases;
    focus[1].focus = "Savings run out at 88.";
    expect(errorOf(answerJson({ phases: focus }))).toContain("odds");
    expect(errorOf(answerJson({ summary: "Save for the house first, then keep investing." }))).toBeNull();
    expect(errorOf(answerJson({ summary: "The emergency fund lasts 12 months, and the card balance runs out after the cushion is full." }))).toBeNull();
  });

  it("lets the summary name the year the scenario itself names, and no other", () => {
    expect(errorOf(answerJson({ summary: "The house comes in 2028, as the scenario says." }))).toBeNull();
    expect(errorOf(answerJson({ summary: "The cushion is full in 2027." }))).toContain("These state a date");
  });

  it("keeps the plan check's errors", () => {
    expect(errorOf(answerJson({}, [{ amountMonthly: 3000, purpose: "emergency-fund", account: "a savings account", why: "w." }]))).toContain("more than the $900");
    expect(errorOf(answerJson({}, [{ amountMonthly: 100, purpose: "debt:nope", account: "a", why: "w." }]))).toContain("not in allowedPurposes");
  });
});

describe("SCENARIO_SYSTEM_PROMPT", () => {
  it("is the plan prompt plus the scenario rules", () => {
    expect(SCENARIO_SYSTEM_PROMPT.startsWith(PLAN_SYSTEM_PROMPT)).toBe(true);
    expect(SCENARIO_SYSTEM_PROMPT).toContain("new-goal:<category>");
    expect(SCENARIO_SYSTEM_PROMPT).toContain('"retirement"');
    expect(SCENARIO_SYSTEM_PROMPT).toContain("What if");
  });
});

describe("the new-goal example in the prompt", () => {
  it("is in the prompt word for word, names the goal, and passes the check", () => {
    expect(SCENARIO_SYSTEM_PROMPT).toContain(JSON.stringify(NEW_GOAL_EXAMPLE));
    expect(NEW_GOAL_EXAMPLE.name.length).toBeGreaterThan(0);
    const phases = [{ title: "The house", focus: "f.", endsWhen: { kind: "ongoing" }, allocations: [NEW_GOAL_EXAMPLE, { amountMonthly: 100, purpose: "emergency-fund", account: "a", why: "w." }] }];
    const rich = planCheckContext({ ...payload, monthlyFreeCash: 1600 }, null, baseCtx, { newGoals: true });
    const text = JSON.stringify({ summary: "s.", goalPriority: [{ key: NEW_GOAL_EXAMPLE.purpose, why: "w." }], phases, nowSteps: steps });
    expect(readScenarioAnswer(text, { ...rich, freeCash: 1600 }, 38)).toHaveProperty("answer");
  });

  it("says a new-goal allocation without a name is refused, before the model answers", () => {
    expect(SCENARIO_SYSTEM_PROMPT).toMatch(/Every new-goal allocation must have "name"/);
  });
});
