import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";

/**
 * The actions list, read in the order of the fixed journey.
 *
 * The stage comes first and urgency decides the order inside a stage. A key
 * that is not one of the 8 stage keys (a leftover from the old personalised
 * path, or nothing at all) is answered as null and listed after every action
 * that has a stage. Existing rows keep their old keys until the next daily run
 * rewrites them, so this is what makes them harmless meanwhile.
 */

const TENANT = "00000000-0000-4000-8000-000000000001";

interface InsightRow {
  id: string;
  tenantId: string;
  category: string;
  urgency: string;
  insightType: string | null;
  title: string;
  description: string;
  impact: string | null;
  impactColor: string | null;
  chatPrompt: string | null;
  generatedBy: string;
  createdAt: Date;
  pathStepKey: string | null;
  metadata?: Record<string, unknown> | null;
}

const store = {
  insights: [] as InsightRow[],
  accounts: [{ id: "a1", name: "Checking" }] as Array<{ id: string; name: string }>,
  goals: [{ id: "00000000-0000-4000-8000-0000000000a1", name: "Synthetic house fund" }] as Array<{ id: string; name: string }>,
};

function selectChain() {
  let table: unknown = null;
  const self: Record<string, unknown> = {
    from: (t: unknown) => {
      table = t;
      return self;
    },
    where: () => self,
    orderBy: () => self,
    limit: () => self,
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
      const rows = table === insights ? store.insights : table === accounts ? store.accounts : table === goals ? store.goals : [];
      return Promise.resolve(rows.map((r) => ({ ...r }))).then(res, rej);
    },
  };
  return self;
}

vi.mock("../../lib/db.js", () => ({
  db: {
    select: () => selectChain(),
    query: { financialProfiles: { findFirst: async () => undefined } },
  },
}));

// Generation is never reached: the profile below is freshly stamped.
const generateInsights = vi.fn(async () => 0);
vi.mock("../../lib/insights-engine.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/insights-engine.js")>()),
  generateInsights: () => generateInsights(),
}));
vi.mock("../../lib/profile-resolver.js", () => ({
  readHouseholdProfile: async () => ({
    lastActionsGeneratedAt: new Date(),
    lastSpendCutsGeneratedAt: new Date(),
  }),
}));

import { accounts, goals, insights } from "@lasagna/core";
import type { AuthEnv } from "../../middleware/auth.js";
import { insightsRoutes } from "../insights.js";

const app = new Hono<AuthEnv>();
app.use("*", async (c, next) => {
  c.set("session", { tenantId: TENANT, userId: "u1" } as AuthEnv["Variables"]["session"]);
  await next();
});
app.route("/insights", insightsRoutes);

let nextId = 0;

function storeInsight(title: string, urgency: string, pathStepKey: string | null, metadata: Record<string, unknown> | null = null) {
  store.insights.push({
    id: `insight-${++nextId}`,
    tenantId: TENANT,
    category: "general",
    urgency,
    insightType: "general",
    title,
    description: "",
    impact: null,
    impactColor: null,
    chatPrompt: null,
    generatedBy: "ai",
    createdAt: new Date(),
    pathStepKey,
    metadata,
  });
}

async function served(): Promise<Array<{ title: string; pathStepKey: string | null; seedKey?: string | null }>> {
  const res = await app.request("/insights");
  expect(res.status).toBe(200);
  return ((await res.json()) as { insights: Array<{ title: string; pathStepKey: string | null; seedKey?: string | null }> }).insights;
}

beforeEach(() => {
  store.insights = [];
  nextId = 0;
  generateInsights.mockClear();
});

describe("the actions list reads in journey order", () => {
  it("puts a low urgency action on stage 1 above a critical one on stage 5", async () => {
    storeInsight("Invest 15% of your pay", "critical", "invest-rate");
    storeInsight("Move $200 into your buffer", "low", "starter-fund");
    expect((await served()).map((i) => i.title)).toEqual(["Move $200 into your buffer", "Invest 15% of your pay"]);
    expect(generateInsights).not.toHaveBeenCalled();
  });

  it("keeps urgency deciding the order inside one stage", async () => {
    storeInsight("Cover the deductible first", "critical", "starter-fund");
    storeInsight("Move $200 into your buffer", "low", "starter-fund");
    expect((await served()).map((i) => i.title)).toEqual(["Cover the deductible first", "Move $200 into your buffer"]);
  });

  it("shows an action with no stage after every action that has one", async () => {
    storeInsight("Dispute the charge you did not make", "critical", null);
    storeInsight("Pay down the card", "low", "high-interest-debt");
    expect((await served()).map((i) => i.title)).toEqual(["Pay down the card", "Dispute the charge you did not make"]);
  });
});

describe("the plan's own actions read in the order of the phase they are in (slice 7c)", () => {
  it("puts the seeded actions first, by their place in the phase, and answers each with its seed", async () => {
    storeInsight("Move $200 into your buffer", "critical", "starter-fund");
    storeInsight("Write a will", "low", "protection:will", { seed: "protection:will", seedRank: -1 });
    storeInsight("Fill the emergency fund", "low", "emergency-fund", { seed: "emergency-fund", seedRank: -2 });
    const out = await served();
    expect(out.map((i) => i.title)).toEqual(["Fill the emergency fund", "Write a will", "Move $200 into your buffer"]);
    expect(out.map((i) => i.seedKey)).toEqual(["emergency-fund", "protection:will", null]);
  });
});

describe("the key it answers with is a stage key or null", () => {
  it("answers a stage key as it is", async () => {
    storeInsight("Top up the fund", "medium", "emergency-fund");
    expect(await served()).toEqual([expect.objectContaining({ title: "Top up the fund", pathStepKey: "emergency-fund" })]);
  });

  it("answers a key left over from the old path as null, and lists it last", async () => {
    storeInsight("Buffer, old key", "critical", "stabilize");
    storeInsight("Card, old key", "critical", "debt:11111111-1111-4111-8111-111111111111");
    storeInsight("Pay the card", "low", "high-interest-debt");
    const out = await served();
    expect(out.map((i) => i.title)).toEqual(["Pay the card", "Buffer, old key", "Card, old key"]);
    expect(out.map((i) => i.pathStepKey)).toEqual(["high-interest-debt", null, null]);
  });

  it("answers a live goal key and a protection key, after every stage, and a dead goal's as null", async () => {
    storeInsight("Put $300 toward the house fund", "critical", "goal:00000000-0000-4000-8000-0000000000a1");
    storeInsight("Get a term life quote", "critical", "protection:term-life");
    storeInsight("Fund a goal that is gone", "critical", "goal:00000000-0000-4000-8000-0000000000ff");
    storeInsight("Move $200 into your buffer", "low", "starter-fund");
    const out = await served();
    expect(out.map((i) => i.pathStepKey)).toEqual([
      "starter-fund",
      "goal:00000000-0000-4000-8000-0000000000a1",
      "protection:term-life",
      null,
    ]);
  });
});
