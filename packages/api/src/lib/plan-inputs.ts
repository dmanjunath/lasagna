import { readFixedJourney } from './journey-state.js';
import { activeGoals } from './action-keys.js';
import { protectionFor } from './protection-state.js';
import { matchDetailsMissing } from './journey-stages.js';
import { debtBehaviour } from './debt-accounts.js';
import { computeAccountFacts } from './facts.js';
import { buildPortfolioSection } from '../services/portfolio-section.js';
import { planDocumentView, type PlanInputsLive } from './plan-view.js';
import { asScenarioDocument, readPlanDocument, type ScenarioDocumentV3 } from './plan-document.js';
import { scenarioHeadline } from './scenario.js';
import { and, eq, gte, insights, isNull, or, sql, planObservations } from '@lasagna/core';
import { overlayItems, withOverlay } from './plan-overlay.js';
import { recentItems } from './plan-suggestions.js';
import { describeItems } from './suggestion-display.js';
import { db } from './db.js';
import { doneActionsSince } from './action-ttl.js';
import { actionSeeds, type ActionSeed } from './action-seeds.js';
import { readSystemStored } from './financial-plan-store.js';
import type { PathContext } from './path-context.js';
import type { JourneyView } from './journey-stages.js';

/** The step keys of the household's open actions (not done, not dismissed). */
async function readOpenActionKeys(tenantId: string): Promise<Set<string>> {
  const rows = await db
    .select({ key: insights.pathStepKey })
    .from(insights)
    .where(and(eq(insights.tenantId, tenantId), isNull(insights.dismissed), isNull(insights.actedOn)));
  return new Set(rows.flatMap((r) => (r.key ? [r.key] : [])));
}

/**
 * The seeds whose action was marked done or set aside within the done window
 * (action-seeds.ts): neither seeded again nor listed in What to do now.
 */
export async function readClosedSeeds(tenantId: string, now: Date = new Date()): Promise<Set<string>> {
  const since = doneActionsSince(now);
  const seed = sql<string | null>`${insights.metadata}->>'seed'`;
  const rows = await db
    .select({ seed })
    .from(insights)
    .where(and(eq(insights.tenantId, tenantId), sql`${seed} is not null`, or(gte(insights.actedOn, since), gte(insights.dismissed, since))));
  return new Set(rows.flatMap((r) => (r.seed ? [r.seed] : [])));
}

/** What the plan still needs from them (content design §1 row 2): the match details, and each card the check could not call. */
function dataGapsOf(ctx: PathContext): Pick<PlanInputsLive, 'matchMissing' | 'notSureCards'> {
  return {
    matchMissing: matchDetailsMissing(ctx),
    notSureCards: ctx.debtAccounts.filter((d) => d.carryStatus === 'not-sure' && debtBehaviour(d) === 'unknown-behaviour').map((d) => ({ id: d.id, name: d.name })),
  };
}

/**
 * The seeds the daily actions run writes from (action-seeds.ts): the
 * Default's latest version read against the owner's journey, as the page
 * reads it. Empty with no Default yet.
 */
export async function readActionSeeds(tenantId: string, fixed: { ctx: PathContext; view: JourneyView }, now: Date = new Date()): Promise<ActionSeed[]> {
  const [stored, goals, protection, closedSeeds] = await Promise.all([
    readSystemStored(tenantId),
    activeGoals(tenantId),
    protectionFor(tenantId, fixed.ctx),
    readClosedSeeds(tenantId, now),
  ]);
  if (!stored) return [];
  return actionSeeds(readPlanDocument(stored, fixed.view, null), {
    goals: fixed.ctx.goals,
    goalNames: new Map(goals.map((g) => [g.id, g.name])),
    journey: fixed.view,
    protection,
    ...dataGapsOf(fixed.ctx),
    closedSeeds,
    now,
  });
}

/**
 * Everything the plan document reads live (slice 7a), once per detail read.
 * Read-only, no model call. Net worth and the portfolio fail soft to null,
 * so a broken holdings read never breaks the scenario page.
 */
export async function readPlanInputs(tenantId: string, userId: string, now: Date = new Date()): Promise<PlanInputsLive> {
  // "Apply, then tell": the page reads the data as the plan was written on it, every pending suggestion
  // counted, whether or not the agent writes the next plan (a pending item exists only if it wrote one).
  const pending = await overlayItems(tenantId);
  // The guess lines read whatever an agent-written plan used, flag or not.
  const [live, suggestions] = await Promise.all([withOverlay(tenantId, pending, () => readLive(tenantId, userId, now)), recentSuggestions(tenantId, now)]);
  return { ...live, suggestions };
}

/** The suggestion items and observations of the last 90 days, with how each item reads, for the plan's guess lines. */
async function recentSuggestions(tenantId: string, now: Date): Promise<NonNullable<PlanInputsLive['suggestions']>> {
  const since = new Date(now.getTime() - 90 * 86_400_000);
  const [items, notes] = await Promise.all([
    recentItems(tenantId, since),
    db.select({ id: planObservations.id, type: planObservations.type, text: planObservations.text }).from(planObservations).where(and(eq(planObservations.tenantId, tenantId), gte(planObservations.createdAt, since))),
  ]);
  const display = await describeItems(tenantId, items);
  return { items: items.flatMap((i) => (display.has(i.id) ? [{ id: i.id, suggestionId: i.suggestionId, status: i.status, reason: i.reason, display: display.get(i.id)! }] : [])), notes };
}

async function readLive(tenantId: string, userId: string, now: Date): Promise<PlanInputsLive> {
  const [{ ctx, view }, goals] = await Promise.all([readFixedJourney(tenantId, userId), activeGoals(tenantId)]);
  const [protection, worth, portfolio, actionKeys, closedSeeds] = await Promise.all([
    protectionFor(tenantId, ctx),
    computeAccountFacts(tenantId).then((f) => f.netWorth).catch((e) => (console.error(`[Scenarios] Net worth failed for ${tenantId}:`, e instanceof Error ? e.message : e), null)),
    buildPortfolioSection(tenantId).catch((e) => (console.error(`[Scenarios] Portfolio failed for ${tenantId}:`, e instanceof Error ? e.message : e), null)),
    readOpenActionKeys(tenantId),
    readClosedSeeds(tenantId, now),
  ]);
  return {
    goals: ctx.goals,
    goalNames: new Map(goals.map((g) => [g.id, g.name])),
    debts: ctx.debtAccounts,
    takeHomeMonthly: ctx.takeHomeMonthlyIncome,
    takeHomeSource: ctx.takeHomeSource,
    rentalMonthly: ctx.rentalMonthlyIncome,
    spendingMonthly: ctx.stableMonthlyExpenses ?? ctx.monthlyExpenses,
    freeCashMonthly: ctx.netMonthlySavings,
    ...dataGapsOf(ctx),
    journey: view,
    protection,
    worth,
    portfolio,
    actionKeys,
    closedSeeds,
    matchPct: ctx.employerMatchPct,
    match: { limitPct: ctx.employerMatchLimitPct, contributionPct: ctx.workplaceContributionPct },
    now,
  };
}

/**
 * What the plan document computed when a version was written (content design
 * §3, `computed`, stored for history): where they stood, the goals, the risks
 * and the assumptions as of the write. The page still computes them live.
 * Null when the live read fails, which never fails the write.
 */
export async function computedAt(tenantId: string, userId: string, doc: ScenarioDocumentV3, now: Date = new Date()): Promise<Record<string, unknown> | null> {
  try {
    const live = await readPlanInputs(tenantId, userId, now);
    const view = planDocumentView(readPlanDocument(doc, live.journey, null), live, scenarioHeadline(asScenarioDocument(doc)).cautiousLastsToAge);
    if (!view) return null;
    return { asOf: now.toISOString(), stand: view.stand, goals: view.goals, risks: view.risks, assumptions: view.assumptions };
  } catch (e) {
    console.error(`[plan] computed part failed for ${tenantId}:`, e instanceof Error ? e.message : e);
    return null;
  }
}
