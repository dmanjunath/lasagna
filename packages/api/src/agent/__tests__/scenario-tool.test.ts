import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../lib/db.js", () => ({ db: {} }));

// The household's Default and two scenarios: one of user-a's, one of user-b's.
// The fakes apply readScenarioIdentity's rule (lib/scenario-store.ts): the
// Default to any member, a scenario to its author only.
const DEFAULT_ID = "00000000-0000-4000-8000-000000000001";
const MINE = "00000000-0000-4000-8000-000000000002";
const THEIRS = "00000000-0000-4000-8000-000000000003";
const plans = [
  { id: DEFAULT_ID, tenantId: "tenant-1", userId: "user-a", title: "Your plan", source: "system" as const },
  { id: MINE, tenantId: "tenant-1", userId: "user-a", title: "What if we buy a house in 2029", source: "user" as const },
  { id: THEIRS, tenantId: "tenant-1", userId: "user-b", title: "What if I take a year off", source: "user" as const },
];
function visible(tenantId: string, userId: string, id: string) {
  return plans.find(
    (p) =>
      p.tenantId === tenantId &&
      (id === "default" ? p.source === "system" : p.id === id && (p.source === "system" || p.userId === userId)),
  );
}

let defaultLatest: number | null = 3;
vi.mock("../../lib/scenario-store.js", () => ({
  readScenarioIdentity: async (tenantId: string, userId: string, id: string) => visible(tenantId, userId, id) ?? null,
  readLatestReady: async (planId: string) => (planId === DEFAULT_ID && defaultLatest ? { version: defaultLatest } : null),
  listUserScenarios: async (tenantId: string, userId: string) =>
    plans.filter((p) => p.tenantId === tenantId && p.userId === userId && p.source === "user"),
  versionSummaries: async (ids: string[]) =>
    new Map(ids.map((id) => [id, { readyCount: 2, readyVersions: [2, 1], latest: { version: 3, status: "writing" } }])),
}));

// Synthetic suggestion reasons only.
let pending: Array<{ suggestionId: string; reason: string }> = [];
vi.mock("../../lib/plan-suggestions.js", () => ({ listPending: async () => pending }));

let defaultWritten = true;
const detailCalls: unknown[][] = [];
vi.mock("../../lib/scenario-read.js", () => ({
  readScenarioDetail: async (tenantId: string, userId: string, id: string, version?: number) => {
    detailCalls.push([tenantId, userId, id, version]);
    const p = visible(tenantId, userId, id);
    if (!p) return null;
    if (version === 9) return "missing-version";
    if (id === "default" && !defaultWritten) return { id: p.id, isDefault: true, title: "Default scenario", scenario: null, shown: null };
    return {
      id: p.id,
      isDefault: p.source === "system",
      title: p.source === "system" ? "Default scenario" : p.title,
      scenario: p.source === "system" ? null : "We buy a house in 2029",
      shown: {
        version: version ?? 2,
        writtenAt: "2026-11-01T00:00:00.000Z",
        reason: "feedback",
        feedback: "Keep the emergency fund",
        changes: ["From Default scenario, version 3."],
        headline: { putToWorkMonthly: 2000, monthlyFreeCash: 2500, successRate: 81, moneyLastsToAge: null, planThroughAge: 95, balanceAtRetirement: null },
        monthly: {
          summary: "Most of the money goes to the house.",
          monthlyFreeCash: 2500,
          allocatedMonthly: 2000,
          writtenAt: "2026-11-01T00:00:00.000Z",
          groups: [
            { purpose: "new-goal:home_purchase", kind: "new-goal", title: "House down payment", step: null, totalMonthly: 1500, allocations: [{ amountMonthly: 1500, why: "x" }] },
            { purpose: "invest-rate", kind: "stage", title: "Invest 15%", step: 5, totalMonthly: 500, allocations: [] },
          ],
          timeline: [{ when: "2029-03", milestone: "Down payment saved" }],
        },
        retirement: {
          notComputable: false,
          readiness: { successRate: 81, medianLastsToAge: null, retirementAge: 65, planThroughAge: 95, growth: [1, 2, 3] },
          schedule: { rows: [] },
          assumes: { retirementAge: 65, monthlySpend: 6000 },
          thingsToWatch: [{ title: "Sequence risk", detail: "Early losses hurt most." }],
          note: null,
        },
        legacyHtml: null,
        plan: id === "default" ? {
          healedFrom: null,
          summary: "Pay down the card, then invest.",
          positionLine: "You have $4,100 saved and owe $6,800 on your 24.99% card.",
          currentPhase: 0,
          phases: [
            {
              key: "p1", title: "Clear the card", focus: "Every spare dollar goes to the card.", endsWhen: { kind: "debt-cleared" },
              startsMonth: "2026-12", endsMonth: "2027-08", freeCash: 1404, allocatedMonthly: 1404, endsLine: "your card is paid off",
              groups: [{ purpose: "high-interest-debt", kind: "stage", title: "Pay off high-interest debt", step: 3, totalMonthly: 1404, allocations: [{ amountMonthly: 1404, account: "Rewards Card", why: "24.99%" }], newGoal: null }],
            },
            { key: "p2", title: "Invest", focus: "Invest.", endsWhen: { kind: "ongoing" }, startsMonth: "2027-09", endsMonth: null, freeCash: 1404, allocatedMonthly: 1404, endsLine: null, groups: [] },
          ],
          nowSteps: [{ key: "n1", purpose: "high-interest-debt", title: "Pay $1,404 toward your card", detail: "Set it as an automatic payment.", amountMonthly: 1404, source: "allocation" }],
        } : null,
      },
    };
  },
}));

import { createScenarioTools } from "../tools/plans.js";

async function call(tenantId: string, userId: string, input: { id?: string; version?: number }) {
  const tools = createScenarioTools(tenantId, userId);
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return (await tools.get_financial_scenario.execute!(input, { messages: [], toolCallId: "t" })) as Record<string, any>;
}

beforeEach(() => {
  defaultLatest = 3;
  defaultWritten = true;
  pending = [];
  detailCalls.length = 0;
});

describe("get_financial_scenario", () => {
  it("is the one scenario tool, and it only reads", () => {
    expect(Object.keys(createScenarioTools("tenant-1", "user-a"))).toEqual(["get_financial_scenario"]);
  });

  it("with no id, lists the Default and this person's scenarios", async () => {
    const result = await call("tenant-1", "user-a", {});
    expect(result).toEqual({
      scenarios: [
        { id: "default", title: "Default scenario", latestVersion: 3 },
        { id: MINE, title: "What if we buy a house in 2029", latestVersion: 2 },
      ],
    });
  });

  it("leaves the Default out of the list until it has a ready version", async () => {
    defaultLatest = null;
    const result = await call("tenant-1", "user-a", {});
    expect(result.scenarios.map((s: { id: string }) => s.id)).toEqual([MINE]);
  });

  it("with an id and a version, returns that version's figures", async () => {
    const result = await call("tenant-1", "user-a", { id: MINE, version: 1 });
    expect(detailCalls).toEqual([["tenant-1", "user-a", MINE, 1]]);
    expect(result).toEqual({
      title: "What if we buy a house in 2029",
      scenario: "We buy a house in 2029",
      version: 1,
      reason: "feedback",
      changes: ["From Default scenario, version 3."],
      headline: { putToWorkMonthly: 2000, monthlyFreeCash: 2500, successRate: 81, moneyLastsToAge: null, planThroughAge: 95, balanceAtRetirement: null },
      monthly: {
        summary: "Most of the money goes to the house.",
        groups: [
          { title: "House down payment", totalMonthly: 1500 },
          { title: "Invest 15%", totalMonthly: 500 },
        ],
        timeline: [{ when: "2029-03", milestone: "Down payment saved" }],
      },
      retirement: {
        successRate: 81,
        medianLastsToAge: null,
        retirementAge: 65,
        planThroughAge: 95,
        thingsToWatch: [{ title: "Sequence risk", detail: "Early losses hurt most." }],
      },
    });
  });

  it("accepts \"default\" as the id, at its latest version", async () => {
    const result = await call("tenant-1", "user-b", { id: "default" });
    expect(detailCalls).toEqual([["tenant-1", "user-b", "default", undefined]]);
    expect(result.title).toBe("Default scenario");
    expect(result.version).toBe(2);
  });

  it("gives the plan's current phase and its What to do now steps, with their amounts", async () => {
    const result = await call("tenant-1", "user-a", { id: "default" });
    expect(result.plan).toEqual({
      summary: "Pay down the card, then invest.",
      whereTheyAre: "You have $4,100 saved and owe $6,800 on your 24.99% card.",
      whatToDoNow: [{ title: "Pay $1,404 toward your card", detail: "Set it as an automatic payment.", amountMonthly: 1404 }],
      currentPhase: {
        title: "Clear the card",
        focus: "Every spare dollar goes to the card.",
        months: "2026-12 to 2027-08",
        endsWhen: "your card is paid off",
        monthlyToPutToWork: 1404,
        groups: [{ title: "Pay off high-interest debt", totalMonthly: 1404, allocations: [{ amountMonthly: 1404, account: "Rewards Card" }] }],
      },
      laterPhases: [{ title: "Invest", months: "2027-09 on", monthlyToPutToWork: 1404 }],
    });
  });

  it("names the pending suggestions the plan counts as accepted, once per suggestion", async () => {
    pending = [
      { suggestionId: "s1", reason: "The 529 deposits look like savings, not Education spending." },
      { suggestionId: "s1", reason: "The 529 deposits look like savings, not Education spending." },
      { suggestionId: "s2", reason: "The card looks paid in full every month." },
    ];
    const result = await call("tenant-1", "user-a", { id: "default" });
    expect(result.plan.pendingSuggestions).toEqual({
      countedInPlan: true,
      note: expect.stringContaining("give both"),
      items: ["The 529 deposits look like savings, not Education spending.", "The card looks paid in full every month."],
    });
  });

  it("has no pendingSuggestions when there are none", async () => {
    const result = await call("tenant-1", "user-a", { id: "default" });
    expect(result.plan.pendingSuggestions).toBeUndefined();
  });

  it("says what to do when the Default plan is not written yet", async () => {
    defaultWritten = false;
    const result = await call("tenant-1", "user-a", { id: "default" });
    expect(result.error).toMatch(/not written yet/);
    expect(result.error).toMatch(/get_financial_path/);
  });

  it("says the same when the household has no Default at all yet", async () => {
    const result = await call("tenant-2", "user-z", { id: "default" });
    expect(result.error).toMatch(/not written yet/);
  });

  it("another member's scenario is not found", async () => {
    expect(await call("tenant-1", "user-a", { id: THEIRS })).toEqual({ error: "Scenario not found" });
  });

  it("a version that does not exist or is not ready is not found", async () => {
    expect(await call("tenant-1", "user-a", { id: MINE, version: 9 })).toEqual({ error: "Version not found" });
  });
});
