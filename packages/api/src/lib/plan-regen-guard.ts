/**
 * The brake on plan regeneration, which is the most expensive thing this
 * product does: a full strategy section, including two frontier-tier
 * verification calls, plus the whole deterministic engine underneath it.
 *
 * A BUDGET of two attempts per tenant per rolling 24 hours, counted in
 * Postgres so it survives a restart and holds across instances.
 *
 * It is claimed by the callers that reach the generation path, before the
 * work starts, rather than inside the generators. The caller is the only place
 * that knows how to answer a refusal: an HTTP route returns a status.
 */

import {
  and,
  eq,
  gte,
  desc,
  sql,
  planRegenerationAttempts,
} from "@lasagna/core";
import { db } from "./db.js";

/** Attempts a tenant may spend inside the window. */
export const PLAN_REGEN_LIMIT = 2;

/**
 * Rolling, not calendar. A calendar day would hand everyone a fresh budget at
 * midnight, so the cheapest way to get four runs would be to wait for it.
 */
export const PLAN_REGEN_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Every caller that reaches the expensive generation path. Recorded on the
 * attempt row so an operator can see what spent a locked-out tenant's budget.
 */
export type PlanRegenSource =
  | "plan-create"
  | "plan-assumptions"
  | "chat-assumptions"
  | "freeform-create"
  | "freeform-feedback"
  | "freeform-regenerate"
  // Financial scenario writes (spec §12, routes/scenarios.ts).
  | "scenario-create"
  | "scenario-fork"
  | "scenario-feedback"
  | "scenario-retry";

const SCENARIO_SOURCES: ReadonlySet<PlanRegenSource> = new Set([
  "scenario-create",
  "scenario-fork",
  "scenario-feedback",
  "scenario-retry",
]);

export interface PlanRegenDenial {
  /** What the user is shown. */
  error: string;
  code: "rate_limited";
  /** When the budget next frees up, for a client that wants to format its own. */
  retryAfter: string;
}

/** "September 18 at 9:05 AM", the format the path copy already uses. */
function formatRetryAt(at: Date): string {
  return at.toLocaleString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * What the user reads. It has to carry three things, because a rate limit that
 * withholds any of them reads as a bug: what the rule is, that a FAILED run
 * spent an attempt (otherwise being locked out by two failures looks like the
 * product losing their money), and a real time rather than "later".
 */
function denialMessage(source: PlanRegenSource, retryAt: Date): string {
  if (SCENARIO_SOURCES.has(source)) return scenarioDenialMessage();
  return (
    `Your household can build or update a plan twice every 24 hours, and both attempts have been used. ` +
    `A failed attempt still counts, because the work runs either way. ` +
    `You can try again after ${formatRetryAt(retryAt)} UTC.`
  );
}

/**
 * What a scenario write's refusal reads. The rule, and that a failed write
 * spent one. The time is the client's to say, in the viewer's own time zone,
 * from `retryAfter` (web and iOS lib/scenarios.ts limitLine), because the
 * server does not know the viewer's zone and UTC read as a wrong time. The
 * old plan routes keep their sentence until the scenario pages replace them.
 */
function scenarioDenialMessage(): string {
  return "Your household can write scenarios twice every 24 hours, and both have been used. A write that fails still counts.";
}

/** When this household can write again, or null when it can now. Reads only, never spends. */
export async function readNextWriteAt(tenantId: string): Promise<string | null> {
  const windowStart = new Date(Date.now() - PLAN_REGEN_WINDOW_MS);
  const recent = await db
    .select({ createdAt: planRegenerationAttempts.createdAt })
    .from(planRegenerationAttempts)
    .where(and(eq(planRegenerationAttempts.tenantId, tenantId), gte(planRegenerationAttempts.createdAt, windowStart)))
    .orderBy(desc(planRegenerationAttempts.createdAt))
    .limit(PLAN_REGEN_LIMIT);
  if (recent.length < PLAN_REGEN_LIMIT) return null;
  return new Date(new Date(recent[recent.length - 1]!.createdAt).getTime() + PLAN_REGEN_WINDOW_MS).toISOString();
}

/**
 * Spend one of this tenant's attempts, or refuse.
 *
 * Returns null when the attempt was claimed (and recorded), or a denial to
 * hand back to the user. The row is written BEFORE the caller does the work,
 * which is the whole design: an attempt that then fails has still been spent,
 * because the tokens were still bought.
 *
 * Claim and count run inside one transaction behind a tenant-scoped advisory
 * lock, the same device insights.ts uses to keep concurrent reads from
 * double-generating. Without it two simultaneous requests both read a count of
 * one and both insert, and the budget silently becomes three. The lock is
 * xact-scoped, so it releases on commit or rollback and cannot leak. Its key
 * space is namespaced by the literal below so it can never collide with the
 * tenant-keyed lock insights.ts takes.
 */
export async function claimPlanRegeneration(
  tenantId: string,
  source: PlanRegenSource,
): Promise<PlanRegenDenial | null> {
  return db.transaction(async (tx) => {
    // Two-argument form, so the namespace and the tenant hash are separate
    // ints and this lock shares no key space with the tenant-keyed one in
    // insights.ts.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('plan-regen'), hashtext(${tenantId}))`,
    );

    const windowStart = new Date(Date.now() - PLAN_REGEN_WINDOW_MS);
    const recent = await tx
      .select({ createdAt: planRegenerationAttempts.createdAt })
      .from(planRegenerationAttempts)
      .where(
        and(
          eq(planRegenerationAttempts.tenantId, tenantId),
          gte(planRegenerationAttempts.createdAt, windowStart),
        ),
      )
      .orderBy(desc(planRegenerationAttempts.createdAt))
      .limit(PLAN_REGEN_LIMIT);

    if (recent.length < PLAN_REGEN_LIMIT) {
      await tx.insert(planRegenerationAttempts).values({ tenantId, source });
      return null;
    }

    // The budget frees up when the OLDEST of the attempts still inside the
    // window rolls out of it, which is the last row of the newest `limit`.
    const oldestHeld = recent[recent.length - 1]!.createdAt;
    const retryAt = new Date(new Date(oldestHeld).getTime() + PLAN_REGEN_WINDOW_MS);
    return {
      error: denialMessage(source, retryAt),
      code: "rate_limited" as const,
      retryAfter: retryAt.toISOString(),
    };
  });
}
