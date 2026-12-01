import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Actions belong to a stage of the fixed journey.
 *
 *  1. A key the model invented, adapted, or carried over from the old
 *     personalised path is dropped to NO stage. The action itself is kept.
 *  2. The model is shown the 8 stages, their keys and the stage the household
 *     is on, and when the invest-rate stage is current and measured from
 *     savings, it is told to add the "make sure X% is invested" action.
 */

// ── The model, and everything the engine reaches for around it ───────────────

const llmGenerateObject = vi.fn();
vi.mock("../llm.js", () => ({
  llmGenerateObject: (...args: unknown[]) => llmGenerateObject(...args),
}));
vi.mock("../../agent/index.js", () => ({
  getModel: () => ({}) as never,
  getModelSlug: () => "~anthropic/claude-sonnet-latest",
}));
vi.mock("../activity.js", () => ({ logLlmUsage: vi.fn(), actualLlmCostUsd: () => undefined }));
vi.mock("../billing.js", () => ({ isTenantDisabled: async () => false }));
vi.mock("../pii-scrubber.js", () => ({
  buildAliasMap: async () => ({ forward: new Map(), reverse: new Map() }),
  scrub: (x: unknown) => x,
  descrub: (x: unknown) => x,
  descrubObject: (x: unknown) => x,
}));
vi.mock("../account-balances.js", () => ({
  excludedTxnAccountIds: async () => [] as string[],
  fetchAccountsWithBalances: async () => [] as unknown[],
}));
vi.mock("../goal-progress.js", () => ({
  buildGoalAccountMap: () => new Map(),
  resolveGoalAmount: () => ({ amount: 0 }),
}));
vi.mock("../profile-resolver.js", () => ({
  readHouseholdProfile: async () => null,
  readOwnerPersonalProfile: async () => null,
  resolveProfile: () => ({
    annualIncome: null,
    filingStatus: null,
    stateOfResidence: null,
    riskTolerance: null,
    retirementAge: null,
    employerMatchPercent: null,
    age: null,
  }),
}));

/** The journey this tenant is on, set per test. Null: it could not be read. */
let journey: JourneyView | null = null;
vi.mock("../journey-state.js", () => ({
  readFixedJourneyForTenant: async () => (journey ? { ctx: {}, view: journey, userId: "u" } : null),
}));
/** The seeds the household's plan gives today (action-seeds.ts), set per test. Empty: no plan written yet. */
let seeds: ActionSeed[] = [];
vi.mock("../plan-inputs.js", () => ({ readActionSeeds: async () => seeds }));
let liveGoals: Array<{ id: string; name: string; deadline: Date | null }> = [];
vi.mock("../action-keys.js", async (orig) => ({ ...(await orig<typeof import("../action-keys.js")>()), activeGoals: async () => liveGoals }));

// ── A database that answers, without being one ──────────────────────────────
//
// Every read the engine makes is a drizzle chain ending in an array, and all of
// them tolerate an empty one. The single exception is the accounts read, which
// decides whether there is a household to analyse at all, so that is the only
// table this stands anything up for.

const inserted: Record<string, unknown>[] = [];

function rowsFor(table: unknown): unknown[] {
  return table === accounts
    ? [
        {
          name: "Everyday checking",
          type: "depository",
          subtype: "checking",
          metadata: null,
          accountId: "00000000-0000-4000-8000-000000000001",
          excludeFromNetWorth: false,
          invertBalance: false,
        },
      ]
    : [];
}

function selectChain() {
  let table: unknown = null;
  const self: Record<string, unknown> = {
    from: (t: unknown) => {
      table = t;
      return self;
    },
    innerJoin: () => self,
    leftJoin: () => self,
    where: () => self,
    orderBy: () => self,
    groupBy: () => self,
    limit: () => self,
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
      Promise.resolve(rowsFor(table)).then(res, rej),
  };
  return self;
}

function settled() {
  const self: Record<string, unknown> = {
    where: () => self,
    onConflictDoUpdate: () => self,
    returning: () => Promise.resolve([]),
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
      Promise.resolve([]).then(res, rej),
  };
  return self;
}

vi.mock("../db.js", () => ({
  db: {
    select: () => selectChain(),
    query: { goalAccounts: { findMany: async () => [] } },
    delete: () => settled(),
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        // Only the actions themselves; the profile bookkeeping row is noise.
        if ("pathStepKey" in row) inserted.push(row);
        void table;
        return settled();
      },
    }),
  },
}));

import { accounts } from "@lasagna/core";
import { generateInsights, planSeedsBlock } from "../insights-engine.js";
import type { ActionSeed } from "../action-seeds.js";
import { buildPathContextDefaults } from "../path-context.js";
import { INVEST_RATE_ENOUGH, evaluateJourney, type JourneyView } from "../journey-stages.js";

const MARK = { markedAt: "2026-11-01T00:00:00.000Z" };
/** A household standing on the given stage: cash decides stage 4, the savings rate stage 5. */
function journeyOn(stage: "emergency-fund" | "invest-rate"): JourneyView {
  return evaluateJourney({
    ctx: buildPathContextDefaults({
      accountCount: 2,
      cashTotal: stage === "emergency-fund" ? 5000 : 30_000,
      annualIncome: 96_000,
      monthlyIncome: 8000,
      stableMonthlyExpenses: 4000,
      savingsRate: 10,
    }),
    marks: { "employer-match": MARK },
    investRatePct: 18,
  });
}

/** What the model hands back, before anything is validated. */
function modelReturns(items: Array<Record<string, unknown>>) {
  llmGenerateObject.mockResolvedValue({
    object: { insights: items },
    usage: { inputTokens: 900, outputTokens: 400 },
  });
}

function action(title: string, pathStepKey?: string) {
  return {
    category: "debt",
    urgency: "high",
    type: "debt",
    title,
    description: "Because the numbers say so.",
    impact: "Save $340/yr",
    impactColor: "green",
    chatPrompt: "Tell me more",
    ...(pathStepKey === undefined ? {} : { pathStepKey }),
  };
}

const TENANT = "00000000-0000-4000-8000-0000000000aa";

beforeEach(() => {
  inserted.length = 0;
  llmGenerateObject.mockReset();
  journey = journeyOn("emergency-fund");
  liveGoals = [];
  seeds = [];
});

const prompt = () => String(llmGenerateObject.mock.calls[0][1].prompt);

describe("attaching an action to the stage it serves", () => {
  it("stores a fixed stage key", async () => {
    modelReturns([action("Pay down your card", "high-interest-debt")]);
    expect(await generateInsights(TENANT)).toBe(1);
    expect(inserted[0].pathStepKey).toBe("high-interest-debt");
  });

  it("lands an action with no stage, and still shows it", async () => {
    modelReturns([action("Dispute the charge you did not make", "none")]);
    expect(await generateInsights(TENANT)).toBe(1);
    expect(inserted[0].pathStepKey).toBeNull();
  });

  it("drops an old, invented or adapted key rather than persisting it", async () => {
    modelReturns([
      action("Top up the buffer", "stabilize"),
      action("Pay off the yacht", "debt:99999999-9999-4999-8999-999999999999"),
      action("Build the fund", "Emergency-Fund"),
    ]);
    expect(await generateInsights(TENANT)).toBe(3);
    expect(inserted.map((r) => r.pathStepKey)).toEqual([null, null, null]);
    expect(inserted.map((r) => r.title)).toEqual(["Top up the buffer", "Pay off the yacht", "Build the fund"]);
  });

  it("still links to stage keys when the journey could not be read", async () => {
    journey = null;
    modelReturns([action("Move $200 into savings", "starter-fund")]);
    expect(await generateInsights(TENANT)).toBe(1);
    expect(inserted[0].pathStepKey).toBe("starter-fund");
    expect(prompt()).toContain('"key":"starter-fund"');
    expect(prompt()).not.toContain("currentStageKey");
  });

  it("shows the model the 8 stages and the one they are on", async () => {
    modelReturns([action("Move $500 into savings", "emergency-fund")]);
    await generateInsights(TENANT);
    expect(prompt()).toContain("financial journey");
    expect(prompt()).toContain('"key":"invest-multiple"');
    expect(prompt()).toContain('"step":8');
    expect(prompt()).toContain('currentStageKey: "emergency-fund"');
    expect(prompt()).not.toContain("make sure 18%");
  });

  it("asks for the invested-share action when the rate is measured from savings", async () => {
    journey = journeyOn("invest-rate");
    modelReturns([action("Invest 18% of your pay", "invest-rate")]);
    await generateInsights(TENANT);
    expect(prompt()).toContain('currentStageKey: "invest-rate"');
    expect(prompt()).toContain("make sure 18% of their income is being invested");
  });

  it("tells the model they already save enough, and never to ask for the floor rate, when the target is at the solver's floor and met", async () => {
    // Synthetic: the retirement target is reached at the solver's 1% floor, and they save 10%.
    const base = evaluateJourney({
      ctx: buildPathContextDefaults({ accountCount: 2, cashTotal: 30_000, annualIncome: 96_000, monthlyIncome: 8000, stableMonthlyExpenses: 4000, netSavingsRate: 10 }),
      marks: { "employer-match": MARK },
      investRatePct: 1,
    });
    // Even with stage 5 held current (an unmeasurable household), the rate is not asked for.
    journey = { ...base, currentStageKey: "invest-rate", rateSource: "savings" };
    modelReturns([action("Keep saving", "invest-rate")]);
    await generateInsights(TENANT);
    expect(prompt()).toContain(`${INVEST_RATE_ENOUGH}.`);
    expect(prompt()).toContain('Do not ask them to save or invest 1% of their income');
    expect(prompt()).not.toContain("make sure 1% of their income");
    expect(prompt()).toContain("Keep saving at your current rate");
  });

  it("leaves the invested-share action out when the rate includes their workplace plan contribution", async () => {
    journey = { ...journeyOn("invest-rate"), rateSource: "investments" };
    modelReturns([action("Invest 18% of your pay", "invest-rate")]);
    await generateInsights(TENANT);
    expect(prompt()).toContain('currentStageKey: "invest-rate"');
    expect(prompt()).not.toContain("make sure 18%");
  });
});

describe("actions stay on the stage the household is on", () => {
  it("drops an action for a stage after the current one, and keeps the current and earlier ones", async () => {
    // On the emergency fund (stage 4): paying down a mortgage is stage 7.
    modelReturns([
      action("Pay down your rental mortgage", "low-interest-debt"),
      action("Invest until you have 25 times your spending", "invest-multiple"),
      action("Move $500 into savings", "emergency-fund"),
      action("Pay down your card", "high-interest-debt"),
    ]);
    expect(await generateInsights(TENANT)).toBe(2);
    expect(inserted.map((r) => r.pathStepKey)).toEqual(["emergency-fund", "high-interest-debt"]);
  });

  it("keeps a later stage the plan puts money toward now", async () => {
    seeds = SEEDS;
    modelReturns([action("Put $400 a month into your workplace plan", "invest-rate"), action("Pay down your mortgage", "low-interest-debt")]);
    await generateInsights(TENANT);
    const written = inserted.filter((r) => r.generatedBy === "ai");
    expect(written.map((r) => r.pathStepKey)).toEqual(["invest-rate"]);
  });

  it("tells the model to write nothing for a later stage", async () => {
    modelReturns([action("Move $500 into savings", "emergency-fund")]);
    await generateInsights(TENANT);
    expect(prompt()).toContain("Write no action for a stage after the current one");
  });
});

const GOAL = "00000000-0000-4000-8000-0000000000a1";
const seed = (id: string, key: string, rank: number, over: Partial<ActionSeed> = {}): ActionSeed => ({
  id, key, rank, title: `Step for ${id}`, detail: `Why ${id}.`, amountMonthly: null, account: null, ...over,
});
const SEEDS: ActionSeed[] = [
  seed("emergency-fund", "emergency-fund", -5, { title: "Set up a $900 monthly transfer to savings", amountMonthly: 900, account: "a high yield savings account" }),
  seed("invest-rate", "invest-rate", -4, { amountMonthly: 400, account: "your workplace retirement plan" }),
  seed(`goal:${GOAL}`, `goal:${GOAL}`, -3, { amountMonthly: 300, account: "a high yield savings account" }),
  seed("protection:term-life", "protection:term-life", -2),
  seed("gap:card:c1", "high-interest-debt", -1, { title: "Tell us if the card carries a balance" }),
];
const meta = (r: Record<string, unknown>) => r.metadata as { seed?: string; seedRank?: number } | null;

describe("planSeedsBlock", () => {
  it("says nothing with no seeds, so actions behave as before", () => {
    expect(planSeedsBlock([], journeyOn("emergency-fund"), new Map())).toBe("");
  });

  it("lists every seed with its id, key, amount and account, names the goal, and asks for one action per seed", () => {
    const block = planSeedsBlock(SEEDS, journeyOn("emergency-fund"), new Map([[GOAL, "House fund"]]));
    expect(block).toContain('"id":"gap:card:c1","key":"high-interest-debt"');
    expect(block).toContain(`"key":"goal:${GOAL}"`);
    expect(block).toContain('"goal":"House fund"');
    expect(block).toContain('"monthly":900,"account":"a high yield savings account"');
    expect(block).toContain('exactly one action for each seed');
    expect(block).toContain('"seed" set to the seed\'s "id"');
    expect(block).toContain('key "emergency-fund" must, done together, be enough to finish that stage');
  });
});

describe("actions written from the plan's seeds", () => {
  it("stores the seed an action names, with its rank, and keeps goal and protection keys", async () => {
    seeds = SEEDS;
    // Due within 3 years, so it unlocks on the emergency-fund stage.
    liveGoals = [{ id: GOAL, name: "House fund", deadline: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000) }];
    modelReturns([
      { ...action("Move $900 a month into savings", "emergency-fund"), seed: "emergency-fund" },
      { ...action("Put $400 a month into your workplace plan", "invest-rate"), seed: "invest-rate" },
      { ...action("Put $300 a month toward the house fund", `goal:${GOAL}`), seed: `goal:${GOAL}` },
      { ...action("Get a term life quote", "protection:term-life"), seed: "protection:term-life" },
      { ...action("Say whether the card carries a balance", "high-interest-debt"), seed: "gap:card:c1" },
    ]);
    expect(await generateInsights(TENANT)).toBe(5);
    expect(prompt()).toContain("Here is what their financial plan asks of them now");
    expect(inserted.map((r) => [r.pathStepKey, meta(r)?.seed, meta(r)?.seedRank])).toEqual([
      ["emergency-fund", "emergency-fund", -5],
      ["invest-rate", "invest-rate", -4],
      [`goal:${GOAL}`, `goal:${GOAL}`, -3],
      ["protection:term-life", "protection:term-life", -2],
      ["high-interest-debt", "gap:card:c1", -1],
    ]);
    expect(inserted.every((r) => r.generatedBy === "ai")).toBe(true);
  });

  it("writes an uncovered seed itself, from the step's words, and nothing for a covered one", async () => {
    seeds = SEEDS.slice(0, 1).concat(SEEDS.slice(3, 4));
    modelReturns([{ ...action("Move $900 a month into savings", "emergency-fund"), seed: "emergency-fund" }]);
    expect(await generateInsights(TENANT)).toBe(2);
    expect(inserted).toHaveLength(2);
    expect(inserted[1]).toMatchObject({
      pathStepKey: "protection:term-life",
      title: "Step for protection:term-life",
      description: "Why protection:term-life.",
      generatedBy: "system",
      metadata: { seed: "protection:term-life", seedRank: -2 },
    });
  });

  it("keeps a second action for the same seed on the list, with no seed", async () => {
    seeds = SEEDS.slice(0, 1);
    modelReturns([
      { ...action("Move $900 a month into savings", "emergency-fund"), seed: "emergency-fund" },
      { ...action("Open a high yield savings account", "emergency-fund"), seed: "emergency-fund" },
    ]);
    expect(await generateInsights(TENANT)).toBe(2);
    expect(inserted.map((r) => meta(r)?.seed ?? null)).toEqual(["emergency-fund", null]);
  });

  it("gives an action with no seed the first uncovered seed of its key", async () => {
    seeds = [seed("high-interest-debt", "high-interest-debt", -2), seed("gap:card:c1", "high-interest-debt", -1)];
    journey = journeyOn("emergency-fund");
    modelReturns([action("Pay $500 a month on the card", "high-interest-debt"), action("Check the card's balance", "high-interest-debt")]);
    expect(await generateInsights(TENANT)).toBe(2);
    expect(inserted.map((r) => meta(r)?.seed)).toEqual(["high-interest-debt", "gap:card:c1"]);
  });

  it("refuses a seed id the action's key does not match, and seeds it by its key instead", async () => {
    seeds = SEEDS.slice(0, 2);
    modelReturns([{ ...action("Move $900 a month into savings", "emergency-fund"), seed: "invest-rate" }]);
    await generateInsights(TENANT);
    expect(meta(inserted[0])?.seed).toBe("emergency-fund");
    expect(inserted[1]).toMatchObject({ generatedBy: "system", metadata: { seed: "invest-rate" } });
  });

  it("says nothing of a plan with no seeds, writes no fallback, and drops goal keys it was not given", async () => {
    modelReturns([action("Put money toward a goal", `goal:${GOAL}`)]);
    expect(await generateInsights(TENANT)).toBe(1);
    expect(prompt()).not.toContain("Here is what their financial plan asks of them now");
    expect(inserted[0].pathStepKey).toBeNull();
  });

  it("leaves out a seed for a goal that has not unlocked on their stage, and writes no fallback for it", async () => {
    seeds = SEEDS.slice(2, 3);
    // No deadline: unlocks only once the emergency fund is done.
    liveGoals = [{ id: GOAL, name: "House fund", deadline: null }];
    modelReturns([]);
    expect(await generateInsights(TENANT)).toBe(0);
    expect(prompt()).not.toContain(`goal:${GOAL}`);
  });

  it("still asks for the invested-share action when the plan exists", async () => {
    seeds = SEEDS;
    journey = journeyOn("invest-rate");
    modelReturns([action("Invest 18% of your pay", "invest-rate")]);
    await generateInsights(TENANT);
    expect(prompt()).toContain("make sure 18% of their income is being invested");
    expect(prompt()).toContain("Here is what their financial plan asks of them now");
  });
});
