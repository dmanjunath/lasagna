/**
 * PATCH /api/settings/financial-profile and the employer match in the user's
 * own words (spec §11), against a real Postgres, with the model read mocked:
 * new text is read once on save and never on a GET, the answer carries what
 * was read, over-long text is refused before anything is written, and a client
 * from before §11 still maps its single match.
 *
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test settings-match-db
 * Self-skips when the DB is unreachable. Throwaway tenant, synthetic rows only.
 */
import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import { eq, tenants, users, userProfiles } from "@lasagna/core";

const readEmployerMatch = vi.fn();
vi.mock("../../lib/employer-match-read.js", async (orig) => ({
  ...(await orig<typeof import("../../lib/employer-match-read.js")>()),
  readEmployerMatch: (...a: unknown[]) => readEmployerMatch(...a),
}));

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

const row = async () => db.query.userProfiles.findFirst({ where: eq(userProfiles.userId, userId) });

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "match-db" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db
      .insert(users)
      .values({ tenantId, email: `match-${t.id}@example.test`, role: "owner" } as never)
      .returning({ id: users.id });
    userId = u.id;
    dbAvailable = true;
  } catch (e) {
    console.warn("settings-match-db setup failed:", e);
  }
});

afterAll(async () => {
  if (tenantId) await db.delete(tenants).where(eq(tenants.id, tenantId)).catch(() => {});
});

beforeEach(() => {
  readEmployerMatch.mockReset();
  readEmployerMatch.mockResolvedValue({ ratePct: 50, limitPct: 6 });
});

describe("PATCH /financial-profile reads the employer match on save", () => {
  it("reads new text once and answers with what it read", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const res = await patch({ hasWorkplacePlan: true, employerMatchText: "Half of what I put in, up to 6% of pay", workplaceContributionPercent: 3 });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.matchRead).toBe(true);
    expect(json.financialProfile).toMatchObject({
      hasWorkplacePlan: true, employerMatchRatePct: 50, employerMatchLimitPct: 6, employerMatchSource: "model", employerMatchPercent: 3,
    });
    expect(readEmployerMatch).toHaveBeenCalledWith(tenantId, "Half of what I put in, up to 6% of pay");
    const r = await row();
    expect(r?.employerMatch).toBe("3.00");
    expect(r?.employerMatchReadAt).not.toBeNull();
  });

  it("does not read the same text again, and a GET never reads", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const res = await patch({ hasWorkplacePlan: true, employerMatchText: "Half of what I put in, up to 6% of pay" });
    expect((await res.json()).matchRead).toBe(false);
    await app().request("/api/settings/financial-profile");
    expect(readEmployerMatch).not.toHaveBeenCalled();
  });

  it("keeps the user's own numbers and never reads over them", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await patch({ hasWorkplacePlan: true, employerMatchText: "Half of what I put in, up to 6% of pay", employerMatchRatePct: 50, employerMatchLimitPct: 5 });
    const res = await patch({ hasWorkplacePlan: true, employerMatchText: "Dollar for dollar up to 4%" });
    expect((await res.json()).financialProfile).toMatchObject({ employerMatchSource: "user", employerMatchLimitPct: 5, employerMatchPercent: 2.5 });
    expect(readEmployerMatch).not.toHaveBeenCalled();
  });

  it("a failed read answers matchRead false, keeps the numbers, and the next save tries again (review C1, I2)", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await patch({ hasWorkplacePlan: true, employerMatchText: "Half up to 6%", employerMatchRatePct: null, employerMatchLimitPct: null });
    readEmployerMatch.mockResolvedValueOnce({ ratePct: 50, limitPct: 6 });
    await patch({ hasWorkplacePlan: true, employerMatchText: "Half of what I put in, up to 6%" });
    readEmployerMatch.mockResolvedValueOnce(null);
    const res = await patch({ hasWorkplacePlan: true, employerMatchText: "Matched to 6 percent" });
    const json = await res.json();
    expect(json.matchRead).toBe(false);
    expect(json.financialProfile).toMatchObject({ employerMatchRatePct: 50, employerMatchLimitPct: 6, employerMatchReadAt: null });
    readEmployerMatch.mockResolvedValueOnce({ ratePct: 100, limitPct: 6 });
    const again = await (await patch({ hasWorkplacePlan: true, employerMatchText: "Matched to 6 percent" })).json();
    expect(again.matchRead).toBe(true);
    expect(again.financialProfile).toMatchObject({ employerMatchRatePct: 100, employerMatchLimitPct: 6 });
  });

  it("refuses text over 300 characters and writes nothing", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const res = await patch({ hasWorkplacePlan: true, employerMatchText: "x".repeat(301), annualIncome: 1 });
    expect(res.status).toBe(400);
    expect((await row())?.annualIncome).not.toBe("1.00");
    expect(readEmployerMatch).not.toHaveBeenCalled();
  });

  it("maps an old client's single match to rate 100 up to it", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const res = await patch({ employerMatchPercent: 4 });
    expect((await res.json()).financialProfile).toMatchObject({
      hasWorkplacePlan: true, employerMatchRatePct: 100, employerMatchLimitPct: 4, employerMatchSource: "user", employerMatchPercent: 4,
    });
  });

  it("No clears the match", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await patch({ workplaceContributionPercent: 4 });
    // The contribution goes with the plan, whatever the body says about it (review M5).
    const res = await patch({ hasWorkplacePlan: false });
    expect((await res.json()).financialProfile).toMatchObject({
      hasWorkplacePlan: false, employerMatchText: null, employerMatchRatePct: null, employerMatchPercent: null, workplaceContributionPercent: null,
    });
  });
});
