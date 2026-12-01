import { describe, it, expect } from "vitest";
import { MARKET_MODEL } from "../../services/market-assumptions.js";
import { addMonths, assumptionLines, cautiousLastsToAge, checkedLede, endsWhenText, firstSentences, goalLines, journeyProgress, monthOf, monthsBetween, planRisks, plainPosition, standView, suggestionLines, templatedNowSteps, tidyNumbers } from "../plan-computed.js";
import type { JourneyStage } from "../journey-stages.js";
import type { DebtAccount } from "../debt-accounts.js";
import type { PlanGroup } from "../financial-plan.js";
import type { PathGoal } from "../path-context.js";
import type { PlanPhase } from "../plan-document.js";
import type { ProtectionEntry } from "../protection.js";
import type { RetirementReadinessSection } from "../../services/retirement-readiness.js";

// Synthetic figures only.
const growth = (p25s: number[]): RetirementReadinessSection["growth"] =>
  p25s.map((p25, i) => ({ age: 60 + i, p25, median: p25 + 1000, p75: p25 + 2000, phase: i < 2 ? "accumulation" : "retirement" }));
const readiness = (over: Partial<RetirementReadinessSection>): RetirementReadinessSection =>
  ({ section: "retirement", computed: true, retirementAge: 62, planThroughAge: 95, growth: [], ...over }) as RetirementReadinessSection;

describe("month helpers", () => {
  it("adds months across years and counts months between", () => {
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(addMonths("2026-11", 0)).toBe("2026-11");
    expect(monthsBetween("2026-11", "2028-06")).toBe(19);
    expect(monthOf(new Date("2026-11-28T10:00:00Z"))).toBe("2026-11");
  });
});

describe("cautiousLastsToAge", () => {
  it("is the first retirement age whose 25th percentile balance is gone", () => {
    expect(cautiousLastsToAge(readiness({ growth: growth([500, 400, 300, 0, -10]) }))).toBe(63);
  });
  it("ignores the accumulation years, and is null when it lasts", () => {
    expect(cautiousLastsToAge(readiness({ growth: growth([0, 0, 300, 200]) }))).toBeNull();
  });
  it("is null when the projection was not computed", () => {
    expect(cautiousLastsToAge(readiness({ computed: false, growth: growth([0, 0, 0]) }))).toBeNull();
    expect(cautiousLastsToAge(null)).toBeNull();
  });
});

const goal = (over: Partial<PathGoal>): PathGoal => ({
  id: "g1", name: "Kitchen redo", category: "home_repair", targetAmount: 25000, currentAmount: 5000, deadline: new Date("2028-06-15T00:00:00Z"), details: null, ...over,
});
const phase = (allocations: PlanPhase["allocations"]): PlanPhase => ({
  key: "p1", title: "", focus: "", endsWhen: { kind: "ongoing" }, allocations, startsMonth: "2026-11", endsMonth: null, freeCash: 3000,
});
const NOW = new Date("2026-11-28T10:00:00Z");

describe("goalLines", () => {
  it("dates a funded goal from what phase 1 puts in, and says whether it is on time", () => {
    const [g] = goalLines({ goals: [goal({})], phase: phase([{ amountMonthly: 1000, purpose: "goal:g1", account: "Savings", why: "For the kitchen." }]), now: NOW });
    expect(g).toMatchObject({ key: "goal:g1", kind: "goal", name: "Kitchen redo", priority: 1, why: "$1,000 a month reaches $25,000 about Jul 2028.", target: 25000, saved: 5000, wantedBy: "2028-06", fundedMonthly: 1000, reachMonth: "2028-07", unlockPhase: 0 });
    expect(g!.onTrack).toBe(false);
    expect(g!.requiredMonthly).toBe(1053); // 20,000 over 19 months, rounded up
  });

  it("marks a goal with no money in phase 1 as not funded, with no reach date", () => {
    const [g] = goalLines({ goals: [goal({})], phase: phase([]), now: NOW });
    expect(g).toMatchObject({ fundedMonthly: 0, reachMonth: null, onTrack: null, unlockPhase: null });
  });

  it("counts a goal already saved as reached now, and on time", () => {
    const [g] = goalLines({ goals: [goal({ currentAmount: 26000 })], phase: phase([]), now: NOW });
    expect(g).toMatchObject({ reachMonth: "2026-11", onTrack: true, requiredMonthly: null });
  });

  it("adds a scenario's new goal from its allocation, and orders funded goals first in the plan's order", () => {
    const lines = goalLines({
      goals: [goal({ id: "g2", name: "Trip", deadline: new Date("2027-05-01T00:00:00Z") }), goal({})],
      phase: phase([
        { amountMonthly: 1500, purpose: "new-goal:home_purchase", account: "House fund", why: "Builds the down payment.", name: "House down payment", targetAmount: 120000, wantedBy: "2029-03" },
        { amountMonthly: 500, purpose: "goal:g1", account: "Savings", why: "Kitchen." },
      ]),
      now: NOW,
    });
    expect(lines.map((l) => [l.key, l.priority])).toEqual([["new-goal:home_purchase", 1], ["goal:g1", 2], ["goal:g2", 3]]);
    // 120,000 at $1,500 a month is 80 months from Nov 2026.
    expect(lines[0]).toMatchObject({ kind: "new-goal", saved: 0, target: 120000, wantedBy: "2029-03", reachMonth: "2033-07", onTrack: false });
  });

  it("funds a debt payoff goal from the plan's debt payoff money, and dates it from that", () => {
    const [g] = goalLines({
      goals: [goal({ id: "d", name: "Become debt free", category: "debt_payoff", targetAmount: 8000, currentAmount: 1200, deadline: new Date("2029-12-01T00:00:00Z") })],
      phase: phase([
        { amountMonthly: 1500, purpose: "high-interest-debt", account: "The card", why: "Clears the card." },
        { amountMonthly: 200, purpose: "low-interest-debt", account: "The loan", why: "Then the loan." },
      ]),
      now: NOW,
    });
    // 6,800 left at $1,700 a month is 4 months from Nov 2026.
    expect(g).toMatchObject({ fundedMonthly: 1700, reachMonth: "2027-03", onTrack: true, unlockPhase: 0, why: "Clears the card." });
  });

  it("funds a retirement goal from the plan's investing money, dated by the projection's median", () => {
    const [g] = goalLines({
      goals: [goal({ id: "r", name: "Retirement savings", category: "retirement", targetAmount: 1_000_000, currentAmount: 65000, deadline: null })],
      phase: phase([
        { amountMonthly: 300, purpose: "employer-match", account: "401(k)", why: "The match." },
        { amountMonthly: 2000, purpose: "invest-multiple", account: "Brokerage", why: "Invests the rest." },
      ]),
      now: NOW,
      projection: { currentAge: 30, growth: [{ age: 30, median: 70000 }, { age: 40, median: 600000 }, { age: 45, median: 1_100_000 }] },
    });
    expect(g).toMatchObject({ fundedMonthly: 2300, reachMonth: "2041-11", onTrack: null });
  });

  it("funds an emergency fund goal from the plan's emergency fund money", () => {
    const [g] = goalLines({
      goals: [goal({ id: "e", category: "emergency_fund", targetAmount: 10000, currentAmount: 4000, deadline: null })],
      phase: phase([{ amountMonthly: 1000, purpose: "emergency-fund", account: "Savings", why: "Six months." }]),
      now: NOW,
    });
    expect(g).toMatchObject({ fundedMonthly: 1000, reachMonth: "2027-05" });
  });

  it("leaves out a goal with no target", () => {
    expect(goalLines({ goals: [goal({ targetAmount: 0 })], phase: phase([]), now: NOW })).toEqual([]);
  });
});

const group = (over: Partial<PlanGroup>): PlanGroup => ({
  purpose: "emergency-fund", kind: "stage", title: "Build a full emergency fund", step: 4, totalMonthly: 900,
  allocations: [{ amountMonthly: 900, account: "Joint savings", why: "Six months by autumn." }], newGoal: null, ...over,
});
const will: ProtectionEntry = { key: "protection:will", item: "will", title: "Write a will", detail: "Says who gets what you own", done: false };
const COPY = /[—–·;]/;

describe("templatedNowSteps", () => {
  it("writes one step per funded purpose, with the amount and the accounts", () => {
    const steps = templatedNowSteps({
      groups: [group({}), group({ purpose: "invest-rate", title: "Invest 15%", step: 5, totalMonthly: 600, allocations: [
        { amountMonthly: 300, account: "Sam Roth IRA", why: "Both Roth IRAs." }, { amountMonthly: 300, account: "Priya Roth IRA", why: "Both Roth IRAs." },
      ] })],
      protection: [], matchMissing: false, notSureCards: [],
    });
    expect(steps).toEqual([
      { key: "emergency-fund", purpose: "emergency-fund", title: "Send $900 a month to Joint savings", detail: "Six months by autumn.", amountMonthly: 900, source: "allocation" },
      { key: "invest-rate", purpose: "invest-rate", title: "Send $600 a month to Sam Roth IRA and Priya Roth IRA", detail: "Both Roth IRAs.", amountMonthly: 600, source: "allocation" },
    ]);
  });

  it("reads an account that starts with an article as part of the sentence", () => {
    const [s] = templatedNowSteps({ groups: [group({ allocations: [{ amountMonthly: 900, account: "Your workplace retirement plan", why: "w" }] })], protection: [], matchMissing: false, notSureCards: [] });
    expect(s!.title).toBe("Send $900 a month to your workplace retirement plan");
  });

  it("adds the protection items that need only a tick, and the data the plan is missing", () => {
    const steps = templatedNowSteps({ groups: [], protection: [will, { ...will, key: "protection:trust", item: "trust", done: true }], matchMissing: true, notSureCards: [{ id: "c1", name: "Travel card" }] });
    expect(steps.map((s) => [s.key, s.source, s.amountMonthly])).toEqual([
      ["protection:will", "protection", null], ["gap:employer-match", "data-gap", null], ["gap:card:c1", "data-gap", null],
    ]);
    expect(steps[0]!.title).toBe("Write a will");
    expect(steps[2]!.title).toBe("Tell us if Travel card carries a balance");
    expect(steps[2]!.purpose).toBe("high-interest-debt");
    for (const s of steps) expect(`${s.title} ${s.detail}`).not.toMatch(COPY);
  });

  it("skips a protection item the plan already funds, and stops at 8", () => {
    const groups = Array.from({ length: 9 }, (_, i) => group({ purpose: `goal:g${i}`, kind: "goal", step: null, title: `Goal ${i}` }));
    expect(templatedNowSteps({ groups, protection: [], matchMissing: false, notSureCards: [] })).toHaveLength(8);
    expect(templatedNowSteps({ groups: [group({ purpose: "protection:will", kind: "protection" })], protection: [will], matchMissing: false, notSureCards: [] })).toHaveLength(1);
  });
});

const flags = (over: Record<string, unknown> = {}) => ({ bridge: null, firstShortfallAge: null, depleted: false, rmd: null, ...over });
const baseRisk = {
  readiness: null, scheduleFlags: null, cautiousLastsTo: null, fundedPurposes: new Set<string>(),
  stages: [{ key: "emergency-fund", status: "done" }, { key: "high-interest-debt", status: "done" }] as never,
  debts: [], matchMissing: false, notSureCards: [], portfolio: null, watchouts: [], actionKeys: new Set<string>(),
};

// A card with every field payoffStanding reads, set so it is a carrier.
const card = (over: Partial<DebtAccount>): DebtAccount => ({
  id: "d1", name: "Travel card", mask: null, type: "credit", subtype: "credit card", balance: 4200, apr: 24.9, minimumPayment: 120,
  minimumPaymentEstimated: false, minimumPaymentAssumedApr: null, termMonths: null, originationDate: null, payoffDate: null,
  propertyAccountId: null, liabilitySource: null, liabilityLastSyncedAt: null, lastUpdated: null,
  lastStatementBalance: null, lastPaymentAmount: null, paidInFullMonthly: false, carryStatus: "carries-balance", carryByUser: false, ...over,
});

describe("planRisks", () => {
  it("is empty when nothing is flagged", () => {
    expect(planRisks(baseRisk)).toEqual([]);
  });

  it("says when the money runs out in weak markets, and an uncovered bridge", () => {
    const r = planRisks({ ...baseRisk, cautiousLastsTo: 84, scheduleFlags: flags({ bridge: { fromAge: 55, toAge: 59, covered: false, shortfallTotal: 38000 } }) as never });
    expect(r.map((x) => [x.key, x.severity, x.covered])).toEqual([["depletion", "negative", false], ["bridge", "negative", false]]);
    expect(r[0]!.title).toBe("Money may run out at 84");
    expect(r[1]!.title).toBe("Short $38,000 before 59½");
    expect(r[0]!.link).toEqual({ label: "See In retirement", section: "readiness" });
  });

  it("marks the emergency fund and card debt as covered when phase 1 funds them, and sorts covered last", () => {
    const r = planRisks({
      ...baseRisk,
      stages: [{ key: "emergency-fund", status: "upcoming" }, { key: "high-interest-debt", status: "current" }] as never,
      debts: [card({})],
      fundedPurposes: new Set(["high-interest-debt"]),
      matchMissing: true,
    });
    expect(r.map((x) => [x.key, x.covered])).toEqual([["emergency-fund", false], ["match-unknown", false], ["high-interest-debt", true]]);
  });

  it("gives no emergency fund risk when the fund is full, though the journey has not reached its stage", () => {
    const r = planRisks({ ...baseRisk, stages: [{ key: "emergency-fund", status: "upcoming", progress: 100 }, { key: "high-interest-debt", status: "done" }] as never });
    expect(r).toEqual([]);
  });

  it("gives no high-interest risk for a card paid in full each month", () => {
    const r = planRisks({
      ...baseRisk,
      stages: [{ key: "emergency-fund", status: "done" }, { key: "high-interest-debt", status: "current" }] as never,
      debts: [card({ carryStatus: "pays-in-full" })],
    });
    expect(r.map((x) => x.key)).not.toContain("high-interest-debt");
  });

  it("flags a concentrated asset class, and keeps a healed strategy's watchouts", () => {
    const r = planRisks({
      ...baseRisk,
      portfolio: { section: "portfolio", totalValue: 100000, classes: [{ name: "US Stocks", value: 70000, weight: 70, categories: [{ name: "Total Market", value: 30000, weight: 30 }] }], generatedAt: "" },
      watchouts: [{ title: "Watch one", detail: "Detail one." }],
    });
    expect(r.map((x) => x.key)).toEqual(["concentration", "watch:0"]);
    expect(r[0]!.title).toBe("US Stocks is 70% of your portfolio");
  });

  it("does not read a broad fund style or a cash-heavy portfolio as concentrated", () => {
    const r = planRisks({
      ...baseRisk,
      portfolio: { section: "portfolio", totalValue: 100000, classes: [
        { name: "Cash", value: 65000, weight: 65, categories: [{ name: "Savings & Checking", value: 65000, weight: 65 }] },
        { name: "US Stocks", value: 35000, weight: 35, categories: [{ name: "Total Market", value: 35000, weight: 35 }] },
      ], generatedAt: "" },
    });
    expect(r).toEqual([]);
  });

  it("writes copy with no dashes, middots or semicolons", () => {
    const r = planRisks({ ...baseRisk, cautiousLastsTo: 84, matchMissing: true, notSureCards: [{ id: "c", name: "Card" }] });
    for (const x of r) expect(`${x.title} ${x.detail} ${x.link?.label ?? ""}`).not.toMatch(/[—–·;]/);
  });
});

describe("assumptionLines", () => {
  it("states Social Security in today's money, like every other line (owner run, 2026-11-29)", () => {
    // The schedule inflates it from the retirement age: retiring at 36, the age-67 row is 31 years of inflation on.
    const nominal = 50000 * Math.pow(1 + MARKET_MODEL.inflation.mean, 31);
    const lines = assumptionLines({
      assumes: { retirementAge: 36, monthlySpend: 15000 },
      readiness: { computed: true, blendedExpectedReturn: 0.07, planThroughAge: 90 } as never,
      scheduleRows: [{ age: 67, guaranteedIncome: { socialSecurity: nominal } }] as never,
      takeHomeMonthly: 16000, takeHomeSource: "deposits",
    });
    expect(lines.find((l) => l.key === "ss")?.value).toBe("$50,000 a year from 67");
  });

  it("states what the projection ran on, with a Change link on the ones the household sets", () => {
    const lines = assumptionLines({
      assumes: { retirementAge: 62, monthlySpend: 6500 },
      readiness: { computed: true, blendedExpectedReturn: 0.055, planThroughAge: 95 } as never,
      scheduleRows: [{ age: 66, guaranteedIncome: { socialSecurity: 0 } }, { age: 67, guaranteedIncome: { socialSecurity: 32400 } }] as never,
      takeHomeMonthly: 11800, takeHomeSource: "deposits",
    });
    expect(lines.map((l) => [l.label, l.value])).toEqual([
      ["Retire at", "62"], ["Spending in retirement", "$6,500 a month"], ["Growth", "5.5% a year"], ["Inflation", "3% a year"],
      ["Social Security", "$27,949 a year from 67"], ["Plan through", "Age 95"], ["Take-home", "$11,800 a month, from paychecks"], ["One-time purchases", "Left out"],
    ]);
    expect(lines[0]!.href).toBe("/profile#financial");
    expect(lines[2]!.href).toBeNull();
    expect(lines.at(-1)!.info).toMatch(/feedback/);
  });

  it("says the saving is averaged across the plan's phases, on a plan with more than one", () => {
    const lines = assumptionLines({ assumes: null, readiness: null, scheduleRows: [], takeHomeMonthly: 0, takeHomeSource: "estimate", phasedSaving: 825 });
    const saving = lines.find((l) => l.key === "saving")!;
    expect([saving.label, saving.value]).toEqual(["Saving for retirement", "$825 a month, averaged over the phases"]);
    expect(saving.info).toMatch(/does not see when/);
    expect(saving.info).not.toMatch(/[—–·;]/);
  });

  it("says how much of take-home is rent", () => {
    const value = (takeHomeSource: "deposits" | "estimate") =>
      assumptionLines({ assumes: null, readiness: null, scheduleRows: [], takeHomeMonthly: 15100, takeHomeSource, rentalMonthly: 3300 }).find((l) => l.key === "take-home")!.value;
    expect(value("deposits")).toBe("$15,100 a month, from paychecks and $3,300 of rent after the rental costs");
    expect(value("estimate")).toBe("$15,100 a month, estimated from income, with $3,300 of rent after the rental costs");
  });

  it("leaves out what was not computed", () => {
    const lines = assumptionLines({ assumes: null, readiness: null, scheduleRows: [], takeHomeMonthly: 0, takeHomeSource: "estimate" });
    expect(lines.map((l) => l.key)).toEqual(["one-time"]);
  });
});

describe("standView", () => {
  const tt = (total: number) => ({ total, count: total > 0 ? 1 : 0 });
  it("splits take-home into spending and what is left, and names assets and debts by type from Home's figures", () => {
    const s = standView({
      worth: { assets: 300000.4, debt: 12399.6, netWorth: 287600.8, byType: {
        cash: tt(70000.3), investments: tt(230000.1), realEstate: tt(0), alternative: tt(0), creditCards: tt(0), loans: tt(12399.6),
      } },
      takeHomeMonthly: 11800, spendingMonthly: 8900, freeCashMonthly: 2900, rentalMonthly: 1500,
    });
    expect(s).toEqual({
      takeHomeMonthly: 11800, rentalMonthly: 1500, spendingMonthly: 8900, freeCashMonthly: 2900,
      // Each total rounded once, as Home rounds it, never a sum of rounded parts.
      netWorth: 287601, assetsTotal: 300000, debtsTotal: 12400,
      assets: [{ key: "investment", label: "Investments", value: 230000 }, { key: "depository", label: "Cash", value: 70000 }],
      debts: [{ key: "loan", label: "Loans", value: 12400 }],
    });
  });
});

describe("risk coverage", () => {
  it("covers a risk whose purpose the current phase funds or a live action serves, and states the card's own rate", () => {
    const stages = [{ key: "emergency-fund", status: "upcoming", progress: 40 }, { key: "high-interest-debt", status: "current" }] as never;
    const r = planRisks({ ...baseRisk, stages, debts: [card({ apr: 24.99 })], actionKeys: new Set(["emergency-fund"]) });
    expect(r.find((x) => x.key === "emergency-fund")!.covered).toBe(true);
    const hi = r.find((x) => x.key === "high-interest-debt")!;
    expect(hi.covered).toBe(false);
    expect(hi.detail).toContain("24.99%");
    expect(hi.detail).not.toContain("or more");
  });

  it("reads a healed strategy's watchout as covered when it names a step the plan funds, and keeps its first sentence with whole numbers", () => {
    const r = planRisks({
      ...baseRisk,
      fundedPurposes: new Set(["employer-match"]),
      watchouts: [
        { title: "Employer match is the unfinished first step", detail: "Your journey shows the match. Skipping it forfeits money." },
        { title: "Large cash share", detail: "Cash is 36.48% of your portfolio, about $38,710.50 today. More text." },
      ],
    });
    expect(r.map((x) => [x.key, x.covered])).toEqual([["watch:0", true], ["watch:1", null]]);
    expect(r[0]!.detail).toBe("The plan sets it up now.");
    expect(r[1]!.detail).toBe("Cash is 36% of your portfolio, about $38,711 today.");
  });
});

describe("sentences", () => {
  it("keeps the first n sentences, never splitting on a decimal or an abbreviation", () => {
    expect(firstSentences("Save $1.5M by 59½. Then e.g. invest 5.5% a year. Third. Fourth. Fifth.", 4)).toBe("Save $1.5M by 59½. Then e.g. invest 5.5% a year. Third. Fourth.");
    expect(firstSentences("One only", 4)).toBe("One only");
  });
  it("rounds cents and two-decimal percents in model text", () => {
    expect(tidyNumbers("Cash is 36.48% or $38,710.50, rate 5.5%.")).toBe("Cash is 36% or $38,711, rate 5.5%.");
  });
});

describe("checkedLede", () => {
  const late = { key: "new-goal:home_purchase", kind: "new-goal", name: "House down payment", priority: 1, why: null, target: 90000, saved: 0, wantedBy: "2028-12", unlockPhase: 0, requiredMonthly: 3750, fundedMonthly: 2215, reachMonth: "2030-04", onTrack: false } as const;
  const facts = { allocatedMonthly: 4115, groups: [{ kind: "new-goal", title: "House down payment", totalMonthly: 2215 }], endsLine: null };
  it("keeps a lede that agrees with the computed goal dates, cut to four sentences", () => {
    expect(checkedLede("One. Two. Three. Four. Five.", [], facts)).toBe("One. Two. Three. Four.");
  });
  it("writes the lede from computed facts when the stored one dates a goal the computed date contradicts", () => {
    const out = checkedLede("To buy the house in 2028, the money goes to the house.", [late], facts);
    expect(out).not.toContain("2028,");
    expect(out).toBe("The plan puts $4,115 a month to work: $2,215 toward your house down payment.");
    expect(out).not.toMatch(/[—–·;]/);
  });
});

describe("checkedLede money figures", () => {
  const facts = { allocatedMonthly: 4115, groups: [], endsLine: null, fundFigures: [11417, 1000, 38711] };
  it("drops a sentence stating an emergency fund figure more than 5% off the computed one", () => {
    expect(checkedLede("The match comes first. Then the plan builds your $10,655 emergency fund. It invests the rest.", [], facts))
      .toBe("The match comes first. It invests the rest.");
  });
  it("keeps a fund figure within 5%, and any sentence about other money", () => {
    const lede = "The plan builds your $11,400 emergency fund. It pays $2,879 off the card.";
    expect(checkedLede(lede, [], facts)).toBe(lede);
  });
  it("writes the lede from code when nothing is left", () => {
    expect(checkedLede("Build a $10,655 emergency fund.", [], facts)).toBe("The plan puts $4,115 a month to work.");
  });
});

describe("endsWhenText", () => {
  const stages = [{ key: "employer-match", target: null }, { key: "emergency-fund", target: 10655 }] as never;
  it("words a phase's end from the stage's own done condition", () => {
    expect(endsWhenText({ kind: "stage-done", stage: "employer-match" }, stages, [], 4)).toBe("your full 4% match is set up");
    expect(endsWhenText({ kind: "stage-done", stage: "emergency-fund" }, stages, [], null)).toBe("your emergency fund holds $10,655");
    expect(endsWhenText({ kind: "stage-done", stage: "high-interest-debt" }, stages, [], null)).toBe("your high-interest debt is paid off");
    expect(endsWhenText({ kind: "stage-done", stage: "invest-rate" }, [{ key: "invest-rate", target: 1 }] as never, [], null)).toBe("you save enough for your retirement target");
    expect(endsWhenText({ kind: "goal-reached", goal: "goal:g1" }, stages, [{ key: "goal:g1", name: "Kitchen redo" }], null)).toBe("Kitchen redo is reached");
    expect(endsWhenText({ kind: "ongoing" }, stages, [], null)).toBeNull();
  });
});

describe("re-gate fixes", () => {
  it("replaces a late goal's stored reason with what the plan's money reaches, and any reason dating it otherwise", () => {
    const [late] = goalLines({
      goals: [],
      phase: phase([{ amountMonthly: 2215, purpose: "new-goal:home_purchase", account: "House fund", why: "Builds the down payment for your house in 2028.", name: "House down payment", targetAmount: 90000, wantedBy: "2028-12" }]),
      now: NOW,
    });
    expect(late!.why).toBe("$2,215 a month reaches $90,000 about Apr 2030.");
    const [onTime] = goalLines({
      goals: [goal({ deadline: new Date("2030-06-01T00:00:00Z") })],
      phase: phase([{ amountMonthly: 1000, purpose: "goal:g1", account: "Savings", why: "Ready by 2027 for the kitchen.", name: undefined }]),
      now: NOW,
    });
    expect(onTime!.why).toBe("$1,000 a month reaches $25,000 about Jul 2028.");
    const [keep] = goalLines({ goals: [goal({ deadline: new Date("2030-06-01T00:00:00Z") })], phase: phase([{ amountMonthly: 1000, purpose: "goal:g1", account: "Savings", why: "For the kitchen." }]), now: NOW });
    expect(keep!.why).toBe("For the kitchen.");
  });

  it("shows a watchout tied to no step as a note, uncounted, drops one that says there is no exposure, and words a covered one shortly", () => {
    const r = planRisks({
      ...baseRisk,
      fundedPurposes: new Set(["employer-match"]),
      watchouts: [
        { title: "Tax picture", detail: "Taxes are not modelled. More." },
        { title: "Retirement is at 65, with no bridge to 59½", detail: "Because you retire after 59½, there is no early-retirement bridge." },
        { title: "Employer match is the unfinished first step", detail: "Skipping it forfeits money." },
      ],
    });
    expect(r.map((x) => [x.key, x.covered])).toEqual([["watch:2", true], ["watch:0", null]]);
    expect(r[0]!.detail).toBe("The plan sets it up now.");
  });

  it("writes a lede that says where the money goes, with no dates", () => {
    const late = { key: "new-goal:home_purchase", kind: "new-goal", name: "House down payment", priority: 1, why: null, target: 90000, saved: 0, wantedBy: "2028-12", unlockPhase: 0, requiredMonthly: 3750, fundedMonthly: 2215, reachMonth: "2030-04", onTrack: false } as const;
    const out = checkedLede("To buy the house in 2028.", [late], {
      allocatedMonthly: 4115,
      groups: [
        { kind: "stage", title: "Get your full employer match of 4%", totalMonthly: 300 },
        { kind: "new-goal", title: "House down payment", totalMonthly: 2215 },
      ],
      endsLine: "your full 4% match is set up",
    });
    expect(out).toBe("The plan puts $4,115 a month to work: $300 to get your full employer match of 4% and $2,215 toward your house down payment. This holds until your full 4% match is set up.");
    expect(out).not.toMatch(/20\d\d/);
  });
});

describe("goalLines across phases (slice 7b)", () => {
  // Kitchen redo: $25,000 target, $5,000 saved (the fixture). Synthetic.
  const ph = (startsMonth: string, endsMonth: string | null, amount: number): PlanPhase => ({
    key: "p", title: "", focus: "", endsWhen: endsMonth ? { kind: "stage-done", stage: "high-interest-debt" } : { kind: "ongoing" }, startsMonth, endsMonth, freeCash: 0,
    allocations: amount > 0 ? [{ amountMonthly: amount, purpose: "goal:g1", account: "Savings", why: "Phase money." }] : [],
  });

  it("dates a goal from every phase's money, from the current phase on", () => {
    // $500 a month to Jun 2027 (7 months, $3,500), then $1,000: the other $16,500 takes 17 months, so Nov 2028.
    const phases = [ph("2026-11", "2027-06", 500), ph("2027-06", null, 1000)];
    const [g] = goalLines({ goals: [goal({ deadline: new Date("2028-12-01T00:00:00Z") })], phase: phases[0]!, phases, current: 0, now: NOW });
    expect(g).toMatchObject({ fundedMonthly: 500, reachMonth: "2028-11", onTrack: true, unlockPhase: 0 });
  });

  it("starts a goal a later phase funds there", () => {
    const phases = [ph("2026-11", "2027-06", 0), ph("2027-06", null, 1000)];
    const [g] = goalLines({ goals: [goal({})], phase: phases[0]!, phases, current: 0, now: NOW });
    expect(g).toMatchObject({ fundedMonthly: 0, reachMonth: "2029-02", unlockPhase: 1 });
  });

  it("orders goals and takes their reasons from the plan's goal priority", () => {
    const phases = [ph("2026-11", null, 500)];
    const goals = [goal({ deadline: null }), goal({ id: "g2", name: "Boat", targetAmount: 9000, currentAmount: 0, deadline: null })];
    const lines = goalLines({ goals, phase: phases[0]!, phases, current: 0, now: NOW, priority: [{ key: "goal:g2", why: "The boat comes first." }, { key: "goal:g1", why: "Then the kitchen." }] });
    expect(lines.map((l) => [l.key, l.priority, l.why])).toEqual([["goal:g2", 1, "The boat comes first."], ["goal:g1", 2, "Then the kitchen."]]);
  });
});

describe("journeyProgress", () => {
  // Synthetic stages in the journey view's shape: steps 1 to 4 done, on step 5, the rest ahead.
  const st = (key: string, order: number, status: JourneyStage["status"], over: Partial<JourneyStage> = {}): JourneyStage =>
    ({ key, order, title: `Step ${order} title`, subtitle: null, unit: null, target: null, current: null, progress: null, status, markedByUser: false, ...over }) as JourneyStage;
  const stages = (over: Partial<Record<string, Partial<JourneyStage>>> = {}): JourneyStage[] => [
    st("starter-fund", 1, "done", { unit: "usd", target: 1000, current: 64000, ...over["starter-fund"] }),
    st("employer-match", 2, "done", { subtitle: "No match to collect", ...over["employer-match"] }),
    st("high-interest-debt", 3, "done", { unit: "usd", current: 0, subtitle: "Nothing owed at 8% or more", ...over["high-interest-debt"] }),
    st("emergency-fund", 4, "done", { unit: "usd", target: 48000, current: 64000, ...over["emergency-fund"] }),
    st("invest-rate", 5, "current", { unit: "pct", target: 20, current: -12, ...over["invest-rate"] }),
    st("invest-multiple", 6, "upcoming", { unit: "usd", target: 6470000, current: 6170000, ...over["invest-multiple"] }),
    st("low-interest-debt", 7, "upcoming", { unit: "usd", current: 1340000, ...over["low-interest-debt"] }),
    st("financial-independence", 8, "upcoming", { unit: "usd", current: 6170000, ...over["financial-independence"] }),
  ];
  const mortgage = card({ id: "m1", name: "Home loan", type: "loan", subtype: "mortgage", balance: 1340000, apr: 3.1, carryStatus: null as never });
  const base = {
    stages: stages(), rateSource: "savings" as const, spendingMonthly: 8000, freeCashMonthly: -5450, debts: [mortgage],
    phases: [{ groups: [{ purpose: "invest-rate", totalMonthly: 0 }] }, { groups: [{ purpose: "invest-rate", totalMonthly: 900 }, { purpose: "invest-multiple", totalMonthly: 400 }] }],
  };

  it("gives every step its status, its own measure and the phase that funds it", () => {
    const rows = journeyProgress(base);
    expect(rows.map((r) => [r.order, r.status, r.evidence, r.bar, r.phase])).toEqual([
      [1, "done", "$64,000 in cash", 100, null],
      [2, "done", "No match to collect", null, null],
      [3, "done", "Nothing owed at 8% or more", null, null],
      [4, "done", "8 months of spending saved", 100, null],
      [5, "now", "Spending is $5,450 a month over income", 0, 2],
      [6, "upcoming", "$6.17M of $6.47M, 95% there", 95, 2],
      [7, "upcoming", "$1.34M of mortgages under 8%", null, null],
      [8, "upcoming", "Investments cover 95% of what you spend", 95, null],
    ]);
    expect(rows[0]!.title).toBe("Step 1 title");
  });

  it("shows a later step's real progress, and says when it already meets its target", () => {
    const rows = journeyProgress({ ...base, freeCashMonthly: 3000, stages: stages({ "invest-rate": { current: 31 }, "invest-multiple": { current: 7000000 } }) });
    expect(rows[4]).toMatchObject({ evidence: "31% of gross income saved, 20% is the target", bar: 100, met: true });
    expect(rows[5]).toMatchObject({ status: "upcoming", evidence: "$7.00M invested, past the $6.47M target", bar: 100, met: true });
    expect(rows[7]!.evidence).toBe("Your investments cover what you spend");
    expect(rows[6]!.met).toBe(false);
  });

  it("says the rate is already enough when the target is the solver's floor", () => {
    const rows = journeyProgress({ ...base, freeCashMonthly: 3000, stages: stages({ "invest-rate": { target: 1, current: 48 } }) });
    expect(rows[4]).toMatchObject({ evidence: "You already save enough for your retirement target", bar: 100, met: true });
  });

  it("measures an unfinished fund in dollars, a rate as invested, and a step done by a tick as the household's own", () => {
    const rows = journeyProgress({
      ...base, rateSource: "investments", freeCashMonthly: 500,
      stages: stages({
        "starter-fund": { status: "done", current: 400, markedByUser: true },
        "emergency-fund": { status: "current", current: 12000 },
        "invest-rate": { status: "upcoming", current: 8 },
        "low-interest-debt": { current: 9000 },
      }),
      debts: [card({ id: "l1", name: "Car loan", type: "loan", subtype: "auto", balance: 9000, apr: 4.2 })],
    });
    expect(rows[0]).toMatchObject({ evidence: "You marked this done", bar: null });
    expect(rows[3]).toMatchObject({ status: "now", evidence: "$12,000 of $48,000, 25% there", bar: 25 });
    expect(rows[4]).toMatchObject({ evidence: "8% of gross income invested, 20% is the target", bar: 40 });
    expect(rows[6]!.evidence).toBe("$9,000 owed under 8%");
  });

  it("measures the match against what it takes when the household said what they put in", () => {
    const match = { "employer-match": { status: "current" as const, subtitle: "Put in 6% of your pay to get all of it." } };
    expect(journeyProgress({ ...base, stages: stages(match), match: { limitPct: 6, contributionPct: 4 } })[1]).toMatchObject({ status: "now", evidence: "You put in 4% of the 6% it takes", bar: 67, met: false });
    expect(journeyProgress({ ...base, stages: stages(match), match: { limitPct: 6, contributionPct: null } })[1]).toMatchObject({ evidence: "What you put in is not on file", bar: null });
    expect(journeyProgress({ ...base, stages: stages(match) })[1]!.evidence).toBe("Put in 6% of your pay to get all of it");
    // Done: the journey's own line.
    expect(journeyProgress({ ...base, match: { limitPct: 6, contributionPct: 6 } })[1]!.evidence).toBe("No match to collect");
  });

  it("says what is missing when a step cannot be measured", () => {
    const rows = journeyProgress({ ...base, spendingMonthly: null, freeCashMonthly: null, stages: stages({ "invest-rate": { current: null }, "invest-multiple": { target: null }, "emergency-fund": { target: null } }) });
    expect(rows[3]).toMatchObject({ evidence: "$64,000 in cash", bar: null });
    expect(rows[4]).toMatchObject({ evidence: "Not measured yet", bar: null });
    expect(rows[5]).toMatchObject({ evidence: "$6.17M invested", bar: null });
    expect(rows[7]).toMatchObject({ evidence: "Not measured yet", bar: null });
  });
});

describe('suggestionLines (7g)', () => {
  const display = (subject: string) => ({ subject, change: 'Category: Rental property', done: 'Category set to Rental property', href: '/transactions?hasSuggestion=true' });
  const items = [
    { id: 'i1', suggestionId: 's1', status: 'pending', reason: 'These are rental repairs.', display: display('Handyman services $400') },
    { id: 'i2', suggestionId: 's1', status: 'approved', reason: 'These are rental repairs.', display: display('Handyman services $400') },
    { id: 'i3', suggestionId: 's2', status: 'dismissed', reason: 'Paid in full each month.', display: { subject: 'Rewards card', change: 'Paid in full each month', href: '/accounts/x' } },
    { id: 'i4', suggestionId: 's3', status: 'pending', reason: 'Not used.', display: display('Other') },
  ];
  it('makes one guess line per suggestion the plan used, and a note per observation', () => {
    const lines = suggestionLines({ used: ['i1', 'i2', 'i3'], observations: ['o1'], mode: 'apply-then-tell', items, notes: [{ id: 'o1', type: 'set-aside', text: 'The college account is set aside.' }, { id: 'o2', type: 'other', text: 'Not this plan.' }] });
    expect(lines).toEqual([
      { key: 'suggestion:s1', label: '2 transactions like Handyman services $400', value: 'Category: Rental property', href: '/transactions?hasSuggestion=true', info: 'These are rental repairs.', guess: { suggestionId: 's1', pendingItemIds: ['i1'], itemIds: ['i1', 'i2'], status: 'pending', mode: 'apply-then-tell', done: 'Category set to Rental property' } },
      { key: 'suggestion:s2', label: 'Rewards card', value: 'Paid in full each month', href: '/accounts/x', info: 'Paid in full each month.', guess: { suggestionId: 's2', pendingItemIds: [], itemIds: ['i3'], status: 'dismissed', mode: 'apply-then-tell' } },
      { key: 'note:o1', label: 'Set aside', value: 'The college account is set aside.', href: null, info: null, note: true },
    ]);
  });
});

describe("plainPosition (owner: no stages in the summary, 2026-11-29)", () => {
  const stage = (key: string, status: "done" | "current" | "upcoming", target: number | null = null, current: number | null = null) => ({ key, status, target, current, markedByUser: false });
  const all = (current: string, figures: Record<string, [number | null, number | null]> = {}) => {
    const keys = ["starter-fund", "employer-match", "high-interest-debt", "emergency-fund", "invest-rate", "invest-multiple", "low-interest-debt", "financial-independence"];
    const at = keys.indexOf(current);
    return keys.map((k, i) => stage(k, i < at ? "done" : i === at ? "current" : "upcoming", figures[k]?.[0] ?? null, figures[k]?.[1] ?? null));
  };
  it("says what they have and what comes next in plain words, with the figures", () => {
    const line = plainPosition({ stages: all("invest-rate", { "emergency-fund": [92000, 92000], "invest-rate": [15, 9] }) as never, spendingMonthly: 15000, nextMonthly: 1200, matchApplies: true });
    expect(line).toBe("You have a cash cushion, your full employer match, no high-interest debt, and 6 months of spending saved ($92,000). Next: invest 15% of your income, about $1,200 a month.");
  });
  it("leaves out a match they cannot get, and says only what is next at the start", () => {
    expect(plainPosition({ stages: all("high-interest-debt") as never, spendingMonthly: 4000, nextMonthly: 500, matchApplies: false })).toBe(
      "You have a cash cushion. Next: pay off your high-interest debt, about $500 a month.",
    );
    expect(plainPosition({ stages: all("starter-fund", { "starter-fund": [2000, 300] }) as never, spendingMonthly: null, nextMonthly: 0, matchApplies: false })).toBe(
      "Next: build a $2,000 cash cushion.",
    );
  });
  it("names the emergency savings target with its months of spending", () => {
    expect(plainPosition({ stages: all("emergency-fund", { "emergency-fund": [19920, 15200] }) as never, spendingMonthly: 3320, nextMonthly: 800, matchApplies: true })).toBe(
      "You have a cash cushion, your full employer match, and no high-interest debt. Next: save $19,920 for emergencies (6 months of spending), about $800 a month.",
    );
  });

  it("never says stage, step or a purpose key", () => {
    for (const k of ["starter-fund", "employer-match", "high-interest-debt", "emergency-fund", "invest-rate", "invest-multiple", "low-interest-debt", "financial-independence"]) {
      const line = plainPosition({ stages: all(k, { "invest-multiple": [900000, 300000], "emergency-fund": [30000, 30000] }) as never, spendingMonthly: 5000, nextMonthly: 800, matchApplies: true })!;
      expect(line).not.toMatch(/\bstages?\b|\bstep \d|invest-rate|invest-multiple|interest-debt|starter-fund|emergency-fund|employer-match|financial-independence/i);
    }
  });
});
