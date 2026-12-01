import { planView, type PlanGroup } from './financial-plan.js';
import { MAX_NOW_STEPS, templatedNowSteps } from './plan-computed.js';
import { currentPhaseIndex, phaseStateOf, type DeepDive, type NowStep, type PlanDocumentRead, type PlanPart } from './plan-document.js';
import { DIVE_PREFIX, GOAL_PREFIX, actionKeyRank } from './action-keys.js';
import type { PlanInputsLive } from './plan-view.js';

/**
 * The plan's actions from code seeds (content design §2). The daily actions
 * model writes one action per seed, and code writes any it leaves out
 * (insights-engine.ts). The page's "What to do now" is the same list
 * (`currentNowSteps`), so every step it shows is a seed by construction. Pure.
 */

/** What the seeds read live. `closedSeeds` are the seed ids whose action was done or set aside lately. */
export type SeedInputs = Pick<PlanInputsLive, 'goals' | 'goalNames' | 'journey' | 'protection' | 'matchMissing' | 'notSureCards' | 'now'> & {
  closedSeeds?: ReadonlySet<string>;
};

export interface ActionSeed {
  /** The step's own key, unique on the page: what the row stores as `metadata.seed`. */
  id: string;
  /** The action's `pathStepKey` (lib/action-keys.ts). Two seeds may share one. */
  key: string;
  title: string;
  detail: string;
  amountMonthly: number | null;
  account: string | null;
  /** Its place in the current phase (`actionKeyRank`), before every other action. */
  rank: number;
}

/** A phase's split as groups, the way the page draws it (planView). */
export function phaseGroups(allocations: PlanPart['phases'][number]['allocations'], freeCash: number, live: Pick<SeedInputs, 'goalNames' | 'journey'>): ReturnType<typeof planView> {
  return planView({ version: 1, summary: '', allocations, timeline: [], monthlyFreeCash: freeCash, fingerprint: '', model: '', writtenAt: '' }, live.goalNames, live.journey);
}

/**
 * What to do now, for the phase they are in: the model's own steps while
 * phase 1 is current (it wrote them for phase 1), else steps templated from
 * the current phase's split. A step for a stage now done, a protection item
 * now ticked or a goal now gone is left out. Then today's data gaps, then the
 * deep dives' recommendations for now or this phase. A closed seed is left out.
 */
export function currentNowSteps(input: {
  plan: PlanPart | null;
  current: number;
  groups: readonly PlanGroup[];
  dives: readonly DeepDive[];
  live: SeedInputs;
}): NowStep[] {
  const { plan, current, live } = input;
  if (!plan) return [];
  const done = new Set<string>(live.journey.stages.filter((s) => s.status === 'done').map((s) => s.key));
  for (const p of live.protection) if (p.done) done.add(p.key);
  const open = (purpose: string) =>
    !done.has(purpose) && (!purpose.startsWith(GOAL_PREFIX) || live.goalNames.has(purpose.slice(GOAL_PREFIX.length)));
  const own = current === 0 && plan.nowSteps.length > 0
    ? plan.nowSteps.filter((s) => open(s.purpose))
    : templatedNowSteps({ groups: input.groups.filter((g) => open(g.purpose)), protection: live.protection, matchMissing: false, notSureCards: [] });
  const gaps = templatedNowSteps({ groups: [], protection: [], matchMissing: live.matchMissing, notSureCards: live.notSureCards });
  const phaseKey = plan.phases[current]?.key;
  const dives: NowStep[] = input.dives.flatMap((d) =>
    d.recommendations.flatMap((r, i) =>
      r.when === 'now' || (phaseKey !== undefined && r.when === phaseKey)
        ? [{ key: `${DIVE_PREFIX}${d.kind}:${i}`, purpose: `${DIVE_PREFIX}${d.kind}`, title: r.title, detail: r.detail, amountMonthly: null, source: 'dive' as const }]
        : [],
    ),
  );
  const seen = new Set<string>();
  return [...own, ...gaps, ...dives]
    .filter((s) => !live.closedSeeds?.has(s.key) && !seen.has(s.key) && seen.add(s.key))
    .slice(0, MAX_NOW_STEPS);
}

/** The seeds the actions are written from: the current phase's steps, each with its key, account and rank. */
export function actionSeeds(read: PlanDocumentRead, live: SeedInputs): ActionSeed[] {
  if (read.legacyHtml !== null) return [];
  const plan = read.doc.plan;
  if (!plan) return [];
  const current = currentPhaseIndex(plan.phases, phaseStateOf(live.journey.stages, live.goals));
  const phase = plan.phases[current];
  const groups = phase ? phaseGroups(phase.allocations, phase.freeCash, live).groups : [];
  const steps = currentNowSteps({ plan, current, groups, dives: read.doc.dives?.items ?? [], live });
  const order = steps.map((s) => s.purpose);
  return steps.map((s) => {
    const accounts = [...new Set(groups.find((g) => g.purpose === s.purpose)?.allocations.map((a) => a.account) ?? [])];
    return {
      id: s.key,
      key: s.purpose,
      title: s.title,
      detail: s.detail,
      amountMonthly: s.amountMonthly,
      account: s.source === 'data-gap' || accounts.length === 0 ? null : accounts.join(' and '),
      rank: actionKeyRank(s.purpose, order),
    };
  });
}
