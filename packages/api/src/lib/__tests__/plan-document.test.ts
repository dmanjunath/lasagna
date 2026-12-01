import { describe, it, expect } from "vitest";
import { readPlanDocument, currentPhaseIndex, diveFromStrategy, currentPhaseAsStoredPlan, asScenarioDocument, stageStarts, type PlanPhase, type ScenarioDocumentV3 } from "../plan-document.js";
import { readScenarioDocument } from "../scenario.js";
import type { StoredFinancialPlan } from "../financial-plan.js";
import type { RetirementReadinessSection } from "../../services/retirement-readiness.js";
import type { StrategySection } from "../../services/strategy-section.js";

// Synthetic figures and copy only.
const monthly: StoredFinancialPlan = {
  version: 1,
  summary: "A synthetic summary.",
  allocations: [
    { amountMonthly: 900, purpose: "emergency-fund", account: "A savings account", why: "Six months by autumn." },
    { amountMonthly: 300, purpose: "invest-rate", account: "A Roth IRA", why: "Synthetic reason." },
  ],
  timeline: [{ when: "Mar 2029", milestone: "The emergency fund is full" }],
  monthlyFreeCash: 1500,
  fingerprint: "f",
  model: "m",
  writtenAt: "2026-11-26T12:00:00.000Z",
};
const readiness = { section: "retirement", computed: true, generatedAt: "2026-11-26T12:00:00.000Z" } as RetirementReadinessSection;
const strategy: StrategySection = {
  section: "strategy",
  situationHeadline: "A synthetic headline.",
  watchouts: [{ title: "Watch one", detail: "Detail one." }],
  strategies: [{ title: "Do two", detail: "Detail two.", quantifiedImpact: "About $1,000 a year." }],
  explore: [{ title: "Explore", detail: "An idea." }],
  generatedAt: "2026-11-26T12:00:00.000Z",
};
const v2 = (over: Record<string, unknown> = {}) => ({
  schema: 2,
  monthly,
  retirement: { assumptions: null, assumes: null, readiness, schedule: null, strategy, fingerprint: "r", builtAt: "2026-11-26T12:00:00.000Z" },
  ...over,
});
const journey = { currentStageKey: "emergency-fund" as const };

describe("readPlanDocument", () => {
  it("heals a schema 2 document into one phase that ends when the current stage is done", () => {
    const { doc, healedFrom, legacyHtml } = readPlanDocument(v2(), journey, null);
    expect(healedFrom).toBe(2);
    expect(legacyHtml).toBeNull();
    expect(doc.schema).toBe(3);
    expect(doc.plan!.summary).toBe("A synthetic summary.");
    expect(doc.plan!.phases).toHaveLength(1);
    const p = doc.plan!.phases[0]!;
    expect(p.key).toBe("p1");
    expect(p.endsWhen).toEqual({ kind: "stage-done", stage: "emergency-fund" });
    expect(p.startsMonth).toBe("2026-11");
    expect(p.endsMonth).toBeNull();
    expect(p.freeCash).toBe(1500);
    expect(p.allocations.map((a) => a.amountMonthly)).toEqual([900, 300]);
    expect(doc.plan!.nowSteps).toEqual([]);
    expect(doc.plan!.legacyTimeline).toEqual(monthly.timeline);
  });

  it("moves a schema 2 strategy into one Strategy dive and off the retirement part", () => {
    const { doc } = readPlanDocument(v2(), journey, null);
    expect(doc.retirement!.strategy).toBeNull();
    expect(doc.dives!.items).toHaveLength(1);
    expect(doc.dives!.items[0]!.kind).toBe("strategy");
    expect(doc.dives!.headline).toBe("A synthetic headline.");
    expect(doc.legacyWatchouts).toEqual([{ title: "Watch one", detail: "Detail one." }]);
  });

  it("keeps a migrated freeform report as html with no plan", () => {
    const { doc, legacyHtml } = readPlanDocument({ schema: 2, monthly: null, retirement: null, legacy: { freeform: { html: "<p>Old</p>" } } }, journey, null);
    expect(legacyHtml).toBe("<p>Old</p>");
    expect(doc.plan).toBeNull();
    expect(doc.retirement).toBeNull();
  });

  it("reads a migrated structured report's retirement sections", () => {
    const { doc } = readPlanDocument(
      { schema: 2, monthly: null, retirement: null, legacy: { sections: { retirement: readiness, strategy } } },
      journey,
      { retirementAge: 60 } as never,
    );
    expect(doc.plan).toBeNull();
    expect(doc.retirement!.readiness).toBe(readiness);
    expect(doc.dives!.items[0]!.kind).toBe("strategy");
  });

  it("reads a schema 3 document as it is", () => {
    const phase: PlanPhase = { key: "p1", title: "Pay the card", focus: "Card first.", endsWhen: { kind: "ongoing" }, allocations: [], startsMonth: "2026-11", endsMonth: null, freeCash: 900 };
    const raw = { schema: 3, plan: { summary: "S.", goalPriority: [], phases: [phase], nowSteps: [], monthlyFreeCash: 900, fingerprint: "f", model: "m", writtenAt: "2026-11-26T12:00:00.000Z" }, retirement: null, dives: null, computed: null };
    const { doc, healedFrom } = readPlanDocument(raw, journey, null);
    expect(healedFrom).toBeNull();
    expect(doc.plan!.phases[0]!.title).toBe("Pay the card");
  });

  it("never throws on garbage", () => {
    expect(readPlanDocument(null, journey, null).doc.plan).toBeNull();
    expect(readPlanDocument({ schema: 3, plan: "nope" }, journey, null).doc.plan).toBeNull();
  });
});

describe("currentPhaseIndex", () => {
  const ph = (endsWhen: PlanPhase["endsWhen"]): PlanPhase => ({ key: "p", title: "", focus: "", endsWhen, allocations: [], startsMonth: "2026-11", endsMonth: null, freeCash: 0 });
  const state = { stageDone: (k: string) => k === "high-interest-debt", goalReached: (g: string) => g === "g1" };
  it("is the first phase whose end has not come", () => {
    expect(currentPhaseIndex([ph({ kind: "stage-done", stage: "high-interest-debt" }), ph({ kind: "goal-reached", goal: "g2" }), ph({ kind: "ongoing" })], state)).toBe(1);
    expect(currentPhaseIndex([ph({ kind: "goal-reached", goal: "g1" }), ph({ kind: "ongoing" })], state)).toBe(1);
  });
  it("is the last phase when every end has come, and 0 with none", () => {
    expect(currentPhaseIndex([ph({ kind: "stage-done", stage: "high-interest-debt" })], state)).toBe(0);
    expect(currentPhaseIndex([], state)).toBe(0);
  });
});

describe("diveFromStrategy", () => {
  it("keeps the strategies as recommendations with no purpose, so they never seed actions", () => {
    const d = diveFromStrategy(strategy);
    expect(d.recommendations).toEqual([{ title: "Do two", detail: "Detail two.", quantifiedImpact: "About $1,000 a year.", purpose: null, when: null }]);
    expect(d.ideas).toEqual([{ title: "Explore", detail: "An idea." }]);
    expect(d.analysis).toBe("A synthetic headline.");
  });
});

describe("the compat adapter (old readers see phase 1 as the monthly part)", () => {
  const p1: PlanPhase = {
    key: "p1", title: "Pay off the card", focus: "Card first.", endsWhen: { kind: "stage-done", stage: "high-interest-debt" },
    allocations: [{ amountMonthly: 1200, purpose: "high-interest-debt", account: "The card with the highest rate", why: "It costs the most." }],
    startsMonth: "2026-11", endsMonth: "2027-03", freeCash: 1500,
  };
  const p2: PlanPhase = {
    key: "p2", title: "Build the cushion", focus: "Then cash.", endsWhen: { kind: "ongoing" },
    allocations: [{ amountMonthly: 1590, purpose: "emergency-fund", account: "A savings account", why: "Six months." }],
    startsMonth: "2027-03", endsMonth: null, freeCash: 1590,
  };
  const v3 = (over: Partial<ScenarioDocumentV3> = {}): ScenarioDocumentV3 => ({
    schema: 3,
    plan: { summary: "S.", goalPriority: [], phases: [p1, p2], nowSteps: [], monthlyFreeCash: 1500, fingerprint: "f3", model: "m3", writtenAt: "2026-11-28T12:00:00.000Z" },
    retirement: { assumptions: null, assumes: null, readiness, schedule: null, strategy, fingerprint: "r", builtAt: "2026-11-28T12:00:00.000Z" },
    dives: null,
    computed: null,
    ...over,
  });

  it("serves phase 1 as a stored plan, with one timeline entry per dated phase end", () => {
    expect(currentPhaseAsStoredPlan(v3())).toEqual({
      version: 1,
      summary: "S.",
      allocations: p1.allocations,
      timeline: [{ when: "March 2027", milestone: "Pay off the card" }],
      monthlyFreeCash: 1500,
      fingerprint: "f3",
      model: "m3",
      writtenAt: "2026-11-28T12:00:00.000Z",
    });
  });

  it("is null with no plan or no phases", () => {
    expect(currentPhaseAsStoredPlan(v3({ plan: null }))).toBeNull();
    expect(currentPhaseAsStoredPlan(v3({ plan: { ...v3().plan!, phases: [] } }))).toBeNull();
  });

  it("serves the phase they are in, so no reader acts on a phase that is over (slice 7c)", () => {
    const now = currentPhaseAsStoredPlan(v3(), 1)!;
    expect(now.allocations).toEqual(p2.allocations);
    expect(now.monthlyFreeCash).toBe(1590);
    expect(now.timeline).toEqual(currentPhaseAsStoredPlan(v3())!.timeline);
    expect(currentPhaseAsStoredPlan(v3(), 9)!.allocations).toEqual(p2.allocations);
    expect(asScenarioDocument(JSON.parse(JSON.stringify(v3())), 1).monthly!.allocations).toEqual(p2.allocations);
  });

  it("reads a stored schema 3 row as schema 2 for every old reader, and a schema 2 row as it is", () => {
    const raw = JSON.parse(JSON.stringify(v3()));
    const old = asScenarioDocument(raw);
    expect(old.schema).toBe(2);
    expect(old.monthly!.allocations).toEqual(p1.allocations);
    expect(old.retirement!.fingerprint).toBe("r");
    expect(old.retirement!.strategy!.situationHeadline).toBe("A synthetic headline.");
    expect(asScenarioDocument(v2())).toEqual(readScenarioDocument(v2()));
    expect(asScenarioDocument(null)).toEqual(readScenarioDocument(null));
  });

  it("reads a schema 3 row whose retirement part still carries the strategy with it as one Strategy dive", () => {
    const { doc } = readPlanDocument(JSON.parse(JSON.stringify(v3())), journey, null);
    expect(doc.plan!.phases).toHaveLength(2);
    expect(doc.retirement!.strategy).toBeNull();
    expect(doc.dives!.items.map((d) => d.kind)).toEqual(["strategy"]);
    expect(doc.legacyWatchouts).toEqual([{ title: "Watch one", detail: "Detail one." }]);
  });
});

describe("stageStarts (the stage screens' \"Starts about\" line)", () => {
  const ph = (startsMonth: string, allocations: Array<[string, number]>): PlanPhase => ({
    key: "p", title: "", focus: "", endsWhen: { kind: "ongoing" }, startsMonth, endsMonth: null, freeCash: 0,
    allocations: allocations.map(([purpose, amountMonthly]) => ({ purpose, amountMonthly, account: "A", why: "W." })),
  });
  it("gives each stage a later phase first funds its month and money, never one funded now", () => {
    const phases = [ph("2026-11", [["high-interest-debt", 800], ["invest-rate", 100]]), ph("2027-06", [["emergency-fund", 400], ["emergency-fund", 200], ["invest-rate", 500]]), ph("2029-01", [["emergency-fund", 900], ["low-interest-debt", 300]])];
    expect(stageStarts(phases, 0)).toEqual({ "emergency-fund": { month: "2027-06", monthly: 600 }, "low-interest-debt": { month: "2029-01", monthly: 300 } });
    expect(stageStarts(phases, 1)).toEqual({ "low-interest-debt": { month: "2029-01", monthly: 300 } });
  });
  it("leaves goals and protection out", () => {
    expect(stageStarts([ph("2026-11", []), ph("2027-06", [["goal:g1", 300], ["protection:term-life", 40]])], 0)).toEqual({});
  });
});
