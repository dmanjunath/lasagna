import { Hono } from "hono";
import { z } from "zod";
import { db } from "../lib/db.js";
import { financialPlans, eq, ne, and, desc } from "@lasagna/core";
import { type AuthEnv } from "../middleware/auth.js";
import type { FreeformReport } from "../services/freeform-report.js";

// The legacy retirement report routes. Every report is a financial scenario
// now (spec §12), written on the scenario pages (routes/scenarios.ts). The two
// reads stay for a tab opened before the web bundle moved on. Every write
// answers 410.
export const financialPlansRouter = new Hono<AuthEnv>();

const uuidSchema = z.string().uuid();

const GONE = { error: "Retirement plans are financial scenarios now. Open Financial scenarios." };

function safeJsonParse<T>(str: string | null, fallback: T): T {
  if (!str) return fallback;
  try {
    return JSON.parse(str) as T;
  } catch {
    return fallback;
  }
}

// List this user's non-archived plans, newest first.
//
// The `document` blob is selected but NEVER returned — it is only read to derive
// two scalars the list UI needs. Deriving them in Postgres with
// `document::jsonb ->> 'generatedAt'` was rejected: the column is `text`, so one
// malformed row would fail the cast and 500 the whole list. Parsing per row with
// safeJsonParse degrades that same row to nulls instead.
financialPlansRouter.get("/", async (c) => {
  const { tenantId, userId } = c.get("session");

  const results = await db
    .select({
      id: financialPlans.id,
      title: financialPlans.title,
      status: financialPlans.status,
      createdAt: financialPlans.createdAt,
      updatedAt: financialPlans.updatedAt,
      document: financialPlans.document,
    })
    .from(financialPlans)
    .where(
      and(
        eq(financialPlans.tenantId, tenantId),
        eq(financialPlans.userId, userId),
        eq(financialPlans.kind, "retirement"),
        ne(financialPlans.status, "archived"),
      ),
    )
    .orderBy(desc(financialPlans.createdAt));

  const plans = results.map(({ document, ...row }) => {
    const doc = safeJsonParse<{
      freeform?: FreeformReport;
      sections?: { snapshot?: { generatedAt?: string } };
    } | null>(document, null);
    // `generatedAt` is the ONLY honest "when was this written" signal. `createdAt`
    // is wrong (a months-old plan regenerated yesterday would read as stale), and
    // `updatedAt` is wrong too ($onUpdate, so a rename or a convergence write
    // bumps it and a genuinely stale plan reads as fresh).
    return {
      ...row,
      generatedAt: doc?.freeform?.generatedAt ?? doc?.sections?.snapshot?.generatedAt ?? null,
      reportStatus: doc?.freeform ? (doc.freeform.status ?? "ready") : null,
    };
  });

  return c.json({ plans });
});

// Get a single plan (with parsed document), scoped to this tenant + user.
financialPlansRouter.get("/:id", async (c) => {
  const { tenantId, userId } = c.get("session");
  const planId = c.req.param("id");

  if (!uuidSchema.safeParse(planId).success) {
    return c.json({ error: "Invalid plan ID format" }, 400);
  }

  const [plan] = await db
    .select()
    .from(financialPlans)
    .where(
      and(
        eq(financialPlans.id, planId),
        eq(financialPlans.tenantId, tenantId),
        eq(financialPlans.userId, userId),
        eq(financialPlans.kind, "retirement"),
        ne(financialPlans.status, "archived"),
      ),
    );

  if (!plan) {
    return c.json({ error: "Plan not found" }, 404);
  }

  return c.json({
    ...plan,
    document: safeJsonParse(plan.document, null),
    assumptions: safeJsonParse(plan.assumptions, null),
  });
});

financialPlansRouter.post("/", (c) => c.json(GONE, 410));
financialPlansRouter.patch("/:id", (c) => c.json(GONE, 410));
financialPlansRouter.delete("/:id", (c) => c.json(GONE, 410));
financialPlansRouter.post("/:id/feedback", (c) => c.json(GONE, 410));
financialPlansRouter.post("/:id/regenerate", (c) => c.json(GONE, 410));
financialPlansRouter.patch("/:id/assumptions", (c) => c.json(GONE, 410));
