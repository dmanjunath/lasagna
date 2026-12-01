import { Hono } from "hono";
import { type AuthEnv } from "../middleware/auth.js";
import { readSystemPlan } from "../lib/financial-plan-store.js";
import { planView } from "../lib/financial-plan.js";
import { activeGoals } from "../lib/action-keys.js";
import { readFixedJourney } from "../lib/journey-state.js";
import { readDefaultWaiting } from "../lib/scenario-read.js";

/**
 * The household's system financial plan, read-only (spec §6, "Your plan").
 * Never a model call: the plan is written by the daily run. With none yet the
 * answer says what it waits on: `pending` while no write has failed (the page
 * says within a day), `delayed` once one has (retries may be 3 days apart, so
 * the page promises no day). When it waits only on that run, the read also
 * records a refresh request, as GET /insights does. The daily run's requested
 * refreshes then write the plan before the actions, but only for a claim that
 * runs the actions (they are stale, lib/actions-refresh.ts refreshTenant), and
 * only when the plan's own claim allows it (after two failed writes in a row,
 * at most every 3 days). A household the cadence pass already refreshed gets
 * its plan from that pass instead.
 */
export const financialPlanViewRoutes = new Hono<AuthEnv>();

financialPlanViewRoutes.get("/", async (c) => {
  const { tenantId, userId } = c.get("session");
  const plan = await readSystemPlan(tenantId);
  if (plan) {
    const [goals, { view }] = await Promise.all([activeGoals(tenantId), readFixedJourney(tenantId, userId)]);
    const goalNames = new Map(goals.map((g) => [g.id, g.name]));
    return c.json({ status: "ready" as const, plan: planView(plan, goalNames, view) });
  }
  return c.json({ status: await readDefaultWaiting(tenantId, userId), plan: null });
});
