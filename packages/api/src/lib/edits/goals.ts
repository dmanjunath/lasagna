import { eq, and, goals, goalSnapshots } from "@lasagna/core";
import { db } from "../db.js";
import { invalidatePath } from "../path-generator.js";

type Goal = typeof goals.$inferSelect;

/** What the goal PATCH worked out before its column updates: the description's target and date, and tracking. */
export interface GoalPatchContext {
  /** The target a described goal's details compute, or null. */
  computedTarget: number | null;
  /** True when this PATCH carries details that describe the goal. */
  describesItself: boolean;
  /** The date those details imply. `undefined` while described means "keep the date already stored". */
  derivedDeadline: Date | null | undefined;
  isAutoTracked: boolean;
  completedAt: Date | null;
}

/** The goal columns a PATCH body writes (`details`, once validated, is passed in by the route). */
export function goalUpdatesFrom(body: any, ctx: GoalPatchContext, details?: { details: unknown }): Record<string, unknown> {
  const updates: Record<string, unknown> = {};
  if (body.name !== undefined) updates.name = body.name;
  if (body.description !== undefined) updates.description = body.description;
  if (details) updates.details = details.details;
  // A described goal's target is always recomputed, so it can't drift from the
  // description that justifies it.
  if (ctx.computedTarget != null) updates.targetAmount = String(ctx.computedTarget);
  else if (body.targetAmount !== undefined) updates.targetAmount = String(body.targetAmount);
  if (body.monthlyContribution !== undefined)
    updates.monthlyContribution =
      Number(body.monthlyContribution) > 0 ? String(body.monthlyContribution) : null;
  if (body.currentAmount !== undefined && !ctx.isAutoTracked)
    updates.currentAmount = String(body.currentAmount);
  if (ctx.describesItself) {
    if (ctx.derivedDeadline !== undefined) updates.deadline = ctx.derivedDeadline;
  } else if (body.deadline !== undefined) {
    updates.deadline = body.deadline ? new Date(body.deadline) : null;
  }
  if (body.status !== undefined) {
    updates.status = body.status;
    if (body.status === "completed" && !ctx.completedAt) {
      updates.completedAt = new Date();
    } else if (body.status === "active") {
      // Reactivating a completed goal — clear the completion timestamp.
      updates.completedAt = null;
    }
  }
  return updates;
}

/**
 * Write goal updates, then the route's follow-ups: a manual amount change is a
 * history point, and a change that could move the goal among the others
 * invalidates the path. Returns the updated row.
 */
export async function applyGoalUpdates(tenantId: string, goalId: string, updates: Record<string, unknown>): Promise<Goal> {
  const [updated] = await db
    .update(goals)
    .set(updates)
    .where(and(eq(goals.id, goalId), eq(goals.tenantId, tenantId)))
    .returning();

  // Manual amount changes are the only history events a manual goal has —
  // record one so the progress chart has real points.
  if (updates.currentAmount !== undefined) {
    await db.insert(goalSnapshots).values({
      tenantId,
      goalId,
      value: String(updates.currentAmount),
    });
  }

  // Only what could move this goal among the others. A contribution logged
  // against it, or a rename, changes what the card SAYS, which is recomputed on
  // every read anyway. Treating those as an edit would reorder the path, and
  // pay a model to do it, every time somebody put money aside.
  if (
    updates.targetAmount !== undefined ||
    updates.deadline !== undefined ||
    updates.status !== undefined
  ) {
    await invalidatePath(tenantId, 'goal_updated');
  }

  return updated;
}
