import { Hono } from "hono";
import { z } from "zod";
import { type AuthEnv } from "../middleware/auth.js";
import { buildPathContext, type PathContext } from "../lib/path-context.js";
import { buildPathCandidates, type PathCandidate, type PathStepKind } from "../lib/path-candidates.js";
import { stepIsMeasured, type SizedStep, type StepStatus } from "../lib/path-sizing.js";
import {
  generatePath,
  invalidatePath,
  markPathStep,
  pathFingerprint,
  readActivePath,
  storedPath,
  type PathGenerationReason,
  type PathStepMark,
  type StoredPath,
} from "../lib/path-generator.js";
import { buildPathReadiness, type PathReadiness } from "../services/retirement-readiness.js";
import {
  canMarkDone,
  isStageKey,
  matchDetailsMissing,
  unlockedGoals,
  type JourneyStage,
  type JourneyView,
  type StageKey,
  type StageStatus,
} from "../lib/journey-stages.js";
import { readFixedJourney, setStageMark } from "../lib/journey-state.js";
import { readSystemStored } from "../lib/financial-plan-store.js";
import { currentPhaseIndex, readPlanDocument, stageStarts } from "../lib/plan-document.js";
import { isProtectionItem } from "../lib/protection.js";
import { protectionFor, setProtectionDone } from "../lib/protection-state.js";

export const financialPathRoutes = new Hono<AuthEnv>();

export function pathSummary(
  ctx: PathContext,
  steps: SizedStep[],
  readiness: PathReadiness | null = null,
) {
  return {
    monthlyIncome: Math.round(ctx.monthlyIncome),
    // The STABLE typical-month figure, not the last 30 days, because the surplus
    // beside it is income minus that same figure. Off the 30-day window the
    // three of them did not add up: one household shipped income $19,583,
    // expenses $26,592 and a surplus of positive $5,470, and the page then
    // offered to put that $5,470 a month down the path.
    monthlyExpenses:
      ctx.stableMonthlyExpenses !== null ? Math.round(ctx.stableMonthlyExpenses) : null,
    monthlySurplus: ctx.monthlySurplus !== null ? Math.round(ctx.monthlySurplus) : null,
    totalCash: Math.round(ctx.cashTotal),
    totalInvested: Math.round(ctx.rothIraBalance + ctx.trad401kBalance + ctx.brokerageBalance),
    totalDebt: Math.round(ctx.debtAccounts.reduce((sum, a) => sum + a.balance, 0)),
    stepCount: steps.length,
    age: ctx.age,
    retirementAge: ctx.retirementAge,
    // False when the age above is our own default. Nothing should print it as
    // this person's target when they never named one.
    retirementAgeSet: ctx.retirementAgeSet,
    filingStatus: ctx.filingStatus,
    // Null whenever the simulation could not be run on what they have given us.
    // The page then says nothing about retirement rather than guessing at it.
    retirement: readiness
      ? {
          successRate: readiness.successRate,
          targetSuccess: readiness.targetSuccess,
          verdict: readiness.verdict,
          retirementAge: readiness.retirementAge,
        }
      : null,
  };
}

/**
 * "You are here": the first step that is not finished and CAN be.
 *
 * The one definition, computed once on the server, because home and the path
 * page both render this and two computations of it would eventually disagree.
 * A step taken off the path is not in `steps` at all, so it cannot be it.
 *
 * A rate-shaped step is skipped. Its target is a monthly rate rather than a pot
 * to fill, so it can sit short for years, and the retirement gap can never read
 * complete at all: its target is by construction the smallest contribution that
 * clears the threshold, which is always more than is going in. Whichever of the
 * two the order put first therefore held this pointer forever, the path never
 * advanced past it, and because the page renders an instruction only on the
 * step you are standing on, every step below it was silent. The rate step still
 * shows its own instruction, and `isRateShaped` is why the two agree.
 *
 * With no milestone left the first UNFINISHED step takes it, rate step or not,
 * because a rate that is still short is still where the work is. Falling
 * straight to the last step put "You are here" on a card that is already ticked
 * done, under a hero counting steps that were finished.
 *
 * The last step is the fallback only when everything is genuinely complete.
 */
export function currentStepKey(steps: SizedStep[]): string {
  return (
    steps.find((s) => s.status !== 'complete' && !s.rateShaped)?.key ??
    steps.find((s) => s.status !== 'complete')?.key ??
    steps[steps.length - 1]?.key ??
    ''
  );
}

/**
 * The retirement verdict for this household, or null when we should not state
 * one.
 *
 * A simulation needs a birth date and a retirement age to have a horizon at all,
 * and the service needs something invested to project. Without any of the three
 * we return nothing rather than letting the engine's own defaults (age 40,
 * retire at 65) stand in for figures nobody gave us.
 */
async function readPathReadiness(
  ctx: PathContext,
  tenantId: string,
  userId: string,
): Promise<PathReadiness | null> {
  if (ctx.dateOfBirth === null || !ctx.retirementAgeSet) return null;
  // The ceiling on the solve: nobody saves more in a month than they earn in one.
  return buildPathReadiness(tenantId, userId, ctx.monthlyIncome);
}

/**
 * Whether this stored path still describes this household, and if not, what
 * changed it.
 *
 * Null means keep it. A path that reshuffled on anything less than these would
 * be a plan that moves under the person walking it.
 *
 * The reason is looked for in the most specific place first. A parked reason is
 * an act the user performed, and only whatever performed it could know: a goal
 * edit that leaves the ordering inputs identical, or a step ticked done, are
 * both invisible here. Failing that, a step appearing or disappearing says what
 * happened on its own.
 *
 * `inputs_changed` is the catch-all, and it is honestly named: the digest no
 * longer matches and we cannot say which input moved. Usually it is a figure
 * crossing a band. But a release that changes what the digest is TAKEN OVER
 * lands here too, and then nothing about the household changed at all, so
 * nothing downstream may tell the reader their figures did.
 */
function regenerationReason(
  stored: StoredPath,
  candidates: PathCandidate[],
  fingerprint: string,
): PathGenerationReason | null {
  if (stored.pendingReason) return stored.pendingReason;
  if (stored.inputsFingerprint === fingerprint) return null;

  const before = new Set(stored.steps.map((s) => s.key));
  const now = new Set(candidates.map((c) => c.key));
  const appeared = (prefix: string) => [...now].some((k) => k.startsWith(prefix) && !before.has(k));
  const vanished = (prefix: string) => [...before].some((k) => k.startsWith(prefix) && !now.has(k));

  if (appeared('debt:')) return 'debt_added';
  if (vanished('debt:')) return 'debt_cleared';
  if (appeared('goal:')) return 'goal_added';
  if (vanished('goal:')) return 'goal_removed';
  return 'inputs_changed';
}

/**
 * What a read of the path is computed from, before the stored order is applied:
 * the household, the simulation, the steps that apply, and the digest of the
 * inputs their ORDER turns on.
 *
 * Separate from the read so a request that both marks a step and answers with
 * the path builds this once. None of it is changed by a mark, so the same
 * object is correct on either side of one.
 */
async function pathInputs(tenantId: string, userId: string) {
  const ctx = await buildPathContext(tenantId, userId);
  const readiness = await readPathReadiness(ctx, tenantId, userId);
  const candidates = buildPathCandidates(ctx, readiness);
  return { ctx, readiness, candidates, fingerprint: pathFingerprint(ctx, candidates, readiness) };
}

/**
 * This person's path: the steps that apply to them, in the order that was
 * stored for them, sized against what they hold today.
 *
 * The ORDER is read back rather than recomputed. It was chosen once, by a model
 * over the validated candidate set, and a plan somebody is standing in the
 * middle of must not reshuffle because the model was asked a second time. This
 * read regenerates it only when `regenerationReason` names an event that
 * warrants it, and that is the only model call this endpoint ever makes.
 *
 * The FIGURES are recomputed every read. They have to be: a balance moves and a
 * finished step can reopen, so serving the stored numbers would freeze the page
 * against the household behind it.
 */
export async function readFinancialPath(
  tenantId: string,
  userId: string,
  inputs?: Awaited<ReturnType<typeof pathInputs>>,
) {
  const { ctx, readiness, candidates, fingerprint } =
    inputs ?? (await pathInputs(tenantId, userId));

  const stored = await readActivePath(tenantId);
  const stale = stored ? regenerationReason(stored, candidates, fingerprint) : null;

  const path =
    stored && !stale
      ? storedPath(candidates, ctx, stored)
      : await generatePath(tenantId, ctx, candidates, readiness, stale ?? 'no_active_path', stored);

  return { ctx, readiness, ...path };
}

/**
 * The journey as a reader that renders no pixels sees it: chat, and the plan
 * report. The same stages, figures and statuses the page shows, nothing else.
 */
export type PathView = Pick<JourneyView, 'stages' | 'currentStageKey' | 'rateSource'>;

/**
 * The fixed journey, for chat and the plan report. Never a model call: the
 * journey has none. Always an answer, since every household has the 8 stages.
 */
export async function readStoredPath(tenantId: string, userId: string): Promise<PathView> {
  const { view } = await readFixedJourney(tenantId, userId);
  return { stages: view.stages, currentStageKey: view.currentStageKey, rateSource: view.rateSource };
}

// ── The old wire shape, mapped from the stages ───────────────────────────────
//
// Old web bundles and iOS JS read `steps`, `offPath`, `currentStepId`,
// `summary`, `orderSource` and `updatedAt`. They keep working until they are
// gone, and read the new fields beside them once updated.

const LEGACY_KIND: Record<StageKey, PathStepKind> = {
  'starter-fund': 'buffer',
  'employer-match': 'match',
  'high-interest-debt': 'debt-free',
  'emergency-fund': 'emergency-fund',
  'invest-rate': 'savings-rate',
  'invest-multiple': 'independence',
  'low-interest-debt': 'debt-free',
  'financial-independence': 'independence',
};
const LEGACY_ICON: Record<StageKey, string> = {
  'starter-fund': 'shield',
  'employer-match': 'gift',
  'high-interest-debt': 'flame',
  'emergency-fund': 'piggy-bank',
  'invest-rate': 'percent',
  'invest-multiple': 'line-chart',
  'low-interest-debt': 'flame',
  'financial-independence': 'rocket',
};
const LEGACY_STATUS: Record<StageStatus, StepStatus> = {
  done: 'complete',
  current: 'in_progress',
  ongoing: 'in_progress',
  upcoming: 'not_started',
};

function legacyStep(stage: JourneyStage) {
  // Old clients print target and current as dollars, so a percent stage sends none.
  const dollars = stage.unit === 'usd';
  return {
    id: stage.key,
    order: stage.order,
    kind: LEGACY_KIND[stage.key],
    title: stage.title,
    subtitle: stage.subtitle ?? '',
    description: '',
    why: '',
    reason: '',
    icon: LEGACY_ICON[stage.key],
    status: LEGACY_STATUS[stage.status],
    progress: stage.progress ?? 0,
    current: dollars ? stage.current : null,
    target: dollars ? stage.target : null,
    monthlyFunding: 0,
    projectedDate: null,
    action: '',
    rateShaped: false,
    fact: '',
    notes: [] as string[],
    note: '',
  };
}

/** The wire shape: the new fields, and the old ones mapped from them. */
export function serializeFixedJourney(
  ctx: PathContext,
  view: JourneyView,
  updatedAt: Date,
  readiness: PathReadiness | null,
) {
  return {
    steps: view.stages.map(legacyStep),
    offPath: [] as Array<{ id: string; title: string; reason: string; byYou: boolean }>,
    currentStepId: view.currentStageKey,
    updatedAt: updatedAt.toISOString(),
    updatedReason: '',
    // Nothing chose this order: it is the same for everyone.
    orderSource: 'deterministic' as const,
    summary: { ...pathSummary(ctx, [], readiness), stepCount: view.stages.length },
    stages: view.stages,
    currentStageKey: view.currentStageKey,
    rateSource: view.rateSource,
    // Stage 2 asks for the employer match's numbers while one is unknown (spec §11).
    matchDetailsMissing: matchDetailsMissing(ctx),
  };
}

/**
 * When each stage the Default plan has not started yet starts, and with how
 * much (plan-document.ts stageStarts), from its current phase on read. Empty
 * with no plan, and on a read that fails: the journey never waits on it.
 */
async function planStarts(tenantId: string, view: JourneyView, goals: PathContext['goals']) {
  try {
    const phases = readPlanDocument(await readSystemStored(tenantId), view, null).doc.plan?.phases ?? [];
    const done = new Set<string>(view.stages.filter((s) => s.status === 'done').map((s) => s.key));
    const current = currentPhaseIndex(phases, {
      stageDone: (k) => done.has(k),
      goalReached: (key) => {
        const g = goals.find((x) => `goal:${x.id}` === key);
        return !g || g.currentAmount >= g.targetAmount;
      },
    });
    return stageStarts(phases, current);
  } catch (e) {
    console.error(`[financial-path] plan starts failed for ${tenantId}:`, e instanceof Error ? e.message : e);
    return {};
  }
}

async function journeyResponse(tenantId: string, userId: string) {
  const { ctx, view, updatedAt } = await readFixedJourney(tenantId, userId);
  const [readiness, protection, starts] = await Promise.all([
    readPathReadiness(ctx, tenantId, userId),
    protectionFor(tenantId, ctx),
    planStarts(tenantId, view, ctx.goals),
  ]);
  return {
    ...serializeFixedJourney(ctx, view, updatedAt, readiness),
    protection,
    // "Starts about Jun 2027, $600 a month" on a stage a later phase of the Default funds.
    planStarts: starts,
    // The goals the current stage holds (spec §5). Listed on that stage only.
    unlockedGoals: unlockedGoals(view, ctx.goals, new Date()).map((g) => ({
      id: g.id,
      name: g.name,
      monthlyContribution: g.monthlyContribution ?? null,
    })),
  };
}

// GET / — this person's journey: the 8 fixed stages, where they stand on each.
financialPathRoutes.get("/", async (c) => {
  const session = c.get("session");
  return c.json(await journeyResponse(session.tenantId, session.userId));
});

// The body of PATCH /steps/:key, shared by the live route and the v1
// `markAndReadPath`.
//
// On the live route (the fixed journey): `done` and `not_applicable` both tick
// a stage done, allowed on the current stage or an earlier one and never on
// stage 8. `pending` takes a tick away on any stage. `note` is ignored.
//
// The v1 meanings apply only to `markAndReadPath`: there `done` decides a step
// no figure measures, `not_applicable` takes the step off the path, and
// `pending` brings it back.
const markSchema = z.object({
  status: z.enum(['pending', 'done', 'not_applicable']),
  note: z.string().max(500).optional(),
});

/**
 * Whether this mark can change the SEQUENCE, and so is worth reopening it for.
 *
 * Only a step called done can: what is left to do has changed, so what should
 * come next may have too. But a tick on a step the figures measure changes
 * nothing at all, because `sizePath` reads those off the balances behind them
 * whatever was ticked, so reordering for one would buy the same sequence back
 * for the length and price of a model call.
 *
 * Taking a step off the path, and putting it back, are both left out for a
 * reason of their own: removing a step reorders nothing, and restoring one
 * restores a position that is already stored. A person tidying up which steps
 * apply to them would otherwise pay for every toggle.
 */
function markReopensTheOrder(
  mark: PathStepMark,
  key: string,
  { ctx, candidates }: Awaited<ReturnType<typeof pathInputs>>,
): boolean {
  if (mark !== 'done') return false;
  const candidate = candidates.find((c) => c.key === key);
  return candidate !== undefined && !stepIsMeasured(candidate, ctx);
}

/**
 * Record where this person stands on one step, and answer with the path as it
 * stands after it, including any regeneration the mark just triggered. One
 * round trip, so nothing renders a path that disagrees with the tick that was
 * just made.
 *
 * Null when no step on the active path carries that key.
 */
export async function markAndReadPath(
  tenantId: string,
  userId: string,
  key: string,
  mark: PathStepMark,
  note?: string,
) {
  // Built before the mark and reused by the read below. A mark changes nothing
  // this describes, and building it twice would run the retirement simulation
  // twice for one tick.
  const inputs = await pathInputs(tenantId, userId);

  if (!(await markPathStep(tenantId, key, mark, note))) return null;
  if (markReopensTheOrder(mark, key, inputs)) await invalidatePath(tenantId, 'step_completed');

  return readFinancialPath(tenantId, userId, inputs);
}

// On the fixed journey: `done` and `not_applicable` both tick the stage done,
// allowed on the current stage or an earlier one, never stage 8. `pending`
// takes a tick away on any stage. The answer is the journey after the mark.
financialPathRoutes.patch("/steps/:key", async (c) => {
  const session = c.get("session");
  const parsed = markSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request" }, 400);

  const key = c.req.param("key");
  if (!isStageKey(key)) return c.json({ error: "That step is not on your path" }, 404);

  const done = parsed.data.status !== 'pending';
  if (done) {
    const { view } = await readFixedJourney(session.tenantId, session.userId);
    if (!canMarkDone(view, key)) {
      return c.json({ error: "Only the stage you are on, or an earlier one, can be marked done" }, 400);
    }
  }
  await setStageMark(session.tenantId, key, done);
  return c.json(await journeyResponse(session.tenantId, session.userId));
});

const protectionSchema = z.object({ done: z.boolean() });

// Tick a Protection item, or take the tick away. The item is its bare name
// ('will'). The answer is the journey after the tick, as /steps/:key answers.
financialPathRoutes.patch("/protection/:item", async (c) => {
  const session = c.get("session");
  const parsed = protectionSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request" }, 400);

  const item = c.req.param("item");
  if (!isProtectionItem(item)) return c.json({ error: "Not a protection item" }, 404);

  await setProtectionDone(session.tenantId, item, parsed.data.done);
  return c.json(await journeyResponse(session.tenantId, session.userId));
});
