/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test scenario-store-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 * Throwaway tenant with an owner and a second member, deleted in afterAll (the
 * plan and version rows cascade). Synthetic scenario copy.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { and, eq, tenants, users, financialPlans, planVersions } from "@lasagna/core";
import { db } from "../db.js";
import {
  appendReadyVersion,
  archiveScenario,
  beginVersion,
  convergeStaleWriting,
  createUserScenario,
  discardWritingVersion,
  failVersion,
  finishVersion,
  listUserScenarios,
  listVersions,
  readLatestReady,
  readScenarioIdentity,
  readVersion,
  renameScenario,
  restartFailedVersion,
  revertRestart,
  versionSummaries,
} from "../scenario-store.js";
import type { ScenarioDocument } from "../scenario.js";

let tenantId: string | null = null;
let userId = "";
let memberId = "";
let dbAvailable = false;

const doc = (summary: string): ScenarioDocument => ({
  schema: 2,
  monthly: {
    version: 1,
    summary,
    allocations: [{ amountMonthly: 500, purpose: "emergency-fund", account: "A savings account", why: "w" }],
    timeline: [],
    monthlyFreeCash: 1500,
    fingerprint: "f",
    model: "m",
    writtenAt: "2026-11-26T12:00:00.000Z",
  },
  retirement: null,
});

async function systemPlan(): Promise<string> {
  const [p] = await db
    .insert(financialPlans)
    .values({ tenantId: tenantId!, userId, title: "Default scenario", kind: "financial", isSystem: true, source: "system", status: "active" })
    .returning({ id: financialPlans.id });
  await appendReadyVersion(p.id, tenantId!, doc("Default."), "first", []);
  return p.id;
}

async function scenario(): Promise<{ planId: string; version: number; startedAt: Date; defaultId: string }> {
  const defaultId = await systemPlan();
  const made = await createUserScenario({
    tenantId: tenantId!,
    userId,
    scenario: "We buy a synthetic house",
    title: "What if we buy a house",
    forkedFrom: { planId: defaultId, version: 1 },
    reason: "first",
  });
  return { ...made, defaultId };
}

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "scenario-store.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db.insert(users).values({ tenantId: t.id, email: `scenario-store-${t.id}@example.test` }).returning({ id: users.id });
    userId = u.id;
    const [m] = await db
      .insert(users)
      .values({ tenantId: t.id, email: `scenario-store-member-${t.id}@example.test`, role: "member" })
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
});

describe("a user scenario", () => {
  it("is created as the author's, with version 1 writing from what it forked", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId, version, defaultId, startedAt } = await scenario();
    expect(version).toBe(1);
    expect((await readVersion(planId, 1))?.startedAt).toEqual(startedAt);
    const [row] = await db.select().from(financialPlans).where(eq(financialPlans.id, planId));
    expect(row).toMatchObject({ source: "user", kind: "financial", isSystem: false, status: "active", userId, forkedFromPlanId: defaultId, forkedFromVersion: 1 });
    const v1 = await readVersion(planId, 1);
    expect(v1).toMatchObject({ status: "writing", reason: "first", basePlanId: defaultId, baseVersion: 1, document: null });
  });

  it("takes one write at a time, and numbers the next one after it finishes", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId } = await scenario();
    const next = { reason: "feedback" as const, feedback: "Less on the car", basePlanId: planId, baseVersion: 1 };
    expect(await beginVersion(planId, tenantId!, next)).toBeNull();
    expect(await finishVersion(planId, 1, doc("One."), ["x"])).toBe(true);
    // Not writing any more: nothing lands.
    expect(await finishVersion(planId, 1, doc("Again."), [])).toBe(false);
    expect(await beginVersion(planId, tenantId!, next)).toEqual({ version: 2, startedAt: expect.any(Date) });
    const list = await listVersions(planId);
    expect(list.map((v) => [v.version, v.status])).toEqual([[2, "writing"], [1, "ready"]]);
    expect(list[1].changes).toEqual(["x"]);
    expect(list[0]).toMatchObject({ feedback: "Less on the car", reason: "feedback" });
    expect((await readLatestReady(planId))?.document?.monthly?.summary).toBe("One.");
  });

  it("keeps the last ready version when a write fails", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId } = await scenario();
    await finishVersion(planId, 1, doc("One."), []);
    await beginVersion(planId, tenantId!, { reason: "feedback", feedback: "f", basePlanId: planId, baseVersion: 1 });
    await failVersion(planId, 2, "synthetic");
    expect(await readVersion(planId, 2)).toMatchObject({ status: "failed", error: "synthetic" });
    expect((await readLatestReady(planId))?.version).toBe(1);
  });

  it("lands or fails a write only for the run that started it", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId, startedAt } = await scenario();
    const other = new Date(startedAt.getTime() - 1000);
    expect(await finishVersion(planId, 1, doc("Old run."), [], other)).toBe(false);
    await failVersion(planId, 1, "old run", other);
    expect((await readVersion(planId, 1))?.status).toBe("writing");
    expect(await finishVersion(planId, 1, doc("This run."), [], startedAt)).toBe(true);
  });

  it("restarts a failed latest version once, under the plan's lock, and can put it back", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId, startedAt } = await scenario();
    await failVersion(planId, 1, "not-written", startedAt);
    const both = await Promise.all([restartFailedVersion(planId, 1), restartFailedVersion(planId, 1)]);
    const won = both.filter((r) => r !== null);
    expect(won).toHaveLength(1);
    expect(won[0]).toEqual({ startedAt: expect.any(Date), error: "not-written" });
    expect(await readVersion(planId, 1)).toMatchObject({ status: "writing", error: null });
    await revertRestart(planId, 1, won[0]!.startedAt, "not-written");
    expect(await readVersion(planId, 1)).toMatchObject({ status: "failed", error: "not-written" });
  });

  it("does not restart a failed version while another version of the plan is writing", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId, startedAt } = await scenario();
    await failVersion(planId, 1, "x", startedAt);
    await db.insert(planVersions).values({ planId, tenantId: tenantId!, version: 2, status: "writing", reason: "feedback", startedAt: new Date() });
    expect(await restartFailedVersion(planId, 1)).toBeNull();
  });

  it("renames only while the title is still the one the write read", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId } = await scenario();
    expect(await renameScenario(planId, "What if A", "Not the title")).toBe(false);
    expect((await readScenarioIdentity(tenantId!, userId, planId))?.title).toBe("What if we buy a house");
    expect(await renameScenario(planId, "What if A", "What if we buy a house")).toBe(true);
    expect((await readScenarioIdentity(tenantId!, userId, planId))?.title).toBe("What if A");
  });

  it("converges a write that died, and leaves one still running", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId } = await scenario();
    const now = new Date();
    await db
      .update(planVersions)
      .set({ startedAt: new Date(now.getTime() - 60_000) })
      .where(and(eq(planVersions.planId, planId), eq(planVersions.version, 1)));
    await convergeStaleWriting(planId, now);
    expect((await readVersion(planId, 1))?.status).toBe("writing");
    await db
      .update(planVersions)
      .set({ startedAt: new Date(now.getTime() - 11 * 60_000) })
      .where(and(eq(planVersions.planId, planId), eq(planVersions.version, 1)));
    await convergeStaleWriting(planId, now);
    expect(await readVersion(planId, 1)).toMatchObject({ status: "failed", error: "stale" });
  });

  it("appends a ready version at once, and discards only a writing one", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId } = await scenario();
    await finishVersion(planId, 1, doc("One."), []);
    expect(await appendReadyVersion(planId, tenantId!, doc("Two."), "monthly", [])).toBe(2);
    expect((await readVersion(planId, 2))?.status).toBe("ready");
    expect((await beginVersion(planId, tenantId!, { reason: "feedback", feedback: null, basePlanId: planId, baseVersion: 2 }))?.version).toBe(3);
    await discardWritingVersion(planId, 3);
    await discardWritingVersion(planId, 2);
    expect((await listVersions(planId)).map((v) => v.version)).toEqual([2, 1]);
  });

  it("keeps a schema 3 row as stored, and serves old readers its phase 1 as the monthly part", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const planId = await systemPlan();
    const phase = (key: string, amount: number, endsMonth: string | null) => ({
      key, title: `Phase ${key}`, focus: "f", endsWhen: endsMonth ? { kind: "stage-done", stage: "emergency-fund" } : { kind: "ongoing" },
      allocations: [{ amountMonthly: amount, purpose: "emergency-fund", account: "A savings account", why: "w" }],
      startsMonth: "2026-11", endsMonth, freeCash: 1500,
    });
    const v3 = {
      schema: 3 as const,
      plan: { summary: "S.", goalPriority: [], phases: [phase("p1", 700, "2027-06"), phase("p2", 900, null)], nowSteps: [], monthlyFreeCash: 1500, fingerprint: "f", model: "m", writtenAt: "2026-11-28T12:00:00.000Z" },
      retirement: null, dives: null, computed: null,
    };
    await appendReadyVersion(planId, tenantId!, v3 as never, "monthly", []);
    const latest = (await readLatestReady(planId))!;
    expect((latest.stored as { schema: number }).schema).toBe(3);
    expect(latest.document!.schema).toBe(2);
    expect(latest.document!.monthly!.allocations.map((a) => a.amountMonthly)).toEqual([700]);
  });

  it("numbers two appends racing on one plan apart", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const defaultId = await systemPlan();
    const made = await Promise.all([
      appendReadyVersion(defaultId, tenantId!, doc("A."), "monthly", []),
      appendReadyVersion(defaultId, tenantId!, doc("B."), "monthly", []),
    ]);
    expect(made.sort()).toEqual([2, 3]);
  });

  it("is renamed and archived by id", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId } = await scenario();
    await renameScenario(planId, "Renamed");
    expect((await readScenarioIdentity(tenantId!, userId, planId))?.title).toBe("Renamed");
    await archiveScenario(planId);
    expect(await readScenarioIdentity(tenantId!, userId, planId)).toBeNull();
    expect(await listUserScenarios(tenantId!, userId)).toEqual([]);
  });
});

describe("who sees a scenario", () => {
  it("shows the Default to every member and a user scenario only to its author", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId, defaultId } = await scenario();
    expect((await readScenarioIdentity(tenantId!, userId, "default"))?.id).toBe(defaultId);
    expect((await readScenarioIdentity(tenantId!, memberId, "default"))?.id).toBe(defaultId);
    expect((await readScenarioIdentity(tenantId!, memberId, defaultId))?.source).toBe("system");
    expect((await readScenarioIdentity(tenantId!, userId, planId))?.source).toBe("user");
    expect(await readScenarioIdentity(tenantId!, memberId, planId)).toBeNull();
    expect((await listUserScenarios(tenantId!, userId)).map((p) => p.id)).toEqual([planId]);
    expect(await listUserScenarios(tenantId!, memberId)).toEqual([]);
  });

  it("lists without any report's document (the list is polled)", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId } = await scenario();
    await db.update(financialPlans).set({ document: JSON.stringify({ sections: {} }) }).where(eq(financialPlans.id, planId));
    const [row] = await listUserScenarios(tenantId!, userId);
    expect(row.id).toBe(planId);
    expect(row).not.toHaveProperty("document");
  });

  it("never reaches another household's scenario", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId } = await scenario();
    const [other] = await db.insert(tenants).values({ name: "scenario-store.other" }).returning({ id: tenants.id });
    try {
      expect(await readScenarioIdentity(other.id, userId, planId)).toBeNull();
      expect(await readScenarioIdentity(other.id, userId, "default")).toBeNull();
    } finally {
      await db.delete(tenants).where(eq(tenants.id, other.id));
    }
  });
});

describe("a system row an older API wrote during the deploy (source left at its default)", () => {
  async function oldSystemRow(): Promise<string> {
    const [p] = await db
      .insert(financialPlans)
      .values({ tenantId: tenantId!, userId, title: "Your plan", kind: "financial", isSystem: true, status: "active" })
      .returning({ id: financialPlans.id });
    return p.id;
  }

  it("is still the household's Default, and never one of its author's scenarios", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const id = await oldSystemRow();
    expect(await readScenarioIdentity(tenantId!, memberId, "default")).toMatchObject({ id, source: "system" });
    expect(await readScenarioIdentity(tenantId!, memberId, id)).toMatchObject({ id, source: "system" });
    expect(await listUserScenarios(tenantId!, userId)).toEqual([]);
  });
});

describe("the list's version figures, read for every scenario at once", () => {
  it("converges every stale write in one go, and sums each scenario's versions", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const { planId: a, defaultId } = await scenario();
    const { planId: b } = await createUserScenario({
      tenantId: tenantId!, userId, scenario: "A second synthetic one", title: "What if two", forkedFrom: { planId: defaultId, version: 1 }, reason: "fork",
    });
    await finishVersion(a, 1, doc("One."), []);
    await appendReadyVersion(a, tenantId!, doc("Two."), "feedback", []);
    await beginVersion(a, tenantId!, { reason: "feedback", feedback: null, basePlanId: a, baseVersion: 2 });
    const now = new Date();
    await db.update(planVersions).set({ startedAt: new Date(now.getTime() - 11 * 60_000) }).where(eq(planVersions.planId, b));
    await convergeStaleWriting([a, b], now);
    const sums = await versionSummaries([a, b]);
    expect(sums.get(a)).toEqual({ readyCount: 2, readyVersions: [2, 1], latest: { version: 3, status: "writing" } });
    expect(sums.get(b)).toEqual({ readyCount: 0, readyVersions: [], latest: { version: 1, status: "failed" } });
    expect((await versionSummaries([])).size).toBe(0);
    await convergeStaleWriting([], now);
  });
});
