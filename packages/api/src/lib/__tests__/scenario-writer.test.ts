import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * One user scenario write, end to end, with everything around it stubbed so
 * nothing bills and no DB is touched: the plan call (through lib/llm.ts), the
 * retirement part, the store and the push. Synthetic names and figures only.
 */

const llmGenerateText = vi.fn();
vi.mock("../llm.js", () => ({ llmGenerateText: (...a: unknown[]) => llmGenerateText(...a) }));
vi.mock("../../agent/index.js", () => ({
  getModel: (level: string) => ({ modelId: `model-for-${level}` }) as never,
  getModelSlug: (level: string) => `slug-for-${level}`,
}));
vi.mock("../billing.js", () => ({ isTenantDisabled: async () => false }));
vi.mock("../db.js", () => ({ db: {} }));

let journey: { ctx: PathContext; view: JourneyView } | null = null;
vi.mock("../journey-state.js", () => ({ readFixedJourney: async () => ({ ...journey!, updatedAt: new Date() }) }));
vi.mock("../../services/retirement-readiness.js", () => ({ buildPathReadiness: async () => null }));
vi.mock("../protection-state.js", () => ({ protectionFor: async () => [] }));
// A scrubber that applies the map it is given, so a test sees which map was used.
vi.mock("../pii-scrubber.js", async (orig) => {
  const real = await orig<typeof import("../pii-scrubber.js")>();
  type Map2 = { forward: Map<string, string>; reverse: Map<string, string> };
  const swap = (x: unknown, pairs: Array<[string, string]>): unknown =>
    typeof x === "string"
      ? pairs.reduce((t, [a, b]) => t.split(a).join(b), x)
      : Array.isArray(x)
        ? x.map((v) => swap(v, pairs))
        : x && typeof x === "object"
          ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, swap(v, pairs)]))
          : x;
  return {
    withoutMasks: real.withoutMasks,
    // The real one, over the fake scrub below (it calls scrub through the module, which this mock replaces in the writer only).
    scrubPersonWords: real.scrubPersonWords,
    // "2028" is an account mask here: the full map would strip it from any text.
    buildAliasMap: async () => ({ forward: new Map([["Priya", "[PERSON_1]"], ["2028", ""]]), reverse: new Map([["[PERSON_1]", "Priya"]]) }),
    scrub: (x: unknown, map: Map2) => swap(x, [...map.forward]),
    descrubObject: (x: unknown, map: Map2) => swap(x, [...map.reverse]),
  };
});

const store = {
  readVersion: vi.fn(),
  readScenarioIdentity: vi.fn(),
  finishVersion: vi.fn(async (..._a: unknown[]) => true),
  failVersion: vi.fn(async (..._a: unknown[]) => {}),
  renameScenario: vi.fn(async (..._a: unknown[]) => {}),
};
vi.mock("../scenario-store.js", () => ({
  readVersion: (...a: unknown[]) => store.readVersion(...a),
  readScenarioIdentity: (...a: unknown[]) => store.readScenarioIdentity(...a),
  finishVersion: (...a: unknown[]) => store.finishVersion(...a),
  failVersion: (...a: unknown[]) => store.failVersion(...a),
  renameScenario: (...a: unknown[]) => store.renameScenario(...a),
}));
let defaultDoc: ScenarioDocument | null = null;
let defaultStored: unknown = null;
vi.mock("../financial-plan-store.js", () => ({ readSystemDocument: async () => defaultDoc, readSystemStored: async () => defaultStored ?? defaultDoc }));
const buildRetirementPart = vi.fn();
const reusableRetirementPart = vi.fn();
vi.mock("../scenario-retirement.js", async (orig) => ({
  ...(await orig<object>()),
  buildRetirementPart: (...a: unknown[]) => buildRetirementPart(...a),
  reusableRetirementPart: (...a: unknown[]) => reusableRetirementPart(...a),
}));
vi.mock("../../services/resolve-sim-inputs.js", () => ({ resolveSimInputs: async () => ({ monthlySavings: 1800 }) }));
vi.mock("../action-keys.js", async (orig) => ({ ...(await orig<object>()), activeGoals: async () => [] }));
const sendPushToUser = vi.fn(async (..._a: unknown[]) => ({ sent: 1, failed: 0 }));
vi.mock("../push.js", () => ({ sendPushToUser: (...a: unknown[]) => sendPushToUser(...a) }));
vi.mock("../plan-inputs.js", () => ({ computedAt: async () => ({ asOf: "x" }) }));
// No pending suggestions: the overlay reads the data as it is.
vi.mock("../plan-overlay.js", async (orig) => ({ ...(await orig<object>()), overlayItems: async () => [] }));

import { buildPathContextDefaults, type PathContext } from "../path-context.js";
import { evaluateJourney, type JourneyView } from "../journey-stages.js";
import { type RetirementPart, type ScenarioDocument } from "../scenario.js";
import { planChanges } from "../plan-changes.js";
import { asScenarioDocument, type ScenarioDocumentV3 } from "../plan-document.js";
import { purposeTitles } from "../scenario-view.js";
import { SCENARIO_SYSTEM_PROMPT } from "../scenario-prompt.js";
import type { StoredFinancialPlan } from "../financial-plan.js";
import { runScenarioWrite } from "../scenario-writer.js";

const TENANT = "00000000-0000-4000-8000-0000000000t1";
const USER = "00000000-0000-4000-8000-0000000000u1";
const PLAN = "00000000-0000-4000-8000-0000000000p1";
const DEFAULT_ID = "00000000-0000-4000-8000-0000000000p0";

const monthly = (amount: number, summary = "Build the emergency fund."): StoredFinancialPlan => ({
  version: 1,
  summary,
  allocations: [
    { amountMonthly: amount, purpose: "emergency-fund", account: "A savings account", why: "w" },
    { amountMonthly: 400, purpose: "invest-rate", account: "Your workplace plan", why: "w" },
  ],
  timeline: [],
  monthlyFreeCash: 1500,
  fingerprint: "f",
  model: "m",
  writtenAt: "2026-11-01T00:00:00.000Z",
});

const part = (over: Partial<RetirementPart> = {}): RetirementPart =>
  ({
    assumptions: null,
    assumes: { retirementAge: 65, monthlySpend: 5000 },
    readiness: { section: "retirement", computed: true, successRate: 80, medianLastsToAge: 92, planThroughAge: 95, retirementAge: 65 },
    schedule: null,
    strategy: null,
    fingerprint: "r",
    builtAt: "2026-11-01T00:00:00.000Z",
    ...over,
  }) as unknown as RetirementPart;

function household() {
  const ctx = buildPathContextDefaults({
    accountCount: 2,
    age: 38,
    annualIncome: 96_000,
    monthlyIncome: 8_000,
    stableMonthlyExpenses: 6_500,
    monthlyExpenses: 6_500,
    takeHomeMonthlyIncome: 8_000,
    takeHomeSource: "deposits",
    netMonthlySavings: 1_100,
    cashTotal: 4_000,
    // No match to get, so the match stage asks nothing of the plan and the emergency fund is next.
    hasWorkplacePlan: false,
  });
  return { ctx, view: evaluateJourney({ ctx, marks: {}, investRatePct: 18 }) };
}

const START = new Date("2026-11-27T10:00:00.000Z");
const writingRow = (over: Record<string, unknown> = {}) => ({
  version: 1,
  status: "writing",
  document: null,
  reason: "first",
  feedback: null,
  changes: [],
  basePlanId: DEFAULT_ID,
  baseVersion: 3,
  error: null,
  startedAt: START,
  writtenAt: new Date(),
  ...over,
});

const identity = (over: Record<string, unknown> = {}) => ({
  id: PLAN,
  tenantId: TENANT,
  userId: USER,
  title: "Priya takes a year off",
  scenario: "Priya takes a year off",
  source: "user",
  forkedFromPlanId: DEFAULT_ID,
  forkedFromVersion: 3,
  assumptions: null,
  document: null,
  updatedAt: new Date(),
  ...over,
});

const phase1 = [
  { amountMonthly: 1000, purpose: "emergency-fund", account: "a savings account", why: "A cushion for the year off." },
  { amountMonthly: 100, purpose: "invest-rate", account: "your workplace plan", why: "Keeps the habit." },
];
const answer = (over: Record<string, unknown> = {}) => ({
  text: JSON.stringify({
    summary: "[PERSON_1] takes a year off, so less goes to investing.",
    goalPriority: [],
    phases: [
      { title: "Build the cushion", focus: "Cash for the year off first.", endsWhen: { kind: "stage-done", stage: "emergency-fund" }, allocations: phase1 },
      { title: "Invest", focus: "Then back to investing.", endsWhen: { kind: "ongoing" }, allocations: [{ amountMonthly: 1100, purpose: "invest-rate", account: "your workplace plan", why: "Back to the habit." }] },
    ],
    nowSteps: [
      { purpose: "emergency-fund", title: "Set up a transfer to savings", detail: "Have it go out on payday." },
      { purpose: "invest-rate", title: "Keep your plan contribution", detail: "Leave it as it is." },
    ],
    retirement: { retirementAge: 66 },
    title: "What if [PERSON_1] takes a year off",
    ...over,
  }),
});

let versions: Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  journey = household();
  const defaultDocument: ScenarioDocument = { schema: 2, monthly: monthly(900, "Priya builds the emergency fund."), retirement: part() };
  defaultDoc = defaultDocument;
  defaultStored = null;
  versions = { [`${PLAN}:1`]: writingRow(), [`${DEFAULT_ID}:3`]: { ...writingRow({ status: "ready" }), document: defaultDocument } };
  store.readVersion.mockImplementation(async (planId: string, v: number) => versions[`${planId}:${v}`] ?? null);
  store.readScenarioIdentity.mockImplementation(async (_t: string, _u: string, id: string) => (id === PLAN ? identity() : null));
  buildRetirementPart.mockImplementation(async () => part({ assumptions: { retirementAge: 66 }, fingerprint: "s" }));
  reusableRetirementPart.mockResolvedValue(null);
});

const job = (version = 1) => ({ tenantId: TENANT, userId: USER, planId: PLAN, version, startedAt: START.toISOString() });

describe("runScenarioWrite", () => {
  it("writes a first version from the Default: scrubbed in, descrubbed out, renamed, pushed", async () => {
    llmGenerateText.mockResolvedValueOnce(answer());
    expect(await runScenarioWrite(job())).toBe("ready");

    const [anon, opts] = llmGenerateText.mock.calls[0];
    expect(anon).toMatchObject({ source: "scenario" });
    expect(opts.system).toBe(SCENARIO_SYSTEM_PROMPT);
    const payload = JSON.parse(opts.messages[0].content);
    expect(payload.scenario.describedByUser).toBe("[PERSON_1] takes a year off");
    expect(payload.scenario.startingFrom.phases[0].allocations).toEqual(monthly(900).allocations);
    // The starting plan was stored descrubbed: it is scrubbed again on the way out.
    expect(payload.scenario.startingFrom.summary).toBe("[PERSON_1] builds the emergency fund.");
    expect(opts.messages[0].content).not.toContain("Priya");

    const parsedPhase1 = [
      { amountMonthly: 1000, purpose: "emergency-fund", account: "A savings account", why: "A cushion for the year off." },
      { amountMonthly: 100, purpose: "invest-rate", account: "Your workplace plan", why: "Keeps the habit." },
    ];
    const [, , assumptions, retireTitle, funded] = buildRetirementPart.mock.calls[0];
    expect([retireTitle, funded]).toEqual(["What if Priya takes a year off", parsedPhase1]);
    // The saving is time-weighted: $100 a month while the cushion fills, then $1,100.
    // The Default is schema 2 (its retirement ran on today's saving), so the scenario runs on the same basis:
    // its phase 1 against the Default's split, $1,800 - $400 + $100. No time-weighting, so no false gap.
    expect(assumptions).toEqual({ retirementAge: 66, monthlySavings: 1500 });

    const [planId, version, document, changes, startedAt] = store.finishVersion.mock.calls[0] as [string, number, ScenarioDocumentV3, string[], Date];
    expect([planId, version, startedAt]).toEqual([PLAN, 1, START]);
    expect(document.schema).toBe(3);
    expect(document.plan).toMatchObject({ summary: "Priya takes a year off, so less goes to investing.", monthlyFreeCash: 1100, model: "slug-for-frontier" });
    expect(document.plan!.phases.map((p) => [p.key, p.startsMonth, p.endsMonth === null])).toEqual([["p1", new Date().toISOString().slice(0, 7), false], ["p2", document.plan!.phases[0]!.endsMonth, true]]);
    expect(document.plan).not.toHaveProperty("title");
    expect(document.plan).not.toHaveProperty("retirement");
    expect(document.computed).toEqual({ asOf: "x" });
    expect(document.retirement).toMatchObject({ fingerprint: "s" });
    expect(document.retirement!.leavesOutOneTimePurchases).toBeUndefined();
    expect(changes).toEqual(planChanges(defaultDoc, document, purposeTitles(new Map(), journey!.view)));
    expect(changes.length).toBeGreaterThan(0);
    // Only while the title is still the one this write read, so a rename made meanwhile stands.
    expect(store.renameScenario).toHaveBeenCalledWith(PLAN, "What if Priya takes a year off", "Priya takes a year off");
    expect(sendPushToUser).toHaveBeenCalledWith(USER, { title: "Your scenario is ready", body: "What if Priya takes a year off", path: `/scenarios/${PLAN}` });
  });

  it("writes a feedback version from the version before it, with no rename", async () => {
    const v2: ScenarioDocument = { schema: 2, monthly: monthly(700, "Version two."), retirement: part({ assumptions: { retirementAge: 58 } }) };
    versions[`${PLAN}:2`] = { ...writingRow({ status: "ready", version: 2 }), document: v2 };
    versions[`${PLAN}:3`] = writingRow({ version: 3, reason: "feedback", feedback: "Priya wants it pushed to 2029", basePlanId: PLAN, baseVersion: 2 });
    llmGenerateText.mockResolvedValueOnce(answer({ title: undefined, retirement: null }));
    expect(await runScenarioWrite(job(3))).toBe("ready");
    const payload = JSON.parse(llmGenerateText.mock.calls[0][1].messages[0].content);
    expect(payload.scenario.startingFrom.summary).toBe("Version two.");
    expect(payload.scenario.startingRetirement.retirementAge).toBe(58);
    expect(payload.scenario.feedbackOnLastVersion).toBe("[PERSON_1] wants it pushed to 2029");
    expect(store.renameScenario).not.toHaveBeenCalled();
    const [, , document, changes] = store.finishVersion.mock.calls[0] as [string, number, ScenarioDocumentV3, string[]];
    expect(changes).toEqual(planChanges(v2, document, purposeTitles(new Map(), journey!.view)));
    expect(buildRetirementPart.mock.calls[0][2]).toMatchObject({ retirementAge: 58 });
    expect(sendPushToUser.mock.calls[0][1]).toMatchObject({ body: "Priya takes a year off" });
  });

  it("reuses the base version's retirement part when the feedback leaves retirement alone: no retirement model call", async () => {
    const kept = part({ assumptions: { retirementAge: 58 }, fingerprint: "kept" });
    const v2: ScenarioDocument = { schema: 2, monthly: monthly(700, "Version two."), retirement: kept };
    versions[`${PLAN}:2`] = { ...writingRow({ status: "ready", version: 2 }), document: v2 };
    versions[`${PLAN}:3`] = writingRow({ version: 3, reason: "feedback", feedback: "Move the goal to June", basePlanId: PLAN, baseVersion: 2 });
    reusableRetirementPart.mockImplementation(async (_t: string, _u: string, base: unknown) => base);
    llmGenerateText.mockResolvedValueOnce(answer({ title: undefined, retirement: null }));
    expect(await runScenarioWrite(job(3))).toBe("ready");
    expect(llmGenerateText).toHaveBeenCalledTimes(1);
    expect(buildRetirementPart).not.toHaveBeenCalled();
    const [, , base, assumptions] = reusableRetirementPart.mock.calls[0];
    expect(base).toBe(kept);
    expect(assumptions).toMatchObject({ retirementAge: 58 });
    const document = store.finishVersion.mock.calls[0][2] as ScenarioDocumentV3;
    expect(document.retirement).toMatchObject({ fingerprint: "kept" });
  });

  it("builds on the Default's monthly part and the plan's assumptions for a migrated report", async () => {
    versions[`${PLAN}:1`] = { ...writingRow({ status: "ready", reason: "migrated" }), document: { schema: 2, monthly: null, retirement: null, legacy: { sections: { retirement: part().readiness } } } };
    versions[`${PLAN}:2`] = writingRow({ version: 2, reason: "feedback", feedback: "Retire later", basePlanId: PLAN, baseVersion: 1 });
    store.readScenarioIdentity.mockImplementation(async (_t: string, _u: string, id: string) =>
      id === PLAN ? identity({ assumptions: JSON.stringify({ retirementAge: 61 }) }) : null,
    );
    llmGenerateText.mockResolvedValueOnce(answer({ title: undefined, retirement: null }));
    expect(await runScenarioWrite(job(2))).toBe("ready");
    const payload = JSON.parse(llmGenerateText.mock.calls[0][1].messages[0].content);
    expect(payload.scenario.startingFrom.phases[0].allocations).toEqual(monthly(900).allocations);
    expect(payload.scenario.startingRetirement.retirementAge).toBe(61);
  });

  it("starts a fork of a migrated freeform report from the Default and that report's assumptions", async () => {
    const REPORT = "00000000-0000-4000-8000-0000000000r1";
    versions[`${REPORT}:1`] = { ...writingRow({ status: "ready", reason: "migrated" }), document: { schema: 2, monthly: null, retirement: null, legacy: { freeform: { html: "<p>x</p>" } } } };
    versions[`${PLAN}:1`] = writingRow({ reason: "fork", basePlanId: REPORT, baseVersion: 1 });
    store.readScenarioIdentity.mockImplementation(async (_t: string, _u: string, id: string) =>
      id === PLAN ? identity() : id === REPORT ? identity({ id: REPORT, assumptions: JSON.stringify({ retirementAge: 61 }) }) : null,
    );
    llmGenerateText.mockResolvedValueOnce(answer({ retirement: null }));
    expect(await runScenarioWrite(job())).toBe("ready");
    const payload = JSON.parse(llmGenerateText.mock.calls[0][1].messages[0].content);
    expect(payload.scenario.startingFrom.phases[0].allocations).toEqual(monthly(900).allocations);
    expect(payload.scenario.startingRetirement.retirementAge).toBe(61);
    expect(buildRetirementPart.mock.calls[0][2]).toMatchObject({ retirementAge: 61 });
  });

  it("does nothing for a job whose run was replaced (the row was restarted since)", async () => {
    versions[`${PLAN}:1`] = writingRow({ startedAt: new Date(START.getTime() + 5000) });
    expect(await runScenarioWrite(job())).toBe("failed");
    expect(llmGenerateText).not.toHaveBeenCalled();
    expect(store.failVersion).not.toHaveBeenCalled();
  });

  it("marks the projection as leaving out a one-time purchase the scenario names", async () => {
    store.readScenarioIdentity.mockImplementation(async () => identity({ scenario: "We buy a synthetic house in 2028" }));
    llmGenerateText.mockResolvedValueOnce(answer());
    expect(await runScenarioWrite(job())).toBe("ready");
    // A mask that reads like a year never deletes the year from their words.
    expect(JSON.parse(llmGenerateText.mock.calls[0][1].messages[0].content).scenario.describedByUser).toBe("We buy a synthetic house in 2028");
    // The same digits as an account's last 4 stay masked.
    store.readScenarioIdentity.mockImplementation(async () => identity({ scenario: "We close the card ending 2028" }));
    versions[`${PLAN}:1`] = writingRow();
    llmGenerateText.mockResolvedValueOnce(answer());
    await runScenarioWrite(job());
    expect(JSON.parse(llmGenerateText.mock.calls[1][1].messages[0].content).scenario.describedByUser).not.toContain("2028");
    const document = store.finishVersion.mock.calls[0][2] as ScenarioDocumentV3;
    expect(document.retirement!.leavesOutOneTimePurchases).toBe(true);
  });

  it("shows a feedback write the base version's phases, so it changes only what was asked", async () => {
    const v3: ScenarioDocumentV3 = {
      schema: 3,
      plan: {
        summary: "Version two.", goalPriority: [], nowSteps: [], monthlyFreeCash: 1500, fingerprint: "f", model: "m", writtenAt: "2026-11-20T00:00:00.000Z",
        phases: [
          { key: "p1", title: "Cushion", focus: "First.", endsWhen: { kind: "stage-done", stage: "emergency-fund" }, allocations: phase1, startsMonth: "2026-11", endsMonth: "2029-10", freeCash: 1500 },
          { key: "p2", title: "Invest", focus: "Then.", endsWhen: { kind: "ongoing" }, allocations: [phase1[1]!], startsMonth: "2029-10", endsMonth: null, freeCash: 1500 },
        ],
      },
      retirement: part(), dives: null, computed: null,
    };
    versions[`${PLAN}:2`] = { ...writingRow({ status: "ready", version: 2 }), document: asScenarioDocument(v3), stored: v3 };
    versions[`${PLAN}:3`] = writingRow({ version: 3, reason: "feedback", feedback: "Less on the cushion", basePlanId: PLAN, baseVersion: 2 });
    llmGenerateText.mockResolvedValueOnce(answer({ title: undefined, retirement: null }));
    expect(await runScenarioWrite(job(3))).toBe("ready");
    const from = JSON.parse(llmGenerateText.mock.calls[0][1].messages[0].content).scenario.startingFrom;
    expect(from.phases.map((p: { title: string; endsWhen: unknown }) => [p.title, p.endsWhen])).toEqual([
      ["Cushion", { kind: "stage-done", stage: "emergency-fund" }],
      ["Invest", { kind: "ongoing" }],
    ]);
    expect(JSON.stringify(from)).not.toContain("2029-10");
  });

  it("time-weights the scenario's saving only against a Default that is time-weighted too (schema 3)", async () => {
    defaultStored = {
      schema: 3, retirement: part(), dives: null, computed: null,
      plan: { summary: "D.", goalPriority: [], nowSteps: [], monthlyFreeCash: 1500, fingerprint: "f", model: "m", writtenAt: "2026-11-01T00:00:00.000Z",
        phases: [{ key: "p1", title: "T", focus: "F.", endsWhen: { kind: "ongoing" }, allocations: monthly(900).allocations, startsMonth: "2026-11", endsMonth: null, freeCash: 1500 }] },
    };
    llmGenerateText.mockResolvedValueOnce(answer());
    expect(await runScenarioWrite(job())).toBe("ready");
    const assumptions = buildRetirementPart.mock.calls[0][2];
    // $100 a month while the cushion fills, then $1,100: between the phase 1 and phase 2 figures.
    expect(assumptions.monthlySavings).toBeGreaterThan(1500);
    expect(assumptions.monthlySavings).toBeLessThan(2500);
  });

  it("with PLAN_WRITER_AGENT on, runs the agent on the scenario prompt, payload and the scenario read tool", async () => {
    process.env.PLAN_WRITER_AGENT = "on";
    try {
      const v2: ScenarioDocument = { schema: 2, monthly: monthly(700, "Version two."), retirement: part({ assumptions: { retirementAge: 58 } }) };
      versions[`${PLAN}:2`] = { ...writingRow({ status: "ready", version: 2 }), document: v2 };
      versions[`${PLAN}:3`] = writingRow({ version: 3, reason: "feedback", feedback: "Less on the cushion", basePlanId: PLAN, baseVersion: 2 });
      llmGenerateText
        .mockResolvedValueOnce({ text: "", toolCalls: [{ toolCallId: "1", toolName: "get_journey", input: {} }], usage: {}, costUsd: 0.01 })
        .mockResolvedValueOnce({ ...answer({ title: undefined, retirement: { retirementAge: 20 } }), toolCalls: [], usage: {}, costUsd: 0.01 })
        .mockResolvedValueOnce({ ...answer({ title: undefined, retirement: null }), toolCalls: [], usage: {}, costUsd: 0.01 });
      expect(await runScenarioWrite(job(3))).toBe("ready");
      const first = llmGenerateText.mock.calls[0][1];
      expect(first.messages[0].content).toContain(SCENARIO_SYSTEM_PROMPT);
      expect(first.messages[0].content).toContain("read-only tools");
      expect(JSON.parse(first.messages[1].content[0].text).scenario.feedbackOnLastVersion).toBe("Less on the cushion");
      expect(Object.keys(first.tools)).toContain("get_financial_scenario");
      // The check's message reaches the retry exactly as on the one-shot path.
      const retry = llmGenerateText.mock.calls[2][1].messages.at(-1);
      expect(retry.content).toBe("That answer cannot be used. retirementAge must be after their age now (38). Answer again with the whole plan as one JSON object, every piece of text at most 4 sentences.");
    } finally {
      delete process.env.PLAN_WRITER_AGENT;
    }
  });

  it("fails the version when two answers fail the check, with no push", async () => {
    llmGenerateText.mockResolvedValue(answer({ retirement: { retirementAge: 20 } }));
    expect(await runScenarioWrite(job())).toBe("failed");
    expect(llmGenerateText).toHaveBeenCalledTimes(2);
    expect(store.failVersion).toHaveBeenCalledWith(PLAN, 1, "not-written", START);
    expect(store.finishVersion).not.toHaveBeenCalled();
    expect(sendPushToUser).not.toHaveBeenCalled();
  });

  it("fails the version with the engine's message when the retirement part throws", async () => {
    llmGenerateText.mockResolvedValueOnce(answer());
    buildRetirementPart.mockRejectedValueOnce(new Error("engine down"));
    expect(await runScenarioWrite(job())).toBe("failed");
    expect(store.failVersion).toHaveBeenCalledWith(PLAN, 1, "engine down", START);
  });

  it("is ready even when the push throws", async () => {
    llmGenerateText.mockResolvedValueOnce(answer());
    sendPushToUser.mockRejectedValueOnce(new Error("no credentials"));
    expect(await runScenarioWrite(job())).toBe("ready");
    expect(store.failVersion).not.toHaveBeenCalled();
  });

  it("does nothing for a version that is not writing any more, or a plan that is not the author's own scenario", async () => {
    versions[`${PLAN}:1`] = writingRow({ status: "failed" });
    expect(await runScenarioWrite(job())).toBe("failed");
    versions[`${PLAN}:1`] = writingRow();
    store.readScenarioIdentity.mockImplementation(async () => null);
    expect(await runScenarioWrite(job())).toBe("failed");
    store.readScenarioIdentity.mockImplementation(async () => identity({ source: "system" }));
    expect(await runScenarioWrite(job())).toBe("failed");
    expect(llmGenerateText).not.toHaveBeenCalled();
    expect(store.failVersion).not.toHaveBeenCalled();
  });

  it("neither renames nor pushes when the row stopped writing during the write", async () => {
    llmGenerateText.mockResolvedValueOnce(answer());
    store.finishVersion.mockResolvedValueOnce(false);
    expect(await runScenarioWrite(job())).toBe("failed");
    expect(store.renameScenario).not.toHaveBeenCalled();
    expect(sendPushToUser).not.toHaveBeenCalled();
    expect(store.failVersion).not.toHaveBeenCalled();
  });

  it("fails the version when there is no Default to start from", async () => {
    defaultDoc = null;
    expect(await runScenarioWrite(job())).toBe("failed");
    expect(store.failVersion).toHaveBeenCalledWith(PLAN, 1, "no-default", START);
    expect(llmGenerateText).not.toHaveBeenCalled();
  });
});
