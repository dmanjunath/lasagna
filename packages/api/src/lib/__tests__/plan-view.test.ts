import { describe, it, expect } from "vitest";
import { planDocumentView, type PlanInputsLive } from "../plan-view.js";
import { readPlanDocument } from "../plan-document.js";

// Synthetic figures and copy only.
const live = (over: Partial<PlanInputsLive> = {}): PlanInputsLive => ({
  goals: [{ id: "g1", name: "Kitchen redo", category: "home_repair", targetAmount: 25000, currentAmount: 5000, deadline: new Date("2028-06-15T00:00:00Z"), details: null }],
  goalNames: new Map([["g1", "Kitchen redo"]]),
  debts: [],
  takeHomeMonthly: 11800, takeHomeSource: "deposits", spendingMonthly: 8900, freeCashMonthly: 2400,
  matchMissing: false, notSureCards: [],
  journey: { currentStageKey: "emergency-fund", stages: [{ key: "emergency-fund", title: "Build a full emergency fund", status: "current" }] as never },
  protection: [], worth: { assets: 100000, debt: 0, netWorth: 100000, byType: { cash: { total: 100000, count: 1 }, investments: { total: 0, count: 0 }, realEstate: { total: 0, count: 0 }, alternative: { total: 0, count: 0 }, creditCards: { total: 0, count: 0 }, loans: { total: 0, count: 0 } } }, portfolio: null, actionKeys: new Set<string>(), matchPct: null,
  now: new Date("2026-11-28T10:00:00Z"),
  ...over,
});
const raw = {
  schema: 2,
  monthly: {
    version: 1, summary: "A synthetic summary.", monthlyFreeCash: 2900, fingerprint: "f", model: "m", writtenAt: "2026-11-26T12:00:00.000Z", timeline: [],
    allocations: [
      { amountMonthly: 900, purpose: "emergency-fund", account: "Joint savings", why: "Six months by autumn." },
      { amountMonthly: 1000, purpose: "goal:g1", account: "Kitchen savings", why: "For the kitchen." },
    ],
  },
  retirement: null,
};

describe("planDocumentView", () => {
  it("serves one healed phase with its groups, the current phase, and code-templated steps", () => {
    const read = readPlanDocument(raw, live().journey, null);
    const v = planDocumentView(read, live(), null)!;
    expect(v.healedFrom).toBe(2);
    expect(v.summary).toBe("A synthetic summary.");
    expect(v.phases).toHaveLength(1);
    expect(v.phases[0]!.groups.map((g) => g.purpose)).toEqual(["emergency-fund", "goal:g1"]);
    expect(v.phases[0]!.allocatedMonthly).toBe(1900);
    expect(v.currentPhase).toBe(0);
    expect(v.nowSteps.map((s) => s.title)).toEqual(["Send $900 a month to Joint savings", "Send $1,000 a month to Kitchen savings"]);
    expect(v.goals[0]).toMatchObject({ key: "goal:g1", fundedMonthly: 1000 });
    // Where you stand is all live, so its bar adds up: today's 2,400, not the 2,900 the version was written against.
    expect(v.stand).toMatchObject({ takeHomeMonthly: 11800, spendingMonthly: 8900, freeCashMonthly: 2400 });
    expect(v.risks.map((r) => r.key)).toEqual(["emergency-fund"]);
    expect(v.risks[0]!.covered).toBe(true);
  });

  it("states where the household stands on the journey, from the same journey view as the journey page", () => {
    const journey = {
      currentStageKey: "invest-rate" as const,
      stages: [
        { key: "emergency-fund", order: 4, title: "Build a full emergency fund", status: "done" },
        { key: "invest-rate", order: 5, title: "Save and invest 15% of your income each month", status: "current" },
      ] as never,
    };
    const v = planDocumentView(readPlanDocument(raw, journey, null), live({ journey }), null)!;
    expect(v.position).toEqual({ order: 5, title: "Save and invest 15% of your income each month" });
  });

  it("lists every journey step with its own measure, from the same journey view, and the phase that funds it", () => {
    const journey = {
      currentStageKey: "invest-rate" as const,
      stages: [
        { key: "emergency-fund", order: 4, title: "Build a full emergency fund", status: "done", unit: "usd", target: 20000, current: 26700, progress: 100, subtitle: null, markedByUser: false },
        { key: "invest-rate", order: 5, title: "Save and invest 15% of your income each month", status: "current", unit: "pct", target: 15, current: 12, progress: 80, subtitle: null, markedByUser: false },
      ] as never,
    };
    const v = planDocumentView(readPlanDocument(raw, journey, null), live({ journey, rentalMonthly: 1200 }), null)!;
    expect(v.progress.map((r) => [r.order, r.status, r.evidence, r.bar])).toEqual([
      [4, "done", "3 months of spending saved", 100],
      [5, "now", "12% of gross income saved, 15% is the target", 80],
    ]);
    expect(v.stand).toMatchObject({ takeHomeMonthly: 11800, rentalMonthly: 1200 });
  });

  it("is null for a freeform report", () => {
    expect(planDocumentView(readPlanDocument({ schema: 2, monthly: null, retirement: null, legacy: { freeform: { html: "<p/>" } } }, live().journey, null), live(), null)).toBeNull();
  });

  it("has no phases and no steps for a structured report with no monthly part", () => {
    const readiness = { section: "retirement", computed: false, generatedAt: "2026-11-26T12:00:00.000Z" };
    const v = planDocumentView(readPlanDocument({ schema: 2, monthly: null, retirement: null, legacy: { sections: { retirement: readiness } } }, live().journey, null), live(), null)!;
    expect(v.phases).toEqual([]);
    expect(v.nowSteps).toEqual([]);
    expect(v.stand).toBeNull();
  });
});

describe("planDocumentView on a schema 3 plan (slice 7b)", () => {
  const v3 = {
    schema: 3,
    plan: {
      summary: "S.", goalPriority: [], monthlyFreeCash: 2400, fingerprint: "f", model: "m", writtenAt: "2026-11-28T12:00:00.000Z",
      phases: [
        { key: "p1", title: "Cushion", focus: "First.", endsWhen: { kind: "stage-done", stage: "emergency-fund" }, startsMonth: "2026-11", endsMonth: "2027-09", freeCash: 2400,
          allocations: [{ amountMonthly: 900, purpose: "emergency-fund", account: "Joint savings", why: "w." }] },
        { key: "p2", title: "Kitchen", focus: "Then.", endsWhen: { kind: "ongoing" }, startsMonth: "2027-09", endsMonth: null, freeCash: 2400,
          allocations: [{ amountMonthly: 1500, purpose: "goal:g1", account: "Kitchen savings", why: "w." }] },
      ],
      nowSteps: [{ key: "emergency-fund", purpose: "emergency-fund", title: "Move money to savings", detail: "d.", amountMonthly: 900, source: "allocation" }],
    },
    retirement: null, dives: null, computed: null,
  };

  it("serves the model's steps, then today's data gaps after them", () => {
    const v = planDocumentView(readPlanDocument(v3, live().journey, null), live({ matchMissing: true }), null)!;
    expect(v.nowSteps.map((x) => x.title)).toEqual(["Move money to savings", "Add your employer match details"]);
    expect(v.phases.map((p) => p.key)).toEqual(["p1", "p2"]);
    expect(v.currentPhase).toBe(0);
  });

  it("moves to phase 2 once the stage phase 1 ends on is done, with no rewrite", () => {
    const done = live({ journey: { currentStageKey: "invest-rate", stages: [{ key: "emergency-fund", title: "Build a full emergency fund", status: "done" }] as never } });
    expect(planDocumentView(readPlanDocument(v3, done.journey, null), done, null)!.currentPhase).toBe(1);
  });

  it("lists the current phase's steps once it moves on, never phase 1's stored ones (slice 7c)", () => {
    const done = live({ journey: { currentStageKey: "invest-rate", stages: [{ key: "emergency-fund", title: "Build a full emergency fund", status: "done" }] as never } });
    expect(planDocumentView(readPlanDocument(v3, done.journey, null), done, null)!.nowSteps.map((x) => x.title)).toEqual(["Send $1,500 a month to Kitchen savings"]);
  });

  it("leaves out a step whose action was done or set aside (the Default's live list)", () => {
    const v = planDocumentView(readPlanDocument(v3, live().journey, null), live({ matchMissing: true, closedSeeds: new Set(["emergency-fund"]) }), null)!;
    expect(v.nowSteps.map((x) => x.key)).toEqual(["gap:employer-match"]);
  });
});
