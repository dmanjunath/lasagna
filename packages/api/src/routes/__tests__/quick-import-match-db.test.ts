/**
 * POST /api/quick-import/commit with an employer match writes it like a client
 * from before spec §11 (review I3): rate 100 up to it, and the old column kept
 * equal to the most the employer adds.
 *
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test quick-import-match-db
 * Self-skips when the DB is unreachable. Throwaway tenant, synthetic rows only.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { eq, tenants, users, userProfiles } from "@lasagna/core";
import { db } from "../../lib/db.js";
import type { AuthEnv } from "../../middleware/auth.js";
import { quickImportRoutes } from "../quick-import.js";

let dbAvailable = false;
let tenantId = "";
let userId = "";

const commit = (profile: object) => {
  const a = new Hono<AuthEnv>();
  a.use("/api/quick-import/*", async (c, next) => {
    c.set("session", { userId, tenantId, role: "owner", isDemo: false, isAdmin: false });
    await next();
  });
  a.route("/api/quick-import", quickImportRoutes);
  return a.request("/api/quick-import/commit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile, accounts: [], goals: [] }),
  });
};

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "qi-match-db" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db
      .insert(users)
      .values({ tenantId, email: `qi-match-${t.id}@example.test`, role: "owner" } as never)
      .returning({ id: users.id });
    userId = u.id;
    dbAvailable = true;
  } catch (e) {
    console.warn("quick-import-match-db setup failed:", e);
  }
});

afterAll(async () => {
  if (tenantId) await db.delete(tenants).where(eq(tenants.id, tenantId)).catch(() => {});
});

describe("quick import writes the employer match through the §11 columns", () => {
  it("maps a single match to rate 100 up to it, as the user's", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await commit({ annualIncome: 90000, employerMatch: 4 })).status).toBe(200);
    const r = await db.query.userProfiles.findFirst({ where: eq(userProfiles.userId, userId) });
    expect(r).toMatchObject({
      annualIncome: "90000.00", employerMatch: "4.00", hasWorkplacePlan: true,
      employerMatchRate: "100.00", employerMatchLimit: "4.00", employerMatchSource: "user",
    });
  });
});
