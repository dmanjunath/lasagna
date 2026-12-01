import { and, asc, eq, users } from '@lasagna/core';
import { db } from './db.js';
import { getModel, getModelSlug } from '../agent/index.js';
import { llmGenerateText } from './llm.js';
import { buildAliasMap, descrubObject, scrub } from './pii-scrubber.js';
import { isTenantDisabled } from './billing.js';
import { readFixedJourney } from './journey-state.js';
import { buildPathReadiness } from '../services/retirement-readiness.js';
import { protectionFor } from './protection-state.js';
import { fingerprintHolds, legacyPlanFingerprint, planDueDay, planFingerprint, planIsDue, planIsStale, planWaitingOn, type PlanAnswerV3 } from './financial-plan.js';
import { PLAN_AGENT_ADDENDUM, PLAN_SYSTEM_PROMPT, buildPlanPayload, planCheckContext, readPlanAnswerV3, type PlanReadContext } from './financial-plan-prompt.js';
import { env } from './env.js';
import { clarityRewriter, reportClarity, withClarity } from './plan-clarity.js';
import { runPlanAgent } from './plan-agent.js';
import { RunState } from './plan-agent-refs.js';
import { agentReader, recordAgentExtras } from './plan-agent-answer.js';
import { overlayItems, suggestionsMode, withOverlay, type OverlayItem } from './plan-overlay.js';
import { basisChangedFor, itemsForBasisCheck } from './plan-suggestions.js';
import { createPlanWriterTools, type PlanToolsContext } from '../agent/tools/plan-writer/index.js';
import type { LlmSource } from './activity.js';
import { claimPlanAttempt, readSystemLatest, recordPlanOutcome, saveSystemPlan } from './financial-plan-store.js';
import { phasedRetirementMonthly, retirementMonthly, systemRetirementPart } from './scenario-retirement.js';
import { planChanges } from './plan-changes.js';
import { currentPhaseIndex, phaseStateOf, readPlanDocument, storedPlanPart, type ScenarioDocumentV3 } from './plan-document.js';
import { computedAt } from './plan-inputs.js';
import type { ProjectedPhase } from './phase-projector.js';
import type { VersionReason } from './scenario-store.js';
import { purposeTitles } from './scenario-view.js';
import { activeGoals } from './action-keys.js';

/**
 * Writes the household's system financial plan (spec §3). One frontier call,
 * no tools: everything the read tools would fetch (the retirement verdict, the
 * debts, spending and the surplus) is already in the payload. On an answer that
 * fails the check the model is shown why and asked once more. A second failure,
 * or a failed call, keeps the plan that was there.
 */

// One plan per household a month, read every day by the actions: the place in
// the app most worth spending on quality, as journey-v2.ts says of the journey.
const LEVEL = 'frontier' as const;

// Empty, deliberately: the payload carries no name (buildPlanPayload, whose one
// free text, the employer match description, is scrubbed before it), and
// scrubbing a JSON payload of bare figures can corrupt it (journey-v2.ts
// proposeJourney explains the 4-digit mask collision).
const NO_ALIASES = { forward: new Map<string, string>(), reverse: new Map<string, string>() };

type Messages = NonNullable<Parameters<typeof llmGenerateText>[1]['messages']>;

interface ProposeOptions<T> {
  system: string;
  source: LlmSource;
  /** `run`: the agent's run (absent on the one-shot path): the figures its tools returned, which a figure in its words may come from, and its refs. */
  read: (text: string, run?: RunState) => { answer: T } | { error: string } | Promise<{ answer: T } | { error: string }>;
  /** What the agent writer's tools read from. Used only with PLAN_WRITER_AGENT on. */
  agent?: { tools: PlanToolsContext; scenario?: boolean };
}

/**
 * The answer for this payload, or null when the model could not produce one
 * that passes the check. The caller passes its prompt, metering source and
 * reader: the system plan's (writeSystemPlanIfDue) or a scenario's
 * (lib/scenario-writer.ts). With PLAN_WRITER_AGENT on, the same prompt plus
 * the agent addendum runs as a tool-using agent (lib/plan-agent.ts) and the
 * answer goes through the same reader.
 */
export async function proposePlan<T>(
  tenantId: string,
  payload: unknown,
  opts: ProposeOptions<T>,
): Promise<{ answer: T; model: string; run?: RunState } | null> {
  const { system, source } = opts;
  // The single clarity pass on the first answer that passes (lib/plan-clarity.ts): never a loop.
  const read = withClarity(opts.read, { rewrite: clarityRewriter(tenantId, source), onDone: (r) => reportClarity(tenantId, source, r) });
  if (env.PLAN_WRITER_AGENT && opts.agent) {
    const run = new RunState();
    return runPlanAgent<T>({
      tenantId,
      source,
      system: `${system}\n\n${PLAN_AGENT_ADDENDUM}`,
      payload,
      tools: createPlanWriterTools(opts.agent.tools, { scenario: opts.agent.scenario }),
      read: (text, r) => read(text, r),
      prefetch: PLAN_BASE_READS,
      aliasMap: await buildAliasMap(tenantId),
      run,
    });
  }
  const messages: Messages = [{ role: 'user', content: JSON.stringify(payload) }];
  for (let attempt = 1; attempt <= 2; attempt++) {
    let text: string;
    try {
      ({ text } = await llmGenerateText(
        { tenantId, source, aliasMap: NO_ALIASES, descrubOutput: false },
        {
          model: getModel(LEVEL),
          system,
          // A copy: the retry below adds to the list, and each call is sent what it was sent.
          messages: [...messages],
          temperature: 0,
          // A summary, up to 5 phases of allocations and up to 8 steps. Headroom
          // costs nothing unless used, and a cut-off answer costs the whole call.
          maxOutputTokens: 8000,
        },
      ));
    } catch (e) {
      console.error(`[${source}] generation failed for ${tenantId}:`, e instanceof Error ? e.message : e);
      return null;
    }
    const result = await read(text);
    if ('answer' in result) return { answer: result.answer, model: getModelSlug(LEVEL) };
    console.warn(`[${source}] answer ${attempt} for ${tenantId} failed the check: ${result.error}`);
    messages.push(
      { role: 'assistant', content: text },
      { role: 'user', content: `That answer cannot be used. ${result.error} Answer again with the whole plan as one JSON object, every piece of text at most 4 sentences.` },
    );
  }
  return null;
}

/** The check's context with the agent's tool figures added to the figures a dollar amount may come from. */
export function withFigures<C extends PlanReadContext>(check: C, figures?: ReadonlySet<number>): C {
  return figures && figures.size > 0 ? { ...check, grounding: new Set([...check.grounding, ...figures]) } : check;
}

/** The reads every agent write starts from (sent in its first message): what a suggestion is most often found in. */
export const PLAN_BASE_READS = ['list_categories', 'get_accounts_basis', 'get_debts_with_payoff', 'get_properties', 'transactions_worth_a_look'] as const;

export type PlanRunResult = 'written' | 'fresh' | 'skipped' | 'deferred' | 'taken' | 'failed';

/**
 * Write this household's plan if it is due (lib/financial-plan.ts planIsDue).
 * No household is claimed at or after `stopAt` (epoch ms): the daily run gives
 * plan writing its own time budget, and a household left unclaimed is still
 * due tomorrow. The plan belongs to the household. Its user is the owner.
 * Its "In retirement" part is rebuilt only when the simulation inputs moved
 * (lib/scenario-retirement.ts systemRetirementPart), otherwise carried over.
 * These writes are the daily run's, so they never spend the household's
 * scenario write limit (plan-regen-guard.ts).
 */
export async function writeSystemPlanIfDue(
  tenantId: string,
  stopAt: number = Infinity,
  now: Date = new Date(),
): Promise<PlanRunResult> {
  if (Date.now() >= stopAt) return 'deferred';
  if (await isTenantDisabled(tenantId)) return 'skipped';
  const owner = await db.query.users.findFirst({
    where: and(eq(users.tenantId, tenantId), eq(users.role, 'owner')),
    // The first owner, so a household with two never swaps the plan between them.
    orderBy: [asc(users.createdAt)],
    columns: { id: true },
  });
  if (!owner) return 'skipped';

  // With the agent on, the plan is read and written on the data with every
  // pending suggestion counted ("apply, then tell", lib/plan-overlay.ts), so a
  // No changes the basis it is compared against and makes it due.
  const agentOn = env.PLAN_WRITER_AGENT;
  const mode = suggestionsMode();
  const pending = agentOn ? await overlayItems(tenantId, mode) : [];
  const { ctx, view } = await withOverlay(tenantId, pending, () => readFixedJourney(tenantId, owner.id));
  if (planWaitingOn(ctx) !== null) return 'skipped';

  const fingerprint = planFingerprint(ctx);
  const legacyFingerprint = legacyPlanFingerprint(ctx, view);
  const latest = await readSystemLatest(tenantId);
  const previous = latest?.document ?? null;
  const stored = previous?.monthly ?? null;
  // The phase they are in, read as the page reads it: a phase that ended as
  // planned is no reason to write, one that no longer fits the journey is.
  const storedPlan = latest ? readPlanDocument(latest.stored, view, null).doc.plan : null;
  const phases = storedPlan?.phases ?? [];
  const inPhase = phases[currentPhaseIndex(phases, phaseStateOf(view.stages, ctx.goals, ctx.debtAccounts))];
  const stale = inPhase ? planIsStale(inPhase.allocations, view.currentStageKey) : false;
  // A Yes or a No since the plan was written that changes what it counts (7g decision 4).
  const used = storedPlan?.usedSuggestions ?? [];
  const decidedSince = agentOn && stored
    ? basisChangedFor(used, await itemsForBasisCheck(tenantId, used, new Date(stored.writtenAt)), new Date(stored.writtenAt), storedPlan?.suggestionsMode ?? mode)
    : false;
  if (!planIsDue({ stored, fingerprint, legacyFingerprint, stale: stale || decidedSince, now, dueDay: planDueDay(tenantId) })) return 'fresh';
  if (!(await claimPlanAttempt(tenantId, now))) return 'taken';

  // From the claim on, the attempt counts (owner decision 2026-11-26): one that
  // does not land for any reason, a thrown read included, adds a failure, which
  // spaces out the next claims (claimPlanAttempt), and one that lands clears
  // them. Recorded in a finally that never throws over the real error.
  let written = false;
  try {
    // Everything the plan is checked on, read on the data with these suggestions counted. Reads only.
    const basisOn = (items: readonly OverlayItem[]) =>
      withOverlay(tenantId, items, async () => {
        const { ctx, view } = await readFixedJourney(tenantId, owner.id);
        const readiness =
          ctx.dateOfBirth !== null && ctx.retirementAgeSet
            ? await buildPathReadiness(tenantId, owner.id, ctx.monthlyIncome)
            : null;
        const protection = await protectionFor(tenantId, ctx);
        // The match in their own words is the one free text in the payload, and the
        // call below sends with an empty alias map, so it is scrubbed here.
        const matchText = ctx.employerMatchText
          ? String(scrub(ctx.employerMatchText, await buildAliasMap(tenantId)))
          : ctx.employerMatchText;
        const payload = buildPlanPayload({ ctx: { ...ctx, employerMatchText: matchText }, view, readiness, protection, now });
        return { ctx, view, readiness, payload, check: planCheckContext(payload, readiness, ctx) };
      });
    const base = await basisOn(pending);
    const readAnswer = (text: string, check: PlanReadContext) => readPlanAnswerV3(text, check);
    const proposed = await proposePlan(tenantId, base.payload, {
      system: PLAN_SYSTEM_PROMPT,
      source: 'financial-plan',
      read: agentReader({ base, readAnswer }),
      agent: { tools: { tenantId, userId: owner.id, ctx: base.ctx, view: base.view, readiness: base.readiness, now } },
    });
    if (!proposed) return 'failed';
    const { read: { phases }, basis: counted } = proposed.answer;
    // The agent's tools showed it aliases ("Account 2"), so its words may carry one: put the names back.
    const aliasMap = proposed.run ? await buildAliasMap(tenantId) : null;
    const answer = aliasMap ? (descrubObject(proposed.answer.read.answer, aliasMap) as PlanAnswerV3) : proposed.answer.read.answer;
    const extras = aliasMap ? await recordAgentExtras(tenantId, proposed.answer, { aliasMap, mode, pending }) : null;
    const plan = storedPlanPart(answer, phases, {
      monthlyFreeCash: counted.payload.monthlyFreeCash,
      // The basis the plan was written on: tomorrow's check reads it with the same suggestions counted.
      fingerprint: planFingerprint(counted.ctx),
      model: proposed.model,
      writtenAt: now.toISOString(),
    });
    if (extras) Object.assign(plan, extras.plan);
    // Retirement saving time-weighted across the phases (content design §4),
    // against phase 1, which is what the simulation's saving already is.
    const horizon = ctx.age != null ? Math.max(0, (ctx.retirementAge - ctx.age) * 12) : 0;
    const spans = phases.map((p, i) => ({ startIndex: p.startIndex, endIndex: p.endIndex, allocations: answer.phases[i]!.allocations }));
    const phase1 = answer.phases[0]!.allocations;
    const savingDelta = phasedRetirementMonthly(spans, horizon) - retirementMonthly(phase1);
    // On the data: the retirement part may call a model, which never runs inside the overlay.
    const retirement = await systemRetirementPart(tenantId, owner.id, previous?.retirement ?? null, phase1, savingDelta);
    const document: ScenarioDocumentV3 = { schema: 3, plan, retirement, dives: null, computed: null };
    document.computed = await computedAt(tenantId, owner.id, document, now);
    const reason: VersionReason = !stored ? 'first' : stale || decidedSince || !fingerprintHolds(stored, fingerprint, legacyFingerprint) ? 'changed' : 'monthly';
    const goals = await activeGoals(tenantId);
    const changes = planChanges(latest ? latest.stored ?? latest.document : null, document, purposeTitles(new Map(goals.map((g) => [g.id, g.name])), view));
    const saved = await saveSystemPlan(tenantId, owner.id, document, reason, changes);
    if (extras && saved) await extras.logForVersion(saved.planId, saved.version);
    written = true;
    return 'written';
  } finally {
    await recordPlanOutcome(tenantId, written).catch((e: unknown) =>
      console.error(`[financial-plan] could not record the outcome for ${tenantId}:`, e instanceof Error ? e.message : e),
    );
  }
}
