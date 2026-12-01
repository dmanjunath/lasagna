import { and, eq, sql, financialPlans, financialProfiles } from '@lasagna/core';
import { db } from './db.js';
import {
  PLAN_BACKOFF_AFTER_FAILURES,
  PLAN_DEBOUNCE_MS,
  PLAN_RETRY_BACKOFF_MS,
  storedPlanSchema,
  type StoredFinancialPlan,
} from './financial-plan.js';
import { insertFirstVersion, insertReadyVersion, readLatestReady, type VersionReason } from './scenario-store.js';
import type { ScenarioDocument } from './scenario.js';
import { asScenarioDocument, currentPhaseIndex, phaseStateOf, readPlanDocument, type StoredDocument } from './plan-document.js';
import { readFixedJourneyForTenant } from './journey-state.js';

/**
 * The system financial plan (spec §3), the Default scenario (spec §12): its
 * identity row, its versions (through lib/scenario-store.ts), and the marker
 * that lets one run at a time write it. No model call here: that is
 * financial-plan-writer.ts.
 */

export const SYSTEM_PLAN_TITLE = 'Default scenario';

// The partial unique index's predicate, said the same way (schema.ts), so the
// upsert's ON CONFLICT can infer that index.
const ONE_SYSTEM_PLAN = sql`"is_system" AND "kind" = 'financial'`;

/**
 * The Default's latest ready monthly part (spec §12), or null: the phase the
 * household is in now (content design §2), so the Debt page's suggested extra
 * and old clients never act on a phase that is over. The owner's journey is
 * read only for a plan with more than one phase.
 */
export async function readSystemPlan(tenantId: string): Promise<StoredFinancialPlan | null> {
  const latest = await readSystemLatest(tenantId);
  if (!latest) return null;
  // Any stage will do here: it only names a schema 2 row's one healed phase.
  const phases = readPlanDocument(latest.stored, { currentStageKey: 'starter-fund' }, null).doc.plan?.phases ?? [];
  if (phases.length < 2) return latest.document.monthly;
  const fixed = await readFixedJourneyForTenant(tenantId);
  if (!fixed) return latest.document.monthly;
  return asScenarioDocument(latest.stored, currentPhaseIndex(phases, phaseStateOf(fixed.view.stages, fixed.ctx.goals, fixed.ctx.debtAccounts))).monthly;
}

/** The Default's latest ready version as stored (schema 2 or 3), for plan-document.ts readPlanDocument. Null with none. */
export async function readSystemStored(tenantId: string): Promise<unknown> {
  const [row] = await db
    .select({ id: financialPlans.id })
    .from(financialPlans)
    .where(and(eq(financialPlans.tenantId, tenantId), eq(financialPlans.isSystem, true), eq(financialPlans.kind, 'financial')));
  if (!row) return null;
  return (await readLatestReady(row.id))?.stored ?? null;
}

/**
 * The Default's latest ready version document, or null. A system row with no
 * version at all (an older API wrote it while migration 0046 deployed) is read
 * from its document column, as before 0046, and given that as its version 1.
 */
export async function readSystemDocument(tenantId: string): Promise<ScenarioDocument | null> {
  return (await readSystemLatest(tenantId))?.document ?? null;
}

/** `readSystemDocument` with the row as stored beside it. */
export async function readSystemLatest(tenantId: string): Promise<{ document: ScenarioDocument; stored: unknown } | null> {
  const [row] = await db
    .select({ id: financialPlans.id, document: financialPlans.document })
    .from(financialPlans)
    // The 0043 unique index's predicate, so the read uses it.
    .where(and(eq(financialPlans.tenantId, tenantId), eq(financialPlans.isSystem, true), eq(financialPlans.kind, 'financial')));
  if (!row) return null;
  const latest = await readLatestReady(row.id);
  if (latest?.document) return { document: latest.document, stored: latest.stored };
  if (latest) return null;
  const monthly = parseStoredPlan(row.document);
  if (!monthly) return null;
  const document: ScenarioDocument = { schema: 2, monthly, retirement: null };
  // Writes nothing when the row already has a version (none ready): the column
  // still holds the latest monthly part, since saveSystemPlan writes it too.
  await insertFirstVersion(row.id, tenantId, document);
  return { document, stored: document };
}

function parseStoredPlan(text: string | null): StoredFinancialPlan | null {
  if (!text) return null;
  try {
    const parsed = storedPlanSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Store a new version of the household's Default scenario. `userId` is the
 * owner. The identity row is upserted in place (one per household). Its
 * `document` column still gets the monthly part, so an API rolled back to
 * before scenarios reads the latest plan, not the one from the migration.
 */
export async function saveSystemPlan(
  tenantId: string,
  userId: string,
  version: StoredDocument,
  reason: VersionReason,
  changes: string[],
): Promise<{ planId: string; version: number }> {
  // Phase 1 of a schema 3 document (the compat adapter).
  const monthly = asScenarioDocument(version).monthly;
  const document = monthly ? JSON.stringify(monthly) : null;
  // One transaction: the row and its version land together or not at all.
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(financialPlans)
      .values({ tenantId, userId, kind: 'financial', isSystem: true, source: 'system', title: SYSTEM_PLAN_TITLE, status: 'active', document })
      .onConflictDoUpdate({
        target: financialPlans.tenantId,
        targetWhere: ONE_SYSTEM_PLAN,
        set: { userId, source: 'system', title: SYSTEM_PLAN_TITLE, status: 'active', document, updatedAt: new Date() },
      })
      .returning({ id: financialPlans.id });
    return { planId: row!.id, version: await insertReadyVersion(tx, row!.id, tenantId, version, reason, changes) };
  });
}

/**
 * Take this household's plan write, or answer false because a run took it too
 * recently. One statement: two runs cannot both win. Stamped before the model
 * call, so a write that fails is not tried again within the same day's run.
 * How recently depends on the failures in a row (owner decision 2026-11-26):
 * a day after a success or one failure, so the next daily run retries, and 3
 * days once PLAN_BACKOFF_AFTER_FAILURES have failed.
 */
export async function claimPlanAttempt(tenantId: string, now: Date): Promise<boolean> {
  // Cast: inside a CASE the two parameters would otherwise resolve to text,
  // which Postgres will not compare with a timestamptz.
  const dayBefore = new Date(now.getTime() - PLAN_DEBOUNCE_MS).toISOString();
  const backoffBefore = new Date(now.getTime() - PLAN_RETRY_BACKOFF_MS).toISOString();
  const rows = await db
    .insert(financialProfiles)
    .values({ tenantId, financialPlanAttemptedAt: now })
    .onConflictDoUpdate({
      target: financialProfiles.tenantId,
      set: { financialPlanAttemptedAt: now },
      setWhere: sql`${financialProfiles.financialPlanAttemptedAt} IS NULL OR ${financialProfiles.financialPlanAttemptedAt} < CASE
        WHEN ${financialProfiles.financialPlanFailures} >= ${PLAN_BACKOFF_AFTER_FAILURES} THEN ${backoffBefore}::timestamptz
        ELSE ${dayBefore}::timestamptz END`,
    })
    .returning({ id: financialProfiles.id });
  return rows.length > 0;
}

/**
 * After a claimed attempt: a write that landed clears the failure count, one
 * that did not adds one. The claim always leaves a profile row, so this
 * updates in place.
 */
export async function recordPlanOutcome(tenantId: string, written: boolean): Promise<void> {
  await db
    .update(financialProfiles)
    .set({ financialPlanFailures: written ? 0 : sql`${financialProfiles.financialPlanFailures} + 1` })
    .where(eq(financialProfiles.tenantId, tenantId));
}

/** The household's failed plan writes in a row. 0 with no profile row. */
export async function readPlanFailures(tenantId: string): Promise<number> {
  const [row] = await db
    .select({ failures: financialProfiles.financialPlanFailures })
    .from(financialProfiles)
    .where(eq(financialProfiles.tenantId, tenantId));
  return row?.failures ?? 0;
}
