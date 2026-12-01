/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test scenarios-write-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 * Throwaway tenant with an owner and a second member, deleted in afterAll (its
 * plans, versions and usage rows go with it). The write itself is stubbed:
 * launchScenarioWrite only records its job, so no model is called.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { Hono } from "hono";

// server.ts is imported for the demo guard. Its Plaid client and the session
// signer read these at import or call time. Synthetic values.
process.env.PLAID_CLIENT_ID ??= "test-plaid-client";
process.env.PLAID_SECRET ??= "test-plaid-secret";
process.env.ENCRYPTION_KEY ??= "test-encryption-key-0123456789ab";

const launched: unknown[] = [];
vi.mock("../../lib/scenario-launch.js", () => ({
  launchScenarioWrite: async (job: unknown) => {
    launched.push(job);
  },
}));

import { and, eq, tenants, users, financialPlans, planVersions, planRegenerationAttempts } from "@lasagna/core";
import { db } from "../../lib/db.js";
import type { AuthEnv } from "../../middleware/auth.js";
import { scenarioRoutes } from "../scenarios.js";
import { saveSystemPlan } from "../../lib/financial-plan-store.js";
import { failVersion, finishVersion } from "../../lib/scenario-store.js";
import type { ScenarioDocument } from "../../lib/scenario.js";

let tenantId: string | null = null;
let ownerId = "";
let memberId = "";
let dbAvailable = false;

function app(userId: () => string = () => ownerId) {
  const a = new Hono<AuthEnv>();
  a.use("*", async (c, next) => {
    c.set("session", { userId: userId(), tenantId: tenantId!, role: "owner", isDemo: false, isAdmin: false } as never);
    await next();
  });
  a.route("/api/scenarios", scenarioRoutes);
  return a;
}
const json = { "Content-Type": "application/json" };
const post = (path: string, body: unknown, a = app()) => a.request(`/api/scenarios${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });

const doc = (summary: string): ScenarioDocument => ({
  schema: 2,
  monthly: {
    version: 1,
    summary,
    allocations: [{ amountMonthly: 900, purpose: "emergency-fund", account: "A savings account", why: "Synthetic reason." }],
    timeline: [],
    monthlyFreeCash: 1500,
    fingerprint: "f",
    model: "m",
    writtenAt: "2026-11-26T12:00:00.000Z",
  },
  retirement: null,
});

async function defaultId(): Promise<string> {
  const [row] = await db
    .select({ id: financialPlans.id })
    .from(financialPlans)
    .where(and(eq(financialPlans.tenantId, tenantId!), eq(financialPlans.isSystem, true)));
  return row!.id;
}
const versionsOf = (id: string) => db.select().from(planVersions).where(eq(planVersions.planId, id)).orderBy(planVersions.version);
const attempts = () =>
  db.select({ source: planRegenerationAttempts.source }).from(planRegenerationAttempts).where(eq(planRegenerationAttempts.tenantId, tenantId!));

/** A user scenario through the route, its version 1 then landed. */
async function readyScenario(): Promise<string> {
  const res = await post("", { scenario: "We buy a synthetic house in 2028" });
  const { id } = await res.json();
  await finishVersion(id, 1, doc("A synthetic scenario."), []);
  return id;
}

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "scenarios-write.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db.insert(users).values({ tenantId: t.id, email: `scenarios-write-${t.id}@example.test` }).returning({ id: users.id });
    ownerId = u.id;
    const [m] = await db
      .insert(users)
      .values({ tenantId: t.id, email: `scenarios-write-member-${t.id}@example.test`, role: "member" })
      .returning({ id: users.id });
    memberId = m.id;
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
  await db.delete(planRegenerationAttempts).where(eq(planRegenerationAttempts.tenantId, tenantId!));
  launched.length = 0;
});

describe("POST /api/scenarios", () => {
  it("starts a new scenario from the Default's latest version and launches its write", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    await saveSystemPlan(tenantId!, ownerId, doc("The Default again."), "monthly", []);
    const res = await post("", { scenario: "We buy a synthetic house in 2028" });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toEqual({ id: expect.any(String), version: 1 });
    const [plan] = await db.select().from(financialPlans).where(eq(financialPlans.id, body.id));
    expect(plan).toMatchObject({
      source: "user",
      isSystem: false,
      kind: "financial",
      title: "We buy a synthetic house in 2028",
      scenario: "We buy a synthetic house in 2028",
      forkedFromPlanId: await defaultId(),
      forkedFromVersion: 2,
    });
    expect((await versionsOf(body.id)).map((v) => [v.version, v.status, v.reason, v.baseVersion])).toEqual([[1, "writing", "first", 2]]);
    expect(await attempts()).toEqual([{ source: "scenario-create" }]);
    const [v1] = await versionsOf(body.id);
    expect(launched).toEqual([{ tenantId, userId: ownerId, planId: body.id, version: 1, startedAt: v1.startedAt!.toISOString() }]);
  });

  it("forks a scenario at a version, and refuses a version or a scenario it cannot see", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const from = await readyScenario();
    const res = await post("", { scenario: "The same with a smaller house", mode: "fork", from: { planId: from, version: 1 } });
    expect(res.status).toBe(202);
    const { id } = await res.json();
    expect((await versionsOf(id)).map((v) => [v.reason, v.basePlanId, v.baseVersion])).toEqual([["fork", from, 1]]);
    expect((await attempts()).map((a) => a.source).sort()).toEqual(["scenario-create", "scenario-fork"]);
    expect((await post("", { scenario: "x", mode: "fork", from: { planId: from, version: 9 } })).status).toBe(404);
    expect((await post("", { scenario: "x", mode: "fork", from: { planId: from, version: 1 } }, app(() => memberId))).status).toBe(404);
  });

  it("refuses a starting version on a new scenario: only a fork names one", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    expect((await post("", { scenario: "x", from: { planId: "default", version: 1 } })).status).toBe(400);
    expect(await attempts()).toEqual([]);
  });

  it("refuses with 409 and spends nothing before the Default is written", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const res = await post("", { scenario: "We buy a synthetic house in 2028" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "default-not-ready", error: "Scenarios start from your Default scenario, which isn't written yet." });
    expect(await attempts()).toEqual([]);
    expect(launched).toEqual([]);
  });

  it("refuses a third write in 24 hours with 429 and makes no row", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    expect((await post("", { scenario: "One" })).status).toBe(202);
    expect((await post("", { scenario: "Two" })).status).toBe(202);
    const res = await post("", { scenario: "Three" });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: "rate_limited", retryAfter: expect.any(String) });
    const rows = await db.select().from(financialPlans).where(and(eq(financialPlans.tenantId, tenantId!), eq(financialPlans.isSystem, false)));
    expect(rows.map((r) => r.title).sort()).toEqual(["One", "Two"]);
  });

  it("refuses an empty or over-long scenario with 400 and spends nothing", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    expect((await post("", { scenario: "   " })).status).toBe(400);
    expect((await post("", { scenario: "x".repeat(501) })).status).toBe(400);
    expect((await post("", {})).status).toBe(400);
    expect(await attempts()).toEqual([]);
  });
});

describe("POST /api/scenarios/:id/feedback", () => {
  it("writes the next version from the latest ready one", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await readyScenario();
    launched.length = 0;
    const res = await post(`/${id}/feedback`, { feedback: "Push it to 2029" });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ id, version: 2 });
    const v2 = (await versionsOf(id))[1];
    expect(v2).toMatchObject({ version: 2, status: "writing", reason: "feedback", feedback: "Push it to 2029", basePlanId: id, baseVersion: 1 });
    expect((await attempts()).map((a) => a.source).sort()).toEqual(["scenario-create", "scenario-feedback"]);
    expect(launched).toEqual([{ tenantId, userId: ownerId, planId: id, version: 2, startedAt: v2.startedAt!.toISOString() }]);
  });

  it("refuses a second write while one is writing, spending nothing", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await readyScenario();
    // Free the budget so only the writing row can refuse.
    await db.delete(planRegenerationAttempts).where(eq(planRegenerationAttempts.tenantId, tenantId!));
    expect((await post(`/${id}/feedback`, { feedback: "One" })).status).toBe(202);
    const res = await post(`/${id}/feedback`, { feedback: "Two" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "A version is being written. Try again when it is done." });
    expect(await attempts()).toHaveLength(1);
  });

  it("gives up on a write that died before taking feedback", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await readyScenario();
    await db.delete(planRegenerationAttempts).where(eq(planRegenerationAttempts.tenantId, tenantId!));
    await db.insert(planVersions).values({ planId: id, tenantId: tenantId!, version: 2, status: "writing", reason: "feedback", startedAt: new Date(Date.now() - 11 * 60_000) });
    const res = await post(`/${id}/feedback`, { feedback: "Push it to 2029" });
    expect(res.status).toBe(202);
    expect((await versionsOf(id)).map((v) => [v.version, v.status])).toEqual([[1, "ready"], [2, "failed"], [3, "writing"]]);
  });

  it("refuses feedback on the Default", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const res = await post("/default/feedback", { feedback: "More saving" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "The Default scenario takes no feedback. Fork it to try a change." });
  });

  it("removes the writing row again when the limit refuses it", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await readyScenario();
    await post("", { scenario: "Spend the second write" });
    launched.length = 0;
    const res = await post(`/${id}/feedback`, { feedback: "Push it to 2029" });
    expect(res.status).toBe(429);
    expect((await versionsOf(id)).map((v) => v.version)).toEqual([1]);
    expect(launched).toEqual([]);
  });

  it("is 404 for another member's scenario and 400 without feedback", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await readyScenario();
    expect((await post(`/${id}/feedback`, { feedback: "Mine now" }, app(() => memberId))).status).toBe(404);
    expect((await post(`/${id}/feedback`, { feedback: " " })).status).toBe(400);
  });
});

describe("POST /api/scenarios/:id/retry", () => {
  it("re-runs the failed latest version with its inputs", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const { id } = await (await post("", { scenario: "We buy a synthetic house in 2028" })).json();
    await failVersion(id, 1, "not-written");
    await db.delete(planRegenerationAttempts).where(eq(planRegenerationAttempts.tenantId, tenantId!));
    launched.length = 0;
    const res = await post(`/${id}/retry`, {});
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ id, version: 1 });
    expect((await versionsOf(id)).map((v) => [v.version, v.status, v.error])).toEqual([[1, "writing", null]]);
    expect(await attempts()).toEqual([{ source: "scenario-retry" }]);
    const [row] = await versionsOf(id);
    expect(launched).toEqual([{ tenantId, userId: ownerId, planId: id, version: 1, startedAt: row.startedAt!.toISOString() }]);
  });

  it("restarts once when two retries race, spending one write", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const { id } = await (await post("", { scenario: "We buy a synthetic house in 2028" })).json();
    await failVersion(id, 1, "not-written");
    await db.delete(planRegenerationAttempts).where(eq(planRegenerationAttempts.tenantId, tenantId!));
    launched.length = 0;
    const [a, b] = await Promise.all([post(`/${id}/retry`, {}), post(`/${id}/retry`, {})]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(await attempts()).toHaveLength(1);
    expect(launched).toHaveLength(1);
  });

  it("puts the version back as it failed when the limit refuses the retry", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const { id } = await (await post("", { scenario: "We buy a synthetic house in 2028" })).json();
    await post("", { scenario: "Spend the second write" });
    await failVersion(id, 1, "not-written");
    launched.length = 0;
    const res = await post(`/${id}/retry`, {});
    expect(res.status).toBe(429);
    expect((await versionsOf(id)).map((v) => [v.status, v.error])).toEqual([["failed", "not-written"]]);
    expect(launched).toEqual([]);
  });

  it("has nothing to retry when the latest version is ready", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await readyScenario();
    const res = await post(`/${id}/retry`, {});
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Nothing to try again." });
    expect((await post("/default/retry", {})).status).toBe(404);
  });
});

describe("a demo session", () => {
  it("is refused every write", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { app: server } = await import("../../server.js");
    const { createSessionToken } = await import("../../lib/session.js");
    const token = await createSessionToken({ userId: ownerId, tenantId: tenantId!, role: "owner", isDemo: true, isAdmin: false } as never);
    const headers = { ...json, Authorization: `Bearer ${token}` };
    const id = "00000000-0000-4000-8000-000000000001";
    for (const path of ["/api/scenarios", `/api/scenarios/${id}/feedback`, `/api/scenarios/${id}/retry`]) {
      const res = await server.request(path, { method: "POST", headers, body: JSON.stringify({ scenario: "x", feedback: "x" }) });
      expect(res.status).toBe(403);
    }
    expect(await attempts()).toEqual([]);
  });
});
