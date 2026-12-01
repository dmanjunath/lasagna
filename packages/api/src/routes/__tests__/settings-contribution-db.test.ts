/**
 * PATCH /api/settings/financial-profile and the workplace plan contribution,
 * against a real Postgres: a valid value is stored, a body without the key
 * leaves it alone (old clients never send it), and an out-of-range value is
 * refused before anything is written.
 *
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test settings-contribution-db
 * Self-skips when the DB is unreachable. Throwaway tenant, synthetic rows only.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { eq, tenants, users, userProfiles } from "@lasagna/core";
import { db } from "../../lib/db.js";
import type { AuthEnv } from "../../middleware/auth.js";
import { settingsRoutes } from "../settings.js";

let dbAvailable = false;
let tenantId = "";
let userId = "";

function app() {
  const a = new Hono<AuthEnv>();
  a.use("/api/settings/*", async (c, next) => {
    c.set("session", { userId, tenantId, role: "owner", isDemo: false, isAdmin: false });
    await next();
  });
  a.route("/api/settings", settingsRoutes);
  return a;
}

const patch = (body: object) =>
  app().request("/api/settings/financial-profile", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const stored = async () =>
  (await db.query.userProfiles.findFirst({ where: eq(userProfiles.userId, userId) }))?.workplaceContribution ?? null;

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "contribution-db" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db
      .insert(users)
      .values({ tenantId, email: `contribution-${t.id}@example.test`, role: "owner" } as never)
      .returning({ id: users.id });
    userId = u.id;
    dbAvailable = true;
  } catch (e) {
    console.warn("settings-contribution-db setup failed:", e);
  }
});

afterAll(async () => {
  if (tenantId) await db.delete(tenants).where(eq(tenants.id, tenantId)).catch(() => {});
});

describe("PATCH /financial-profile stores the workplace plan contribution", () => {
  it("stores a valid value", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await patch({ employerMatchPercent: 4, workplaceContributionPercent: 6 })).status).toBe(200);
    expect(await stored()).toBe("6.00");
  });

  it("leaves it alone when the body has no such key", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await patch({ employerMatchPercent: 5, annualIncome: 90000 })).status).toBe(200);
    expect(await stored()).toBe("6.00");
  });

  it("refuses a value outside 0 to 100 and keeps the stored one", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const res = await patch({ workplaceContributionPercent: 120 });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Your contribution must be between 0 and 100% of your pay." });
    expect(await stored()).toBe("6.00");
  });

  it("clears it on an explicit null", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await patch({ workplaceContributionPercent: null })).status).toBe(200);
    expect(await stored()).toBeNull();
  });
});
