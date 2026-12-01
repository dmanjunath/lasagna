import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";
import { stream } from "hono/streaming";
import { z } from "zod";
import { runSyncAll, runDailyInsights, runMonthlySpendCuts, runMonthlyValueEstimates } from "../lib/cron.js";

// Service-to-service endpoints for Cloud Scheduler. Mounted at /cron (NOT under
// /api), so the /api/* user-auth and demo guards never apply — these calls
// carry no user session, only a shared secret.
export const cronRoutes = new Hono();

// Fail-closed shared-secret guard. Missing config → 503 (never run
// unprotected). Constant-time compare of X-Cron-Secret against CRON_SECRET.
cronRoutes.use("*", async (c, next) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return c.json({ error: "cron secret not configured" }, 503);
  }
  const provided = c.req.header("X-Cron-Secret") ?? "";
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return next();
});

cronRoutes.post("/sync", async (c) => {
  try {
    const proOnly = c.req.query("proOnly") === "true";
    const result = await runSyncAll(proOnly);
    return c.json({ ok: true, ...result });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[Cron] /sync failed:", error);
    return c.json({ ok: false, error }, 500);
  }
});

cronRoutes.post("/insights", async (c) => {
  try {
    const result = await runDailyInsights();
    return c.json({ ok: true, ...result });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[Cron] /insights failed:", error);
    return c.json({ ok: false, error }, 500);
  }
});

cronRoutes.post("/spend-cuts", async (c) => {
  try {
    const result = await runMonthlySpendCuts();
    return c.json({ ok: true, ...result });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[Cron] /spend-cuts failed:", error);
    return c.json({ ok: false, error }, 500);
  }
});

cronRoutes.post("/value-estimates", async (c) => {
  try {
    const result = await runMonthlyValueEstimates();
    return c.json({ ok: true, ...result });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[Cron] /value-estimates failed:", error);
    return c.json({ ok: false, error }, 500);
  }
});

// The suggestions job (lib/suggestions-job.ts): due households, 2 at a time,
// within the run's time budget and spend cap. Off (SUGGESTIONS_JOB) it answers
// { ok: true, off: true } and runs nothing.
cronRoutes.post("/suggestions", async (c) => {
  try {
    const { runSuggestionsJob } = await import("../lib/suggestions-job.js");
    const result = await runSuggestionsJob();
    return c.json({ ok: true, ...result });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[Cron] /suggestions failed:", error);
    return c.json({ ok: false, error }, 500);
  }
});

// One financial scenario write (lib/scenario-launch.ts posts it here). Cloud
// Run gives this service CPU only while a request is in flight, so the write
// runs INSIDE this request: 202 at once, so the launcher knows it started, and
// the body ends when the write does. Never 5xx: every failure lands in the
// version row (lib/scenario-writer.ts).
const scenarioJob = z.object({
  tenantId: z.string().uuid(),
  userId: z.string().uuid(),
  planId: z.string().uuid(),
  version: z.number().int().min(1),
  startedAt: z.string().datetime(),
});

cronRoutes.post("/scenario-write", async (c) => {
  const job = scenarioJob.safeParse(await c.req.json().catch(() => null));
  if (!job.success) return c.json({ error: "invalid job" }, 400);
  c.status(202);
  return stream(c, async (s) => {
    await s.write("started\n");
    const { runScenarioWrite } = await import("../lib/scenario-writer.js");
    const result = await runScenarioWrite(job.data);
    await s.write(`${result}\n`);
  });
});
