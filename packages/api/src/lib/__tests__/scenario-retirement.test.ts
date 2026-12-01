import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * "In retirement" from the retirement report's engine. The engine services are
 * mocked: these tests check what the scenario hands the engine (code-made
 * overrides) and when the Default rebuilds. No model call, no DB.
 */

const resolveSimInputs = vi.fn();
const buildRetirementReadiness = vi.fn();
const buildRetirementSchedule = vi.fn();
const buildStrategySection = vi.fn();
vi.mock("../../services/resolve-sim-inputs.js", () => ({ resolveSimInputs: (...a: unknown[]) => resolveSimInputs(...a) }));
vi.mock("../../services/retirement-readiness.js", () => ({ buildRetirementReadiness: (...a: unknown[]) => buildRetirementReadiness(...a) }));
vi.mock("../../services/retirement-schedule.js", () => ({ buildRetirementSchedule: (...a: unknown[]) => buildRetirementSchedule(...a) }));
vi.mock("../../services/strategy-section.js", () => ({ buildStrategySection: (...a: unknown[]) => buildStrategySection(...a) }));
const buildFinancialSnapshot = vi.fn(async (..._a: unknown[]) => ({ section: "snapshot" }));
vi.mock("../../services/financial-snapshot.js", () => ({ buildFinancialSnapshot: (...a: unknown[]) => buildFinancialSnapshot(...a) }));
const PROPERTY = "00000000-0000-4000-8000-0000000000e1";
vi.mock("../account-balances.js", () => ({
  fetchAccountsWithBalances: async () => [
    { id: PROPERTY, type: "real_estate", name: "Synthetic home", rawBalance: 500_000, propertyAccountId: null },
    { id: "00000000-0000-4000-8000-0000000000e2", type: "loan", name: "Synthetic mortgage", rawBalance: 200_000, propertyAccountId: PROPERTY },
  ],
}));
vi.mock("../../services/portfolio-section.js", () => ({ buildPortfolioSection: async () => ({ section: "portfolio" }) }));
const toCompactGrounding = vi.fn((..._a: unknown[]) => ({ grounding: true }));
const buildLevers = vi.fn();
vi.mock("../../services/what-if-section.js", () => ({ buildLevers: (...a: unknown[]) => buildLevers(...a) }));
const resolveDebtAccounts = vi.fn();
vi.mock("../debt-accounts.js", () => ({
  resolveDebtAccounts: (...a: unknown[]) => resolveDebtAccounts(...a),
  isMortgageAccount: (a: { subtype: string | null }) => a.subtype === "mortgage",
}));
const LEVERS = [{ key: "retire-later", label: "Retire at 63", successRate: 90, delta: 9, detail: null }];
vi.mock("../../services/plan-grounding.js", () => ({
  resolvePersonContext: async () => ({ person: true }),
  toCompactGrounding: (...a: unknown[]) => toCompactGrounding(...a),
}));

import {
  buildRetirementPart,
  leavesOutOneTimePurchases,
  phasedRetirementMonthly,
  retirementMonthly,
  reusableRetirementPart,
  scenarioAssumptions,
  systemRetirementPart,
} from "../scenario-retirement.js";
import { retirementFingerprint, type RetirementPart } from "../scenario.js";
import type { SimInputs } from "../../services/retirement-sim.js";

const TENANT = "00000000-0000-4000-8000-0000000000t1";
const USER = "00000000-0000-4000-8000-0000000000u1";

const inputs = (over: Partial<SimInputs> = {}): SimInputs =>
  ({
    currentAge: 38,
    retirementAge: 65,
    planThroughAge: 95,
    startingBalance: 200_000,
    monthlySavings: 1800,
    monthlySpend: 5000,
    strategy: "constant_dollar",
    ssMonthly: 2400,
    ssClaimAge: 67,
    otherMonthly: 0,
    otherStartAge: 65,
    allocation: { usStocks: 60, intlStocks: 20, bonds: 20, reits: 0, cash: 0 },
    inflationAdjusted: true,
    numSimulations: 1000,
    ...over,
  }) as SimInputs;

const alloc = (purpose: string, amountMonthly: number) => ({ purpose, amountMonthly, account: "a", why: "w" });

describe("retirementMonthly", () => {
  it("adds only the money that goes into retirement accounts", () => {
    expect(
      retirementMonthly([{ purpose: "invest-rate", amountMonthly: 900 }, { purpose: "employer-match", amountMonthly: 100 }, { purpose: "emergency-fund", amountMonthly: 500 }]),
    ).toBe(1000);
  });
});

describe("phasedRetirementMonthly (time-weighted across phases, slice 7b)", () => {
  const span = (startIndex: number, endIndex: number | null, amount: number) => ({ startIndex, endIndex, allocations: [alloc("invest-rate", amount), alloc("emergency-fund", 50)] });
  it("weights each phase's retirement money by its months up to retirement", () => {
    expect(phasedRetirementMonthly([span(0, 12, 300), span(12, null, 1000)], 48)).toBe(825);
  });
  it("is one ongoing phase's own amount, and counts nothing past the horizon", () => {
    expect(phasedRetirementMonthly([span(0, null, 700)], 48)).toBe(700);
    expect(phasedRetirementMonthly([span(0, 48, 300), span(60, null, 1000)], 48)).toBe(300);
  });
  it("runs the last phase to the horizon even when it has an end, so saving never drops to nothing after it", () => {
    expect(phasedRetirementMonthly([span(0, 12, 300), span(12, 24, 1000)], 48)).toBe(825);
  });

  it("is phase 1's amount with no horizon left", () => {
    expect(phasedRetirementMonthly([span(0, 12, 300), span(12, null, 1000)], 0)).toBe(300);
  });
});

describe("scenarioAssumptions", () => {
  const defaultMonthly = { allocations: [alloc("invest-rate", 900)] };

  it("takes the retirement block and moves the saving by the investing difference from the Default", () => {
    expect(scenarioAssumptions({ allocations: [alloc("invest-rate", 400)], retirement: { retirementAge: 60 } }, defaultMonthly, 1800, null)).toEqual({
      retirementAge: 60,
      monthlySavings: 1300,
    });
  });

  it("is empty with the Default's investing and no retirement block", () => {
    expect(scenarioAssumptions({ allocations: [alloc("invest-rate", 900)] }, defaultMonthly, 1800, null)).toEqual({});
  });

  it("rounds the spend, keeps a Social Security exclusion and leaves an inclusion out", () => {
    expect(
      scenarioAssumptions({ allocations: [alloc("invest-rate", 900)], retirement: { monthlySpendInRetirement: 6000.4, includeSocialSecurity: false } }, defaultMonthly, 1800, null),
    ).toEqual({ monthlySpend: 6000, includeSocialSecurity: false });
    expect(scenarioAssumptions({ allocations: [alloc("invest-rate", 900)], retirement: { includeSocialSecurity: true } }, defaultMonthly, 1800, null)).toEqual({});
  });

  it("keeps the starting version's assumption when the answer leaves it null", () => {
    expect(
      scenarioAssumptions({ allocations: [alloc("invest-rate", 900)], retirement: { retirementAge: null } }, defaultMonthly, 1800, { retirementAge: 58 }),
    ).toEqual({ retirementAge: 58 });
  });

  it("carries every other assumption of the version it starts from, but never its saving", () => {
    const start = { expectedReturn: 0.05, soldPropertyAccountIds: ["p1"], monthlySavings: 999, includeSocialSecurity: false, retirementAge: 58 };
    expect(scenarioAssumptions({ allocations: [alloc("invest-rate", 900)], retirement: { includeSocialSecurity: true, retirementAge: 61 } }, defaultMonthly, 1800, start)).toEqual({
      expectedReturn: 0.05,
      soldPropertyAccountIds: ["p1"],
      retirementAge: 61,
    });
  });

  it("moves the saving by the time-weighted figure when one is given", () => {
    expect(scenarioAssumptions({ allocations: [alloc("invest-rate", 400)], savingMonthly: 825 }, defaultMonthly, 1800, null)).toEqual({ monthlySavings: 1725 });
  });

  it("never takes the saving below 0", () => {
    expect(scenarioAssumptions({ allocations: [] }, { allocations: [alloc("invest-rate", 3000)] }, 1800, null)).toEqual({ monthlySavings: 0 });
  });
});

describe("leavesOutOneTimePurchases", () => {
  it("is true when the scenario starts a new goal or its words name a purchase", () => {
    expect(leavesOutOneTimePurchases([alloc("new-goal:car", 200)], "Save more")).toBe(true);
    expect(leavesOutOneTimePurchases([], "We buy a synthetic house in 2028")).toBe(true);
    expect(leavesOutOneTimePurchases([], "Put 20% down on a place")).toBe(true);
  });

  it("is false for a scenario with no purchase in it", () => {
    expect(leavesOutOneTimePurchases([alloc("invest-rate", 200)], "I retire at 60")).toBe(false);
  });
});

const readiness = (over: Record<string, unknown> = {}) => ({
  section: "retirement",
  computed: true,
  successRate: 81,
  medianLastsToAge: 91,
  planThroughAge: 95,
  retirementAge: 60,
  ...over,
});

beforeEach(() => {
  resolveSimInputs.mockReset();
  resolveSimInputs.mockResolvedValue(inputs({ retirementAge: 60 }));
  buildRetirementReadiness.mockReset();
  buildRetirementReadiness.mockResolvedValue(readiness());
  buildRetirementSchedule.mockReset();
  buildRetirementSchedule.mockResolvedValue({ section: "schedule", computed: true, rows: [] });
  buildStrategySection.mockReset();
  buildStrategySection.mockResolvedValue({ watchouts: [], strategies: [] });
  toCompactGrounding.mockClear();
  buildFinancialSnapshot.mockClear();
  buildLevers.mockReset();
  buildLevers.mockResolvedValue(LEVERS);
  resolveDebtAccounts.mockReset();
  resolveDebtAccounts.mockResolvedValue([
    { subtype: "mortgage", balance: 250_000, apr: null, type: "loan", name: "Synthetic mortgage", minimumPayment: 1_900 },
    { subtype: "credit card", balance: 2_000, apr: 24.9, type: "credit", name: "Synthetic card", minimumPayment: 60 },
  ]);
});

describe("buildRetirementPart", () => {
  it("runs the engine on the scenario's overrides and keeps what it ran on", async () => {
    const part = await buildRetirementPart(TENANT, USER, { retirementAge: 60, monthlySavings: 1300 }, "What if");
    const overrides = { retirementAge: 60, monthlySavings: 1300 };
    expect(resolveSimInputs).toHaveBeenCalledWith(TENANT, USER, overrides, undefined, undefined);
    expect(buildRetirementReadiness).toHaveBeenCalledWith(TENANT, USER, overrides, undefined, undefined);
    expect(buildRetirementSchedule).toHaveBeenCalledWith(TENANT, USER, expect.objectContaining({ overrides }));
    expect(buildStrategySection).toHaveBeenCalledTimes(1);
    expect(toCompactGrounding.mock.calls[0][1]).toBe("What if");
    expect(part).toMatchObject({
      assumptions: { retirementAge: 60, monthlySavings: 1300 },
      assumes: { retirementAge: 60, monthlySpend: 5000 },
      readiness: readiness(),
      schedule: { section: "schedule", computed: true },
      strategy: { watchouts: [] },
      fingerprint: retirementFingerprint(inputs({ retirementAge: 60 })),
    });
  });

  it("tells the strategy what the monthly plan already funds", async () => {
    await buildRetirementPart(TENANT, USER, null, "What if", [
      { purpose: "invest-rate", account: "Roth IRA", amountMonthly: 500 },
      { purpose: "emergency-fund", account: "Savings", amountMonthly: 0 },
    ] as never);
    expect(buildStrategySection.mock.calls[0][2]).toMatchObject({ monthlyPlan: [{ account: "Roth IRA", amountMonthly: 500 }] });
  });

  it("runs a carried property sale through the engine as reinvested equity", async () => {
    const assumptions = { soldPropertyAccountIds: [PROPERTY] };
    await buildRetirementPart(TENANT, USER, assumptions, "What if");
    expect(resolveSimInputs).toHaveBeenCalledWith(TENANT, USER, {}, undefined, 300_000);
    expect(buildRetirementReadiness).toHaveBeenCalledWith(TENANT, USER, {}, undefined, 300_000);
    expect(buildRetirementSchedule).toHaveBeenCalledWith(TENANT, USER, expect.objectContaining({ extraInvestable: 300_000 }));
    expect(buildFinancialSnapshot.mock.calls[0][2]).toMatchObject({ netEquity: 300_000 });
  });

  it("adds the levers, run on the same overrides with the mortgage on file, against its own odds", async () => {
    const part = await buildRetirementPart(TENANT, USER, { retirementAge: 60, monthlySavings: 1300 }, "What if");
    expect(part.levers).toEqual(LEVERS);
    expect(buildLevers).toHaveBeenCalledWith(TENANT, USER, expect.objectContaining({ overrides: { retirementAge: 60, monthlySavings: 1300 } }), 81, {
      mortgages: [{ balance: 250_000, apr: 6.5, payment: 1_900 }],
    });
  });

  it("keeps the part when the levers fail", async () => {
    buildLevers.mockRejectedValue(new Error("sim down"));
    const part = await buildRetirementPart(TENANT, USER, null, "What if");
    expect(part.levers).toEqual([]);
    expect(part.readiness).toEqual(readiness());
  });

  it("skips the schedule and the strategy when the projection was not computed", async () => {
    buildRetirementReadiness.mockResolvedValue(readiness({ computed: false }));
    const part = await buildRetirementPart(TENANT, USER, null, "What if");
    expect(buildRetirementSchedule).not.toHaveBeenCalled();
    expect(buildStrategySection).not.toHaveBeenCalled();
    expect(part).toMatchObject({ schedule: null, strategy: null, assumptions: null });
    expect(buildLevers).not.toHaveBeenCalled();
  });
});

describe("systemRetirementPart", () => {
  const previous = (fingerprint: string): RetirementPart =>
    ({ assumptions: null, assumes: null, readiness: readiness(), schedule: null, strategy: null, fingerprint, builtAt: "2026-11-01T00:00:00.000Z" }) as unknown as RetirementPart;

  it("carries the previous part over while the inputs have not moved", async () => {
    const prev = { ...previous(retirementFingerprint(inputs({ retirementAge: 60 }))), levers: LEVERS } as RetirementPart;
    expect(await systemRetirementPart(TENANT, USER, prev)).toBe(prev);
    expect(buildRetirementReadiness).not.toHaveBeenCalled();
    expect(buildLevers).not.toHaveBeenCalled();
  });

  it("adds the levers to a carried part written before them, with no other rebuild", async () => {
    const prev = previous(retirementFingerprint(inputs({ retirementAge: 60 })));
    const carried = await systemRetirementPart(TENANT, USER, prev);
    expect(carried).toEqual({ ...prev, levers: LEVERS });
    expect(buildRetirementReadiness).not.toHaveBeenCalled();
    expect(buildStrategySection).not.toHaveBeenCalled();
  });

  it("rebuilds when the inputs moved or there is no previous part", async () => {
    expect((await systemRetirementPart(TENANT, USER, previous("older")))?.fingerprint).toBe(retirementFingerprint(inputs({ retirementAge: 60 })));
    expect(await systemRetirementPart(TENANT, USER, null)).not.toBeNull();
    expect(buildRetirementReadiness).toHaveBeenCalledTimes(2);
  });

  it("runs the Default on its time-weighted saving, and carries it while that has not moved", async () => {
    const built = await systemRetirementPart(TENANT, USER, null, [], 400);
    expect(resolveSimInputs).toHaveBeenCalledWith(TENANT, USER, { monthlySavings: 2200 }, undefined, undefined);
    expect(built!.assumptions).toBeNull();
    resolveSimInputs.mockClear();
    expect(await systemRetirementPart(TENANT, USER, built, [], 400)).toBe(built);
    // A carried part with no levers yet gets them on that same saving.
    buildLevers.mockClear();
    await systemRetirementPart(TENANT, USER, { ...built!, levers: undefined }, [], 400);
    expect(buildLevers.mock.calls[0][2]).toMatchObject({ overrides: { monthlySavings: 2200 } });
  });

  it("keeps the previous part when the rebuild throws", async () => {
    buildRetirementReadiness.mockRejectedValue(new Error("engine down"));
    const prev = previous("older");
    expect(await systemRetirementPart(TENANT, USER, prev)).toBe(prev);
  });
});

describe("reusableRetirementPart (part reuse on feedback and forks, slice 7e)", () => {
  const base = (assumptions: RetirementPart["assumptions"], fingerprint: string) =>
    ({ assumptions, assumes: null, readiness: readiness(), schedule: null, strategy: { watchouts: [] }, fingerprint, builtAt: "2026-11-01T00:00:00.000Z", levers: LEVERS }) as unknown as RetirementPart;

  it("reuses the base version's part when it ran on the same assumptions and the inputs have not moved", async () => {
    const fp = retirementFingerprint(inputs({ retirementAge: 60 }));
    const part = base({ retirementAge: 60, monthlySavings: 1300 }, fp);
    expect(await reusableRetirementPart(TENANT, USER, part, { monthlySavings: 1300, retirementAge: 60 })).toBe(part);
    expect(resolveSimInputs).toHaveBeenCalledWith(TENANT, USER, { retirementAge: 60, monthlySavings: 1300 }, undefined, undefined);
    expect(buildRetirementReadiness).not.toHaveBeenCalled();
    expect(buildStrategySection).not.toHaveBeenCalled();
  });

  it("reads no assumptions and an empty set as the same", async () => {
    const part = base(null, retirementFingerprint(inputs({ retirementAge: 60 })));
    expect(await reusableRetirementPart(TENANT, USER, part, {})).toBe(part);
  });

  it("is null when the assumptions differ, the inputs moved, or there is no base part", async () => {
    const fp = retirementFingerprint(inputs({ retirementAge: 60 }));
    expect(await reusableRetirementPart(TENANT, USER, base({ retirementAge: 60 }, fp), { retirementAge: 62 })).toBeNull();
    expect(await reusableRetirementPart(TENANT, USER, base({ retirementAge: 60 }, "older"), { retirementAge: 60 })).toBeNull();
    expect(await reusableRetirementPart(TENANT, USER, null, { retirementAge: 60 })).toBeNull();
  });

  it("adds levers to a reused part written before them", async () => {
    const part = { ...base(null, retirementFingerprint(inputs({ retirementAge: 60 }))), levers: undefined } as RetirementPart;
    expect((await reusableRetirementPart(TENANT, USER, part, null))?.levers).toEqual(LEVERS);
  });
});
