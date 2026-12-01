import type { PlanGroup } from './financial-plan.js';
import type { JourneyView } from './journey-stages.js';
import type { PathGoal, PathContext } from './path-context.js';
import type { ProtectionEntry } from './protection.js';
import type { NetWorthFact } from './facts.js';
import type { PortfolioSection } from '../services/portfolio-section.js';
import { currentPhaseIndex, phaseStateOf, type AssumptionLine, type DeepDive, type EndsWhen, type GoalLine, type NowStep, type PlanDocumentRead, type Risk } from './plan-document.js';
import { assumptionLines, plainPosition, suggestionLines, checkedLede, endsWhenText, goalLines, journeyProgress, monthsBetween, phasedRetirementMonthly, planRisks, standView, type ProgressRow, type StandView } from './plan-computed.js';
import { currentNowSteps, phaseGroups } from './action-seeds.js';

/** What the plan document reads live at request time (plan-inputs.ts), so a stored version needs nothing new. */
export interface PlanInputsLive {
  goals: PathGoal[];
  goalNames: ReadonlyMap<string, string>;
  debts: PathContext['debtAccounts'];
  takeHomeMonthly: number;
  takeHomeSource: 'deposits' | 'estimate';
  /** The rent in `takeHomeMonthly` (PathContext.rentalMonthlyIncome). Optional so fixtures written before it need not name it. */
  rentalMonthly?: number;
  spendingMonthly: number | null;
  /** What is left each month today (PathContext.netMonthlySavings), or null when unknown. */
  freeCashMonthly: number | null;
  matchMissing: boolean;
  notSureCards: Array<{ id: string; name: string }>;
  journey: Pick<JourneyView, 'stages' | 'currentStageKey'> & Partial<Pick<JourneyView, 'rateSource'>>;
  protection: ProtectionEntry[];
  /** Home's net worth figures (facts.ts), the one source for what they own and owe. */
  worth: Pick<NetWorthFact, 'assets' | 'debt' | 'netWorth' | 'byType'> | null;
  portfolio: PortfolioSection | null;
  /** The step keys (pathStepKey) of the household's open actions: a risk they serve is covered. */
  actionKeys: ReadonlySet<string>;
  /** The steps whose action was done or set aside lately (action-seeds.ts). Only on the Default's latest version, so a what-if shows every step. */
  closedSeeds?: ReadonlySet<string>;
  /** The employer match percent the journey titles stage 2 with, or null. */
  matchPct: number | null;
  /** The share of pay the full match takes and what they put in (Where you are). Optional so older fixtures need not name it. */
  match?: { limitPct: number | null; contributionPct: number | null };
  now: Date;
  /** The agent's suggestion items and observations of the last 90 days (7g), for the plan's guess lines. Optional: absent, none show. */
  suggestions?: { items: Parameters<typeof suggestionLines>[0]['items']; notes: Parameters<typeof suggestionLines>[0]['notes'] };
}

export interface PhaseView {
  key: string;
  title: string;
  focus: string;
  endsWhen: EndsWhen;
  startsMonth: string;
  endsMonth: string | null;
  freeCash: number;
  allocatedMonthly: number;
  groups: PlanGroup[];
  /** When it ends, in words from the stage's done condition ("your full 4% match is set up"). Null when it runs on. */
  endsLine: string | null;
}

export interface PlanDocumentView {
  healedFrom: 2 | null;
  summary: string | null;
  phases: PhaseView[];
  currentPhase: number;
  /** The journey stage they are on now, live from the same view as the journey page. Every stage before it is done. */
  position: { order: number; title: string } | null;
  /** Where they stand in plain words with the figures, never a stage or a step number (the Summary's first line). */
  positionLine: string | null;
  nowSteps: NowStep[];
  stand: StandView | null;
  /** Every journey step with its own measure, from the same journey view (Where you are). */
  progress: ProgressRow[];
  goals: GoalLine[];
  risks: Risk[];
  assumptions: AssumptionLine[];
  dives: DeepDive[];
  /** A healed plan's model timeline, for history. Not shown as a section. */
  legacyTimeline: Array<{ when: string; milestone: string }>;
}

/** Today's fund and cash figures a stored lede is checked against: the emergency fund and starter targets, and cash on hand. */
function fundFigures(stages: PlanInputsLive['journey']['stages']): number[] {
  const out: number[] = [];
  for (const s of stages) {
    if (s.key !== 'starter-fund' && s.key !== 'emergency-fund') continue;
    if (s.target != null) out.push(s.target);
    if (s.current != null) out.push(s.current);
  }
  return out;
}

/** The plan document as the page draws it (content design §1). Null for a freeform report, which is shown as html. */
export function planDocumentView(read: PlanDocumentRead, live: PlanInputsLive, cautiousLastsTo: number | null): PlanDocumentView | null {
  if (read.legacyHtml !== null) return null;
  const { doc } = read;
  const plan = doc.plan;
  const phases: PhaseView[] = (plan?.phases ?? []).map((p) => {
    const v = phaseGroups(p.allocations, p.freeCash, live);
    return {
      key: p.key, title: p.title, focus: p.focus, endsWhen: p.endsWhen, startsMonth: p.startsMonth, endsMonth: p.endsMonth, freeCash: p.freeCash,
      allocatedMonthly: v.allocatedMonthly, groups: v.groups, endsLine: null as string | null,
    };
  });
  const current = currentPhaseIndex(plan?.phases ?? [], phaseStateOf(live.journey.stages, live.goals));
  const phase = plan?.phases[current] ?? null;
  const currentStage = live.journey.stages.find((s) => s.key === live.journey.currentStageKey) ?? null;
  const groups = phases[current]?.groups ?? [];
  const r = doc.retirement;
  const goals = goalLines({
    goals: live.goals,
    phase,
    // Schema 3: every phase's money dates a goal, in the plan's priority. A healed plan has one phase and no priority.
    ...(read.healedFrom === null && plan ? { phases: plan.phases, current, priority: plan.goalPriority } : {}),
    now: live.now,
    projection: r?.readiness.computed ? { currentAge: r.readiness.currentAge, growth: r.readiness.growth } : null,
  });
  for (const p of phases) p.endsLine = endsWhenText(p.endsWhen, live.journey.stages, goals, live.matchPct);
  return {
    healedFrom: read.healedFrom,
    // At most four sentences, and never a goal date the computed one contradicts.
    summary: plan
      ? checkedLede(plan.summary, goals, {
          allocatedMonthly: phases[current]?.allocatedMonthly ?? 0,
          groups: phases[current]?.groups ?? [],
          endsLine: phases[current]?.endsLine ?? null,
          fundFigures: fundFigures(live.journey.stages),
        })
      : null,
    phases,
    currentPhase: current,
    position: currentStage ? { order: currentStage.order, title: currentStage.title } : null,
    positionLine: plainPosition({
      stages: live.journey.stages,
      spendingMonthly: live.spendingMonthly,
      nextMonthly: Math.round((phase?.allocations ?? []).filter((a) => a.purpose === live.journey.currentStageKey).reduce((sum, a) => sum + a.amountMonthly, 0)),
      matchApplies: (live.matchPct ?? 0) > 0,
    }),
    // The same list the actions are seeded from (action-seeds.ts), so each step has its action.
    nowSteps: currentNowSteps({ plan, current, groups, dives: doc.dives?.items ?? [], live }),
    // All live (as of today), so spending plus what is left adds up to take-home on every version.
    stand: live.worth && plan && live.freeCashMonthly !== null
      ? standView({ worth: live.worth, takeHomeMonthly: live.takeHomeMonthly, rentalMonthly: live.rentalMonthly, spendingMonthly: live.spendingMonthly, freeCashMonthly: live.freeCashMonthly })
      : null,
    progress: journeyProgress({
      stages: live.journey.stages,
      rateSource: live.journey.rateSource,
      spendingMonthly: live.spendingMonthly,
      freeCashMonthly: live.freeCashMonthly,
      debts: live.debts,
      match: live.match,
      phases,
      currentPhase: current,
    }),
    goals,
    risks: planRisks({
      readiness: r?.readiness ?? null,
      scheduleFlags: r?.readiness.computed ? r.schedule?.flags ?? null : null,
      cautiousLastsTo,
      fundedPurposes: new Set(groups.map((g) => g.purpose)),
      stages: live.journey.stages,
      debts: live.debts,
      matchMissing: live.matchMissing,
      notSureCards: live.notSureCards,
      portfolio: live.portfolio,
      watchouts: doc.legacyWatchouts ?? [],
      actionKeys: live.actionKeys,
    }),
    assumptions: assumptionLines({
      assumes: r?.assumes ?? null,
      readiness: r?.readiness ?? null,
      scheduleRows: r?.schedule?.rows ?? [],
      takeHomeMonthly: live.takeHomeMonthly,
      takeHomeSource: live.takeHomeSource,
      rentalMonthly: live.rentalMonthly,
      phasedSaving: plan && plan.phases.length > 1 && r?.readiness.computed
        ? phasedRetirementMonthly(
            plan.phases.map((p) => ({
              startIndex: monthsBetween(plan.phases[0]!.startsMonth, p.startsMonth),
              endIndex: p.endsMonth ? monthsBetween(plan.phases[0]!.startsMonth, p.endsMonth) : null,
              allocations: p.allocations,
            })),
            Math.max(0, (r.readiness.retirementAge - r.readiness.currentAge) * 12),
          )
        : null,
    }).concat(
      plan?.usedSuggestions?.length || plan?.usedObservations?.length
        ? suggestionLines({
            used: plan.usedSuggestions ?? [],
            observations: plan.usedObservations ?? [],
            mode: plan.suggestionsMode ?? 'apply-then-tell',
            items: live.suggestions?.items ?? [],
            notes: live.suggestions?.notes ?? [],
          })
        : [],
    ),
    dives: doc.dives?.items ?? [],
    legacyTimeline: plan?.legacyTimeline ?? [],
  };
}
