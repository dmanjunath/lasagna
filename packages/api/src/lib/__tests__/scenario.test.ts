import { describe, it, expect } from "vitest";
import {
  readScenarioDocument,
  documentParts,
  scenarioHeadline,
  scenarioChanges,
  titleFromScenario,
  retirementFingerprint,
  type ScenarioDocument,
} from "../scenario.js";
import type { StoredFinancialPlan } from "../financial-plan.js";
import type { RetirementReadinessSection } from "../../services/retirement-readiness.js";
import type { SimInputs } from "../../services/retirement-sim.js";

// Synthetic figures only.
const monthly = (allocations: StoredFinancialPlan["allocations"], over: Partial<StoredFinancialPlan> = {}): StoredFinancialPlan => ({
  version: 1,
  summary: "A synthetic summary.",
  allocations,
  timeline: [],
  monthlyFreeCash: 2900,
  fingerprint: "f",
  model: "m",
  writtenAt: "2026-11-26T12:00:00.000Z",
  ...over,
});
const readiness = (over: Partial<RetirementReadinessSection> = {}): RetirementReadinessSection => ({
  section: "retirement",
  computed: true,
  currentAge: 38,
  retirementAge: 62,
  planThroughAge: 95,
  successRate: 86,
  targetSuccess: 85,
  verdict: "on_track",
  medianLastsToAge: null,
  blendedExpectedReturn: 0.062,
  growth: [],
  methods: [],
  recommendedStrategy: "constant_dollar",
  drawdownOrder: [],
  generatedAt: "2026-11-26T12:00:00.000Z",
  ...over,
});
const doc = (m: StoredFinancialPlan | null, r: RetirementReadinessSection | null): ScenarioDocument => ({
  schema: 2,
  monthly: m,
  retirement: r ? { assumptions: null, assumes: { retirementAge: r.retirementAge, monthlySpend: 6500 }, readiness: r, schedule: null, strategy: null, fingerprint: "r", builtAt: r.generatedAt } : null,
});
const a = (purpose: string, amountMonthly: number, extra = {}) => ({ purpose, amountMonthly, account: "A savings account", why: "w", ...extra });
const titles = (p: string) => ({ "emergency-fund": "Build a full emergency fund", "invest-rate": "Save and invest 18% of your income" } as Record<string, string>)[p] ?? null;

describe("readScenarioDocument", () => {
  it("reads a version document and drops a part that does not parse", () => {
    const read = readScenarioDocument({ schema: 2, monthly: { nope: 1 }, retirement: null });
    expect(read.monthly).toBeNull();
  });
  it("reads null as an empty document", () => {
    expect(readScenarioDocument(null)).toEqual({ schema: 2, monthly: null, retirement: null });
  });
});

describe("documentParts", () => {
  it("maps a structured report to the retirement part", () => {
    const r = readiness({ successRate: 74 });
    const parts = documentParts({ schema: 2, monthly: null, retirement: null, legacy: { sections: { retirement: r } } }, null);
    expect(parts.retirement?.readiness.successRate).toBe(74);
    expect(parts.legacyHtml).toBeNull();
  });
  it("keeps a freeform report's html as it is", () => {
    const parts = documentParts({ schema: 2, monthly: null, retirement: null, legacy: { freeform: { status: "ready", html: "<p>x</p>" } } }, null);
    expect(parts.retirement).toBeNull();
    expect(parts.legacyHtml).toBe("<p>x</p>");
  });
});

describe("scenarioHeadline", () => {
  it("takes the odds and how long the money lasts from the same readiness run", () => {
    const h = scenarioHeadline(doc(monthly([a("emergency-fund", 1100), a("invest-rate", 900)]), readiness({ successRate: 79, medianLastsToAge: 91 })));
    expect(h).toEqual({ putToWorkMonthly: 2000, monthlyFreeCash: 2900, successRate: 79, moneyLastsToAge: 91, planThroughAge: 95, balanceAtRetirement: null, cautiousLastsToAge: null, weakMarketsLastsToAge: null });
  });
  it("takes the balance at retirement from the projection's median at the retirement age", () => {
    const g = (age: number, median: number) => ({ age, median, p25: median * 0.8, p75: median * 1.2, phase: age < 62 ? "accumulation" as const : "retirement" as const });
    const h = scenarioHeadline(doc(null, readiness({ growth: [g(61, 1_100_000.4), g(62, 1_240_000.6), g(63, 1_200_000)] })));
    expect(h.balanceAtRetirement).toBe(1_240_001);
  });
  it("has no retirement figures when the projection was not computed", () => {
    const h = scenarioHeadline(doc(null, readiness({ computed: false })));
    expect(h.successRate).toBeNull();
    expect(h.moneyLastsToAge).toBeNull();
    expect(h.putToWorkMonthly).toBeNull();
    expect(h.balanceAtRetirement).toBeNull();
  });
  it("says how long the money lasts on the cautious path", () => {
    const r = readiness({
      growth: [
        { age: 62, median: 900000, p25: 600000, p75: 1200000, phase: "retirement" },
        { age: 88, median: 200000, p25: 0, p75: 500000, phase: "retirement" },
      ],
    });
    const doc: ScenarioDocument = { schema: 2, monthly: null, retirement: { assumptions: null, assumes: null, readiness: r, schedule: null, strategy: null, fingerprint: "r", builtAt: r.generatedAt } };
    expect(scenarioHeadline(doc).cautiousLastsToAge).toBe(88);
  });
});

describe("Money lasts to: the more cautious of two ages (owner decision, 7e fix 2)", () => {
  const g = (age: number, p25: number) => ({ age, median: 500_000, p25, p75: 900_000, phase: "retirement" as const });
  const sched = (shortFrom: number | null, tiny = false) =>
    ({ section: "schedule", computed: true, flags: {}, rows: [80, 81, 82, 83, 84, 85].map((age) => ({ age, phase: "retirement", shortfall: shortFrom !== null && age >= shortFrom ? (tiny ? 1 : 9_000) : 0 })) }) as never;
  const withSchedule = (growth: ReturnType<typeof g>[], schedule: unknown): ScenarioDocument => {
    const r = readiness({ growth });
    return { schema: 2, monthly: null, retirement: { assumptions: null, assumes: null, readiness: r, schedule: schedule as never, strategy: null, fingerprint: "r", builtAt: r.generatedAt } };
  };
  it("takes the taxed year-by-year age when it is earlier than weak markets", () => {
    const h = scenarioHeadline(withSchedule([g(62, 400_000), g(85, 0)], sched(82)));
    expect([h.cautiousLastsToAge, h.weakMarketsLastsToAge]).toEqual([82, 85]);
  });
  it("keeps the weak-markets age when it is the earlier one, or the schedule never runs short", () => {
    expect(scenarioHeadline(withSchedule([g(62, 400_000), g(81, 0)], sched(84))).cautiousLastsToAge).toBe(81);
    expect(scenarioHeadline(withSchedule([g(62, 400_000), g(81, 0)], null)).cautiousLastsToAge).toBe(81);
  });
  it("reads a rounding shortfall as lasting, and a schedule run out with weak markets lasting", () => {
    expect(scenarioHeadline(withSchedule([g(62, 400_000)], sched(82, true))).cautiousLastsToAge).toBeNull();
    expect(scenarioHeadline(withSchedule([g(62, 400_000)], sched(83))).cautiousLastsToAge).toBe(83);
  });
});

describe("scenarioChanges", () => {
  const prev = doc(monthly([a("emergency-fund", 500), a("invest-rate", 200), a("new-goal:home_purchase", 1100, { name: "House down payment", targetAmount: 60000, wantedBy: "2028-06" })]), readiness({ successRate: 76, medianLastsToAge: 93 }));
  const next = doc(monthly([a("emergency-fund", 700), a("invest-rate", 400), a("new-goal:home_purchase", 1500, { name: "House down payment", targetAmount: 120000, wantedBy: "2029-03" }), a("protection:term-life", 45)]), readiness({ successRate: 79, medianLastsToAge: 91 }));

  it("says what moved, goal facts first, then money by size, then retirement", () => {
    expect(scenarioChanges(prev, next, titles)).toEqual([
      "House down payment date: March 2029, was June 2028",
      "House down payment target: $120,000, was $60,000",
      "House down payment: $1,500 a month, was $1,100",
      "Build a full emergency fund: $700 a month, was $500",
      "Save and invest 18% of your income: $400 a month, was $200",
      "Get term life insurance: $45 a month, new",
    ]);
  });
  it("keeps at most six lines and puts retirement lines in when there is room", () => {
    const small = doc(monthly([a("emergency-fund", 700)]), readiness({ successRate: 79, medianLastsToAge: null }));
    // How long the money lasts is the cautious path's figure, the one the page shows.
    const runsOut = [{ age: 60, median: 400_000, p25: 300_000, p75: 500_000, phase: "retirement" as const }, { age: 90, median: 100_000, p25: 0, p75: 300_000, phase: "retirement" as const }];
    const before = doc(monthly([a("emergency-fund", 500)]), readiness({ successRate: 76, medianLastsToAge: 90, retirementAge: 60, growth: runsOut }));
    expect(scenarioChanges(before, { ...small, retirement: { ...small.retirement!, readiness: readiness({ successRate: 79, medianLastsToAge: null, retirementAge: 62 }) } }, titles)).toEqual([
      "Build a full emergency fund: $700 a month, was $500",
      "Retirement age: 62, was 60",
      "Retirement odds: 79%, was 76%",
      "Money lasts to: 95+, was 90",
    ]);
  });
  it("says when a purpose stops getting money", () => {
    expect(scenarioChanges(doc(monthly([a("invest-rate", 200)]), null), doc(monthly([]), null), titles)).toEqual([
      "Save and invest 18% of your income: none, was $200 a month",
    ]);
  });
  it("has nothing to compare on a first version", () => {
    expect(scenarioChanges(null, next, titles)).toEqual([]);
  });
});

describe("titleFromScenario", () => {
  it("is the first line, cut at a word under 80 characters", () => {
    expect(titleFromScenario("We buy a house\nwith 20% down")).toBe("We buy a house");
    const long = "word ".repeat(30);
    const t = titleFromScenario(long);
    expect(t.length).toBeLessThanOrEqual(80);
    expect(t.endsWith("…")).toBe(true);
  });
});

describe("retirementFingerprint", () => {
  const inputs = { currentAge: 38, retirementAge: 62, planThroughAge: 95, startingBalance: 230000, monthlySavings: 1800, monthlySpend: 6500, ssMonthly: 2700, ssClaimAge: 67, otherMonthly: 0, otherStartAge: 62 } as SimInputs;
  it("ignores a small move in balances and spending", () => {
    expect(retirementFingerprint({ ...inputs, startingBalance: 236000, monthlySpend: 6560 })).toBe(retirementFingerprint(inputs));
  });
  it("changes on a big move", () => {
    expect(retirementFingerprint({ ...inputs, startingBalance: 300000 })).not.toBe(retirementFingerprint(inputs));
    expect(retirementFingerprint({ ...inputs, retirementAge: 60 })).not.toBe(retirementFingerprint(inputs));
    expect(retirementFingerprint({ ...inputs, monthlySpend: 7000 })).not.toBe(retirementFingerprint(inputs));
  });
});
