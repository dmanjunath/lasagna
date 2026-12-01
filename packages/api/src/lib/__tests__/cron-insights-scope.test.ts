import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Who the daily insights run pays for.
 *
 * This query used to be `select id from tenants` with no WHERE at all, so every
 * tenant row ever created bought a full model call every day: 60 tenants, 38 of
 * them on test domains, many with nothing connected and nobody reading. Two
 * runs cost $9.45.
 *
 * The predicate is asserted against the SQL the query actually builds rather
 * than against a fixture the mock hands back, because a mock that returns two
 * rows passes just as well with no WHERE clause at all.
 */

/** The joins and the filter of the last selectDistinct built. */
let built: { joined: unknown[]; where: unknown } = { joined: [], where: null };

function selectChain(rows: Array<{ id: string }>) {
  built = { joined: [], where: null };
  const self: Record<string, unknown> = {
    from: () => self,
    innerJoin: (table: unknown) => {
      built.joined.push(table);
      return self;
    },
    where: (cond: unknown) => {
      built.where = cond;
      return self;
    },
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(res, rej),
  };
  return self;
}

let tenantRows: Array<{ id: string }> = [];

vi.mock("../db.js", () => ({
  db: {
    selectDistinct: () => selectChain(tenantRows),
    query: { plaidItems: { findMany: async () => [] } },
  },
}));

const generateInsights = vi.fn(async (_id: string) => 1);
vi.mock("../insights-engine.js", () => ({
  generateInsights: (id: string) => generateInsights(id),
}));
vi.mock("../sync.js", () => ({ syncItem: vi.fn() }));
const generateSpendCuts = vi.fn(async (_id: string) => 0);
vi.mock("../spend-cuts.js", () => ({
  generateSpendCuts: (id: string) => generateSpendCuts(id),
}));
vi.mock("../billing.js", () => ({ resolveTenantPlan: async () => "free" }));
const runRequestedRefreshes = vi.fn(async (_stopAt?: number, _planStopAt?: number) => ({ succeeded: 0, failed: 0, deferred: 0 }));
vi.mock("../actions-refresh.js", () => ({
  DUE_SLACK_MS: 4 * 60 * 60 * 1000,
  runRequestedRefreshes: (stopAt?: number, planStopAt?: number) => runRequestedRefreshes(stopAt, planStopAt),
}));
const order: string[] = [];
const runCardChecks = vi.fn(async (id: string) => {
  order.push(`cards:${id}`);
  return 0;
});
vi.mock("../card-carry-check.js", () => ({
  runCardChecks: (id: string) => runCardChecks(id),
}));
const writeSystemPlanIfDue = vi.fn(async (id: string, _stopAt?: number) => {
  order.push(`plan:${id}`);
  return "written";
});
vi.mock("../financial-plan-writer.js", () => ({
  writeSystemPlanIfDue: (id: string, stopAt?: number) => writeSystemPlanIfDue(id, stopAt),
}));

import { PgDialect, accounts, users } from "@lasagna/core";
import { runDailyInsights } from "../cron.js";

/** The filter, rendered as the SQL it becomes. */
function whereSql() {
  return new PgDialect().sqlToQuery(built.where as never);
}

beforeEach(() => {
  // Reset, not clear: a test that swaps an implementation must not leak it.
  generateInsights.mockReset();
  generateInsights.mockImplementation(async (id: string) => {
    order.push(`insights:${id}`);
    return 1;
  });
  generateSpendCuts.mockClear();
  runCardChecks.mockClear();
  writeSystemPlanIfDue.mockClear();
  runRequestedRefreshes.mockClear();
  order.length = 0;
  tenantRows = [{ id: "t1" }, { id: "t2" }];
});

describe("the daily insights run is scoped, not unfiltered", () => {
  it("requires a tenant to have at least one account", async () => {
    await runDailyInsights();

    expect(built.joined).toContain(accounts);
  });

  it("requires a recent sign-in, so abandoned tenants stop being paid for", async () => {
    await runDailyInsights();

    expect(built.joined).toContain(users);
    expect(whereSql().sql).toContain("last_login_at");
  });

  it("bounds the idle window to about a month", async () => {
    await runDailyInsights();

    // Drizzle has already mapped the Date to the string it will bind.
    const cutoff = new Date(whereSql().params[0] as string);
    const daysAgo = (Date.now() - cutoff.getTime()) / (24 * 60 * 60 * 1000);
    expect(daysAgo).toBeGreaterThan(25);
    expect(daysAgo).toBeLessThan(35);
  });

  it("generates only for the tenants the predicate returned", async () => {
    const res = await runDailyInsights();

    expect(generateInsights).toHaveBeenCalledTimes(2);
    expect(generateInsights).toHaveBeenCalledWith("t1");
    expect(generateInsights).toHaveBeenCalledWith("t2");
    expect(res.succeeded).toBe(2);
  });

  it("costs nothing when the predicate matches nobody", async () => {
    tenantRows = [];

    const res = await runDailyInsights();

    expect(generateInsights).not.toHaveBeenCalled();
    expect(res).toMatchObject({ succeeded: 0, failed: 0 });
  });
});

describe("the cadence: every 3 days, or daily for someone here in the last day", () => {
  it("reads the last run off the household profile", async () => {
    await runDailyInsights();
    expect(whereSql().sql).toContain("last_actions_generated_at");
  });

  it("counts a page view as being here, not only a sign-in", async () => {
    await runDailyInsights();
    expect(whereSql().sql).toContain("page_views");
    expect(whereSql().sql).toContain("visited_at");
  });

  it("binds a 3 day and a 1 day cutoff, each short by 4 hours of slack, and a 1 day presence window", async () => {
    await runDailyInsights();
    const hours = whereSql()
      .params.filter((p): p is string => typeof p === "string" && !Number.isNaN(Date.parse(p)))
      .map((p) => Math.round((Date.now() - Date.parse(p)) / (60 * 60 * 1000)));
    expect(hours).toContain(72 - 4);
    expect(hours).toContain(24 - 4);
    expect(hours).toContain(24);
  });

  it("refreshes the spend cuts for the same households, without the paid rewrite", async () => {
    await runDailyInsights();
    expect(generateSpendCuts).toHaveBeenCalledTimes(2);
    expect(generateSpendCuts).toHaveBeenCalledWith("t1");
  });
});

describe("the card balance check runs before actions", () => {
  it("checks each household's cards right before that household's actions", async () => {
    await runDailyInsights();
    for (const id of ["t1", "t2"]) {
      const cards = order.indexOf(`cards:${id}`);
      expect(cards).toBeGreaterThanOrEqual(0);
      expect(cards).toBeLessThan(order.indexOf(`insights:${id}`));
    }
  });

  it("does not hold every household's actions behind every household's checks", async () => {
    // Five households: the run takes four at a time, so t5 waits for the first
    // batch. Its checks must not run before the first batch's actions.
    tenantRows = ["t1", "t2", "t3", "t4", "t5"].map((id) => ({ id }));
    await runDailyInsights();
    expect(order.indexOf("insights:t1")).toBeLessThan(order.indexOf("cards:t5"));
  });

  it("a failed check never stops the actions", async () => {
    runCardChecks.mockRejectedValueOnce(new Error("model down"));
    const res = await runDailyInsights();
    expect(generateInsights).toHaveBeenCalledTimes(2);
    expect(res.succeeded).toBe(2);
  });

  it("checks nobody when the predicate matches nobody", async () => {
    tenantRows = [];
    await runDailyInsights();
    expect(runCardChecks).not.toHaveBeenCalled();
  });
});

describe("the system plan is written between the card checks and the actions", () => {
  it("runs each household's plan after its card checks and before its actions", async () => {
    await runDailyInsights();
    for (const id of ["t1", "t2"]) {
      expect(order.indexOf(`cards:${id}`)).toBeLessThan(order.indexOf(`plan:${id}`));
      expect(order.indexOf(`plan:${id}`)).toBeLessThan(order.indexOf(`insights:${id}`));
    }
  });

  it("gives plan writing its own budget, 15 minutes from the start of the run, for both passes", async () => {
    const started = Date.now();
    await runDailyInsights();
    const stopAt = writeSystemPlanIfDue.mock.calls[0][1]!;
    expect(stopAt - started).toBeGreaterThanOrEqual(15 * 60 * 1000 - 1000);
    expect(stopAt - started).toBeLessThanOrEqual(15 * 60 * 1000 + 1000);
    expect(runRequestedRefreshes.mock.calls[0][1]).toBe(stopAt);
  });

  it("counts the cadence pass's plan outcomes, a thrown write as failed", async () => {
    writeSystemPlanIfDue.mockRejectedValueOnce(new Error("db down"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runDailyInsights();
      expect(log).toHaveBeenCalledWith("[Cron] Financial plans: 1 failed, 1 written");
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("a failed plan never stops the actions", async () => {
    writeSystemPlanIfDue.mockRejectedValueOnce(new Error("db down"));
    const res = await runDailyInsights();
    expect(generateInsights).toHaveBeenCalledTimes(2);
    expect(res.succeeded).toBe(2);
  });
});
