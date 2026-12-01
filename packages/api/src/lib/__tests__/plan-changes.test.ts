import { describe, it, expect } from "vitest";
import { planChanges } from "../plan-changes.js";
import type { ScenarioDocumentV3, PlanPhase, GoalLine, Risk } from "../plan-document.js";
import type { RetirementReadinessSection } from "../../services/retirement-readiness.js";

// Synthetic figures only. "What changed" on schema 3 (content design §5).
const a = (purpose: string, amountMonthly: number, extra = {}) => ({ purpose, amountMonthly, account: "A savings account", why: "w", ...extra });
const phase = (over: Partial<PlanPhase>): PlanPhase => ({
  key: "p1", title: "", focus: "f", endsWhen: { kind: "ongoing" }, allocations: [], startsMonth: "2026-11", endsMonth: null, freeCash: 2900, ...over,
});
const goal = (over: Partial<GoalLine>): GoalLine => ({
  key: "goal:g1", kind: "goal", name: "Kitchen redo", priority: 1, why: null, target: 25000, saved: 0, wantedBy: "2030-06",
  unlockPhase: 1, requiredMonthly: null, fundedMonthly: 500, reachMonth: "2030-04", onTrack: true, ...over,
});
const risk = (key: string, title: string): Risk => ({ key, severity: "caution", title, detail: "d", covered: false, link: null });
const readiness = (over: Partial<RetirementReadinessSection> = {}): RetirementReadinessSection => ({
  section: "retirement", computed: true, currentAge: 38, retirementAge: 62, planThroughAge: 95, successRate: 86, targetSuccess: 85,
  verdict: "on_track", medianLastsToAge: null, blendedExpectedReturn: 0.062, growth: [], methods: [], recommendedStrategy: "constant_dollar",
  drawdownOrder: [], generatedAt: "2026-11-26T12:00:00.000Z", ...over,
});
const doc = (phases: PlanPhase[], over: { goals?: GoalLine[]; risks?: Risk[]; priority?: string[]; r?: RetirementReadinessSection | null } = {}): ScenarioDocumentV3 => ({
  schema: 3,
  plan: {
    summary: "s", goalPriority: (over.priority ?? []).map((key) => ({ key, why: "w" })), phases, nowSteps: [], monthlyFreeCash: 2900,
    fingerprint: "f", model: "m", writtenAt: "2026-11-26T12:00:00.000Z",
  },
  retirement: over.r === null ? null : { assumptions: null, assumes: null, readiness: over.r ?? readiness(), schedule: null, strategy: null, fingerprint: "r", builtAt: "x" },
  dives: null,
  computed: over.goals || over.risks ? { goals: over.goals ?? [], risks: over.risks ?? [] } : null,
});
const titles = (p: string) => ({ "emergency-fund": "Build a full emergency fund", "high-interest-debt": "Pay off high-interest debt" } as Record<string, string>)[p] ?? null;

describe("planChanges", () => {
  it("has nothing to compare on a first version", () => {
    expect(planChanges(null, doc([phase({})]), titles)).toEqual([]);
  });

  it("says goal order moves, on-track flips and reach dates, then phase ends, then money, then retirement, then risks", () => {
    const g2 = (over: Partial<GoalLine>) => goal({ key: "goal:g2", name: "New car", wantedBy: "2029-01", ...over });
    const prev = doc(
      [
        phase({ key: "p1", title: "Pay the card", endsWhen: { kind: "stage-done", stage: "high-interest-debt" }, endsMonth: "2027-06", allocations: [a("high-interest-debt", 900), a("emergency-fund", 200)] }),
        phase({ key: "p2", title: "Invest", startsMonth: "2027-06" }),
      ],
      {
        priority: ["goal:g1", "goal:g2"],
        goals: [goal({ priority: 1 }), g2({ priority: 2, reachMonth: "2029-06", onTrack: false })],
        risks: [risk("no-ef", "No emergency fund"), risk("match", "Match not confirmed")],
        r: readiness({ successRate: 80 }),
      },
    );
    const next = doc(
      [
        phase({ key: "p1", title: "Pay the card", endsWhen: { kind: "stage-done", stage: "high-interest-debt" }, endsMonth: "2027-03", allocations: [a("high-interest-debt", 1200), a("emergency-fund", 200)] }),
        phase({ key: "p2", title: "Invest", startsMonth: "2027-03" }),
      ],
      {
        priority: ["goal:g2", "goal:g1"],
        goals: [g2({ priority: 1, reachMonth: "2028-12", onTrack: true }), goal({ priority: 2, reachMonth: "2030-05" })],
        risks: [risk("match", "Match not confirmed"), risk("bridge", "Bridge years not covered")],
        r: readiness({ successRate: 84 }),
      },
    );
    expect(planChanges(prev, next, titles)).toEqual([
      "New car: now first in line, was second",
      "New car: on track by December 2028, was 5 months late",
      "Kitchen redo reached: May 2030, was April 2030",
      "Pay the card ends: March 2027, was June 2027",
      "Pay off high-interest debt: $1,200 a month, was $900",
      "Retirement odds: 84%, was 80%",
      "New risk: Bridge years not covered",
      "Risk resolved: No emergency fund",
    ]);
  });

  it("keeps at most eight lines", () => {
    const many = (n: number, amount: number) => Array.from({ length: n }, (_, i) => a(`goal:g${i}`, amount));
    const t = (p: string) => (p.startsWith("goal:") ? `Goal ${p.slice(6)}` : null);
    expect(planChanges(doc([phase({ allocations: many(10, 100) })]), doc([phase({ allocations: many(10, 200) })]), t)).toHaveLength(8);
  });

  it("titles a phase with no title of its own by its stage, and skips a phase whose end it cannot match", () => {
    const prev = doc([phase({ endsWhen: { kind: "stage-done", stage: "emergency-fund" }, endsMonth: "2027-08" }), phase({ key: "p2" })]);
    const next = doc([phase({ endsWhen: { kind: "stage-done", stage: "emergency-fund" }, endsMonth: "2027-10" }), phase({ key: "p2" })]);
    expect(planChanges(prev, next, titles)).toEqual(["Build a full emergency fund ends: October 2027, was August 2027"]);
    const other = doc([phase({ endsWhen: { kind: "goal-reached", goal: "goal:g9" }, endsMonth: "2027-10" }), phase({ key: "p2" })]);
    expect(planChanges(prev, other, titles)).toEqual([]);
  });

  it("says a goal fell behind, and reads a schema 2 version it starts from with its one phase", () => {
    const prev = { schema: 2, monthly: { version: 1, summary: "s", allocations: [a("emergency-fund", 500)], timeline: [], monthlyFreeCash: 2900, fingerprint: "f", model: "m", writtenAt: "x" }, retirement: null };
    const next = doc([phase({ allocations: [a("emergency-fund", 700)] })], { r: null });
    expect(planChanges(prev, next, titles)).toEqual(["Build a full emergency fund: $700 a month, was $500"]);
    const behind = doc([phase({})], { goals: [goal({ reachMonth: "2030-09", onTrack: false })] });
    expect(planChanges(doc([phase({})], { goals: [goal({})] }), behind, titles)).toEqual(["Kitchen redo: 3 months late, was on track"]);
  });

  it("says how long the money lasts on the cautious path, as the page shows it", () => {
    const g = (age: number, p25: number) => ({ age, median: 500_000, p25, p75: 900_000, phase: "retirement" as const });
    const prev = doc([phase({})], { r: readiness({ growth: [g(62, 400_000), g(88, 0)] }) });
    const next = doc([phase({})], { r: readiness({ growth: [g(62, 400_000), g(91, 0)] }) });
    expect(planChanges(prev, next, titles)).toEqual(["Money lasts to: 91, was 88"]);
  });
});
