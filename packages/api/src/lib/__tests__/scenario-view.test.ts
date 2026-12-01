import { describe, it, expect } from "vitest";
import { purposeTitles, versionView } from "../scenario-view.js";
import { planView, type StoredFinancialPlan } from "../financial-plan.js";
import { scenarioHeadline, type ScenarioDocument } from "../scenario.js";
import type { VersionRow } from "../scenario-store.js";
import { asScenarioDocument } from "../plan-document.js";
import type { RetirementReadinessSection } from "../../services/retirement-readiness.js";
import type { ScheduleSection } from "../../services/retirement-schedule.js";
import type { StrategySection } from "../../services/strategy-section.js";

// Synthetic figures and copy only.
const journey = { stages: [{ key: "emergency-fund", title: "Build a full emergency fund of $30,000" }] } as never;
const ctx = { goalNames: new Map<string, string>(), journey, legacyAssumptions: null };

const monthly: StoredFinancialPlan = {
  version: 1,
  summary: "A synthetic summary.",
  allocations: [{ amountMonthly: 900, purpose: "emergency-fund", account: "A savings account", why: "w" }],
  timeline: [],
  monthlyFreeCash: 1500,
  fingerprint: "f",
  model: "m",
  writtenAt: "2026-11-26T12:00:00.000Z",
};
const readiness = (over: Partial<RetirementReadinessSection> = {}): RetirementReadinessSection => ({
  section: "retirement",
  computed: true,
  currentAge: 38,
  retirementAge: 62,
  planThroughAge: 95,
  successRate: 81,
  targetSuccess: 85,
  verdict: "on_track",
  medianLastsToAge: 89,
  blendedExpectedReturn: 0.062,
  growth: [],
  methods: [],
  recommendedStrategy: "constant_dollar",
  drawdownOrder: [],
  generatedAt: "2026-11-26T12:00:00.000Z",
  ...over,
});
// Rows that reach past the median path's run-out age (89): the table is the expected path.
const schedule = {
  section: "schedule",
  computed: true,
  rows: [88, 89, 90, 91, 92, 93, 94, 95].map((age) => ({ age, year: 2026 + age - 38, totalPortfolio: 1000 * (96 - age) })),
  flags: {},
  assumptions: {},
  generatedAt: "2026-11-26T12:00:00.000Z",
} as unknown as ScheduleSection;
const strategy: StrategySection = {
  section: "strategy",
  situationHeadline: "A synthetic headline.",
  watchouts: [{ title: "Watch one", detail: "Detail one." }],
  strategies: [
    { title: "Do two", detail: "Detail two.", quantifiedImpact: "About $1,000 a year." },
    { title: "Do three", detail: "Detail three." },
  ],
  explore: [{ title: "Explore", detail: "Left out." }],
  generatedAt: "2026-11-26T12:00:00.000Z",
};
const both = (r: RetirementReadinessSection): ScenarioDocument => ({
  schema: 2,
  monthly,
  retirement: { assumptions: null, assumes: { retirementAge: 62, monthlySpend: 6500 }, readiness: r, schedule, strategy, fingerprint: "r", builtAt: r.generatedAt },
});
const row = (document: ScenarioDocument | null, over: Partial<VersionRow> = {}): VersionRow => ({
  version: 3,
  status: "ready",
  document,
  stored: document,
  reason: "feedback",
  feedback: "Less on the car",
  changes: ["A synthetic change"],
  basePlanId: null,
  baseVersion: 2,
  error: null,
  startedAt: null,
  writtenAt: new Date("2026-11-27T09:00:00.000Z"),
  ...over,
});

describe("versionView", () => {
  it("serves both parts, the headline, and one list of things to watch", () => {
    const doc = both(readiness());
    const v = versionView(row(doc), ctx);
    expect(v).toMatchObject({ version: 3, writtenAt: "2026-11-27T09:00:00.000Z", reason: "feedback", feedback: "Less on the car", changes: ["A synthetic change"] });
    expect(v.monthly).toEqual(planView(monthly, ctx.goalNames, journey));
    expect(v.headline).toEqual(scenarioHeadline(doc));
    expect(v.retirement).toMatchObject({ notComputable: false, assumes: { retirementAge: 62, monthlySpend: 6500 } });
    expect(v.retirement!.readiness.successRate).toBe(81);
    expect(v.retirement!.thingsToWatch).toEqual([
      { title: "Watch one", detail: "Detail one." },
      { title: "Do two", detail: "Detail two. About $1,000 a year." },
      { title: "Do three", detail: "Detail three." },
    ]);
    expect(v.legacyHtml).toBeNull();
  });

  it("serves every schedule row, and takes how long the money lasts from the readiness run", () => {
    const v = versionView(row(both(readiness())), ctx);
    expect(v.retirement!.schedule!.rows.map((r) => r.age)).toEqual([88, 89, 90, 91, 92, 93, 94, 95]);
    expect(v.headline.moneyLastsToAge).toBe(89);
  });

  it("drops the first required withdrawal from a schedule built before the rows took it, so no figure is shown the table leaves out", () => {
    const flags = { rmd: { firstAge: 75, firstAmount: 196_000 } };
    const old = { ...schedule, flags } as unknown as ScheduleSection;
    const oldDoc = both(readiness());
    oldDoc.retirement!.schedule = old;
    expect(versionView(row(oldDoc), ctx).retirement!.schedule!.flags.rmd).toBeNull();
    const fresh = { ...schedule, flags, rows: schedule.rows.map((r) => ({ ...r, requiredDistribution: r.age >= 75 ? 196_000 : 0 })) } as unknown as ScheduleSection;
    const newDoc = both(readiness());
    newDoc.retirement!.schedule = fresh;
    expect(versionView(row(newDoc), ctx).retirement!.schedule!.flags.rmd).toEqual(flags.rmd);
  });

  it("serves the levers when the part has them, and none before them or when not computed (slice 7e)", () => {
    const doc = both(readiness());
    expect(versionView(row(doc), ctx).retirement!.levers).toEqual([]);
    const levers = [{ key: "retire-later" as const, label: "Retire at 65", successRate: 90, delta: 9, detail: null }];
    doc.retirement!.levers = levers;
    expect(versionView(row(doc), ctx).retirement!.levers).toEqual(levers);
    const off = both(readiness({ computed: false }));
    off.retirement!.levers = levers;
    expect(versionView(row(off), ctx).retirement!.levers).toEqual([]);
  });

  it("says when the projection could not be computed, with no schedule", () => {
    const v = versionView(row(both(readiness({ computed: false }))), ctx);
    expect(v.retirement).toMatchObject({ notComputable: true, schedule: null });
  });

  it("serves a migrated freeform report as its html", () => {
    const v = versionView(row({ schema: 2, monthly: null, retirement: null, legacy: { freeform: { status: "ready", html: "<p>x</p>" } } }), ctx);
    expect(v).toMatchObject({ monthly: null, retirement: null, legacyHtml: "<p>x</p>" });
  });

  it("serves a migrated structured report's sections as the retirement part", () => {
    const v = versionView(
      row({ schema: 2, monthly: null, retirement: null, legacy: { sections: { retirement: readiness({ successRate: 74 }), schedule, strategy } } }),
      { ...ctx, legacyAssumptions: { retirementAge: 60, monthlySpend: 5000 } },
    );
    expect(v.monthly).toBeNull();
    expect(v.retirement).toMatchObject({ notComputable: false, assumes: { retirementAge: 60, monthlySpend: 5000 } });
    expect(v.retirement!.readiness.successRate).toBe(74);
    expect(v.headline.successRate).toBe(74);
  });

  it("says the projection leaves out one-time purchases only when the scenario has one", () => {
    const doc = both(readiness());
    expect(versionView(row(doc), ctx).retirement!.note).toBeNull();
    const withPurchase: ScenarioDocument = { ...doc, retirement: { ...doc.retirement!, leavesOutOneTimePurchases: true } };
    const note = versionView(row(withPurchase), ctx).retirement!.note;
    expect(note).toBe("This projection does not include one-time purchases.");
  });

  it("serves a version with no document as empty", () => {
    const v = versionView(row(null), ctx);
    expect(v).toMatchObject({ monthly: null, retirement: null, legacyHtml: null });
  });

  it("serves the plan document only when live inputs are given, and keeps the old fields", () => {
    const v = versionView(row(both(readiness())), ctx);
    expect(v.plan).toBeNull();
    expect(v.monthly).not.toBeNull();
    expect(v.retirement!.thingsToWatch.length).toBeGreaterThan(0);
  });

  it("serves the phase they are in as the monthly part and the headline, once phase 1 is over (slice 7c)", () => {
    const stored = {
      schema: 3,
      plan: {
        summary: "S.", goalPriority: [], monthlyFreeCash: 1500, fingerprint: "f", model: "m", writtenAt: "2026-11-28T12:00:00.000Z", nowSteps: [],
        phases: [
          { key: "p1", title: "Cushion", focus: "f.", endsWhen: { kind: "stage-done", stage: "emergency-fund" }, startsMonth: "2026-11", endsMonth: "2027-09", freeCash: 1500,
            allocations: [{ amountMonthly: 900, purpose: "emergency-fund", account: "A savings account", why: "w" }] },
          { key: "p2", title: "Invest", focus: "f.", endsWhen: { kind: "ongoing" }, startsMonth: "2027-09", endsMonth: null, freeCash: 1500,
            allocations: [{ amountMonthly: 1400, purpose: "invest-rate", account: "A Roth IRA", why: "w" }] },
        ],
      },
      retirement: null, dives: null, computed: null,
    };
    const stages = [{ key: "emergency-fund", title: "Build a full emergency fund", status: "done" }, { key: "invest-rate", title: "Invest 15%", status: "current" }];
    const live = {
      goals: [], goalNames: new Map(), debts: [], takeHomeMonthly: 9000, takeHomeSource: "deposits" as const, spendingMonthly: 7500, freeCashMonthly: 1500,
      matchMissing: false, notSureCards: [], journey: { currentStageKey: "invest-rate", stages } as never, protection: [], worth: null, portfolio: null,
      actionKeys: new Set<string>(), matchPct: null, now: new Date("2026-11-28T12:00:00Z"),
    };
    const v = versionView(row(asScenarioDocument(stored), { stored }), { ...ctx, journey: { stages } as never, live });
    expect(v.plan!.currentPhase).toBe(1);
    expect(v.monthly!.groups.map((g) => [g.purpose, g.totalMonthly])).toEqual([["invest-rate", 1400]]);
    expect(v.headline.putToWorkMonthly).toBe(1400);
    // With no live inputs (the list), phase 1 as written.
    expect(versionView(row(asScenarioDocument(stored), { stored }), ctx).monthly!.groups.map((g) => g.purpose)).toEqual(["emergency-fund"]);
  });
});

describe("purposeTitles", () => {
  const GOAL = "00000000-0000-4000-8000-0000000000a1";
  const titles = purposeTitles(new Map([[GOAL, "Synthetic house fund"]]), journey);

  it("names a stage as the journey titles it and a live goal by its name", () => {
    expect(titles("emergency-fund")).toBe("Build a full emergency fund of $30,000");
    expect(titles(`goal:${GOAL}`)).toBe("Synthetic house fund");
    expect(titles("goal:gone")).toBeNull();
  });
});
