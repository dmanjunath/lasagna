import { createHash } from 'node:crypto';
import { and, eq, sql, journeyState, users } from '@lasagna/core';
import { db } from './db.js';
import { buildPathContext, type PathContext } from './path-context.js';
import { resolveSimInputs } from '../services/resolve-sim-inputs.js';
import { solveSavingsRatePct } from '../services/retirement-readiness.js';
import type { SimInputs } from '../services/retirement-sim.js';
import {
  DEFAULT_INVEST_RATE_PCT,
  evaluateJourney,
  type JourneyView,
  type StageKey,
  type StageMarks,
} from './journey-stages.js';

/** What is stored per household for the fixed journey. */
export interface JourneyStateRow {
  marks: StageMarks;
  investRatePct: number | null;
  investRateFingerprint: string | null;
  updatedAt: Date | null;
}

export async function readJourneyState(tenantId: string): Promise<JourneyStateRow> {
  const row = await db.query.journeyState.findFirst({ where: eq(journeyState.tenantId, tenantId) });
  return {
    marks: (row?.marks ?? {}) as StageMarks,
    investRatePct: row?.investRatePct ?? null,
    investRateFingerprint: row?.investRateFingerprint ?? null,
    updatedAt: row?.updatedAt ?? null,
  };
}

/** Tick a stage done, or take the tick away. Other stages' marks are untouched. */
export async function setStageMark(tenantId: string, key: StageKey, done: boolean): Promise<void> {
  if (done) {
    const entry = { [key]: { markedAt: new Date().toISOString() } };
    await db
      .insert(journeyState)
      .values({ tenantId, marks: entry })
      .onConflictDoUpdate({
        target: journeyState.tenantId,
        set: { marks: sql`${journeyState.marks} || ${JSON.stringify(entry)}::jsonb`, updatedAt: new Date() },
      });
    return;
  }
  await db
    .update(journeyState)
    .set({ marks: sql`${journeyState.marks} - ${key}::text`, updatedAt: new Date() })
    .where(eq(journeyState.tenantId, tenantId));
}

/** The digest stage 5's answer is cached against: the resolved sim inputs, the income it is a share of, and the match on top. */
export function investRateFingerprint(inputs: SimInputs, monthlyIncome: number, matchPct: number): string {
  return createHash('sha256')
    .update(`${JSON.stringify(inputs)}|${Math.round(monthlyIncome)}|${matchPct}`)
    .digest('hex');
}

/**
 * Stage 5's X. The default when the simulation has no horizon (no birth date or
 * no retirement age of their own) or no income to take a share of. Otherwise
 * solved on the real simulation, and solved again only when the inputs digest
 * changes. Unreachable even at 100% of income: the default, cached the same way.
 */
export async function resolveInvestRate(
  tenantId: string,
  userId: string,
  ctx: PathContext,
  state: JourneyStateRow,
): Promise<number> {
  if (ctx.dateOfBirth === null || !ctx.retirementAgeSet || !(ctx.monthlyIncome > 0)) {
    return DEFAULT_INVEST_RATE_PCT;
  }
  const inputs = await resolveSimInputs(tenantId, userId);
  const matchPct = ctx.employerMatchPct ?? 0;
  const fingerprint = investRateFingerprint(inputs, ctx.monthlyIncome, matchPct);
  if (state.investRateFingerprint === fingerprint && state.investRatePct != null) return state.investRatePct;

  const { pct } = solveSavingsRatePct(inputs, ctx.monthlyIncome, matchPct);
  const investRatePct = pct ?? DEFAULT_INVEST_RATE_PCT;
  await db
    .insert(journeyState)
    .values({ tenantId, investRatePct, investRateFingerprint: fingerprint })
    .onConflictDoUpdate({
      target: journeyState.tenantId,
      set: { investRatePct, investRateFingerprint: fingerprint, updatedAt: new Date() },
    });
  return investRatePct;
}

/**
 * The fixed journey for one user of a household, as every reader sees it: the
 * page, chat, the plan report and the actions engine. No model call. The only
 * write is the stage 5 cache row, and only when its inputs changed.
 */
export async function readFixedJourney(
  tenantId: string,
  userId: string,
): Promise<{ ctx: PathContext; view: JourneyView; updatedAt: Date }> {
  const [ctx, state] = await Promise.all([buildPathContext(tenantId, userId), readJourneyState(tenantId)]);
  const investRatePct = await resolveInvestRate(tenantId, userId, ctx, state);
  return {
    ctx,
    view: evaluateJourney({ ctx, marks: state.marks, investRatePct }),
    updatedAt: state.updatedAt ?? new Date(),
  };
}

/** The journey of the household's owner, for the session-less daily run. Null with no owner. */
export async function readJourneyForTenant(tenantId: string): Promise<JourneyView | null> {
  return (await readFixedJourneyForTenant(tenantId))?.view ?? null;
}

/** The owner's fixed journey and the context it was read from, for a session-less reader. Null with no owner. */
export async function readFixedJourneyForTenant(tenantId: string): Promise<{ ctx: PathContext; view: JourneyView; userId: string } | null> {
  const owner = await db.query.users.findFirst({
    where: and(eq(users.tenantId, tenantId), eq(users.role, 'owner')),
    columns: { id: true },
  });
  if (!owner) return null;
  const { ctx, view } = await readFixedJourney(tenantId, owner.id);
  return { ctx, view, userId: owner.id };
}
