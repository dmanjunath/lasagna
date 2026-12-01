import { and, desc, eq, ne, lt, sql, inArray, financialPlans, planVersions } from '@lasagna/core';
import { db } from './db.js';
import type { ScenarioDocument } from './scenario.js';
import { asScenarioDocument, type StoredDocument } from './plan-document.js';

/**
 * Financial scenarios in the database (spec §12): the identity row in
 * financial_plans and every version in plan_versions. No model call here
 * (lib/scenario-writer.ts). Every query is scoped by plan id, and the plan
 * ids come from readScenarioIdentity, which scopes by tenant and author.
 */

/** A write that has not finished in this long died with its process. Writes take under a minute. */
export const SCENARIO_WRITE_STALE_MS = 10 * 60 * 1000;

export type VersionReason = 'first' | 'feedback' | 'fork' | 'monthly' | 'changed' | 'migrated';

export interface ScenarioIdentity {
  id: string;
  tenantId: string;
  userId: string;
  title: string;
  scenario: string | null;
  source: 'system' | 'user';
  forkedFromPlanId: string | null;
  forkedFromVersion: number | null;
  /** The legacy assumptions column, read for migrated structured reports. */
  assumptions: string | null;
  /** The legacy document column, read only to heal a report with no version (scenario-read.ts). */
  document: string | null;
  updatedAt: Date;
}

export interface VersionRow {
  version: number;
  status: 'writing' | 'ready' | 'failed';
  /**
   * The row as every reader before schema 3 takes it: a schema 3 row's phase 1
   * as its monthly part (plan-document.ts asScenarioDocument). Null with no document.
   */
  document: ScenarioDocument | null;
  /** The document as stored (schema 2 or 3), for plan-document.ts readPlanDocument. */
  stored: unknown;
  reason: VersionReason;
  feedback: string | null;
  changes: string[];
  basePlanId: string | null;
  baseVersion: number | null;
  error: string | null;
  startedAt: Date | null;
  writtenAt: Date;
}

const identityColumns = {
  id: financialPlans.id,
  tenantId: financialPlans.tenantId,
  userId: financialPlans.userId,
  title: financialPlans.title,
  scenario: financialPlans.scenario,
  source: financialPlans.source,
  forkedFromPlanId: financialPlans.forkedFromPlanId,
  forkedFromVersion: financialPlans.forkedFromVersion,
  assumptions: financialPlans.assumptions,
  document: financialPlans.document,
  updatedAt: financialPlans.updatedAt,
  isSystem: financialPlans.isSystem,
};

/**
 * The household's system plan row: the 0043 partial unique index's predicate
 * (schema.ts), so the read uses that index. is_system, not source, decides it:
 * a row an older API inserted while 0046 deployed has source left at 'user'.
 */
const SYSTEM_ROW = and(eq(financialPlans.isSystem, true), eq(financialPlans.kind, 'financial'));

function toIdentity(row: ScenarioIdentity & { isSystem: boolean }): ScenarioIdentity {
  const { isSystem, ...rest } = row;
  return { ...rest, source: isSystem ? 'system' : rest.source };
}

/**
 * A scenario this person may see: the household's Default (any member), or
 * one of their own. `id` is a uuid or 'default'. Archived ones are gone.
 */
export async function readScenarioIdentity(tenantId: string, userId: string, id: string): Promise<ScenarioIdentity | null> {
  const where =
    id === 'default'
      ? and(eq(financialPlans.tenantId, tenantId), SYSTEM_ROW)
      : and(
          eq(financialPlans.id, id),
          eq(financialPlans.tenantId, tenantId),
          ne(financialPlans.status, 'archived'),
          sql`(${financialPlans.isSystem} OR ${financialPlans.userId} = ${userId})`,
        );
  const [row] = await db.select(identityColumns).from(financialPlans).where(where);
  return row ? toIdentity(row) : null;
}

/** A listed scenario: the identity without the legacy document, which the list (polled) never needs. */
export type ListedScenario = Omit<ScenarioIdentity, 'document'>;

/** This person's own scenarios, newest updated first (UX plan: no sort control). */
export async function listUserScenarios(tenantId: string, userId: string): Promise<ListedScenario[]> {
  const { document: _document, ...listColumns } = identityColumns;
  void _document;
  const rows = await db
    .select(listColumns)
    .from(financialPlans)
    .where(
      and(
        eq(financialPlans.tenantId, tenantId),
        eq(financialPlans.userId, userId),
        eq(financialPlans.source, 'user'),
        eq(financialPlans.isSystem, false),
        ne(financialPlans.status, 'archived'),
      ),
    )
    .orderBy(desc(financialPlans.updatedAt));
  return rows.map(({ isSystem, ...rest }) => ({ ...rest, source: isSystem ? 'system' : rest.source }));
}

/** The legacy document column of these plans, for the list's rare heal of a report with no version. */
export async function readLegacyDocuments(planIds: readonly string[]): Promise<Map<string, string | null>> {
  if (planIds.length === 0) return new Map();
  const rows = await db
    .select({ id: financialPlans.id, document: financialPlans.document })
    .from(financialPlans)
    .where(inArray(financialPlans.id, [...planIds]));
  return new Map(rows.map((r) => [r.id, r.document]));
}

function toVersionRow(r: typeof planVersions.$inferSelect): VersionRow {
  return {
    version: r.version,
    status: r.status,
    document: r.document ? asScenarioDocument(r.document) : null,
    stored: r.document ?? null,
    reason: r.reason as VersionReason,
    feedback: r.feedback,
    changes: r.changes ?? [],
    basePlanId: r.basePlanId,
    baseVersion: r.baseVersion,
    error: r.error,
    startedAt: r.startedAt,
    writtenAt: r.writtenAt,
  };
}

/** Every version, newest first, documents left out (the picker's list). */
export async function listVersions(planId: string): Promise<Omit<VersionRow, 'document' | 'stored'>[]> {
  const rows = await db
    .select({
      version: planVersions.version,
      status: planVersions.status,
      reason: planVersions.reason,
      feedback: planVersions.feedback,
      changes: planVersions.changes,
      basePlanId: planVersions.basePlanId,
      baseVersion: planVersions.baseVersion,
      error: planVersions.error,
      startedAt: planVersions.startedAt,
      writtenAt: planVersions.writtenAt,
    })
    .from(planVersions)
    .where(eq(planVersions.planId, planId))
    .orderBy(desc(planVersions.version));
  return rows.map((r) => ({ ...r, reason: r.reason as VersionReason, changes: r.changes ?? [] }));
}

export async function readVersion(planId: string, version: number): Promise<VersionRow | null> {
  const [r] = await db.select().from(planVersions).where(and(eq(planVersions.planId, planId), eq(planVersions.version, version)));
  return r ? toVersionRow(r) : null;
}

export async function readLatestReady(planId: string): Promise<VersionRow | null> {
  const [r] = await db
    .select()
    .from(planVersions)
    .where(and(eq(planVersions.planId, planId), eq(planVersions.status, 'ready')))
    .orderBy(desc(planVersions.version))
    .limit(1);
  return r ? toVersionRow(r) : null;
}

/** A transaction, for the callers that write a plan row and its version together. */
export type ScenarioTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The advisory lock every version insert takes, so two inserts never pick the same number. */
async function lockPlan(tx: ScenarioTx, planId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('plan-version'), hashtext(${planId}))`);
}

async function nextNumber(tx: ScenarioTx, planId: string): Promise<number> {
  const [row] = await tx
    .select({ max: sql<number | null>`max(${planVersions.version})` })
    .from(planVersions)
    .where(eq(planVersions.planId, planId));
  return (row?.max ?? 0) + 1;
}

/**
 * Insert the next version as 'writing', or answer null when one is writing
 * already (one write at a time per scenario). Called BEFORE the usage limit is
 * claimed, so a refused write spends nothing. When the claim is then refused,
 * the caller removes the row again (discardWritingVersion).
 */
export async function beginVersion(
  planId: string,
  tenantId: string,
  v: { reason: VersionReason; feedback: string | null; basePlanId: string | null; baseVersion: number | null },
): Promise<{ version: number; startedAt: Date } | null> {
  return db.transaction(async (tx) => {
    await lockPlan(tx, planId);
    if (await isWriting(tx, planId)) return null;
    const version = await nextNumber(tx, planId);
    const startedAt = new Date();
    await tx.insert(planVersions).values({ planId, tenantId, version, status: 'writing', startedAt, ...v });
    return { version, startedAt };
  });
}

async function isWriting(tx: ScenarioTx, planId: string): Promise<boolean> {
  const [busy] = await tx
    .select({ version: planVersions.version })
    .from(planVersions)
    .where(and(eq(planVersions.planId, planId), eq(planVersions.status, 'writing')))
    .limit(1);
  return !!busy;
}

/**
 * The row of this version, and of the run that started it when `startedAt`
 * is given (the job carries it). A run that a restart replaced, or that the
 * stale convergence gave up on, then matches nothing.
 */
function thisRun(planId: string, version: number, startedAt?: Date) {
  return and(
    eq(planVersions.planId, planId),
    eq(planVersions.version, version),
    eq(planVersions.status, 'writing'),
    ...(startedAt ? [eq(planVersions.startedAt, startedAt)] : []),
  );
}

/** Remove a writing version nothing has run for yet (the usage limit refused it). */
export async function discardWritingVersion(planId: string, version: number): Promise<void> {
  await db
    .delete(planVersions)
    .where(and(eq(planVersions.planId, planId), eq(planVersions.version, version), eq(planVersions.status, 'writing')));
}

/**
 * A failed version goes back to writing for "Try again", with its inputs as
 * they were. Under the plan's version lock, and only while no version of the
 * plan is writing, so two retries racing restart it once. Null when it is not
 * failed (or another write runs). Its old error comes back, so a refused claim
 * can put it back as it was (revertRestart).
 */
export async function restartFailedVersion(planId: string, version: number): Promise<{ startedAt: Date; error: string | null } | null> {
  return db.transaction(async (tx) => {
    await lockPlan(tx, planId);
    if (await isWriting(tx, planId)) return null;
    const [row] = await tx
      .select({ error: planVersions.error })
      .from(planVersions)
      .where(and(eq(planVersions.planId, planId), eq(planVersions.version, version), eq(planVersions.status, 'failed')));
    if (!row) return null;
    const startedAt = new Date();
    await tx
      .update(planVersions)
      .set({ status: 'writing', startedAt, error: null })
      .where(and(eq(planVersions.planId, planId), eq(planVersions.version, version)));
    return { startedAt, error: row.error };
  });
}

/** Undo a restart nothing has run for yet (the usage limit refused it): failed again, with its old error. */
export async function revertRestart(planId: string, version: number, startedAt: Date, error: string | null): Promise<void> {
  await db.update(planVersions).set({ status: 'failed', error }).where(thisRun(planId, version, startedAt));
}

/** Land a writing version. False, and nothing written, when it is not this run's to land (converged as stale, or restarted). */
export async function finishVersion(
  planId: string,
  version: number,
  document: StoredDocument,
  changes: string[],
  startedAt?: Date,
): Promise<boolean> {
  const rows = await db
    .update(planVersions)
    .set({ status: 'ready', document: document as unknown as Record<string, unknown>, changes, error: null, writtenAt: new Date() })
    .where(thisRun(planId, version, startedAt))
    .returning({ version: planVersions.version });
  if (rows.length === 0) return false;
  await db.update(financialPlans).set({ updatedAt: new Date() }).where(eq(financialPlans.id, planId));
  return true;
}

export async function failVersion(planId: string, version: number, error: string, startedAt?: Date): Promise<void> {
  await db.update(planVersions).set({ status: 'failed', error }).where(thisRun(planId, version, startedAt));
}

/** A version written in one go (the Default's daily run): the next number, ready at once. */
export async function appendReadyVersion(
  planId: string,
  tenantId: string,
  document: StoredDocument,
  reason: VersionReason,
  changes: string[],
): Promise<number> {
  return db.transaction((tx) => insertReadyVersion(tx, planId, tenantId, document, reason, changes));
}

/** appendReadyVersion inside the caller's transaction, so a plan row and its version land together or not at all. */
export async function insertReadyVersion(
  tx: ScenarioTx,
  planId: string,
  tenantId: string,
  document: StoredDocument,
  reason: VersionReason,
  changes: string[],
): Promise<number> {
  await lockPlan(tx, planId);
  const version = await nextNumber(tx, planId);
  await tx.insert(planVersions).values({
    planId, tenantId, version, status: 'ready', document: document as unknown as Record<string, unknown>, reason, changes, writtenAt: new Date(),
  });
  return version;
}

/** Writes whose process died: failed, so the page offers Try again and the next write is not refused. One statement for any number of plans. */
export async function convergeStaleWriting(planIds: string | readonly string[], now: Date = new Date()): Promise<void> {
  const ids = typeof planIds === 'string' ? [planIds] : [...planIds];
  if (ids.length === 0) return;
  await db
    .update(planVersions)
    .set({ status: 'failed', error: 'stale' })
    .where(
      and(
        inArray(planVersions.planId, ids),
        eq(planVersions.status, 'writing'),
        lt(planVersions.startedAt, new Date(now.getTime() - SCENARIO_WRITE_STALE_MS)),
      ),
    );
}

/** Each plan's ready version count and its newest version, in one grouped read (the list). Plans with no version are absent. */
export async function versionSummaries(
  planIds: readonly string[],
): Promise<Map<string, { readyCount: number; readyVersions: number[]; latest: { version: number; status: VersionRow['status'] } }>> {
  if (planIds.length === 0) return new Map();
  const rows = await db
    .select({
      planId: planVersions.planId,
      readyCount: sql<number>`(count(*) filter (where ${planVersions.status} = 'ready'))::int`,
      // Newest first. A failed version can sit between two ready ones, so the numbers are listed, not implied by the count.
      readyVersions: sql<number[]>`coalesce(array_agg(${planVersions.version} order by ${planVersions.version} desc) filter (where ${planVersions.status} = 'ready'), '{}')::int[]`,
      version: sql<number>`max(${planVersions.version})::int`,
      status: sql<VersionRow['status']>`(array_agg(${planVersions.status} order by ${planVersions.version} desc))[1]`,
    })
    .from(planVersions)
    .where(inArray(planVersions.planId, [...planIds]))
    .groupBy(planVersions.planId);
  return new Map(rows.map((r) => [r.planId, { readyCount: r.readyCount, readyVersions: r.readyVersions, latest: { version: r.version, status: r.status } }]));
}

/** A new user scenario and its first version, writing. */
export async function createUserScenario(input: {
  tenantId: string;
  userId: string;
  scenario: string;
  title: string;
  forkedFrom: { planId: string; version: number };
  reason: 'first' | 'fork';
}): Promise<{ planId: string; version: number; startedAt: Date }> {
  const startedAt = new Date();
  return db.transaction(async (tx) => {
    const [plan] = await tx
      .insert(financialPlans)
      .values({
        tenantId: input.tenantId,
        userId: input.userId,
        kind: 'financial',
        source: 'user',
        isSystem: false,
        status: 'active',
        title: input.title,
        scenario: input.scenario,
        forkedFromPlanId: input.forkedFrom.planId,
        forkedFromVersion: input.forkedFrom.version,
      })
      .returning({ id: financialPlans.id });
    await tx.insert(planVersions).values({
      planId: plan!.id,
      tenantId: input.tenantId,
      version: 1,
      status: 'writing',
      reason: input.reason,
      basePlanId: input.forkedFrom.planId,
      baseVersion: input.forkedFrom.version,
      startedAt,
    });
    return { planId: plan!.id, version: 1, startedAt };
  });
}

/**
 * Retitle a scenario. With `onlyIfTitle`, only while its title is still that
 * one (the writer's title never replaces a rename made during the write).
 * False when nothing changed.
 */
export async function renameScenario(planId: string, title: string, onlyIfTitle?: string): Promise<boolean> {
  const rows = await db
    .update(financialPlans)
    .set({ title, updatedAt: new Date() })
    .where(and(eq(financialPlans.id, planId), ...(onlyIfTitle !== undefined ? [eq(financialPlans.title, onlyIfTitle)] : [])))
    .returning({ id: financialPlans.id });
  return rows.length > 0;
}

export async function archiveScenario(planId: string): Promise<void> {
  await db.update(financialPlans).set({ status: 'archived' }).where(eq(financialPlans.id, planId));
}

/**
 * Give a plan with no version its version 1 (reason 'migrated'), under the
 * plan's version lock, so a racing read or write never makes two. False when
 * it already has one. For rows an older API inserted while 0046 deployed.
 */
export async function insertFirstVersion(planId: string, tenantId: string, document: ScenarioDocument): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockPlan(tx, planId);
    const [any] = await tx.select({ version: planVersions.version }).from(planVersions).where(eq(planVersions.planId, planId)).limit(1);
    if (any) return false;
    await insertReadyVersion(tx, planId, tenantId, document, 'migrated', []);
    return true;
  });
}
