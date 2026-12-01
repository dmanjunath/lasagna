import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Carrying an action forward from one run to the next.
 *
 * Each run used to delete every action and write a fresh set, so no action
 * could say when it was first found. Now the model is shown the open actions
 * with their ids, and an action that still holds names the id it continues:
 * that row is rewritten in place (same id, same created_at, a new 30 days),
 * and only what the run neither wrote nor carried forward is cleared, after
 * the writes. Asserted against the real engine with the model and the
 * database stood in for, so no test spends a model call.
 */

const llmGenerateObject = vi.fn();
vi.mock("../llm.js", () => ({
  llmGenerateObject: (...args: unknown[]) => llmGenerateObject(...args),
}));
vi.mock("../../agent/index.js", () => ({ getModel: () => ({}) as never }));
vi.mock("../activity.js", () => ({ logLlmUsage: vi.fn(), actualLlmCostUsd: () => undefined }));
vi.mock("../billing.js", () => ({ isTenantDisabled: async () => false }));
vi.mock("../pii-scrubber.js", () => ({
  buildAliasMap: async () => ({ forward: new Map(), reverse: new Map() }),
  scrub: (x: unknown) => x,
  descrub: (x: unknown) => x,
  descrubObject: (x: unknown) => x,
}));
vi.mock("../account-balances.js", () => ({
  excludedTxnAccountIds: async () => [] as string[],
  fetchAccountsWithBalances: async () => [] as unknown[],
}));
vi.mock("../goal-progress.js", () => ({
  buildGoalAccountMap: () => new Map(),
  resolveGoalAmount: () => ({ amount: 0 }),
}));
vi.mock("../profile-resolver.js", () => ({
  readHouseholdProfile: async () => null,
  readOwnerPersonalProfile: async () => null,
  resolveProfile: () => ({
    annualIncome: null,
    filingStatus: null,
    stateOfResidence: null,
    riskTolerance: null,
    retirementAge: null,
    employerMatchPercent: null,
    age: null,
  }),
}));
/** The owner's journey, or null (it could not be read). Set only by the plan seed tests. */
let fixedJourney: unknown = null;
vi.mock("../journey-state.js", () => ({ readFixedJourneyForTenant: async () => fixedJourney }));
/** The plan's seeds today (action-seeds.ts). */
let seedList: unknown[] = [];
vi.mock("../plan-inputs.js", () => ({ readActionSeeds: async () => seedList }));
vi.mock("../financial-plan-store.js", () => ({ readSystemPlan: async () => null }));
vi.mock("../action-keys.js", async (orig) => ({ ...(await orig<typeof import("../action-keys.js")>()), activeGoals: async () => [] }));

// ── A database that answers, without being one ──────────────────────────────

/** Every row written to financial_profiles, which is where the marker lives. */
const profileWrites: Record<string, unknown>[] = [];
/** Every write to the actions table, in order. */
const log: Array<{ op: "insert" | "update" | "delete"; row?: Record<string, unknown>; cond?: unknown }> = [];

/** The actions already on the list, as openEngineActions reads them. */
let currentRows: Array<{ id: string; title: string; metadata?: unknown }> = [];

/** The actions marked done, as recentDoneActions reads them (it alone selects `pathStepKey`). */
let doneRows: Array<{ title: string; pathStepKey: string | null }> = [];
/** The cap that read asked for. */
let doneLimit: number | null = null;

/** Extra accounts a test adds beside the checking account. */
let extraAccounts: Record<string, unknown>[] = [];

function rowsFor(table: unknown): unknown[] {
  if (table === insights) return currentRows;
  if (table === accounts && extraAccounts.length > 0) {
    return [...(rowsFor(null) as never[]), ...extraAccounts];
  }
  // The accounts read decides there is a household to analyse.
  return table === accounts || table === null
    ? [
        {
          name: "Everyday checking",
          type: "depository",
          subtype: "checking",
          metadata: null,
          accountId: "00000000-0000-4000-8000-000000000001",
          excludeFromNetWorth: false,
          invertBalance: false,
        },
      ]
    : [];
}

function selectChain(fields?: Record<string, unknown>) {
  let table: unknown = null;
  // The done read is the one select on insights that names pathStepKey.
  const isDoneRead = () => table === insights && fields !== undefined && "pathStepKey" in fields;
  const self: Record<string, unknown> = {
    from: (t: unknown) => {
      table = t;
      return self;
    },
    innerJoin: () => self,
    leftJoin: () => self,
    where: () => self,
    orderBy: () => self,
    groupBy: () => self,
    limit: (n: number) => {
      if (isDoneRead()) doneLimit = n;
      return self;
    },
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
      Promise.resolve(isDoneRead() ? doneRows : rowsFor(table)).then(res, rej),
  };
  return self;
}

function settled() {
  const self: Record<string, unknown> = {
    where: () => self,
    onConflictDoUpdate: () => self,
    returning: () => Promise.resolve([]),
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
      Promise.resolve([]).then(res, rej),
  };
  return self;
}

vi.mock("../db.js", () => ({
  db: {
    select: (fields?: Record<string, unknown>) => selectChain(fields),
    query: { goalAccounts: { findMany: async () => [] } },
    delete: (table: unknown) => {
      if (table === insights) log.push({ op: "delete" });
      return settled();
    },
    update: (table: unknown) => ({
      set: (row: Record<string, unknown>) => ({
        where: (cond: unknown) => {
          if (table === insights) log.push({ op: "update", row, cond });
          return settled();
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        if (table === financialProfiles) profileWrites.push(row);
        if (table === insights) log.push({ op: "insert", row });
        return settled();
      },
    }),
  },
}));

import { accounts, financialProfiles, insights, PgDialect } from "@lasagna/core";
import { DONE_ACTIONS_IN_PROMPT, generateInsights } from "../insights-engine.js";

const TENANT = "00000000-0000-4000-8000-0000000000aa";
const DAY = 24 * 60 * 60 * 1000;

const action = (over: Record<string, unknown> = {}) => ({
  category: "debt",
  urgency: "high",
  type: "debt",
  title: "Pay down your $3,076 card to stop $736/yr in interest",
  description: "Because the numbers say so.",
  impact: "$736/yr interest",
  impactColor: "amber",
  chatPrompt: "Tell me more",
  ...over,
});

function respond(list: unknown[]) {
  llmGenerateObject.mockResolvedValueOnce({ object: { insights: list } });
}

const condSql = (cond: unknown) => new PgDialect().sqlToQuery(cond as never);

beforeEach(() => {
  llmGenerateObject.mockReset();
  log.length = 0;
  currentRows = [{ id: "old-card", title: "Pay down your card" }, { id: "old-hsa", title: "Open an HSA" }];
  extraAccounts = [];
  doneRows = [];
  doneLimit = null;
  fixedJourney = null;
  seedList = [];
});

describe("a card the person pays in full is never offered as debt", () => {
  it("goes to the model as paid in full, not in the debt trajectory", async () => {
    // The real case: two Plaid cards with no statement data, marked by hand as
    // paid in full each month. The engine's account read used to leave the
    // flag out, so both went to the model as debt and it advised clearing them.
    extraAccounts = [
      {
        name: "Everyday card",
        type: "credit",
        subtype: "credit card",
        metadata: null,
        accountId: "00000000-0000-4000-8000-000000000002",
        excludeFromNetWorth: false,
        invertBalance: false,
        paidInFullMonthly: true,
      },
    ];
    respond([]);
    await generateInsights(TENANT);
    const prompt = llmGenerateObject.mock.calls[0][1].prompt as string;
    const data = JSON.parse(prompt.slice(prompt.indexOf("{"), prompt.indexOf("\n\nHere is their financial journey")));
    expect(data.paidInFullCards.map((c: { name: string }) => c.name)).toEqual(["Everyday card"]);
    expect(data.debtTrajectory.map((d: { name: string }) => d.name)).not.toContain("Everyday card");
  });
});

describe("an action that still holds is carried forward", () => {
  it("shows the model the open actions with their ids", async () => {
    respond([]);
    await generateInsights(TENANT);
    const prompt = llmGenerateObject.mock.calls[0][1].prompt as string;
    expect(prompt).toContain("current actions on their list");
    expect(prompt).toContain('"id":"old-card"');
  });

  it("rewrites the continued row in place with a new 30 days, instead of inserting", async () => {
    respond([action({ continuesId: "old-card" })]);
    const before = Date.now();
    await generateInsights(TENANT);

    const update = log.find((e) => e.op === "update")!;
    expect(update).toBeDefined();
    expect(condSql(update.cond).params).toContain("old-card");
    const expires = (update.row!.expiresAt as Date).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + 30 * DAY - 1000);
    expect(expires).toBeLessThanOrEqual(Date.now() + 30 * DAY);
    // created_at is never written, so the row keeps saying when it was found.
    expect(update.row).not.toHaveProperty("createdAt");
    expect(log.filter((e) => e.op === "insert")).toHaveLength(0);
  });

  it("inserts a new action, and one naming an id that is not on the list", async () => {
    respond([action(), action({ title: "Raise your 401(k) to 4% to claim $3,400/yr", continuesId: "made-up" })]);
    await generateInsights(TENANT);
    expect(log.filter((e) => e.op === "insert")).toHaveLength(2);
    expect(log.filter((e) => e.op === "update")).toHaveLength(0);
  });

  it("carries an id forward once, never onto two actions", async () => {
    respond([action({ continuesId: "old-card" }), action({ title: "Move $5,000 to the card", continuesId: "old-card" })]);
    await generateInsights(TENANT);
    expect(log.filter((e) => e.op === "update")).toHaveLength(1);
    expect(log.filter((e) => e.op === "insert")).toHaveLength(1);
  });

  it("clears what was not carried forward AFTER writing, by its age", async () => {
    respond([action({ continuesId: "old-card" })]);
    await generateInsights(TENANT);
    const ops = log.map((e) => e.op);
    expect(ops[ops.length - 1]).toBe("delete");
    expect(ops.indexOf("delete")).toBeGreaterThan(ops.indexOf("update"));
  });

  it("marks an overspend action so the list can keep only one", async () => {
    respond([action({ type: "spending", title: "Cap dining near $119 after it jumped 34% to $159", overspend: true })]);
    await generateInsights(TENANT);
    expect(log.find((e) => e.op === "insert")!.row!.metadata).toEqual({ overspend: true });
  });
});

describe("an action marked done is not written again", () => {
  it("shows the model the done actions with their stages, and tells it not to repeat them", async () => {
    doneRows = [
      { title: "Open a high yield savings account", pathStepKey: "emergency-fund" },
      { title: "Cancel the gym membership you stopped using", pathStepKey: null },
    ];
    respond([]);
    await generateInsights(TENANT);
    const prompt = llmGenerateObject.mock.calls[0][1].prompt as string;
    expect(prompt).toContain("already marked done");
    expect(prompt).toContain('{"title":"Open a high yield savings account","pathStepKey":"emergency-fund"}');
    expect(prompt).toContain('{"title":"Cancel the gym membership you stopped using","pathStepKey":null}');
    expect(prompt).toContain("Do not suggest any of these again");
  });

  it("asks for the newest few only, so the prompt stays small", async () => {
    respond([]);
    await generateInsights(TENANT);
    expect(doneLimit).toBe(DONE_ACTIONS_IN_PROMPT);
    expect(DONE_ACTIONS_IN_PROMPT).toBeLessThanOrEqual(25);
  });

  it("says nothing about done actions when there are none", async () => {
    respond([]);
    await generateInsights(TENANT);
    expect(llmGenerateObject.mock.calls[0][1].prompt as string).not.toContain("already marked done");
  });
});

describe("a plan step no action covered (slice 7c)", () => {
  const seed = { id: "protection:will", key: "protection:will", title: "Write a will", detail: "Name a guardian.", amountMonthly: null, account: null, rank: -1 };

  it("rewrites the open row that already carries the seed, so it keeps its id and the day it was found", async () => {
    fixedJourney = { ctx: {}, view: { currentStageKey: "emergency-fund", stages: [] }, userId: "u" };
    seedList = [seed];
    currentRows = [{ id: "old-card", title: "Pay down your card" }, { id: "old-will", title: "Write a will", metadata: { seed: "protection:will", seedRank: -1 } }];
    respond([action({ continuesId: "old-card" })]);
    await generateInsights(TENANT);
    const updates = log.filter((e) => e.op === "update");
    expect(updates).toHaveLength(2);
    expect(updates[1]!.row).toMatchObject({ title: "Write a will", generatedBy: "system", pathStepKey: "protection:will", metadata: { seed: "protection:will" } });
    expect(condSql(updates[1]!.cond).params).toContain("old-will");
    expect(log.filter((e) => e.op === "insert")).toHaveLength(0);
  });

  it("inserts it when no open row carries it", async () => {
    fixedJourney = { ctx: {}, view: { currentStageKey: "emergency-fund", stages: [] }, userId: "u" };
    seedList = [seed];
    respond([]);
    await generateInsights(TENANT);
    expect(log.filter((e) => e.op === "insert").map((e) => e.row!.metadata)).toEqual([{ seed: "protection:will", seedRank: -1 }]);
  });
});
