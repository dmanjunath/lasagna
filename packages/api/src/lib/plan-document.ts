import { z } from 'zod';
import { SPENDING_GAP_KEY, type StoredFinancialPlan } from './financial-plan.js';
import { isStageKey, type JourneyView, type StageKey } from './journey-stages.js';
import { documentParts, monthName, readScenarioDocument, retirementPartSchema, type LegacyDocument, type RetirementPart, type ScenarioDocument } from './scenario.js';
import type { StrategySection } from '../services/strategy-section.js';
import type { PlanAssumptions } from '../services/plan-assumptions-overrides.js';
import { DIVE_KINDS } from './action-keys.js';

/**
 * A financial scenario's version document, schema 3 (content design §3), and
 * the reader that heals older rows on read. Rows are never rewritten: a
 * schema 2 document reads as one phase that ends when the current stage is
 * done, its strategy as one "Strategy" deep dive. Pure. The writers move to
 * schema 3 in slice 7b.
 */

export type Allocation = StoredFinancialPlan['allocations'][number];

/** A phase's end. `debt-paid`: one debt on the payoff plan (`debt:<account id>`) is paid off; `label` is its kind in words, code-written. */
export type EndsWhen = { kind: 'stage-done'; stage: StageKey } | { kind: 'goal-reached'; goal: string } | { kind: 'debt-paid'; debt: string; label?: string } | { kind: 'ongoing' };

export interface PlanPhase {
  key: string;
  /** Model written from 7b. Empty on a healed phase (the page titles it by its stage). */
  title: string;
  focus: string;
  endsWhen: EndsWhen;
  allocations: Allocation[];
  /** "2026-11", code computed. */
  startsMonth: string;
  /** Code computed by the phase projector (7b). Null when unknown or ongoing. */
  endsMonth: string | null;
  freeCash: number;
}

export interface NowStep {
  key: string;
  purpose: string;
  title: string;
  detail: string;
  amountMonthly: number | null;
  source: 'allocation' | 'protection' | 'dive' | 'data-gap' | 'spending';
}

export interface GoalLine {
  key: string;
  kind: 'goal' | 'new-goal' | 'retirement';
  name: string;
  priority: number;
  why: string | null;
  target: number;
  saved: number;
  /** "2028-06" or null. */
  wantedBy: string | null;
  unlockPhase: number | null;
  requiredMonthly: number | null;
  fundedMonthly: number;
  reachMonth: string | null;
  onTrack: boolean | null;
}

export { DIVE_KINDS };
export type DiveKind = (typeof DIVE_KINDS)[number];

export interface DiveRecommendation {
  title: string;
  detail: string;
  quantifiedImpact?: string;
  /** The purpose it serves, or null (a healed strategy's never seed actions). */
  purpose: string | null;
  /** "now", a phase key, "age 62", or null when unknown. */
  when: string | null;
}

export interface DeepDive {
  kind: DiveKind;
  severity: number;
  facts: Record<string, number>;
  analysis: string;
  recommendations: DiveRecommendation[];
  ideas: Array<{ title: string; detail: string }>;
  factsHash: string;
}

export type PlanSectionKey = 'summary' | 'now' | 'stand' | 'goals' | 'phases' | 'readiness' | 'dives' | 'risks' | 'assumptions';

export interface Risk {
  key: string;
  severity: 'caution' | 'negative';
  title: string;
  detail: string;
  /** Null for a plain note: a model watchout tied to no step, shown with no badge and not counted. */
  covered: boolean | null;
  link: { label: string; href?: string; section?: PlanSectionKey } | null;
}

export interface AssumptionLine {
  key: string;
  label: string;
  value: string;
  href: string | null;
  info: string | null;
  /** A suggestion the plan used (7g): the items Yes and No decide, and what became of them. `info` is its reason. */
  guess?: {
    suggestionId: string;
    /** The items still waiting for an answer. */
    pendingItemIds: string[];
    /** Every item of it the plan used, for Undo. */
    itemIds: string[];
    status: 'pending' | 'approved' | 'dismissed' | 'stale';
    mode: 'apply-then-tell' | 'ask-first';
    /** What Yes did, for the toast ("Rent set to $1,950 a month"). */
    done?: string;
  };
  /** An observation the plan logged: a note, not a figure. */
  note?: true;
}

export interface PlanPart {
  summary: string;
  goalPriority: Array<{ key: string; why: string }>;
  phases: PlanPhase[];
  /** Model written from 7b. Empty on a healed plan: the view templates them by code. */
  nowSteps: NowStep[];
  monthlyFreeCash: number;
  fingerprint: string;
  model: string;
  writtenAt: string;
  /** A schema 2 plan's model timeline, kept for history only. */
  legacyTimeline?: Array<{ when: string; milestone: string }>;
  /** Written by the agent (7g): the suggestion items it used (or, asking first, proposed), the observations it logged, and how it used them. */
  usedSuggestions?: string[];
  usedObservations?: string[];
  suggestionsMode?: 'apply-then-tell' | 'ask-first';
}

export interface ScenarioDocumentV3 {
  schema: 3;
  plan: PlanPart | null;
  /** Strategy is null from schema 3 on: it moved to `dives`. Levers arrive in 7e. */
  retirement: RetirementPart | null;
  dives: { headline: string; items: DeepDive[]; builtAt: string; fingerprint: string } | null;
  /** Stored for history from 7b. Null on a healed document (the view computes it live). */
  computed: Record<string, unknown> | null;
  legacy?: LegacyDocument | null;
  /** A healed schema 2 strategy's watchouts, which the view turns into risks. */
  legacyWatchouts?: Array<{ title: string; detail: string }>;
}

export interface PlanDocumentRead {
  doc: ScenarioDocumentV3;
  /** 2 when the document was healed from schema 2 or a legacy report, null when it was stored as schema 3. */
  healedFrom: 2 | null;
  /** A migrated freeform report's html, shown as it is. */
  legacyHtml: string | null;
}

const endsWhenSchema = z.union([
  z.object({ kind: z.literal('stage-done'), stage: z.string().refine(isStageKey) }),
  z.object({ kind: z.literal('goal-reached'), goal: z.string() }),
  z.object({ kind: z.literal('debt-paid'), debt: z.string(), label: z.string().optional() }),
  z.object({ kind: z.literal('ongoing') }),
]);
const phaseSchema = z.object({
  key: z.string(),
  title: z.string(),
  focus: z.string(),
  endsWhen: endsWhenSchema,
  allocations: z.array(z.object({ amountMonthly: z.number(), purpose: z.string(), account: z.string(), why: z.string() }).passthrough()),
  startsMonth: z.string(),
  endsMonth: z.string().nullable(),
  freeCash: z.number(),
});
const planSchema = z
  .object({
    summary: z.string(),
    goalPriority: z.array(z.object({ key: z.string(), why: z.string() })),
    phases: z.array(phaseSchema),
    nowSteps: z.array(z.object({ key: z.string(), purpose: z.string(), title: z.string(), detail: z.string() }).passthrough()),
    monthlyFreeCash: z.number(),
    fingerprint: z.string(),
    model: z.string(),
    writtenAt: z.string(),
  })
  .passthrough();
const v3Schema = z.object({
  schema: z.literal(3),
  plan: planSchema.nullable().catch(null),
  retirement: retirementPartSchema.nullable().catch(null),
  dives: z.object({ headline: z.string(), items: z.array(z.object({ kind: z.enum(DIVE_KINDS) }).passthrough()) }).passthrough().nullable().catch(null),
  computed: z.record(z.string(), z.unknown()).nullable().catch(null), // zod 4: record takes key and value schemas
}).passthrough();

export function diveFromStrategy(s: StrategySection): DeepDive {
  return {
    kind: 'strategy',
    severity: 0,
    facts: {},
    analysis: s.situationHeadline,
    recommendations: s.strategies.map((x) => ({
      title: x.title,
      detail: x.detail,
      ...(x.quantifiedImpact ? { quantifiedImpact: x.quantifiedImpact } : {}),
      purpose: null,
      when: null,
    })),
    ideas: s.explore,
    factsHash: '',
  };
}

function phaseFromMonthly(m: StoredFinancialPlan, stage: StageKey): PlanPhase {
  return {
    key: 'p1',
    title: '',
    focus: '',
    endsWhen: { kind: 'stage-done', stage },
    allocations: m.allocations,
    startsMonth: m.writtenAt.slice(0, 7),
    endsMonth: null,
    freeCash: m.monthlyFreeCash,
  };
}

/** Any stored document as schema 3. A part that does not read is null, never a throw. */
export function readPlanDocument(
  raw: unknown,
  journey: Pick<JourneyView, 'currentStageKey'>,
  legacyAssumptions: PlanAssumptions | null,
): PlanDocumentRead {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (o?.schema === 3) {
    const parsed = v3Schema.safeParse(o);
    if (parsed.success) return { doc: strategyAsDive(parsed.data as unknown as ScenarioDocumentV3), healedFrom: null, legacyHtml: null };
    return { doc: { schema: 3, plan: null, retirement: null, dives: null, computed: null }, healedFrom: null, legacyHtml: null };
  }
  const v2 = readScenarioDocument(raw);
  const parts = documentParts(v2, legacyAssumptions);
  const m = parts.monthly;
  const strategy = parts.retirement?.strategy ?? null;
  return {
    doc: {
      schema: 3,
      plan: m
        ? {
            summary: m.summary,
            goalPriority: [],
            phases: [phaseFromMonthly(m, journey.currentStageKey)],
            nowSteps: [],
            monthlyFreeCash: m.monthlyFreeCash,
            fingerprint: m.fingerprint,
            model: m.model,
            writtenAt: m.writtenAt,
            legacyTimeline: m.timeline,
          }
        : null,
      retirement: parts.retirement ? { ...parts.retirement, strategy: null } : null,
      dives: strategy ? { headline: strategy.situationHeadline, items: [diveFromStrategy(strategy)], builtAt: strategy.generatedAt, fingerprint: '' } : null,
      computed: null,
      ...(v2.legacy ? { legacy: v2.legacy } : {}),
      legacyWatchouts: strategy?.watchouts ?? [],
    },
    healedFrom: 2,
    legacyHtml: parts.legacyHtml,
  };
}

/** The phase the household is in now (content design §2): the first whose end has not come. Computed on read, so a phase advances with no model call. */
export function currentPhaseIndex(
  phases: readonly (Pick<PlanPhase, 'endsWhen'> & { endsMonth?: string | null })[],
  state: { stageDone: (stage: string) => boolean; goalReached: (goalKey: string) => boolean; debtPaid?: (debtKey: string) => boolean },
  /** Today as YYYY-MM: a debt-paid phase with no debts to read is over once its month has passed. */
  today: string = new Date().toISOString().slice(0, 7),
): number {
  if (phases.length === 0) return 0;
  const open = (p: (typeof phases)[number]): boolean => {
    const e = p.endsWhen;
    if (e.kind === 'ongoing') return true;
    if (e.kind === 'stage-done') return !state.stageDone(e.stage);
    if (e.kind === 'goal-reached') return !state.goalReached(e.goal);
    return state.debtPaid ? !state.debtPaid(e.debt) : !(p.endsMonth && p.endsMonth < today);
  };
  const at = phases.findIndex(open);
  return at === -1 ? phases.length - 1 : at;
}

/** The journey and goal state `currentPhaseIndex` reads: a stage done on the journey, a goal saved up (or gone). */
export function phaseStateOf(
  stages: ReadonlyArray<{ key: string; status: string }>,
  goals: ReadonlyArray<{ id: string; currentAmount: number; targetAmount: number }>,
  /** The debts as they stand now, when the caller has them: a debt-paid phase is over once its debt is. */
  debts?: ReadonlyArray<{ id: string; balance: number }>,
): { stageDone: (stage: string) => boolean; goalReached: (goalKey: string) => boolean; debtPaid?: (debtKey: string) => boolean } {
  const done = new Set(stages.filter((s) => s.status === 'done').map((s) => s.key));
  return {
    ...(debts ? { debtPaid: (key: string) => !debts.some((d) => `debt:${d.id}` === key && d.balance > 0.005) } : {}),
    stageDone: (k) => done.has(k),
    goalReached: (key) => {
      const g = goals.find((x) => `goal:${x.id}` === key);
      return !g || g.currentAmount >= g.targetAmount;
    },
  };
}

/**
 * A schema 3 row written before deep dives (slice 7d) still carries the
 * strategy on its retirement part. It reads as one Strategy dive, as a healed
 * schema 2 row does, so the page shows it the same way.
 */
function strategyAsDive(doc: ScenarioDocumentV3): ScenarioDocumentV3 {
  const strategy = doc.retirement?.strategy ?? null;
  if (!strategy || doc.dives) return doc;
  return {
    ...doc,
    retirement: { ...doc.retirement!, strategy: null },
    dives: { headline: strategy.situationHeadline, items: [diveFromStrategy(strategy)], builtAt: strategy.generatedAt, fingerprint: '' },
    legacyWatchouts: strategy.watchouts ?? [],
  };
}

// ── The compat adapter (content design §2): old readers see phase 1 ─────────

/** What a version row may hold: a schema 2 document, or schema 3 from slice 7b on. */
export type StoredDocument = ScenarioDocument | ScenarioDocumentV3;

/**
 * The phase they are in (`current`, `currentPhaseIndex` on read; 0 when the
 * reader has no journey) as the stored monthly plan every reader before
 * schema 3 knows: the Debt page's suggested extra, the chat tools, old iOS
 * builds (`/api/plans/financial`, `shown.monthly`). Its timeline is each dated
 * phase end, named by the phase. Null with no plan or no phases.
 */
export function currentPhaseAsStoredPlan(doc: Pick<ScenarioDocumentV3, 'plan'>, current = 0): StoredFinancialPlan | null {
  const plan = doc.plan;
  const at = plan?.phases[Math.min(Math.max(current, 0), plan.phases.length - 1)];
  if (!plan || !at) return null;
  return {
    version: 1,
    summary: plan.summary,
    allocations: at.allocations,
    timeline: plan.phases.filter((p) => p.endsMonth).map((p) => ({ when: monthName(p.endsMonth!), milestone: p.title })),
    monthlyFreeCash: at.freeCash,
    fingerprint: plan.fingerprint,
    model: plan.model,
    writtenAt: plan.writtenAt,
  };
}

/**
 * Any stored row as the schema 2 document the readers before slice 7b take:
 * a schema 3 row's phase `current` (phase 1 by default) as its monthly part,
 * its retirement part as it is (strategy included). The store serves every
 * row through this with phase 1, since it has no journey, and keeps the raw
 * row beside it for the plan document's reader.
 */
export function asScenarioDocument(raw: unknown, current = 0): ScenarioDocument {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (o?.schema !== 3) return readScenarioDocument(raw);
  const parsed = v3Schema.safeParse(o);
  if (!parsed.success) return { schema: 2, monthly: null, retirement: null };
  const doc = parsed.data as unknown as ScenarioDocumentV3;
  return {
    schema: 2,
    monthly: currentPhaseAsStoredPlan(doc, current),
    retirement: doc.retirement,
    ...(doc.legacy ? { legacy: doc.legacy } : {}),
  };
}

// ── What a writer stores (slice 7b) ──────────────────────────────────────────

/**
 * A checked schema 3 answer and its code-dated phases as the stored plan part.
 * Phase keys are code's (p1 to p5). Each now-step carries phase 1's money for
 * its purpose, so the step and the split never disagree.
 */
export function storedPlanPart(
  answer: {
    summary: string;
    goalPriority: Array<{ key: string; why: string }>;
    phases: Array<{ title: string; focus: string; endsWhen: { kind: string }; allocations: Allocation[] }>;
    nowSteps: Array<{ purpose: string; title: string; detail: string }>;
  },
  projected: ReadonlyArray<{ startsMonth: string; endsMonth: string | null; freeCash: number }>,
  meta: { monthlyFreeCash: number; fingerprint: string; model: string; writtenAt: string },
): PlanPart {
  const phase1 = answer.phases[0]?.allocations ?? [];
  return {
    summary: answer.summary,
    goalPriority: answer.goalPriority,
    phases: answer.phases.map((p, i) => ({
      key: `p${i + 1}`,
      title: p.title,
      focus: p.focus,
      endsWhen: p.endsWhen as EndsWhen,
      allocations: p.allocations,
      startsMonth: projected[i]!.startsMonth,
      endsMonth: projected[i]!.endsMonth,
      freeCash: projected[i]!.freeCash,
    })),
    nowSteps: answer.nowSteps.map((n) => {
      const amount = phase1.filter((a) => a.purpose === n.purpose).reduce((s, a) => s + a.amountMonthly, 0);
      return {
        key: n.purpose,
        purpose: n.purpose,
        title: n.title,
        detail: n.detail,
        amountMonthly: amount > 0 ? amount : null,
        source: amount > 0 ? ('allocation' as const) : n.purpose === SPENDING_GAP_KEY ? ('spending' as const) : ('protection' as const),
      };
    }),
    ...meta,
  };
}

/**
 * When each stage the plan has not started yet starts, and with how much a
 * month (content design §2: stage screens show "Starts about Jun 2027, $600 a
 * month"): the first phase after the current one that funds it. A stage
 * funded now or before is left out.
 */
export function stageStarts(phases: readonly PlanPhase[], current: number): Partial<Record<StageKey, { month: string; monthly: number }>> {
  const started = new Set(phases.slice(0, current + 1).flatMap((p) => p.allocations.filter((a) => a.amountMonthly > 0).map((a) => a.purpose)));
  const out: Partial<Record<StageKey, { month: string; monthly: number }>> = {};
  for (const p of phases.slice(current + 1)) {
    const totals = new Map<string, number>();
    for (const a of p.allocations) if (isStageKey(a.purpose) && a.amountMonthly > 0) totals.set(a.purpose, (totals.get(a.purpose) ?? 0) + a.amountMonthly);
    for (const [stage, monthly] of totals) {
      if (started.has(stage) || out[stage as StageKey]) continue;
      out[stage as StageKey] = { month: p.startsMonth, monthly: Math.round(monthly) };
    }
  }
  return out;
}
