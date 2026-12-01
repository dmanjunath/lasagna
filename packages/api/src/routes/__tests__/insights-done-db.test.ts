/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test insights-done-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 * Throwaway tenant, deleted in afterAll. Synthetic action copy.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { eq, tenants, users, insights } from "@lasagna/core";
import { db } from "../../lib/db.js";
import type { AuthEnv } from "../../middleware/auth.js";
import { insightsRoutes } from "../insights.js";
import { DONE_ACTIONS_IN_PROMPT, DONE_ACTIONS_LOOKBACK_DAYS, recentDoneActions } from "../../lib/insights-engine.js";

const DAY = 24 * 60 * 60 * 1000;

let tenantId: string | null = null;
let userId = "";
let servedId = "";
let servedAt = "";
let otherTenantId: string | null = null;
let manyTenantId: string | null = null;
let manyUserId = "";
let dbAvailable = false;

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "insights-done.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db
      .insert(users)
      .values({ tenantId: t.id, email: `insights-done-${t.id}@example.test` })
      .returning({ id: users.id });
    userId = u.id;
    const row = (title: string, over: Partial<typeof insights.$inferInsert>) => ({
      tenantId: t.id,
      category: "savings" as const,
      title,
      description: "Set a fixed amount to move each payday.",
      ...over,
    });
    const acted = new Date(Date.now() - 6 * DAY);
    servedAt = acted.toISOString();
    const old = new Date(Date.now() - (DONE_ACTIONS_LOOKBACK_DAYS + 10) * DAY);
    const [served] = await db
      .insert(insights)
      .values(row("Set up an automatic transfer to savings", { pathStepKey: "emergency-fund", actedOn: acted }))
      .returning({ id: insights.id });
    servedId = served.id;
    await db.insert(insights).values([
      row("Done, but serves no stage", { pathStepKey: null, actedOn: acted }),
      row("Done, toward a goal", { pathStepKey: "goal:00000000-0000-4000-8000-0000000000a1", actedOn: new Date(acted.getTime() - 60_000) }),
      row("Still open", { pathStepKey: "emergency-fund" }),
      row("Done, on an old path key", { pathStepKey: "debt:abc", actedOn: acted }),
      row("Done, then dismissed", { pathStepKey: "emergency-fund", actedOn: acted, dismissed: acted }),
      row("Done, too long ago", { pathStepKey: "emergency-fund", actedOn: old }),
    ]);

    // Another household's done action, which must never show here.
    const [other] = await db.insert(tenants).values({ name: "insights-done-other.test" }).returning({ id: tenants.id });
    otherTenantId = other.id;
    await db.insert(insights).values(
      row("Another household's done action", { tenantId: other.id, pathStepKey: "emergency-fund", actedOn: acted }),
    );

    // More done actions than the prompt shows, the newest of them serving no stage.
    const [many] = await db.insert(tenants).values({ name: "insights-done-many.test" }).returning({ id: tenants.id });
    manyTenantId = many.id;
    const [mu] = await db
      .insert(users)
      .values({ tenantId: many.id, email: `insights-done-many-${many.id}@example.test` })
      .returning({ id: users.id });
    manyUserId = mu.id;
    const extra = DONE_ACTIONS_IN_PROMPT + 5;
    await db.insert(insights).values([
      ...Array.from({ length: extra }, (_, i) =>
        row(`Done chore ${i}`, { tenantId: many.id, pathStepKey: null, actedOn: new Date(Date.now() - DAY - i * 1000) }),
      ),
      ...Array.from({ length: extra }, (_, i) =>
        row(`Done step ${i}`, { tenantId: many.id, pathStepKey: "starter-fund", actedOn: new Date(Date.now() - 3 * DAY - i * 1000) }),
      ),
    ]);
    dbAvailable = true;
  } catch {
    dbAvailable = false;
  }
});

afterAll(async () => {
  for (const id of [tenantId, otherTenantId, manyTenantId]) {
    if (id) await db.delete(tenants).where(eq(tenants.id, id));
  }
});

function app(as: { userId: string; tenantId: string } = { userId, tenantId: tenantId! }) {
  const a = new Hono<AuthEnv>();
  a.use("*", async (c, next) => {
    c.set("session", { userId: as.userId, tenantId: as.tenantId, role: "owner", isDemo: false, isAdmin: false });
    await next();
  });
  a.route("/insights", insightsRoutes);
  return a;
}

describe("GET /insights/done", () => {
  it("serves only this household's recent done actions that serve a journey stage or a goal", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const res = await app().request("/insights/done");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { insights: Array<{ id: string; title: string; pathStepKey: string; actedOnAt: string }> };
    expect(body.insights).toEqual([
      { id: servedId, title: "Set up an automatic transfer to savings", pathStepKey: "emergency-fund", actedOnAt: servedAt },
      expect.objectContaining({ title: "Done, toward a goal", pathStepKey: "goal:00000000-0000-4000-8000-0000000000a1" }),
    ]);
  });

  it("serves only done actions the model is also told not to repeat", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const res = await app({ userId: manyUserId, tenantId: manyTenantId! }).request("/insights/done");
    const served = ((await res.json()) as { insights: Array<{ title: string }> }).insights.map((r) => r.title);
    expect(served.length).toBeGreaterThan(0);
    const told = new Set((await recentDoneActions(manyTenantId!, new Date())).map((r) => r.title));
    expect(served.filter((t) => !told.has(t))).toEqual([]);
  });
});
