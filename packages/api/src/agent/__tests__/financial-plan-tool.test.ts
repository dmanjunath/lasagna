import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// ── Core mock: query builders + the table markers the enriched grounding
// (resolvePersonContext) references. The plan itself is read through
// lib/scenario-store.ts, mocked below.
vi.mock("@lasagna/core", () => ({
  eq: (...args: unknown[]) => ["eq", ...args],
  ne: (...args: unknown[]) => ["ne", ...args],
  and: (...args: unknown[]) => ["and", ...args],
  desc: (...args: unknown[]) => ["desc", ...args],
  parsePropertyMetadata: () => null,
  accounts: { tenantId: "accounts.tenantId" },
  goals: { tenantId: "goals.tenantId", createdAt: "goals.createdAt" },
  taxDocuments: { tenantId: "taxDocuments.tenantId", createdAt: "taxDocuments.createdAt" },
}));

// The enriched grounding reads accounts/profiles/goals/tax-docs via db.query.*.
// This test only cares about plan scoping and the compact shape, so every
// enrichment read returns empty.
const emptyQuery = { findMany: async () => [], findFirst: async () => undefined };
vi.mock("../../lib/db.js", () => ({
  db: {
    query: new Proxy({}, { get: () => emptyQuery }),
    select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
  },
}));
vi.mock("../../lib/account-balances.js", () => ({ fetchAccountsWithBalances: async () => [] }));

// The scenario store (lib/__tests__/scenario-store-db.test.ts covers the SQL).
// A fake that applies readScenarioIdentity's rule: the household's Default to
// any member, otherwise only the author's own, never an archived one.
interface PlanRow {
  id: string;
  tenantId: string;
  userId: string;
  title: string;
  source: "system" | "user";
  assumptions: string | null;
  archived?: boolean;
}
let planTable: PlanRow[] = [];
let versionTable: Array<{ planId: string; version: number; status: "ready" | "writing" | "failed"; document: unknown }> = [];

vi.mock("../../lib/scenario-store.js", () => ({
  readScenarioIdentity: async (tenantId: string, userId: string, id: string) => {
    const row = planTable.find(
      (p) =>
        p.tenantId === tenantId &&
        !p.archived &&
        (id === "default" ? p.source === "system" : p.id === id && (p.source === "system" || p.userId === userId)),
    );
    return row ? { ...row, scenario: null, forkedFromPlanId: null, forkedFromVersion: null, document: null, updatedAt: new Date() } : null;
  },
  readLatestReady: async (planId: string) => {
    const ready = versionTable
      .filter((v) => v.planId === planId && v.status === "ready")
      .sort((a, b) => b.version - a.version)[0];
    return ready ? { ...ready, reason: "migrated", feedback: null, changes: [], basePlanId: null, baseVersion: null, error: null, startedAt: null, writtenAt: new Date() } : null;
  },
}));

// The scenario read tool's module (agent/__tests__/scenario-tool.test.ts).
vi.mock("../../lib/scenario-read.js", () => ({ readScenarioDetail: async () => null }));

import { createFinancialPlanTools } from "../tools/plans.js";

const RETIREMENT = {
  section: "retirement",
  computed: true,
  currentAge: 41,
  retirementAge: 65,
  planThroughAge: 95,
  successRate: 88,
  targetSuccess: 85,
  verdict: "on_track",
  medianLastsToAge: null,
  blendedExpectedReturn: 0.061,
  // A large array that must be dropped from the compact shape.
  growth: Array.from({ length: 55 }, (_, i) => ({ age: 41 + i, median: 1000 * i, p25: 900 * i, p75: 1100 * i, phase: "accumulation" })),
  methods: [
    { strategy: "constant_dollar", label: "4% rule (constant dollar)", successRate: 82, medianLastsToAge: 92, recommended: false },
    { strategy: "guardrails", label: "Guardrails", successRate: 88, medianLastsToAge: null, recommended: true },
  ],
  recommendedStrategy: "guardrails",
  drawdownOrder: [
    { bucket: "taxable", label: "Taxable", balance: 200000 },
    { bucket: "deferred", label: "Tax-deferred", balance: 250000 },
  ],
  generatedAt: "2026-01-01T00:00:00.000Z",
};

// A migrated retirement report: its old document sits under `legacy`.
const LEGACY_SECTIONS = {
  snapshot: {
    section: "snapshot",
    totalAssets: 500000,
    totalDebt: 120000,
    netWorth: 380000,
    monthlySpend: 4200,
    age: 41,
    annualIncome: 150000,
    breakdown: [{ kind: "asset", type: "investment", value: 500000 }],
    generatedAt: "2026-01-01T00:00:00.000Z",
  },
  portfolio: {
    section: "portfolio",
    totalValue: 500000,
    classes: [
      { name: "US Stocks", value: 400000, weight: 80, categories: [{ name: "S&P 500", value: 400000, weight: 80 }] },
      { name: "Bonds", value: 100000, weight: 20, categories: [{ name: "Agg", value: 100000, weight: 20 }] },
    ],
    generatedAt: "2026-01-01T00:00:00.000Z",
  },
  retirement: RETIREMENT,
};

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const DEFAULT_ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  planTable = [
    { id: PLAN_ID, tenantId: "tenant-1", userId: "user-a", title: "My Plan", source: "user", assumptions: null },
    { id: DEFAULT_ID, tenantId: "tenant-1", userId: "user-a", title: "Your plan", source: "system", assumptions: null },
  ];
  versionTable = [
    { planId: PLAN_ID, version: 1, status: "ready", document: { schema: 2, monthly: null, retirement: null, legacy: { sections: LEGACY_SECTIONS } } },
  ];
});

async function getPlan(tenantId: string, userId: string, planId: string) {
  const tools = createFinancialPlanTools(tenantId, userId, planId);
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return (await tools.get_financial_plan.execute!({}, { messages: [], toolCallId: "t" })) as Record<string, any>;
}

describe("get_financial_plan tool", () => {
  it("is the only financial plan tool: chat never writes a plan", () => {
    const tools = createFinancialPlanTools("tenant-1", "user-a", PLAN_ID);
    expect(Object.keys(tools)).toEqual(["get_financial_plan"]);
  });

  it("no code path in agent/ spends the household's write budget", () => {
    const agentDir = join(fileURLToPath(new URL(".", import.meta.url)), "..");
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const path = join(dir, e.name);
        if (e.isDirectory()) return e.name === "__tests__" ? [] : files(path);
        return e.name.endsWith(".ts") ? [path] : [];
      });
    const callers = files(agentDir).filter((f) => readFileSync(f, "utf8").includes("claimPlanRegeneration"));
    expect(callers).toEqual([]);
  });

  it("returns a migrated report's stored figures from its latest ready version", async () => {
    const result = await getPlan("tenant-1", "user-a", PLAN_ID);
    expect(result.title).toBe("My Plan");
    expect(result.snapshot.netWorth).toBe(380000);
    expect(result.snapshot.annualIncome).toBe(150000);
    expect(result.portfolio.allocation).toEqual([
      { name: "US Stocks", weight: 80, value: 400000 },
      { name: "Bonds", weight: 20, value: 100000 },
    ]);
    expect(result.retirement.verdict).toBe("on_track");
    expect(result.retirement.successRate).toBe(88);
    expect(result.retirement.retirementAge).toBe(65);
    expect(result.retirement.recommendedStrategy).toBe("guardrails");
    expect(result.retirement.drawdownOrder.map((d: { bucket: string }) => d.bucket)).toEqual(["taxable", "deferred"]);
    // The big growth/percentile arrays are DROPPED from the compact shape.
    expect(result.retirement).not.toHaveProperty("growth");
  });

  it("reads the newest ready version, never a writing one", async () => {
    versionTable.push(
      {
        planId: PLAN_ID,
        version: 2,
        status: "ready",
        document: {
          schema: 2,
          monthly: null,
          retirement: { assumptions: null, assumes: null, readiness: { ...RETIREMENT, successRate: 74 }, schedule: null, strategy: null, fingerprint: "f", builtAt: "2026-02-01T00:00:00.000Z" },
        },
      },
      { planId: PLAN_ID, version: 3, status: "writing", document: null },
    );
    const result = await getPlan("tenant-1", "user-a", PLAN_ID);
    expect(result.retirement.successRate).toBe(74);
    // A scenario version has no snapshot or portfolio section.
    expect(result.snapshot).toBeNull();
  });

  it("reads the household's Default for any member, titled as the page titles it", async () => {
    versionTable.push({
      planId: DEFAULT_ID,
      version: 4,
      status: "ready",
      document: {
        schema: 2,
        monthly: null,
        retirement: { assumptions: null, assumes: null, readiness: RETIREMENT, schedule: null, strategy: null, fingerprint: "f", builtAt: "2026-02-01T00:00:00.000Z" },
      },
    });
    const result = await getPlan("tenant-1", "user-b", DEFAULT_ID);
    expect(result.title).toBe("Default scenario");
    expect(result.retirement.successRate).toBe(88);
  });

  it("errors for a scenario with no ready version", async () => {
    versionTable = [{ planId: PLAN_ID, version: 1, status: "writing", document: null }];
    expect((await getPlan("tenant-1", "user-a", PLAN_ID)).error).toBe("Plan not found");
  });

  it("errors for a scenario owned by another user in the same tenant", async () => {
    expect((await getPlan("tenant-1", "user-b", PLAN_ID)).error).toBe("Plan not found");
  });

  it("errors for a scenario in another tenant", async () => {
    expect((await getPlan("tenant-2", "user-a", PLAN_ID)).error).toBe("Plan not found");
  });

  it("errors for an archived scenario", async () => {
    planTable[0]!.archived = true;
    expect((await getPlan("tenant-1", "user-a", PLAN_ID)).error).toBe("Plan not found");
  });
});
