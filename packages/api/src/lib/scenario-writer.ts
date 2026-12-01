import { readFixedJourney } from './journey-state.js';
import { buildPathReadiness } from '../services/retirement-readiness.js';
import { resolveSimInputs } from '../services/resolve-sim-inputs.js';
import { protectionFor } from './protection-state.js';
import { buildAliasMap, descrubObject, scrub, scrubPersonWords } from './pii-scrubber.js';
import { planFingerprint, planWaitingOn } from './financial-plan.js';
import { buildPlanPayload, planCheckContext } from './financial-plan-prompt.js';
import { proposePlan } from './financial-plan-writer.js';
import { env } from './env.js';
import { agentReader, recordAgentExtras } from './plan-agent-answer.js';
import { overlayItems, suggestionsMode, withOverlay, type OverlayItem } from './plan-overlay.js';
import { readSystemDocument, readSystemStored } from './financial-plan-store.js';
import { SCENARIO_SYSTEM_PROMPT, buildScenarioPayload, readScenarioAnswer, startingPlanOf, type ScenarioAnswer } from './scenario-prompt.js';
import { buildRetirementPart, leavesOutOneTimePurchases, phasedRetirementMonthly, reusableRetirementPart, scenarioAssumptions } from './scenario-retirement.js';
import { documentParts, type ScenarioDocument } from './scenario.js';
import { planChanges } from './plan-changes.js';
import { readPlanDocument, storedPlanPart, type ScenarioDocumentV3 } from './plan-document.js';
import { computedAt } from './plan-inputs.js';
import type { ProjectedPhase } from './phase-projector.js';
import { failVersion, finishVersion, readScenarioIdentity, readVersion, renameScenario } from './scenario-store.js';
import { purposeTitles } from './scenario-view.js';
import { activeGoals } from './action-keys.js';
import { sendPushToUser } from './push.js';
import { parseAssumptions } from '../services/plan-grounding.js';

/**
 * One user scenario write (spec §12). The route answers 202 with the
 * version's writing row and hands the job to the worker request
 * (lib/scenario-launch.ts), so the write runs inside a request. One frontier
 * plan call (one retry on a failed check), then the retirement report engine on the
 * scenario's overrides (the strategy section's medium-tier draft and
 * frontier-tier verification), then the code-computed changes. Every way it
 * can fail lands in the row as 'failed', so the page's polling always ends.
 */

export interface ScenarioWriteJob {
  tenantId: string;
  userId: string;
  planId: string;
  version: number;
  /** The run this job is: the row's started_at when it was begun or restarted (ISO). */
  startedAt: string;
}

export async function runScenarioWrite(job: ScenarioWriteJob): Promise<'ready' | 'failed'> {
  const { tenantId, userId, planId, version } = job;
  const startedAt = new Date(job.startedAt);
  const [row, plan] = await Promise.all([readVersion(planId, version), readScenarioIdentity(tenantId, userId, planId)]);
  // Only the author's own scenario, and only this run of a version still
  // writing (a restart or the stale convergence may have moved it on).
  if (!row || row.status !== 'writing' || row.startedAt?.getTime() !== startedAt.getTime() || !plan || plan.source !== 'user') return 'failed';
  try {
    // With the agent on, the scenario is written on the data with every pending
    // suggestion counted, as the Default is (lib/plan-overlay.ts).
    const mode = suggestionsMode();
    const pending = env.PLAN_WRITER_AGENT ? await overlayItems(tenantId, mode) : [];
    const [defaultDoc, { ctx, view }] = await Promise.all([readSystemDocument(tenantId), withOverlay(tenantId, pending, () => readFixedJourney(tenantId, userId))]);
    if (!defaultDoc?.monthly || planWaitingOn(ctx) !== null) throw new Error('no-default');

    const base = row.basePlanId && row.baseVersion ? await readVersion(row.basePlanId, row.baseVersion) : null;
    const baseDoc: ScenarioDocument | null = base?.document ?? null;
    // The assumptions of the plan the base version belongs to: this one on
    // feedback, the forked one on a fork (a migrated report keeps them there).
    const basePlan = row.basePlanId && row.basePlanId !== plan.id ? await readScenarioIdentity(tenantId, userId, row.basePlanId) : plan;
    const legacyAssumptions = parseAssumptions(basePlan?.assumptions ?? null);
    const baseParts = baseDoc ? documentParts(baseDoc, legacyAssumptions) : null;
    // The plan it starts from, in phases (schema 3, or a schema 2 monthly part healed into one phase).
    const basePlan3 = base ? readPlanDocument(base.stored ?? base.document, view, legacyAssumptions).doc.plan : null;
    // A freeform report has no retirement part, so its plan's assumptions stand in.
    const startingAssumptions = baseParts?.retirement?.assumptions ?? (baseParts ? legacyAssumptions : null);

    const aliases = await buildAliasMap(tenantId);
    // The person's own words and the stored starting plan (kept descrubbed) are
    // scrubbed of names, addresses and account masks, except where a mask's
    // digits read as a year in a date or an amount (pii-scrubber.ts scrubPersonWords).
    const clean = (text: string) => String(scrub(text, aliases));
    const now = new Date();
    // Everything the scenario is checked on, with these suggestions counted. Reads only.
    const basisOn = (items: readonly OverlayItem[]) =>
      withOverlay(tenantId, items, async () => {
        const { ctx, view } = await readFixedJourney(tenantId, userId);
        const readiness = ctx.dateOfBirth !== null && ctx.retirementAgeSet ? await buildPathReadiness(tenantId, userId, ctx.monthlyIncome) : null;
        const protection = await protectionFor(tenantId, ctx);
        const unscrubbed = buildScenarioPayload(
          buildPlanPayload({ ctx: { ...ctx, employerMatchText: ctx.employerMatchText ? clean(ctx.employerMatchText) : ctx.employerMatchText }, view, readiness, protection, now }),
          {
            scenario: plan.scenario ?? plan.title,
            feedback: row.feedback,
            startingFrom: basePlan3 ? startingPlanOf(basePlan3, view.currentStageKey) : startingPlanOf(defaultDoc.monthly!, view.currentStageKey),
            startingAssumptions,
            currentRetirementAge: ctx.retirementAge,
          },
        );
        const payload = { ...unscrubbed, scenario: scrubPersonWords(unscrubbed.scenario, aliases) };
        return { ctx, view, readiness, payload, check: planCheckContext(payload, readiness, ctx, { newGoals: true }) };
      });
    const basis = await basisOn(pending);
    const { readiness, payload } = basis;
    const proposed = await proposePlan(tenantId, payload, {
      system: SCENARIO_SYSTEM_PROMPT,
      source: 'scenario',
      read: agentReader({ base: basis, readAnswer: (text, check) => readScenarioAnswer(text, check, ctx.age) }),
      agent: { tools: { tenantId, userId, ctx: basis.ctx, view: basis.view, readiness, now }, scenario: true },
    });
    if (!proposed) throw new Error('not-written');
    // The writer sent placeholders for names it was told: put them back.
    const answer = descrubObject(proposed.answer.read.answer, aliases) as ScenarioAnswer;
    const phases = proposed.answer.read.phases;
    const counted = proposed.answer.basis;
    const extras = proposed.run ? await recordAgentExtras(tenantId, proposed.answer, { aliasMap: aliases, mode, pending }) : null;
    const phase1 = answer.phases[0]!.allocations;
    const allAllocations = answer.phases.flatMap((p) => p.allocations);

    const [baseInputs, defaultStored] = await Promise.all([resolveSimInputs(tenantId, userId), readSystemStored(tenantId)]);
    // Retirement saving time-weighted across the phases (content design §4), up to the age this scenario retires at.
    // Only against a Default whose own retirement is time-weighted (schema 3): a schema 2 Default ran on today's
    // saving, so the scenario then runs on its phase 1 the same way, and no false gap appears between them.
    const defaultPhased = (defaultStored as { schema?: unknown } | null)?.schema === 3;
    const retireAge = answer.retirement?.retirementAge ?? startingAssumptions?.retirementAge ?? ctx.retirementAge;
    const horizon = ctx.age != null ? Math.max(0, (retireAge - ctx.age) * 12) : 0;
    const savingMonthly = phasedRetirementMonthly(
      phases.map((p, i) => ({ startIndex: p.startIndex, endIndex: p.endIndex, allocations: answer.phases[i]!.allocations })),
      horizon,
    );
    const assumptions = scenarioAssumptions(
      { allocations: phase1, retirement: answer.retirement, ...(defaultPhased ? { savingMonthly } : {}) },
      defaultDoc.monthly,
      baseInputs.monthlySavings,
      startingAssumptions,
    );
    const rename = version === 1 && answer.title ? answer.title : null;
    const title = rename ?? plan.title;
    // Part reuse (content design §4): the starting version's "In retirement" stands when it ran on the same
    // assumptions and the inputs have not moved, so feedback that leaves retirement alone makes no retirement call.
    const built =
      (await reusableRetirementPart(tenantId, userId, baseParts?.retirement ?? null, assumptions)) ??
      (await buildRetirementPart(tenantId, userId, assumptions, title, phase1));
    // The simulation is not told about lump sums, so say so when there is one.
    const purchase = leavesOutOneTimePurchases(allAllocations, [plan.scenario ?? plan.title, row.feedback ?? ''].join(' '));
    // A reused part says it again only when this version has a purchase too.
    const { leavesOutOneTimePurchases: _said, ...core } = built;
    void _said;
    const retirement = purchase ? { ...core, leavesOutOneTimePurchases: true } : core;

    const document: ScenarioDocumentV3 = {
      schema: 3,
      plan: {
        ...storedPlanPart(answer, phases, {
          monthlyFreeCash: counted.payload.monthlyFreeCash,
          fingerprint: planFingerprint(counted.ctx),
          model: proposed.model,
          writtenAt: now.toISOString(),
        }),
        ...(extras?.plan ?? {}),
      },
      retirement,
      dives: null,
      computed: null,
    };
    document.computed = await computedAt(tenantId, userId, document, now);
    const goals = await activeGoals(tenantId);
    const changes = planChanges(base ? base.stored ?? base.document : null, document, purposeTitles(new Map(goals.map((g) => [g.id, g.name])), view));
    // The row may have been converged as stale meanwhile: then it stays failed, and nothing is said.
    if (!(await finishVersion(planId, version, document, changes, startedAt))) return 'failed';
    if (extras) await extras.logForVersion(planId, version);
    // Only over the title this write read: a rename made meanwhile stands.
    if (rename) await renameScenario(planId, rename, plan.title);
    try {
      const push = await sendPushToUser(userId, { title: 'Your scenario is ready', body: title, path: `/scenarios/${planId}` });
      console.log(`[scenario] write ${planId} v${version} ready, push sent to ${push.sent} device(s)`);
    } catch (e) {
      console.error(`[scenario] push failed for ${planId}:`, e instanceof Error ? e.message : e);
    }
    return 'ready';
  } catch (e) {
    const message = e instanceof Error ? e.message : 'failed';
    console.error(`[scenario] write ${planId} v${version} failed:`, message);
    await failVersion(planId, version, message, startedAt).catch(() => {});
    return 'failed';
  }
}
