/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test financial-plan-store-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 * Throwaway tenant and user, deleted in afterAll (the plan rows and the profile
 * row cascade). Synthetic plan copy.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { and, asc, eq, tenants, users, financialPlans, financialProfiles, planVersions, journeyState } from "@lasagna/core";
import { setStageMark } from "../journey-state.js";
import { db } from "../db.js";
import { claimPlanAttempt, readPlanFailures, readSystemDocument, readSystemPlan, recordPlanOutcome, saveSystemPlan } from "../financial-plan-store.js";
import { PLAN_DEBOUNCE_MS, PLAN_RETRY_BACKOFF_MS, type StoredFinancialPlan } from "../financial-plan.js";
import type { ScenarioDocument } from "../scenario.js";

let tenantId: string | null = null;
let userId = "";
let dbAvailable = false;

const plan = (summary: string): StoredFinancialPlan => ({
  version: 1,
  summary,
  allocations: [{ amountMonthly: 500, purpose: "emergency-fund", account: "a high yield savings account", why: "Six months by autumn." }],
  timeline: [{ when: "September 2027", milestone: "The emergency fund is full." }],
  monthlyFreeCash: 1500,
  fingerprint: "f1",
  model: "~anthropic/claude-opus-latest",
  writtenAt: "2026-11-26T17:31:00.000Z",
});
const version = (summary: string): ScenarioDocument => ({ schema: 2, monthly: plan(summary), retirement: null });

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "financial-plan-store.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db
      .insert(users)
      .values({ tenantId: t.id, email: `financial-plan-store-${t.id}@example.test` })
      .returning({ id: users.id });
    userId = u.id;
    dbAvailable = true;
  } catch {
    dbAvailable = false;
  }
});

afterAll(async () => {
  if (tenantId) await db.delete(tenants).where(eq(tenants.id, tenantId));
});

beforeEach(async () => {
  if (!dbAvailable) return;
  await db.delete(financialPlans).where(eq(financialPlans.tenantId, tenantId!));
  await db.delete(financialProfiles).where(eq(financialProfiles.tenantId, tenantId!));
});

describe("the system plan row on schema 3 (slice 7c)", () => {
  it("serves the phase the household is in: the Debt page and old clients never read a phase that is over", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const phase = (key: string, stage: string | null, purpose: string, amount: number) => ({
      key, title: `Phase ${key}`, focus: "f.", endsWhen: stage ? { kind: "stage-done", stage } : { kind: "ongoing" },
      startsMonth: "2026-11", endsMonth: stage ? "2027-03" : null, freeCash: 1500,
      allocations: [{ amountMonthly: amount, purpose, account: "a high yield savings account", why: "w." }],
    });
    const v3 = {
      schema: 3,
      plan: { summary: "S.", goalPriority: [], nowSteps: [], monthlyFreeCash: 1500, fingerprint: "f", model: "m", writtenAt: "2026-11-28T12:00:00.000Z",
        phases: [phase("p1", "starter-fund", "starter-fund", 700), phase("p2", null, "emergency-fund", 1100)] },
      retirement: null, dives: null, computed: null,
    };
    await saveSystemPlan(tenantId!, userId, v3 as never, "first", []);
    expect((await readSystemPlan(tenantId!))!.allocations.map((a) => a.purpose)).toEqual(["starter-fund"]);
    await setStageMark(tenantId!, "starter-fund", true);
    expect((await readSystemPlan(tenantId!))!.allocations.map((a) => [a.purpose, a.amountMonthly])).toEqual([["emergency-fund", 1100]]);
    await db.delete(journeyState).where(eq(journeyState.tenantId, tenantId!));
  });
});

describe("the system plan row", () => {
  it("is absent until written", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect(await readSystemPlan(tenantId!)).toBeNull();
  });

  it("is one row per household, rewritten in place", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, userId, version("First."), "first", []);
    await saveSystemPlan(tenantId!, userId, version("Second."), "monthly", ["A synthetic change"]);
    const rows = await db.select().from(financialPlans).where(eq(financialPlans.tenantId, tenantId!));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "financial", isSystem: true, source: "system", title: "Default scenario", status: "active", userId, scenario: null });
    expect((await readSystemPlan(tenantId!))?.summary).toBe("Second.");
  });

  it("keeps every write as a version, and reads the latest ready one", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, userId, version("First."), "first", []);
    await saveSystemPlan(tenantId!, userId, version("Second."), "monthly", ["A synthetic change"]);
    const versions = await db
      .select()
      .from(planVersions)
      .where(eq(planVersions.tenantId, tenantId!))
      .orderBy(asc(planVersions.version));
    expect(versions.map((v) => [v.version, v.status, v.reason, v.changes])).toEqual([
      [1, "ready", "first", []],
      [2, "ready", "monthly", ["A synthetic change"]],
    ]);
    expect((await readSystemDocument(tenantId!))?.monthly?.summary).toBe("Second.");
  });

  it("writes the row and its version together, or neither", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    // Postgres refuses a NUL escape in jsonb, but stores it in the text column,
    // so only the version insert fails.
    await expect(saveSystemPlan(tenantId!, userId, version("Bad \u0000 summary."), "first", [])).rejects.toThrow();
    expect(await db.select().from(financialPlans).where(eq(financialPlans.tenantId, tenantId!))).toEqual([]);
    await saveSystemPlan(tenantId!, userId, version("First."), "first", []);
    await expect(saveSystemPlan(tenantId!, userId, version("Bad \u0000 again."), "monthly", [])).rejects.toThrow();
    const [row] = await db.select().from(financialPlans).where(eq(financialPlans.tenantId, tenantId!));
    expect(JSON.parse(row.document!).summary).toBe("First.");
  });

  it("reads a system row with no version (an older API wrote it during the deploy), and gives it its version 1", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const [p] = await db
      .insert(financialPlans)
      .values({ tenantId: tenantId!, userId, title: "Your plan", kind: "financial", isSystem: true, status: "active", document: JSON.stringify(plan("Old API.")) })
      .returning({ id: financialPlans.id });
    expect((await readSystemPlan(tenantId!))?.summary).toBe("Old API.");
    const versions = await db.select().from(planVersions).where(eq(planVersions.planId, p.id));
    expect(versions.map((v) => [v.version, v.status, v.reason])).toEqual([[1, "ready", "migrated"]]);
    expect(versions[0].document).toEqual({ schema: 2, monthly: plan("Old API."), retirement: null });
    // Read again: still one version, and the next write is version 2.
    expect((await readSystemPlan(tenantId!))?.summary).toBe("Old API.");
    await saveSystemPlan(tenantId!, userId, version("New."), "monthly", []);
    const after = await db.select({ v: planVersions.version }).from(planVersions).where(eq(planVersions.planId, p.id)).orderBy(asc(planVersions.version));
    expect(after.map((r) => r.v)).toEqual([1, 2]);
  });

  it("reads a versionless system row whose document does not parse as no plan, and writes no version", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const [p] = await db
      .insert(financialPlans)
      .values({ tenantId: tenantId!, userId, title: "Your plan", kind: "financial", isSystem: true, status: "active", document: "{not json" })
      .returning({ id: financialPlans.id });
    expect(await readSystemPlan(tenantId!)).toBeNull();
    expect(await db.select().from(planVersions).where(eq(planVersions.planId, p.id))).toEqual([]);
  });

  it("reads a system row whose only version is the migrated one", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const [p] = await db
      .insert(financialPlans)
      .values({ tenantId: tenantId!, userId, title: "Default scenario", kind: "financial", isSystem: true, source: "system", status: "active", document: JSON.stringify(plan("Migrated.")) })
      .returning({ id: financialPlans.id });
    await db.insert(planVersions).values({ planId: p.id, tenantId: tenantId!, version: 1, status: "ready", reason: "migrated", document: version("Migrated.") as unknown as Record<string, unknown> });
    expect((await readSystemPlan(tenantId!))?.summary).toBe("Migrated.");
  });

  it("is never confused with a retirement plan of the same owner", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await db.insert(financialPlans).values({ tenantId: tenantId!, userId, title: "Retirement", document: "{}", status: "draft" });
    expect(await readSystemPlan(tenantId!)).toBeNull();
    await saveSystemPlan(tenantId!, userId, version("Mine."), "first", []);
    const retirement = await db
      .select()
      .from(financialPlans)
      .where(and(eq(financialPlans.tenantId, tenantId!), eq(financialPlans.kind, "retirement")));
    expect(retirement).toHaveLength(1);
    expect(retirement[0].isSystem).toBe(false);
  });

  it("reads a document it cannot parse as no plan", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await db.insert(financialPlans).values({ tenantId: tenantId!, userId, title: "Your plan", kind: "financial", isSystem: true, status: "active", document: "{not json" });
    expect(await readSystemPlan(tenantId!)).toBeNull();
  });
});

describe("the attempt claim", () => {
  it("lets one run take a household, then nobody until the debounce has passed", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const now = new Date();
    expect(await claimPlanAttempt(tenantId!, now)).toBe(true);
    expect(await claimPlanAttempt(tenantId!, new Date(now.getTime() + 60_000))).toBe(false);
    expect(await claimPlanAttempt(tenantId!, new Date(now.getTime() + PLAN_DEBOUNCE_MS + 60_000))).toBe(true);
  });

  it("lets exactly one of two runs racing for a household win", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const now = new Date();
    const won = await Promise.all([claimPlanAttempt(tenantId!, now), claimPlanAttempt(tenantId!, now)]);
    expect(won.filter(Boolean)).toHaveLength(1);
  });

  it("lets exactly one of two runs win on a household that already has a profile row", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await db.insert(financialProfiles).values({ tenantId: tenantId! });
    const now = new Date();
    const won = await Promise.all([claimPlanAttempt(tenantId!, now), claimPlanAttempt(tenantId!, now)]);
    expect(won.filter(Boolean)).toHaveLength(1);
  });

  it("does not disturb the actions markers on the same profile row", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const marked = new Date("2026-11-25T17:31:00.000Z");
    await db.insert(financialProfiles).values({ tenantId: tenantId!, lastActionsGeneratedAt: marked });
    expect(await claimPlanAttempt(tenantId!, new Date())).toBe(true);
    const row = await db.query.financialProfiles.findFirst({ where: eq(financialProfiles.tenantId, tenantId!) });
    expect(row?.lastActionsGeneratedAt?.toISOString()).toBe(marked.toISOString());
    expect(row?.financialPlanAttemptedAt).not.toBeNull();
  });
});

describe("a household whose write fails (owner decision 2026-11-26)", () => {
  const MIN = 60_000;

  it("is retried on the next daily run, then at most every 3 days until a write lands", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const day0 = new Date();
    expect(await claimPlanAttempt(tenantId!, day0)).toBe(true);
    await recordPlanOutcome(tenantId!, false);
    expect(await readPlanFailures(tenantId!)).toBe(1);

    // One failure: the next daily run tries again.
    const day1 = new Date(day0.getTime() + PLAN_DEBOUNCE_MS + MIN);
    expect(await claimPlanAttempt(tenantId!, day1)).toBe(true);
    await recordPlanOutcome(tenantId!, false);
    expect(await readPlanFailures(tenantId!)).toBe(2);

    // Two in a row: not the day after, nor the one after that, but 3 days on.
    expect(await claimPlanAttempt(tenantId!, new Date(day1.getTime() + PLAN_DEBOUNCE_MS + MIN))).toBe(false);
    expect(await claimPlanAttempt(tenantId!, new Date(day1.getTime() + PLAN_RETRY_BACKOFF_MS - MIN))).toBe(false);
    const day4 = new Date(day1.getTime() + PLAN_RETRY_BACKOFF_MS + MIN);
    expect(await claimPlanAttempt(tenantId!, day4)).toBe(true);
    await recordPlanOutcome(tenantId!, false);
    expect(await readPlanFailures(tenantId!)).toBe(3);

    // Still failing: still 3 days apart.
    expect(await claimPlanAttempt(tenantId!, new Date(day4.getTime() + PLAN_DEBOUNCE_MS + MIN))).toBe(false);
    const day7 = new Date(day4.getTime() + PLAN_RETRY_BACKOFF_MS + MIN);
    expect(await claimPlanAttempt(tenantId!, day7)).toBe(true);

    // A write that lands clears the count, and the next claim is a day away again.
    await recordPlanOutcome(tenantId!, true);
    expect(await readPlanFailures(tenantId!)).toBe(0);
    expect(await claimPlanAttempt(tenantId!, new Date(day7.getTime() + PLAN_DEBOUNCE_MS + MIN))).toBe(true);
  });

  it("reads no failures for a household with no profile row", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect(await readPlanFailures(tenantId!)).toBe(0);
  });
});
