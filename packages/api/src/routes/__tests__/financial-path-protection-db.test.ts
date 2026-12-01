/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test financial-path-protection-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 * Throwaway tenant and user, deleted in afterAll (cascade takes the ticks, the
 * goals and the journey state). No profile on file, so no dependents. $500
 * cash and a $2,000 brokerage account.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { eq, tenants, users, plaidItems, accounts, balanceSnapshots, goals } from "@lasagna/core";
import { db } from "../../lib/db.js";
import type { AuthEnv } from "../../middleware/auth.js";
import { financialPathRoutes } from "../financial-path.js";

let tenantId: string | null = null;
let userId = "";
let nearGoalId = "";
let dbAvailable = false;

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "journey-protection.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db
      .insert(users)
      .values({ tenantId: t.id, email: `journey-protection-${t.id}@example.test` })
      .returning({ id: users.id });
    userId = u.id;
    const [item] = await db.insert(plaidItems).values({ tenantId: t.id, accessToken: "test-not-a-real-token" }).returning({ id: plaidItems.id });
    const [checking] = await db
      .insert(accounts)
      .values({ tenantId: t.id, plaidItemId: item.id, plaidAccountId: `chk-${t.id}`, name: "Checking", type: "depository" })
      .returning({ id: accounts.id });
    const [brokerage] = await db
      .insert(accounts)
      .values({ tenantId: t.id, plaidItemId: item.id, plaidAccountId: `brk-${t.id}`, name: "Brokerage", type: "investment", subtype: "brokerage" })
      .returning({ id: accounts.id });
    await db.insert(balanceSnapshots).values([
      { tenantId: t.id, accountId: checking.id, balance: "500", snapshotAt: new Date() },
      { tenantId: t.id, accountId: brokerage.id, balance: "2000", snapshotAt: new Date() },
    ]);
    const inAYear = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
    const [near] = await db
      .insert(goals)
      .values({ tenantId: t.id, name: "Car", targetAmount: "5000", monthlyContribution: "250", deadline: inAYear })
      .returning({ id: goals.id });
    nearGoalId = near.id;
    await db.insert(goals).values({ tenantId: t.id, name: "Cabin", targetAmount: "90000" });
    dbAvailable = true;
  } catch {
    dbAvailable = false;
  }
});

afterAll(async () => {
  if (tenantId) await db.delete(tenants).where(eq(tenants.id, tenantId));
});

function app() {
  const a = new Hono<AuthEnv>();
  a.use("*", async (c, next) => {
    c.set("session", { userId, tenantId: tenantId!, role: "owner", isDemo: false, isAdmin: false });
    await next();
  });
  a.route("/financial-path", financialPathRoutes);
  return a;
}

type Body = {
  currentStageKey: string;
  protection: Array<{ key: string; item: string; title: string; detail: string; done: boolean }>;
  unlockedGoals: Array<{ id: string; name: string; monthlyContribution: number | null }>;
};

const get = async () => (await app().request("/financial-path")).json() as Promise<Body>;
const send = (path: string, body: unknown) =>
  app().request(`/financial-path${path}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("the protection checklist on /financial-path", () => {
  it("lists the items that apply to this household, none ticked", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const body = await get();
    expect(body.protection.map((p) => p.key)).toEqual([
      "protection:will",
      "protection:beneficiaries",
      "protection:disability-insurance",
      "protection:health-insurance",
    ]);
    expect(body.protection.every((p) => !p.done)).toBe(true);
  });

  it("ticks an item, keeps it, and unticks it", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const ticked = await send("/protection/will", { done: true });
    expect(ticked.status).toBe(200);
    expect(((await ticked.json()) as Body).protection.find((p) => p.item === "will")?.done).toBe(true);
    expect((await get()).protection.find((p) => p.item === "will")?.done).toBe(true);
    // Ticking twice is not an error.
    expect((await send("/protection/will", { done: true })).status).toBe(200);
    const unticked = (await (await send("/protection/will", { done: false })).json()) as Body;
    expect(unticked.protection.find((p) => p.item === "will")?.done).toBe(false);
  });

  it("refuses a name that is not an item, and a body without done", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await send("/protection/nope", { done: true })).status).toBe(404);
    expect((await send("/protection/protection:will", { done: true })).status).toBe(404);
    expect((await send("/protection/will", {})).status).toBe(400);
  });
});

describe("unlocked goals on /financial-path", () => {
  it("shows none on stage 1", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const body = await get();
    expect(body.currentStageKey).toBe("starter-fund");
    expect(body.unlockedGoals).toEqual([]);
  });

  it("shows the goal due within 3 years once stage 3 is done, with its monthly figure", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    // Stage 1 and 2 by tick. No debt, so stage 3 is met. No spending or
    // income, so stage 4 has a $0 target and holds.
    for (const key of ["starter-fund", "employer-match"]) {
      expect((await send(`/steps/${key}`, { status: "done" })).status).toBe(200);
    }
    const body = await get();
    expect(body.currentStageKey).toBe("emergency-fund");
    expect(body.unlockedGoals).toEqual([{ id: nearGoalId, name: "Car", monthlyContribution: 250 }]);
  });
});

describe("a cash HSA counts as an account to name beneficiaries on", () => {
  let hsaTenantId: string | null = null;
  let hsaUserId = "";
  let ready = false;

  beforeAll(async () => {
    try {
      const [t] = await db.insert(tenants).values({ name: "journey-protection-hsa.test" }).returning({ id: tenants.id });
      hsaTenantId = t.id;
      const [u] = await db
        .insert(users)
        .values({ tenantId: t.id, email: `journey-protection-hsa-${t.id}@example.test` })
        .returning({ id: users.id });
      hsaUserId = u.id;
      const [item] = await db.insert(plaidItems).values({ tenantId: t.id, accessToken: "test-not-a-real-token" }).returning({ id: plaidItems.id });
      const [hsa] = await db
        .insert(accounts)
        .values({ tenantId: t.id, plaidItemId: item.id, plaidAccountId: `hsa-${t.id}`, name: "Health savings", type: "depository", subtype: "hsa" })
        .returning({ id: accounts.id });
      await db.insert(balanceSnapshots).values({ tenantId: t.id, accountId: hsa.id, balance: "1500", snapshotAt: new Date() });
      ready = true;
    } catch {
      ready = false;
    }
  });

  afterAll(async () => {
    if (hsaTenantId) await db.delete(tenants).where(eq(tenants.id, hsaTenantId));
  });

  it("asks for beneficiaries with only a depository-typed HSA", async () => {
    if (!ready) return console.warn("SKIP: no DB at DATABASE_URL");
    const a = new Hono<AuthEnv>();
    a.use("*", async (c, next) => {
      c.set("session", { userId: hsaUserId, tenantId: hsaTenantId!, role: "owner", isDemo: false, isAdmin: false });
      await next();
    });
    a.route("/financial-path", financialPathRoutes);
    const body = (await (await a.request("/financial-path")).json()) as Body;
    expect(body.protection.map((p) => p.item)).toContain("beneficiaries");
  });
});
