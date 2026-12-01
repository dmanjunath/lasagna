import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The daily insights generation may only throw away its OWN rows.
 *
 * Its delete used to read "every non-dismissed row for this tenant", which was
 * true of the table while one workflow wrote to it. A second producer now
 * writes the household's spend cuts into the same table, so that predicate had
 * become "erase every household's spend cuts on the first cron run after
 * deploy" — silently, a day late, with the rows simply gone.
 *
 * Asserted as SQL rather than as behaviour, because the behaviour needs a
 * database and a model call, and the SQL is the thing that would be wrong. The
 * predicate is also read straight out of the source at the delete site, so the
 * seam cannot be tested green while the call site quietly stops using it.
 */

import { PgDialect } from "@lasagna/core";
import {
  DONE_ACTIONS_ORDER,
  INSIGHTS_ENGINE_PRODUCER,
  insightsEngineRowsToReplace,
  recentDoneActionsWhere,
  stageDoneActionsWhere,
} from "../insights-engine.js";

const TENANT = "00000000-0000-4000-8000-0000000000aa";
const ENGINE = join(fileURLToPath(new URL(".", import.meta.url)), "..", "insights-engine.ts");

describe("the insights engine deletes only its own rows", () => {
  const { sql, params } = new PgDialect().sqlToQuery(insightsEngineRowsToReplace(TENANT) as never);

  it("filters on the tenant", () => {
    expect(sql).toContain('"tenant_id" = $');
    expect(params).toContain(TENANT);
  });

  it("filters on the producer, which is what keeps the other producer's rows", () => {
    expect(sql).toContain('"producer" = $');
    expect(params).toContain(INSIGHTS_ENGINE_PRODUCER);
    expect(INSIGHTS_ENGINE_PRODUCER).toBe("insights-engine");
  });

  it("still keeps a dismissed row, as it always did", () => {
    expect(sql).toContain('"dismissed_at" IS NULL');
  });

  it("keeps a row the user marked done, so the journey can show it done", () => {
    expect(sql).toContain('"acted_on_at" IS NULL');
  });

  it("is what the delete at the generation site actually uses", () => {
    const src = readFileSync(ENGINE, "utf8");
    expect(src).toContain(".delete(insights).where(insightsEngineRowsToReplace(tenantId, runStartedAt))");
    // And the rows it writes name the same producer, rather than leaning on the
    // column default, so the insert and the delete cannot drift apart.
    expect(src).toContain("producer: INSIGHTS_ENGINE_PRODUCER,");
  });
});

describe("a run spares the rows it just wrote or carried forward", () => {
  const before = new Date("2026-10-11T17:30:00Z");
  const { sql, params } = new PgDialect().sqlToQuery(insightsEngineRowsToReplace(TENANT, before) as never);

  it("clears only rows last written before the run started", () => {
    expect(sql).toContain('"updated_at" <');
    expect(params).toContain(before.toISOString());
  });

  it("keeps the producer scope while it does", () => {
    expect(sql).toContain('"producer" = $');
    expect(params).toContain(INSIGHTS_ENGINE_PRODUCER);
  });
});

describe("the done actions the model is shown, so it does not write them again", () => {
  const since = new Date("2026-08-28T00:00:00Z");
  const { sql, params } = new PgDialect().sqlToQuery(recentDoneActionsWhere(TENANT, since) as never);

  it("reads this household's rows marked done since the cutoff, leaving out dismissed ones", () => {
    expect(sql).toContain('"tenant_id" = $');
    expect(params).toContain(TENANT);
    expect(sql).toContain('"acted_on_at" IS NOT NULL');
    expect(sql).toContain('"acted_on_at" >=');
    expect(params).toContain(since.toISOString());
    expect(sql).toContain('"dismissed_at" IS NULL');
  });

  it("reads every producer's rows, as a stage lists every done action that served it", () => {
    expect(sql).not.toContain('"producer"');
  });
});

describe("a done action listed under a stage is always one the model is told not to repeat", () => {
  const since = new Date("2026-08-28T00:00:00Z");
  const ROUTE = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "routes", "insights.ts");

  it("reads the stage list with the prompt's predicate plus a stage key", () => {
    const base = new PgDialect().sqlToQuery(recentDoneActionsWhere(TENANT, since) as never);
    const staged = new PgDialect().sqlToQuery(stageDoneActionsWhere(TENANT, since) as never);
    expect(staged.sql).toContain(base.sql.slice(1, -1));
    expect(staged.sql).toContain('"path_step_key" in');
    expect(staged.sql).toContain("like 'goal:%'");
    expect(staged.params).toEqual(expect.arrayContaining(base.params));
  });

  it("puts stage-keyed rows first in the prompt's read, so its cap covers the stage list's", () => {
    const first = new PgDialect().sqlToQuery(DONE_ACTIONS_ORDER[0] as never);
    expect(first.sql).toMatch(/^case when \(+"insights"\."path_step_key" in/i);
    expect(first.sql).toContain("like 'goal:%'");
  });

  it("is what both reads actually use, with the same window, order and cap", () => {
    const engine = readFileSync(ENGINE, "utf8");
    expect(engine).toContain(".where(recentDoneActionsWhere(tenantId, doneActionsSince(now)))");
    expect(engine).toContain(".orderBy(...DONE_ACTIONS_ORDER)");
    expect(engine).toContain(".limit(DONE_ACTIONS_IN_PROMPT)");
    const route = readFileSync(ROUTE, "utf8");
    expect(route).toContain(".where(stageDoneActionsWhere(session.tenantId, doneActionsSince(new Date())))");
    expect(route).toContain(".orderBy(...DONE_ACTIONS_ORDER)");
    expect(route).toContain(".limit(DONE_ACTIONS_IN_PROMPT)");
  });
});
