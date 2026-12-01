/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test scenarios-read-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 * Throwaway tenant with an owner and a second member, deleted in afterAll.
 * Synthetic names and copy. No model call: every version is stored directly.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { Hono } from "hono";

const requestActionsRefresh = vi.fn(async (_id: string) => {});
vi.mock("../../lib/actions-refresh.js", () => ({ requestActionsRefresh: (id: string) => requestActionsRefresh(id) }));

import { and, eq, tenants, users, financialPlans, planVersions, planRegenerationAttempts } from "@lasagna/core";
import { db } from "../../lib/db.js";
import type { AuthEnv } from "../../middleware/auth.js";
import { scenarioRoutes } from "../scenarios.js";
import { saveSystemPlan } from "../../lib/financial-plan-store.js";
import { appendReadyVersion, createUserScenario, failVersion, finishVersion, beginVersion } from "../../lib/scenario-store.js";
import { scenarioHeadline, type ScenarioDocument } from "../../lib/scenario.js";
import type { RetirementReadinessSection } from "../../services/retirement-readiness.js";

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
const asMember = () => app(() => memberId);
const json = { "Content-Type": "application/json" };

const readiness = (over: Partial<RetirementReadinessSection> = {}): RetirementReadinessSection => ({
  section: "retirement",
  computed: true,
  currentAge: 38,
  retirementAge: 62,
  planThroughAge: 95,
  successRate: 86,
  targetSuccess: 85,
  verdict: "on_track",
  medianLastsToAge: null,
  blendedExpectedReturn: 0.062,
  growth: [],
  methods: [],
  recommendedStrategy: "constant_dollar",
  drawdownOrder: [],
  generatedAt: "2026-11-26T12:00:00.000Z",
  ...over,
});
const doc = (summary: string, successRate = 86): ScenarioDocument => ({
  schema: 2,
  monthly: {
    version: 1,
    summary,
    allocations: [
      { amountMonthly: 900, purpose: "emergency-fund", account: "A savings account", why: "Synthetic reason." },
      { amountMonthly: 300, purpose: "invest-rate", account: "A Roth IRA", why: "Synthetic reason." },
    ],
    timeline: [],
    monthlyFreeCash: 1500,
    fingerprint: "f",
    model: "m",
    writtenAt: "2026-11-26T12:00:00.000Z",
  },
  retirement: {
    assumptions: null,
    assumes: { retirementAge: 62, monthlySpend: 6500 },
    readiness: readiness({ successRate }),
    schedule: null,
    strategy: null,
    fingerprint: "r",
    builtAt: "2026-11-26T12:00:00.000Z",
  },
});

async function defaultId(): Promise<string> {
  const [row] = await db
    .select({ id: financialPlans.id })
    .from(financialPlans)
    .where(and(eq(financialPlans.tenantId, tenantId!), eq(financialPlans.source, "system")));
  return row!.id;
}

async function userScenario(): Promise<string> {
  const { planId } = await createUserScenario({
    tenantId: tenantId!,
    userId: ownerId,
    scenario: "We buy a synthetic house",
    title: "What if we buy a house",
    forkedFrom: { planId: await defaultId(), version: 1 },
    reason: "first",
  });
  await finishVersion(planId, 1, doc("A synthetic scenario.", 79), []);
  return planId;
}

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "scenarios-read.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [u] = await db.insert(users).values({ tenantId: t.id, email: `scenarios-read-${t.id}@example.test` }).returning({ id: users.id });
    ownerId = u.id;
    const [m] = await db
      .insert(users)
      .values({ tenantId: t.id, email: `scenarios-read-member-${t.id}@example.test`, role: "member" })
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
  requestActionsRefresh.mockClear();
});

describe("GET /api/scenarios", () => {
  it("says what the Default waits on when there is none", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const body = await (await app().request("/api/scenarios")).json();
    expect(body).toEqual({ default: { status: "needs-accounts" }, scenarios: [], nextWriteAt: null });
  });

  it("serves the Default's card from its latest version", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const body = await (await app().request("/api/scenarios")).json();
    expect(body.default).toEqual({
      status: "ready",
      id: await defaultId(),
      version: 1,
      writtenAt: expect.any(String),
      summary: "The Default.",
      allocatedMonthly: 1200,
      monthlyFreeCash: 1500,
      successRate: 86,
    });
  });

  it("lists the author's scenarios with their source, and only to the author", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await userScenario();
    const body = await (await app().request("/api/scenarios")).json();
    expect(body.scenarios).toEqual([
      {
        id,
        title: "What if we buy a house",
        scenario: "We buy a synthetic house",
        source: { planId: await defaultId(), title: "Default scenario", version: 1, isDefault: true },
        updatedAt: expect.any(String),
        versionCount: 1,
        readyVersions: [1],
        latest: { version: 1, status: "ready" },
      },
    ]);
    const member = await (await asMember().request("/api/scenarios")).json();
    expect(member.default.status).toBe("ready");
    expect(member.scenarios).toEqual([]);
    expect((await asMember().request(`/api/scenarios/${id}`)).status).toBe(404);
  });

  it("lists several scenarios at once, newest first, each with its own counts and converged state", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const older = await userScenario();
    await appendReadyVersion(older, tenantId!, doc("Two.", 81), "feedback", []);
    await beginVersion(older, tenantId!, { reason: "feedback", feedback: "f", basePlanId: older, baseVersion: 2 });
    await db
      .update(planVersions)
      .set({ startedAt: new Date(Date.now() - 11 * 60 * 1000) })
      .where(and(eq(planVersions.planId, older), eq(planVersions.version, 3)));
    const { planId: newer } = await createUserScenario({
      tenantId: tenantId!,
      userId: ownerId,
      scenario: "A second synthetic one",
      title: "What if two",
      forkedFrom: { planId: older, version: 2 },
      reason: "fork",
    });
    const body = await (await app().request("/api/scenarios")).json();
    expect(body.scenarios.map((s: { id: string; versionCount: number; latest: unknown; source: unknown }) => [s.id, s.versionCount, s.latest, s.source])).toEqual([
      [newer, 0, { version: 1, status: "writing" }, { planId: older, title: "What if we buy a house", version: 2, isDefault: false }],
      [older, 2, { version: 3, status: "failed" }, { planId: await defaultId(), title: "Default scenario", version: 1, isDefault: true }],
    ]);
  });

  it("says when the household can write again once both writes are spent", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const older = new Date(Date.now() - 60 * 60 * 1000);
    await db.insert(planRegenerationAttempts).values([
      { tenantId: tenantId!, source: "scenario-create", createdAt: older },
      { tenantId: tenantId!, source: "scenario-feedback", createdAt: new Date() },
    ]);
    const body = await (await app().request("/api/scenarios")).json();
    expect(Date.parse(body.nextWriteAt)).toBe(older.getTime() + 24 * 60 * 60 * 1000);
  });
});

describe("GET /api/scenarios/:id", () => {
  it("serves the Default's latest version", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const body = await (await app().request("/api/scenarios/default")).json();
    expect(body).toMatchObject({
      id: await defaultId(),
      isDefault: true,
      title: "Default scenario",
      scenario: null,
      source: null,
      writing: null,
      failed: null,
      defaultHeadline: null,
      nextWriteAt: null,
      canCreate: true,
    });
    expect(body.versions).toEqual([
      { version: 1, status: "ready", writtenAt: expect.any(String), reason: "first", feedback: null, firstChange: null, baseVersion: null },
    ]);
    expect(body.shown).toMatchObject({ version: 1, reason: "first", headline: { putToWorkMonthly: 1200, successRate: 86 } });
    expect(body.shown.monthly.groups.map((g: { purpose: string }) => g.purpose)).toEqual(["emergency-fund", "invest-rate"]);
    // Every member sees the household's Default.
    expect((await asMember().request("/api/scenarios/default")).status).toBe(200);
  });

  it("serves the plan document beside the old fields, with no model call", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    // beforeEach clears every plan: seed the Default the way the sibling cases do.
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const res = await app().request("/api/scenarios/default");
    expect(res.status).toBe(200);
    const body = await res.json();
    // Old fields, unchanged for old iOS builds.
    expect(body.shown.monthly.groups.length).toBeGreaterThan(0);
    // The plan document.
    expect(body.shown.plan.healedFrom).toBe(2);
    expect(body.shown.plan.phases).toHaveLength(1);
    expect(body.shown.plan.nowSteps[0].title).toBe("Send $900 a month to a savings account");
    expect(Array.isArray(body.shown.plan.goals)).toBe(true);
    expect(Array.isArray(body.shown.plan.risks)).toBe(true);
    expect(body.shown.plan.assumptions.at(-1).key).toBe("one-time");
  });

  it("serves a user scenario at a version, with the Default's headline beside it", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await userScenario();
    const body = await (await app().request(`/api/scenarios/${id}?v=1`)).json();
    expect(body).toMatchObject({ id, isDefault: false, title: "What if we buy a house", canCreate: true });
    expect(body.shown.version).toBe(1);
    expect(body.shown.headline.successRate).toBe(79);
    expect(body.defaultHeadline).toEqual(scenarioHeadline(doc("The Default.")));
  });

  it("compares a what-if with the Default, its version before, or nothing, as asked (slice 7e)", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await userScenario();
    await appendReadyVersion(id, tenantId!, doc("Two.", 81), "feedback", []);
    const first = await (await app().request(`/api/scenarios/${id}`)).json();
    expect(first.compare).toEqual({
      options: [{ key: "default", label: "Default" }, { key: "v1", label: "Version 1" }, { key: "off", label: "Off" }],
      selected: "default",
    });
    expect(first.baseline).toMatchObject({ key: "default", label: "Default", view: { version: 1, headline: { successRate: 86 } } });
    expect(first.baseline.view.plan.phases).toHaveLength(1);
    const v1 = await (await app().request(`/api/scenarios/${id}?compare=v1`)).json();
    expect(v1.baseline).toMatchObject({ key: "v1", view: { version: 1, headline: { successRate: 79 } } });
    expect((await (await app().request(`/api/scenarios/${id}?compare=off`)).json()).baseline).toBeNull();
    // An old version compares with the latest.
    const old = await (await app().request(`/api/scenarios/${id}?v=1`)).json();
    expect(old.compare.selected).toBe("latest");
    expect(old.baseline.view.headline.successRate).toBe(81);
  });

  it("shows the last ready version while a write runs, and converges one that died", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await userScenario();
    await beginVersion(id, tenantId!, { reason: "feedback", feedback: "Less on the car", basePlanId: id, baseVersion: 1 });
    const writing = await (await app().request(`/api/scenarios/${id}`)).json();
    expect(writing).toMatchObject({ shown: { version: 1 }, writing: { version: 2 }, failed: null });
    await db
      .update(planVersions)
      .set({ startedAt: new Date(Date.now() - 11 * 60 * 1000) })
      .where(and(eq(planVersions.planId, id), eq(planVersions.version, 2)));
    const failed = await (await app().request(`/api/scenarios/${id}`)).json();
    expect(failed).toMatchObject({ shown: { version: 1 }, writing: null, failed: { version: 2 } });
    // The list converges it too, and counts only ready versions.
    const list = await (await app().request("/api/scenarios")).json();
    expect(list.scenarios[0]).toMatchObject({ versionCount: 1, readyVersions: [1], latest: { version: 2, status: "failed" } });
  });

  it("lists each scenario's ready versions, newest first, skipping a failed one between them", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await userScenario();
    await beginVersion(id, tenantId!, { reason: "feedback", feedback: "Less on the car", basePlanId: id, baseVersion: 1 });
    await failVersion(id, 2, "The write failed.");
    await appendReadyVersion(id, tenantId!, doc("Three."), "feedback", []);
    const list = await (await app().request("/api/scenarios")).json();
    expect(list.scenarios[0]).toMatchObject({ versionCount: 2, readyVersions: [3, 1], latest: { version: 3, status: "ready" } });
  });

  it("serves a migrated freeform report as its html", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const [p] = await db
      .insert(financialPlans)
      .values({ tenantId: tenantId!, userId: ownerId, title: "Synthetic report", status: "draft", document: "{}" })
      .returning({ id: financialPlans.id });
    await appendReadyVersion(p.id, tenantId!, { schema: 2, monthly: null, retirement: null, legacy: { freeform: { status: "ready", html: "<p>x</p>" } } }, "migrated", []);
    const body = await (await app().request(`/api/scenarios/${p.id}`)).json();
    expect(body.shown).toMatchObject({ version: 1, reason: "migrated", monthly: null, retirement: null, legacyHtml: "<p>x</p>" });
    expect(body).toMatchObject({ source: null, canCreate: false, defaultHeadline: null });
  });

  it("serves a migrated structured report's retirement part", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const [p] = await db
      .insert(financialPlans)
      .values({ tenantId: tenantId!, userId: ownerId, title: "Synthetic report", status: "draft", document: "{}", assumptions: JSON.stringify({ retirementAge: 60, monthlySpend: 5000 }) })
      .returning({ id: financialPlans.id });
    await appendReadyVersion(p.id, tenantId!, { schema: 2, monthly: null, retirement: null, legacy: { sections: { retirement: readiness({ successRate: 74 }) } } }, "migrated", []);
    const body = await (await app().request(`/api/scenarios/${p.id}`)).json();
    expect(body.shown.retirement).toMatchObject({ notComputable: false, assumes: { retirementAge: 60, monthlySpend: 5000 } });
    expect(body.shown.retirement.readiness.successRate).toBe(74);
    expect(body.shown.headline.successRate).toBe(74);
  });

  it("refuses a bad id or version", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    expect((await app().request("/api/scenarios/default?v=abc")).status).toBe(400);
    expect((await app().request("/api/scenarios/default?v=0")).status).toBe(400);
    const missingVersion = await app().request("/api/scenarios/default?v=9");
    expect(missingVersion.status).toBe(404);
    // A version that is not there is told apart from a scenario that is not, by code (the page links to the latest).
    expect(await missingVersion.json()).toMatchObject({ code: "missing-version" });
    expect((await app().request("/api/scenarios/not-a-uuid")).status).toBe(400);
    const gone = await app().request("/api/scenarios/00000000-0000-4000-8000-000000000000");
    expect(gone.status).toBe(404);
    expect((await gone.json()).code).toBeUndefined();
  });
});

describe("a report an older API inserted during the deploy, with no version", () => {
  async function oldReport(document: string): Promise<string> {
    const [p] = await db
      .insert(financialPlans)
      .values({ tenantId: tenantId!, userId: ownerId, title: "Synthetic old report", status: "draft", document })
      .returning({ id: financialPlans.id });
    return p.id;
  }
  const versionsOf = (id: string) => db.select().from(planVersions).where(eq(planVersions.planId, id));

  it("gets its version 1 on a detail read", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const id = await oldReport(JSON.stringify({ freeform: { status: "ready", html: "<p>old</p>" } }));
    const body = await (await app().request(`/api/scenarios/${id}?v=1`)).json();
    expect(body.shown).toMatchObject({ version: 1, reason: "migrated", legacyHtml: "<p>old</p>" });
    expect(body.versions.map((v: { version: number; status: string }) => [v.version, v.status])).toEqual([[1, "ready"]]);
    const rows = await versionsOf(id);
    expect(rows.map((r) => [r.version, r.status, r.reason])).toEqual([[1, "ready", "migrated"]]);
    expect(rows[0].document).toEqual({ schema: 2, monthly: null, retirement: null, legacy: { freeform: { status: "ready", html: "<p>old</p>" } } });
    // Read again: still one version.
    await app().request(`/api/scenarios/${id}`);
    expect(await versionsOf(id)).toHaveLength(1);
  });

  it("gets its version 1 on a list read", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const id = await oldReport(JSON.stringify({ sections: { retirement: readiness({ successRate: 70 }) } }));
    const body = await (await app().request("/api/scenarios")).json();
    expect(body.scenarios.find((s: { id: string }) => s.id === id)).toMatchObject({ versionCount: 1, latest: { version: 1, status: "ready" } });
    expect(await versionsOf(id)).toHaveLength(1);
  });

  it("stays without a version when its document does not parse", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const id = await oldReport("{not json");
    const detail = await (await app().request(`/api/scenarios/${id}`)).json();
    expect(detail).toMatchObject({ shown: null, versions: [] });
    const list = await (await app().request("/api/scenarios")).json();
    expect(list.scenarios.find((s: { id: string }) => s.id === id)).toMatchObject({ versionCount: 0, latest: null });
    expect(await versionsOf(id)).toEqual([]);
  });
});

describe("PATCH and DELETE /api/scenarios/:id", () => {
  it("renames the author's scenario, trimmed, and refuses an empty or long title", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await userScenario();
    const patch = (body: unknown, a = app()) => a.request(`/api/scenarios/${id}`, { method: "PATCH", headers: json, body: JSON.stringify(body) });
    const ok = await patch({ title: "  Renamed  " });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ id, title: "Renamed" });
    const [row] = await db.select({ title: financialPlans.title }).from(financialPlans).where(eq(financialPlans.id, id));
    expect(row.title).toBe("Renamed");
    expect((await patch({ title: "   " })).status).toBe(400);
    expect((await patch({ title: "x".repeat(121) })).status).toBe(400);
    expect((await patch({ title: "Theirs" }, asMember())).status).toBe(404);
  });

  it("never renames or deletes the Default", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const rename = await app().request("/api/scenarios/default", { method: "PATCH", headers: json, body: JSON.stringify({ title: "Mine" }) });
    expect(rename.status).toBe(400);
    expect(await rename.json()).toEqual({ error: "The Default scenario can't be renamed." });
    const del = await app().request("/api/scenarios/default", { method: "DELETE" });
    expect(del.status).toBe(400);
    expect(await del.json()).toEqual({ error: "The Default scenario can't be deleted." });
  });

  it("archives the author's scenario, then it is gone", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await saveSystemPlan(tenantId!, ownerId, doc("The Default."), "first", []);
    const id = await userScenario();
    expect((await asMember().request(`/api/scenarios/${id}`, { method: "DELETE" })).status).toBe(404);
    const del = await app().request(`/api/scenarios/${id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    expect((await app().request(`/api/scenarios/${id}`)).status).toBe(404);
    expect((await (await app().request("/api/scenarios")).json()).scenarios).toEqual([]);
  });
});
