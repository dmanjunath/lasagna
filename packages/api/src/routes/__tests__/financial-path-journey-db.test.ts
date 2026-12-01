/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test financial-path-journey-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 * Throwaway tenant and user, deleted in afterAll. No birth date is on file, so
 * no simulation runs and stage 5 reads the 25% default.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { eq, tenants, users, plaidItems, accounts, balanceSnapshots } from "@lasagna/core";
import { db } from "../../lib/db.js";
import type { AuthEnv } from "../../middleware/auth.js";
import { financialPathRoutes } from "../financial-path.js";

let tenantId: string | null = null;
let userId = "";
let dbAvailable = false;

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "journey-route.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db
      .insert(users)
      .values({ tenantId: t.id, email: `journey-route-${t.id}@example.test` })
      .returning({ id: users.id });
    userId = u.id;
    const [item] = await db.insert(plaidItems).values({ tenantId: t.id, accessToken: "test-not-a-real-token" }).returning({ id: plaidItems.id });
    const [checking] = await db
      .insert(accounts)
      .values({ tenantId: t.id, plaidItemId: item.id, plaidAccountId: `chk-${t.id}`, name: "Checking", type: "depository" })
      .returning({ id: accounts.id });
    await db.insert(balanceSnapshots).values({ tenantId: t.id, accountId: checking.id, balance: "500", snapshotAt: new Date() });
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
  steps: Array<{ id: string; status: string; target: number | null }>;
  offPath: unknown[];
  currentStepId: string;
  orderSource: string;
  summary: { stepCount: number };
  stages: Array<{ key: string; status: string; unit: string | null; target: number | null; markedByUser: boolean }>;
  currentStageKey: string;
  rateSource: string;
};

const get = async () => (await app().request("/financial-path")).json() as Promise<Body>;
const mark = (key: string, status: string) =>
  app().request(`/financial-path/steps/${key}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status }),
  });

describe("GET /financial-path", () => {
  it("serves the 8 stages and the old fields mapped from them", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const body = await get();
    expect(body.stages.map((s) => s.key)).toEqual([
      "starter-fund", "employer-match", "high-interest-debt", "emergency-fund",
      "invest-rate", "invest-multiple", "low-interest-debt", "financial-independence",
    ]);
    expect(body.currentStageKey).toBe("starter-fund");
    expect(body.rateSource).toBe("savings");
    expect(body.stages[4]).toMatchObject({ unit: "pct", target: 25 });
    // Old clients.
    expect(body.steps.map((s) => s.id)).toEqual(body.stages.map((s) => s.key));
    expect(body.steps[0].status).toBe("in_progress");
    expect(body.steps[4].target).toBeNull();
    expect(body.offPath).toEqual([]);
    expect(body.currentStepId).toBe("starter-fund");
    expect(body.orderSource).toBe("deterministic");
    expect(body.summary.stepCount).toBe(8);
  });
});

describe("PATCH /financial-path/steps/:key", () => {
  it("rejects marking a stage after the current one", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await mark("employer-match", "done")).status).toBe(400);
  });

  it("marks the current stage and answers with the journey after it", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const res = await mark("starter-fund", "done");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body;
    expect(body.stages[0]).toMatchObject({ status: "done", markedByUser: true });
    expect(body.currentStageKey).toBe("employer-match");
  });

  it("reads not_applicable as done", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const body = (await (await mark("employer-match", "not_applicable")).json()) as Body;
    // No debts, so stage 3 is met. No spending or income, so stage 4 has a $0
    // target and holds.
    expect(body.currentStageKey).toBe("emergency-fund");
  });

  it("undoes a mark on an earlier stage", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const body = (await (await mark("starter-fund", "pending")).json()) as Body;
    expect(body.currentStageKey).toBe("starter-fund");
    // The stage 2 mark is kept but ignored until stage 2 is reached again, so
    // it does not count as the user's mark.
    expect(body.stages[1]).toMatchObject({ status: "upcoming", markedByUser: false });
  });

  it("never marks stage 8, and 404s a key that is not a stage", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await mark("financial-independence", "done")).status).toBe(400);
    expect((await mark("stabilize", "done")).status).toBe(404);
    expect((await mark("starter-fund", "finished")).status).toBe(400);
  });
});
