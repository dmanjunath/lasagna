import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The system plan writer: one frontier call through lib/llm.ts, the check, one
 * retry that shows the model its error, and on a second failure the previous
 * plan is kept. Everything around the call is stubbed, so nothing bills.
 */

const llmGenerateText = vi.fn();
vi.mock("../llm.js", () => ({ llmGenerateText: (...a: unknown[]) => llmGenerateText(...a) }));
vi.mock("../../agent/index.js", () => ({
  getModel: (level: string) => ({ modelId: `model-for-${level}` }) as never,
  getModelSlug: (level: string) => `slug-for-${level}`,
}));
vi.mock("../billing.js", () => ({ isTenantDisabled: async () => false }));
// The agent's suggestion items: none pending, and what a test says became of the ones a plan used.
let basisItems: Array<{ id: string; status: string; decidedAt: Date | null }> = [];
vi.mock("../plan-overlay.js", async (orig) => ({ ...(await orig<object>()), overlayItems: async () => [] }));
vi.mock("../plan-suggestions.js", async (orig) => ({ ...(await orig<object>()), itemsForBasisCheck: async () => basisItems }));
vi.mock("../pii-scrubber.js", async (orig) => ({ ...(await orig<object>()), buildAliasMap: async () => ({ forward: new Map(), reverse: new Map() }) }));
vi.mock("../db.js", () => ({
  db: {
    query: {
      users: {
        findFirst: async (q: unknown) => {
          ownerQuery = q as { orderBy?: unknown[] };
          return owner;
        },
      },
    },
  },
}));
let owner: { id: string } | undefined = { id: "00000000-0000-4000-8000-0000000000u1" };
let ownerQuery: { orderBy?: unknown[] } | null = null;

let journey: { ctx: PathContext; view: JourneyView } | null = null;
vi.mock("../journey-state.js", () => ({ readFixedJourney: async () => ({ ...journey!, updatedAt: new Date() }) }));
vi.mock("../../services/retirement-readiness.js", () => ({ buildPathReadiness: async () => null }));
const protectionFor = vi.fn(async () => [] as unknown[]);
vi.mock("../protection-state.js", () => ({ protectionFor: () => protectionFor() }));

let stored: StoredFinancialPlan | null = null;
const saveSystemPlan = vi.fn();
let claimable = true;
const claimPlanAttempt = vi.fn(async () => claimable);
const recordPlanOutcome = vi.fn(async (_tenantId: string, _written: boolean) => {});
// The Default's previous "In retirement" part, carried in its latest document.
let storedRetirement: unknown = null;
const systemRetirementPart = vi.fn(async (..._a: unknown[]) => retirementPart as unknown);
let retirementPart: unknown = { fingerprint: "r1" };
vi.mock("../scenario-retirement.js", async (orig) => ({ ...(await orig<object>()), systemRetirementPart: (...a: unknown[]) => systemRetirementPart(...a) }));
vi.mock("../action-keys.js", async (orig) => ({ ...(await orig<object>()), activeGoals: async () => [] }));
// What the plan document computed at the write, stored for history. Its own read is plan-inputs.ts.
let computed: unknown = { asOf: "x" };
vi.mock("../plan-inputs.js", () => ({ computedAt: async () => computed }));
// The row as stored, when a test stores schema 3. Otherwise the schema 2 document above.
let storedRaw: unknown = null;
const storedDocument = () => (stored ? { schema: 2, monthly: stored, retirement: storedRetirement } : null);
vi.mock("../financial-plan-store.js", () => ({
  readSystemLatest: async () => (stored ? { document: storedDocument(), stored: storedRaw ?? storedDocument() } : null),
  saveSystemPlan: (...a: unknown[]) => saveSystemPlan(...a),
  claimPlanAttempt: (...a: unknown[]) => claimPlanAttempt(...(a as [])),
  recordPlanOutcome: (tenantId: string, written: boolean) => recordPlanOutcome(tenantId, written),
}));

import { buildPathContextDefaults, type PathContext } from "../path-context.js";
import { evaluateJourney, type JourneyView } from "../journey-stages.js";
import type { StoredFinancialPlan } from "../financial-plan.js";
import { proposePlan, writeSystemPlanIfDue } from "../financial-plan-writer.js";
import { PgDialect } from "@lasagna/core";

const TENANT = "00000000-0000-4000-8000-0000000000t1";
const NOW = new Date("2026-11-26T17:30:00.000Z");

function onStage4(over: Partial<PathContext> = {}) {
  const ctx = buildPathContextDefaults({
    accountCount: 2,
    annualIncome: 96_000,
    monthlyIncome: 8_000,
    stableMonthlyExpenses: 6_500,
    monthlyExpenses: 6_500,
    monthlySurplus: 1_200,
    savingsRate: 19,
    // Take-home set equal to gross so the fixture keeps $1,500 a month to split.
    takeHomeMonthlyIncome: 8_000,
    takeHomeSource: "deposits",
    netMonthlySavings: 1_200,
    netSavingsRate: 19,
    cashTotal: 4_000,
    ...over,
  });
  return { ctx, view: evaluateJourney({ ctx, marks: { "employer-match": { markedAt: "2026-11-01T00:00:00.000Z" } }, investRatePct: 18 }) };
}

/** A schema 3 answer: the emergency fund at `amount` until it is full, then investing. */
const reply = (amount: number, later = 1200) => ({
  text: JSON.stringify({
    summary: "Finish the emergency fund first. Then invest.",
    goalPriority: [],
    phases: [
      {
        title: "Fill the emergency fund",
        focus: "A full cushion comes first.",
        endsWhen: { kind: "stage-done", stage: "emergency-fund" },
        allocations: [{ amountMonthly: amount, purpose: "emergency-fund", account: "a high yield savings account", why: "Six months of spending." }],
      },
      {
        title: "Invest",
        focus: "Then the money goes to investing.",
        endsWhen: { kind: "ongoing" },
        allocations: [{ amountMonthly: later, purpose: "invest-multiple", account: "a taxable brokerage account", why: "Builds retirement savings." }],
      },
    ],
    nowSteps: [{ purpose: "emergency-fund", title: "Set up a monthly transfer to savings", detail: "Have it go out the day after payday." }],
  }),
});

beforeEach(() => {
  llmGenerateText.mockReset();
  saveSystemPlan.mockReset();
  claimPlanAttempt.mockClear();
  recordPlanOutcome.mockClear();
  protectionFor.mockReset();
  protectionFor.mockImplementation(async () => []);
  claimable = true;
  stored = null;
  storedRaw = null;
  storedRetirement = null;
  retirementPart = { fingerprint: "r1" };
  systemRetirementPart.mockClear();
  computed = { asOf: "x" };
  owner = { id: "00000000-0000-4000-8000-0000000000u1" };
  journey = onStage4();
});

describe("writeSystemPlanIfDue", () => {
  it("writes the first plan with one frontier call, metered as financial-plan, and stores it for the owner", async () => {
    llmGenerateText.mockResolvedValueOnce(reply(1200));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("written");
    expect(llmGenerateText).toHaveBeenCalledTimes(1);
    const [anon, opts] = llmGenerateText.mock.calls[0];
    expect(anon).toMatchObject({ tenantId: TENANT, source: "financial-plan", descrubOutput: false });
    expect(opts.model).toEqual({ modelId: "model-for-frontier" });
    expect(opts.tools).toBeUndefined();
    const payload = JSON.parse(opts.messages[0].content);
    expect(payload.monthlyFreeCash).toBe(1200);
    expect(saveSystemPlan).toHaveBeenCalledWith(
      TENANT,
      owner!.id,
      {
        schema: 3,
        plan: expect.objectContaining({
          summary: "Finish the emergency fund first. Then invest.",
          monthlyFreeCash: 1200,
          model: "slug-for-frontier",
          writtenAt: NOW.toISOString(),
          goalPriority: [],
          phases: [
            expect.objectContaining({ key: "p1", startsMonth: "2026-11", freeCash: 1200, allocations: [expect.objectContaining({ amountMonthly: 1200, purpose: "emergency-fund" })] }),
            expect.objectContaining({ key: "p2", endsMonth: null, allocations: [expect.objectContaining({ amountMonthly: 1200, purpose: "invest-multiple" })] }),
          ],
          nowSteps: [expect.objectContaining({ key: "emergency-fund", purpose: "emergency-fund", amountMonthly: 1200, source: "allocation" })],
        }),
        retirement: { fingerprint: "r1" },
        dives: null,
        computed: { asOf: "x" },
      },
      "first",
      [],
    );
    expect(systemRetirementPart).toHaveBeenCalledWith(TENANT, owner!.id, null, expect.any(Array), 0);
  });

  it("dates every phase by code: phase 1 ends when the cushion is full, phase 2 starts that month", async () => {
    llmGenerateText.mockResolvedValueOnce(reply(1200));
    await writeSystemPlanIfDue(TENANT, Infinity, NOW);
    const [p1, p2] = saveSystemPlan.mock.calls[0][2].plan.phases;
    const target = journey!.view.stages.find((x) => x.key === "emergency-fund")!.target!;
    const months = Math.ceil((target - 4000) / 1200);
    const end = new Date(Date.UTC(2026, 10 + months, 1)).toISOString().slice(0, 7);
    expect(p1.endsMonth).toBe(end);
    expect(p2.startsMonth).toBe(end);
  });

  it("runs the Default's retirement on its saving time-weighted across the phases", async () => {
    journey = onStage4({ age: 40, retirementAge: 65 });
    llmGenerateText.mockResolvedValueOnce(reply(1200, 1200));
    await writeSystemPlanIfDue(TENANT, Infinity, NOW);
    const delta = systemRetirementPart.mock.calls[0][4] as number;
    // Phase 1 puts nothing into retirement, phase 2 puts $1,500 a month in for the rest of the 25 years.
    expect(delta).toBeGreaterThan(1000);
    expect(delta).toBeLessThan(1200);
  });

  it("stores the plan when the computed part cannot be read", async () => {
    computed = null;
    llmGenerateText.mockResolvedValueOnce(reply(1200));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("written");
    expect(saveSystemPlan.mock.calls[0][2].computed).toBeNull();
  });

  it("retries once with a phase check's own message", async () => {
    // Phase 2 funds the emergency fund, which is done by the time it starts.
    const bad = JSON.parse(reply(1200).text);
    bad.phases[1].allocations = [{ amountMonthly: 300, purpose: "emergency-fund", account: "a savings account", why: "More cushion." }];
    llmGenerateText.mockResolvedValueOnce({ text: JSON.stringify(bad) }).mockResolvedValueOnce(reply(1200));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("written");
    expect(llmGenerateText.mock.calls[1][1].messages[2].content).toContain("Phase 2 funds emergency-fund, which is already done by the time phase 2 starts.");
  });

  it("retries once, showing the model why its answer failed the check", async () => {
    llmGenerateText.mockResolvedValueOnce(reply(1900)).mockResolvedValueOnce(reply(1200));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("written");
    expect(llmGenerateText).toHaveBeenCalledTimes(2);
    const retry = llmGenerateText.mock.calls[1][1].messages;
    expect(retry).toHaveLength(3);
    expect(retry[1]).toMatchObject({ role: "assistant" });
    expect(retry[2].content).toContain("$1900");
    expect(retry[2].content).toContain("$1200");
    expect(saveSystemPlan.mock.calls[0][2].plan.phases[0].allocations[0].amountMonthly).toBe(1200);
  });

  it("keeps the previous plan when the retry fails the check too", async () => {
    llmGenerateText.mockResolvedValue(reply(1900));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("failed");
    expect(llmGenerateText).toHaveBeenCalledTimes(2);
    expect(saveSystemPlan).not.toHaveBeenCalled();
  });

  it("keeps the previous plan when the call itself fails, without a retry", async () => {
    llmGenerateText.mockRejectedValueOnce(new Error("provider down"));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("failed");
    expect(llmGenerateText).toHaveBeenCalledTimes(1);
    expect(saveSystemPlan).not.toHaveBeenCalled();
  });

  it("costs nothing when the stored plan is fresh", async () => {
    const { planFingerprint } = await import("../financial-plan.js");
    stored = {
      version: 1, summary: "s", allocations: [], timeline: [], monthlyFreeCash: 1500,
      fingerprint: planFingerprint(journey!.ctx), model: "m",
      writtenAt: new Date(NOW.getTime() - 60 * 60 * 1000).toISOString(),
    };
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("fresh");
    expect(claimPlanAttempt).not.toHaveBeenCalled();
    expect(llmGenerateText).not.toHaveBeenCalled();
  });

  describe("a decision since the agent's plan was written (7g decision 4)", () => {
    const usedPlan = async (writtenAt: Date) => {
      const { planFingerprint } = await import("../financial-plan.js");
      const fp = planFingerprint(journey!.ctx);
      stored = { version: 1, summary: "s", allocations: [], timeline: [], monthlyFreeCash: 1500, fingerprint: fp, model: "m", writtenAt: writtenAt.toISOString() };
      storedRaw = {
        schema: 3,
        plan: {
          summary: "s", goalPriority: [], nowSteps: [], monthlyFreeCash: 1500, fingerprint: fp, model: "m", writtenAt: writtenAt.toISOString(),
          phases: [{ key: "p1", title: "t", focus: "f", endsWhen: { kind: "ongoing" }, allocations: [], startsMonth: "2026-11", endsMonth: null, freeCash: 1500 }],
          usedSuggestions: ["i1"], usedObservations: [], suggestionsMode: "apply-then-tell",
        },
        retirement: null, dives: null, computed: null,
      };
    };
    const writtenAt = new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000);
    afterEach(() => {
      delete process.env.PLAN_WRITER_AGENT;
      basisItems = [];
    });

    it("a No on a suggestion the plan used makes it due", async () => {
      process.env.PLAN_WRITER_AGENT = "on";
      await usedPlan(writtenAt);
      basisItems = [{ id: "i1", status: "dismissed", decidedAt: new Date(NOW.getTime() - 60 * 60 * 1000) }];
      llmGenerateText.mockResolvedValueOnce({ ...reply(1200), toolCalls: [], usage: {}, costUsd: 0.01 });
      expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("written");
      expect(saveSystemPlan.mock.calls[0][3]).toBe("changed");
      expect(saveSystemPlan.mock.calls[0][2].plan).toMatchObject({ usedSuggestions: [], usedObservations: [], suggestionsMode: "apply-then-tell" });
    });

    it("a Yes on it does not, and with the agent off nothing is read", async () => {
      process.env.PLAN_WRITER_AGENT = "on";
      await usedPlan(writtenAt);
      basisItems = [{ id: "i1", status: "approved", decidedAt: new Date(NOW.getTime() - 60 * 60 * 1000) }];
      expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("fresh");
      delete process.env.PLAN_WRITER_AGENT;
      basisItems = [{ id: "i1", status: "dismissed", decidedAt: new Date(NOW.getTime() - 60 * 60 * 1000) }];
      expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("fresh");
      expect(llmGenerateText).not.toHaveBeenCalled();
    });
  });

  it("costs nothing for a plan written before slice 7c while its legacy fingerprint still holds", async () => {
    const { legacyPlanFingerprint } = await import("../financial-plan.js");
    stored = {
      version: 1, summary: "s", allocations: [], timeline: [], monthlyFreeCash: 1500,
      fingerprint: legacyPlanFingerprint(journey!.ctx, journey!.view), model: "m",
      writtenAt: new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    };
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("fresh");
    expect(llmGenerateText).not.toHaveBeenCalled();
  });

  describe("a phase that ends as planned advances with no model call (slice 7c)", () => {
    const mark = { markedAt: "2026-11-01T00:00:00.000Z" };
    const phase = (key: string, stage: string | null, purpose: string, amount: number) => ({
      key, title: `Phase ${key}`, focus: "f.", endsWhen: stage ? { kind: "stage-done", stage } : { kind: "ongoing" },
      startsMonth: "2026-11", endsMonth: stage ? "2027-03" : null, freeCash: 1500,
      allocations: [{ amountMonthly: amount, purpose, account: "a Roth IRA", why: "w." }],
    });
    const twoPhases = async (marks: Record<string, typeof mark>, first: [string, string] = ["emergency-fund", "emergency-fund"]) => {
      const { planFingerprint } = await import("../financial-plan.js");
      const { ctx } = onStage4();
      journey = { ctx, view: evaluateJourney({ ctx, marks: { "employer-match": mark, ...marks }, investRatePct: 18 }) };
      const writtenAt = new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString();
      stored = { version: 1, summary: "S.", allocations: [], timeline: [], monthlyFreeCash: 1500, fingerprint: planFingerprint(ctx), model: "m", writtenAt };
      storedRaw = {
        schema: 3,
        plan: { summary: "S.", goalPriority: [], nowSteps: [], monthlyFreeCash: 1500, fingerprint: planFingerprint(ctx), model: "m", writtenAt,
          phases: [phase("p1", first[0], first[1], 1500), phase("p2", null, "invest-multiple", 1500)] },
        retirement: null, dives: null, computed: null,
      };
    };

    it("is fresh when phase 1's stage is done and phase 2 funds the stage they are on now", async () => {
      await twoPhases({ "emergency-fund": mark });
      expect(journey!.view.currentStageKey).toBe("invest-multiple");
      expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("fresh");
      expect(llmGenerateText).not.toHaveBeenCalled();
    });

    it("is written as changed when the stage they are on is not what the phase they are in funds", async () => {
      // Phase 1 saw the cushion as full and funds investing, but the emergency fund is the stage they are on (a mark undone).
      await twoPhases({}, ["invest-rate", "invest-rate"]);
      expect(journey!.view.currentStageKey).toBe("emergency-fund");
      llmGenerateText.mockResolvedValueOnce(reply(1200));
      expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("written");
      expect(saveSystemPlan.mock.calls[0][3]).toBe("changed");
    });

    it("is due on a stage marked by hand past what the phase they are in funds", async () => {
      await twoPhases({ "emergency-fund": mark, "invest-multiple": mark });
      expect(journey!.view.currentStageKey).toBe("financial-independence");
      claimable = false;
      expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("taken");
    });
  });

  it("records a due rewrite with the same fingerprint as a monthly version, with its changes", async () => {
    const { planFingerprint } = await import("../financial-plan.js");
    stored = {
      version: 1, summary: "s", allocations: [{ amountMonthly: 900, purpose: "emergency-fund", account: "A", why: "w" }], timeline: [], monthlyFreeCash: 1500,
      fingerprint: planFingerprint(journey!.ctx), model: "m",
      writtenAt: new Date(NOW.getTime() - 40 * 24 * 60 * 60 * 1000).toISOString(),
    };
    storedRetirement = { fingerprint: "r0" };
    llmGenerateText.mockResolvedValueOnce(reply(1200));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("written");
    expect(systemRetirementPart).toHaveBeenCalledWith(TENANT, owner!.id, { fingerprint: "r0" }, expect.any(Array), 0);
    const [, , document, reason, changes] = saveSystemPlan.mock.calls[0];
    expect(reason).toBe("monthly");
    expect(document.retirement).toEqual({ fingerprint: "r1" });
    expect(changes).toEqual([`${journey!.view.stages.find((x) => x.key === "emergency-fund")!.title}: $1,200 a month, was $900`]);
  });

  it("records a rewrite after the fingerprint moved as a changed version", async () => {
    stored = {
      version: 1, summary: "s", allocations: [], timeline: [], monthlyFreeCash: 1500,
      fingerprint: "an older fingerprint", model: "m",
      writtenAt: new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    };
    llmGenerateText.mockResolvedValueOnce(reply(1200));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("written");
    expect(saveSystemPlan.mock.calls[0][3]).toBe("changed");
  });

  it("never builds the retirement part when the proposal failed", async () => {
    llmGenerateText.mockResolvedValue(reply(1900));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("failed");
    expect(systemRetirementPart).not.toHaveBeenCalled();
  });

  it("costs nothing when another run took the household", async () => {
    claimable = false;
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("taken");
    expect(llmGenerateText).not.toHaveBeenCalled();
  });

  it("claims nothing once the run's plan budget is spent", async () => {
    expect(await writeSystemPlanIfDue(TENANT, Date.now() - 1, NOW)).toBe("deferred");
    expect(claimPlanAttempt).not.toHaveBeenCalled();
  });

  it("takes the household's first owner, so a tenant with two owners always gets the same one", async () => {
    llmGenerateText.mockResolvedValueOnce(reply(1200));
    await writeSystemPlanIfDue(TENANT, Infinity, NOW);
    const order = (ownerQuery?.orderBy ?? []).map((o) => new PgDialect().sqlToQuery(o as never).sql);
    expect(order).toEqual(['"users"."created_at" asc']);
  });

  it("writes nothing with no owner, no accounts or no spending history", async () => {
    owner = undefined;
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("skipped");
    owner = { id: "00000000-0000-4000-8000-0000000000u1" };
    journey = onStage4({ accountCount: 0 });
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("skipped");
    journey = onStage4({ netMonthlySavings: null });
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("skipped");
    expect(llmGenerateText).not.toHaveBeenCalled();
  });
});

describe("the failure count behind the retry spacing (owner decision 2026-11-26)", () => {
  it("counts a write that failed, and clears the count on one that landed", async () => {
    llmGenerateText.mockResolvedValue(reply(1900));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("failed");
    expect(recordPlanOutcome).toHaveBeenCalledWith(TENANT, false);
    recordPlanOutcome.mockClear();
    llmGenerateText.mockReset();
    llmGenerateText.mockResolvedValueOnce(reply(1200));
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("written");
    expect(recordPlanOutcome).toHaveBeenCalledWith(TENANT, true);
  });

  it("counts a write that threw after the claim, and still throws", async () => {
    protectionFor.mockRejectedValueOnce(new Error("db down"));
    await expect(writeSystemPlanIfDue(TENANT, Infinity, NOW)).rejects.toThrow("db down");
    expect(recordPlanOutcome).toHaveBeenCalledWith(TENANT, false);
    expect(llmGenerateText).not.toHaveBeenCalled();
  });

  it("counts nothing when nothing was claimed", async () => {
    claimable = false;
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("taken");
    expect(await writeSystemPlanIfDue(TENANT, Date.now() - 1, NOW)).toBe("deferred");
    owner = undefined;
    expect(await writeSystemPlanIfDue(TENANT, Infinity, NOW)).toBe("skipped");
    expect(recordPlanOutcome).not.toHaveBeenCalled();
  });
});

describe("proposePlan with a caller's prompt and reader (scenario writes)", () => {
  const payload = { monthlyFreeCash: 1500, allowedPurposes: ["emergency-fund"] };

  it("sends the caller's system prompt and source and returns what the reader made of the text", async () => {
    llmGenerateText.mockResolvedValueOnce({ text: "T1" });
    const got = await proposePlan(TENANT, payload, { system: "SYS", source: "scenario", read: (t) => ({ answer: { ok: t } }) });
    expect(got).toEqual({ answer: { ok: "T1" }, model: "slug-for-frontier" });
    const [anon, opts] = llmGenerateText.mock.calls[0];
    expect(anon).toMatchObject({ tenantId: TENANT, source: "scenario" });
    expect(opts.system).toBe("SYS");
  });

  it("with PLAN_WRITER_AGENT unset makes one call with no tools", async () => {
    delete process.env.PLAN_WRITER_AGENT;
    llmGenerateText.mockResolvedValueOnce({ text: "T1" });
    await proposePlan(TENANT, payload, { system: "SYS", source: "scenario", read: (t) => ({ answer: { ok: t } }), agent: { tools: { tenantId: TENANT, userId: "u", ...onStage4(), readiness: null, now: NOW } } });
    expect(llmGenerateText).toHaveBeenCalledTimes(1);
    expect(llmGenerateText.mock.calls[0][1].tools).toBeUndefined();
  });

  it("with PLAN_WRITER_AGENT on runs the agent with the addendum, and the reader sees the tools' figures", async () => {
    process.env.PLAN_WRITER_AGENT = "on";
    try {
      llmGenerateText
        .mockResolvedValueOnce({ text: "", toolCalls: [{ toolCallId: "1", toolName: "get_journey", input: {} }], usage: {}, costUsd: 0.01 })
        .mockResolvedValueOnce({ text: "T2", toolCalls: [], usage: {}, costUsd: 0.01 });
      let seen: ReadonlySet<number> | undefined;
      const got = await proposePlan(TENANT, payload, {
        system: "SYS",
        source: "financial-plan",
        read: (t, run) => ((seen = run?.figures), { answer: { ok: t } }),
        agent: { tools: { tenantId: TENANT, userId: "u", ...onStage4(), readiness: null, now: NOW } },
      });
      expect(got?.answer).toEqual({ ok: "T2" });
      expect(llmGenerateText).toHaveBeenCalledTimes(2);
      const first = llmGenerateText.mock.calls[0][1];
      // The base reads ran before the first step, and their results are in the first message.
      const reads = first.messages[1].content[1].text as string;
      for (const name of ["list_categories", "get_accounts_basis", "get_debts_with_payoff", "get_properties"]) expect(reads).toContain(`"${name}"`);
      expect(first.messages[0].content).toContain("SYS");
      expect(first.messages[0].content).toContain("read-only tools");
      expect(Object.keys(first.tools)).toContain("find_transactions");
      // get_journey returned cash on hand of $4,000.
      expect(seen?.has(4000)).toBe(true);
    } finally {
      delete process.env.PLAN_WRITER_AGENT;
    }
  });

  it("retries once with the reader's error, then gives up", async () => {
    llmGenerateText.mockResolvedValue({ text: "bad" });
    const got = await proposePlan(TENANT, payload, { system: "SYS", source: "scenario", read: () => ({ error: "E" }) });
    expect(got).toBeNull();
    expect(llmGenerateText).toHaveBeenCalledTimes(2);
    expect(llmGenerateText.mock.calls[1][1].messages[2].content).toContain("That answer cannot be used. E");
  });
});
