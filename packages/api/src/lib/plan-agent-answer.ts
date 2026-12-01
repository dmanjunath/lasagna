import { randomUUID } from 'node:crypto';
import { descrub, type AliasMap } from './pii-scrubber.js';
import type { RunState } from './plan-agent-refs.js';
import { freeCashAfterCardMinimums, investMultipleFacts, type PlanReadContext } from './financial-plan-prompt.js';
import type { PathContext } from './path-context.js';
import type { JourneyView } from './journey-stages.js';
import type { ProjectedPhase } from './phase-projector.js';
import type { OverlayItem } from './plan-overlay.js';
import { readExtras, storeObservations, validateObservations, type ResolvedObservation, type SuggestionsMode } from './plan-suggestions.js';

/**
 * How a plan write reads the agent's answer (spec §5.5, §6): the plan through
 * the writer's own reader, on the basis it was given (in "apply, then tell"
 * that basis already counts every pending suggestion), then the observations
 * through code's checks. The writer proposes no suggestions: they come from
 * their own job (lib/suggestions-job.ts), and any it writes are ignored.
 */

export interface Basis<P> {
  payload: P;
  check: PlanReadContext;
}

export interface AgentRead<A, B> {
  read: { answer: A; phases: ProjectedPhase[] };
  observations: ResolvedObservation[];
  /** The basis the plan was checked on. */
  basis: B;
}

export function agentReader<A, B extends Basis<{ monthlyFreeCash: number }>>(opts: {
  base: B;
  readAnswer: (text: string, check: PlanReadContext) => { answer: A; phases: ProjectedPhase[] } | { error: string };
}) {
  const withFigures = (check: PlanReadContext, run?: RunState): PlanReadContext =>
    run && run.figures.size > 0 ? { ...check, grounding: new Set([...check.grounding, ...run.figures]) } : check;
  return async (text: string, run?: RunState): Promise<{ answer: AgentRead<A, B> } | { error: string }> => {
    const read = opts.readAnswer(text, withFigures(opts.base.check, run));
    if ('error' in read) return read;
    if (!run) return { answer: { read, observations: [], basis: opts.base } };
    const grounding = new Set([...opts.base.check.grounding, ...run.figures]);
    const o = validateObservations(readExtras(text).observations, run, grounding);
    for (const why of o.dropped) console.warn(`[plan-agent] ${why}`);
    return { answer: { read, observations: o.accepted, basis: opts.base } };
  };
}

/**
 * The ids the plan version records: the items it used (every pending one in
 * "apply, then tell") and its observations' ids, logged with their words
 * put back once the version is known (`logForVersion`).
 */
export async function recordAgentExtras(
  tenantId: string,
  read: { observations: readonly ResolvedObservation[] },
  ctx: { aliasMap: AliasMap; mode: SuggestionsMode; pending: readonly OverlayItem[] },
): Promise<{ plan: { usedSuggestions: string[]; usedObservations: string[]; suggestionsMode: SuggestionsMode }; logForVersion: (planId: string, version: number) => Promise<void> }> {
  const pendingIds = ctx.mode === 'apply-then-tell' ? ctx.pending.flatMap((p) => (p.id ? [p.id] : [])) : [];
  const observations = read.observations.map((x) => ({ ...x, text: descrub(x.text, ctx.aliasMap) }));
  const obsIds = observations.map(() => randomUUID());
  return {
    plan: { usedSuggestions: [...new Set(pendingIds)], usedObservations: obsIds, suggestionsMode: ctx.mode },
    logForVersion: async (planId, version) => {
      await storeObservations(tenantId, observations, { planId, version, ids: obsIds });
    },
  };
}

/** The money basis figures the preview_money_basis tool shows. */
export function basisFigures(ctx: PathContext, view: JourneyView) {
  const im = investMultipleFacts(ctx, view);
  return {
    takeHomeMonthly: Math.round(ctx.takeHomeMonthlyIncome),
    spendingMonthly: ctx.stableMonthlyExpenses != null ? Math.round(ctx.stableMonthlyExpenses) : null,
    freeCashMonthly: freeCashAfterCardMinimums(ctx),
    rentalNetMonthly: Math.round(ctx.rentalMonthlyIncome),
    cashOnHand: Math.round(ctx.cashTotal),
    stageTargets: Object.fromEntries(view.stages.map((s) => [s.key, s.target])),
    // The target in code's words on this basis: with suggestions, say these figures, never the payload's (loop 2).
    investMultiple: { target: im.target, investedNow: im.investedNow, netOfRent: im.netOfRent, describedAs: im.describedAs },
  };
}
