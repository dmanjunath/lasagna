/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test financial-plan-view-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 * Throwaway tenant, deleted in afterAll. Synthetic names and copy. No model
 * call: the plan is stored directly.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Hono } from "hono";

const requestActionsRefresh = vi.fn(async (_id: string) => {});
vi.mock("../../lib/actions-refresh.js", () => ({ requestActionsRefresh: (id: string) => requestActionsRefresh(id) }));
/** Set to make the plan read throw, as a broken row or a DB hiccup would. */
let planReadFails = false;
vi.mock("../../lib/financial-plan-store.js", async (orig) => {
  const real = await orig<typeof import("../../lib/financial-plan-store.js")>();
  return {
    ...real,
    readSystemPlan: (id: string) => (planReadFails ? Promise.reject(new Error("synthetic read failure")) : real.readSystemPlan(id)),
  };
});

import {
  eq,
  tenants,
  users,
  accounts,
  goals,
  plaidItems,
  financialPlans,
  financialProfiles,
  categoryGroups,
  categories,
  transactions,
} from "@lasagna/core";
import { db } from "../../lib/db.js";
import type { AuthEnv } from "../../middleware/auth.js";
import { financialPlanViewRoutes } from "../financial-plan-view.js";
import { accountRoutes } from "../accounts.js";
import { financialPathRoutes } from "../financial-path.js";
import { saveSystemPlan } from "../../lib/financial-plan-store.js";
import { readFixedJourney } from "../../lib/journey-state.js";
import { readScenarioDetail, readScenarioList } from "../../lib/scenario-read.js";
import type { ScenarioDocumentV3 } from "../../lib/plan-document.js";

let tenantId: string | null = null;
let userId = "";
let goalId = "";
let checkingId = "";
let dbAvailable = false;

function app() {
  const a = new Hono<AuthEnv>();
  a.use("*", async (c, next) => {
    c.set("session", { userId, tenantId: tenantId!, role: "owner", isDemo: false, isAdmin: false } as never);
    await next();
  });
  a.route("/api/plans/financial", financialPlanViewRoutes);
  a.route("/api/accounts", accountRoutes);
  a.route("/api/financial-path", financialPathRoutes);
  return a;
}

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "financial-plan-view.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db.insert(users).values({ tenantId: t.id, email: `plan-view-${t.id}@example.test` }).returning({ id: users.id });
    userId = u.id;
    const [g] = await db
      .insert(goals)
      .values({ tenantId: t.id, name: "Synthetic house fund", targetAmount: "40000", currentAmount: "0", category: "home", status: "active" })
      .returning({ id: goals.id });
    goalId = g.id;
    dbAvailable = true;
  } catch {
    dbAvailable = false;
  }
});

afterAll(async () => {
  if (tenantId) await db.delete(tenants).where(eq(tenants.id, tenantId));
});

describe("GET /api/plans/financial", () => {
  it("says an account is needed, and records no refresh", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const body = await (await app().request("/api/plans/financial")).json();
    expect(body).toEqual({ status: "needs-accounts", plan: null });
    expect(requestActionsRefresh).not.toHaveBeenCalled();
  });

  it("says spending is needed for an account with no history yet", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const [item] = await db
      .insert(plaidItems)
      .values({ tenantId: tenantId!, accessToken: "test-not-a-real-token" })
      .returning({ id: plaidItems.id });
    const [acct] = await db
      .insert(accounts)
      .values({
        tenantId: tenantId!,
        plaidItemId: item.id,
        plaidAccountId: "p-synthetic-checking",
        name: "Synthetic checking",
        type: "depository",
        subtype: "checking",
      })
      .returning({ id: accounts.id });
    checkingId = acct.id;
    const body = await (await app().request("/api/plans/financial")).json();
    expect(body).toEqual({ status: "needs-spending", plan: null });
    expect(requestActionsRefresh).not.toHaveBeenCalled();
  });

  it("with spending and no plan yet, asks for the daily run and says it is pending, then delayed once a write has failed", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const [group] = await db
      .insert(categoryGroups)
      .values({ tenantId: tenantId!, name: "Synthetic expenses", type: "expense" })
      .returning({ id: categoryGroups.id });
    const [category] = await db
      .insert(categories)
      .values({ tenantId: tenantId!, groupId: group.id, name: "Synthetic groceries" })
      .returning({ id: categories.id });
    await db.insert(transactions).values({
      tenantId: tenantId!,
      accountId: checkingId,
      categoryId: category.id,
      date: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
      name: "Synthetic grocer",
      amount: "420.00",
    });

    const pending = await (await app().request("/api/plans/financial")).json();
    expect(pending).toEqual({ status: "pending", plan: null });
    expect(requestActionsRefresh).toHaveBeenCalledWith(tenantId);

    await db.insert(financialProfiles).values({ tenantId: tenantId!, financialPlanFailures: 1 });
    const delayed = await (await app().request("/api/plans/financial")).json();
    expect(delayed).toEqual({ status: "delayed", plan: null });
  });

  it("serves the stored plan grouped, with the stage title the journey shows and the goal's own name", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, userId, { schema: 2, retirement: null, monthly: {
      version: 1,
      summary: "Finish the emergency fund first.",
      allocations: [
        { amountMonthly: 300, purpose: `goal:${goalId}`, account: "a high yield savings account", why: "On pace for 2028." },
        { amountMonthly: 900, purpose: "emergency-fund", account: "a high yield savings account", why: "Six months by autumn." },
      ],
      timeline: [{ when: "September 2027", milestone: "The emergency fund is full." }],
      monthlyFreeCash: 1500,
      fingerprint: "f",
      model: "m",
      writtenAt: "2026-11-26T17:31:00.000Z",
    } }, "first", []);
    const body = await (await app().request("/api/plans/financial")).json();
    expect(body.status).toBe("ready");
    const { view } = await readFixedJourney(tenantId!, userId);
    const journeyTitle = view.stages.find((s) => s.key === "emergency-fund")!.title;
    // The evaluated title, figure included, never the bare one.
    expect(journeyTitle).toMatch(/^Build a full emergency fund of \$/);
    expect(body.plan.groups.map((g: { title: string; totalMonthly: number }) => [g.title, g.totalMonthly])).toEqual([
      [journeyTitle, 900],
      ["Synthetic house fund", 300],
    ]);
    expect(body.plan.allocatedMonthly).toBe(1200);
    expect(body.plan.monthlyFreeCash).toBe(1500);
    expect(body.plan).not.toHaveProperty("fingerprint");
  });
});

describe("GET /api/accounts/debts suggestedExtra", () => {
  it("is null with no plan, then the plan's high-interest-debt money", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await db.delete(financialPlans).where(eq(financialPlans.tenantId, tenantId!));
    const before = await (await app().request("/api/accounts/debts")).json();
    expect(before.suggestedExtra).toBeNull();
    await saveSystemPlan(tenantId!, userId, { schema: 2, retirement: null, monthly: {
      version: 1,
      summary: "Clear the card first.",
      allocations: [
        { amountMonthly: 350, purpose: "high-interest-debt", account: "the card with the highest rate", why: "It costs the most." },
        { amountMonthly: 50, purpose: "high-interest-debt", account: "the store card", why: "Next highest rate." },
        { amountMonthly: 100, purpose: "emergency-fund", account: "a high yield savings account", why: "Keeps a cushion." },
      ],
      timeline: [],
      monthlyFreeCash: 500,
      fingerprint: "f",
      model: "m",
      writtenAt: "2026-11-26T17:31:00.000Z",
    } }, "first", []);
    const after = await (await app().request("/api/accounts/debts")).json();
    expect(after.suggestedExtra).toBe(400);
  });
});

describe("GET /api/accounts/debts when the plan cannot be read", () => {
  it("still answers, with no suggested extra", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    planReadFails = true;
    try {
      const res = await app().request("/api/accounts/debts");
      expect(res.status).toBe(200);
      expect((await res.json()).suggestedExtra).toBeNull();
    } finally {
      planReadFails = false;
    }
  });
});

describe("a schema 3 Default (slice 7b) reads for every old reader through phase 1", () => {
  const v3 = (): ScenarioDocumentV3 => ({
    schema: 3,
    plan: {
      summary: "Clear the card, then build the cushion.",
      goalPriority: [],
      phases: [
        {
          key: "p1", title: "Pay off the card", focus: "The card costs the most.", endsWhen: { kind: "stage-done", stage: "high-interest-debt" },
          allocations: [
            { amountMonthly: 400, purpose: "high-interest-debt", account: "The card with the highest rate", why: "It costs the most." },
            { amountMonthly: 100, purpose: "emergency-fund", account: "A high yield savings account", why: "Keeps a cushion." },
          ],
          startsMonth: "2026-11", endsMonth: "2027-04", freeCash: 500,
        },
        {
          key: "p2", title: "Build the cushion", focus: "Then cash.", endsWhen: { kind: "ongoing" },
          allocations: [{ amountMonthly: 560, purpose: "emergency-fund", account: "A high yield savings account", why: "Six months." }],
          startsMonth: "2027-04", endsMonth: null, freeCash: 560,
        },
      ],
      nowSteps: [],
      monthlyFreeCash: 500,
      fingerprint: "f",
      model: "m",
      writtenAt: "2026-11-28T12:00:00.000Z",
    },
    retirement: {
      assumptions: null,
      assumes: null,
      readiness: { section: "retirement", computed: false, generatedAt: "2026-11-28T12:00:00.000Z" } as never,
      schedule: null,
      strategy: {
        section: "strategy", situationHeadline: "A synthetic headline.", watchouts: [{ title: "Watch one", detail: "Detail one." }],
        strategies: [], explore: [], generatedAt: "2026-11-28T12:00:00.000Z",
      },
      fingerprint: "r",
      builtAt: "2026-11-28T12:00:00.000Z",
    },
    dives: null,
    computed: null,
  });

  it("serves phase 1 on /api/plans/financial and the Debt page, and both phases on the scenario page", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await db.delete(financialPlans).where(eq(financialPlans.tenantId, tenantId!));
    await saveSystemPlan(tenantId!, userId, v3(), "first", []);

    const plans = await (await app().request("/api/plans/financial")).json();
    expect(plans.status).toBe("ready");
    expect(plans.plan.groups.map((g: { purpose: string; totalMonthly: number }) => [g.purpose, g.totalMonthly])).toEqual([
      ["high-interest-debt", 400],
      ["emergency-fund", 100],
    ]);
    expect(plans.plan.monthlyFreeCash).toBe(500);
    expect(plans.plan.timeline).toEqual([{ when: "April 2027", milestone: "Pay off the card" }]);

    const debts = await (await app().request("/api/accounts/debts")).json();
    expect(debts.suggestedExtra).toBe(400);

    // The identity row's column still gets phase 1, for an API rolled back to before scenarios.
    const [row] = await db.select({ document: financialPlans.document }).from(financialPlans).where(eq(financialPlans.tenantId, tenantId!));
    expect(JSON.parse(row!.document!).allocations).toHaveLength(2);

    const detail = await readScenarioDetail(tenantId!, userId, "default");
    if (!detail || detail === "missing-version") throw new Error("no detail");
    expect(detail.shown!.monthly!.allocatedMonthly).toBe(500);
    expect(detail.shown!.headline.putToWorkMonthly).toBe(500);
    expect(detail.shown!.retirement!.thingsToWatch).toEqual([{ title: "Watch one", detail: "Detail one." }]);
    expect(detail.shown!.plan!.phases.map((p) => [p.key, p.startsMonth, p.endsMonth])).toEqual([
      ["p1", "2026-11", "2027-04"],
      ["p2", "2027-04", null],
    ]);
    expect(detail.shown!.plan!.dives.map((d) => d.kind)).toEqual(["strategy"]);

    const list = await readScenarioList(tenantId!, userId);
    expect(list.default).toMatchObject({ status: "ready", summary: "Clear the card, then build the cushion.", allocatedMonthly: 500 });
  });
});

describe("the journey's stage screens read when the Default starts each later stage", () => {
  it("serves planStarts from the current phase on", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { view } = await readFixedJourney(tenantId!, userId);
    const stage = view.currentStageKey;
    const later = stage === "low-interest-debt" ? "financial-independence" : "low-interest-debt";
    const phase = (key: string, startsMonth: string, purpose: string, amount: number, endsWhen: unknown) => ({
      key, title: "T", focus: "F.", endsWhen, startsMonth, endsMonth: null, freeCash: 900,
      allocations: [{ amountMonthly: amount, purpose, account: "A", why: "W." }],
    });
    await db.delete(financialPlans).where(eq(financialPlans.tenantId, tenantId!));
    await saveSystemPlan(tenantId!, userId, {
      schema: 3,
      plan: {
        summary: "S.", goalPriority: [], nowSteps: [], monthlyFreeCash: 900, fingerprint: "f", model: "m", writtenAt: "2026-11-28T12:00:00.000Z",
        phases: [phase("p1", "2026-11", stage, 500, { kind: "stage-done", stage }), phase("p2", "2027-06", later, 600, { kind: "ongoing" })],
      },
      retirement: null, dives: null, computed: null,
    } as never, "first", []);
    const body = await (await app().request("/api/financial-path")).json();
    expect(body.planStarts).toEqual({ [later]: { month: "2027-06", monthly: 600 } });
  });
});
