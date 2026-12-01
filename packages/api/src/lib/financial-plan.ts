import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { PathContext } from './path-context.js';
import { STAGE_KEYS, isStageKey, type JourneyView } from './journey-stages.js';
import { PROTECTION_COPY, PROTECTION_ITEMS, isProtectionItem, type ProtectionEntry } from './protection.js';
import { GOAL_PREFIX, PROTECTION_PREFIX } from './action-keys.js';
import { NEAR_GOAL_YEARS, type StageKey } from './journey-stages.js';
import { jargonProblem } from './plain-words.js';
import { projectPhases, type ProjectedPhase, type ProjectionInputs } from './phase-projector.js';
import { sentenceViolations } from './sentences.js';

/**
 * The system financial plan (spec §3): one per household, written by the
 * frontier model in the daily run, that splits the money left each month
 * across the journey's stages, the goals that have unlocked and the protection
 * items. Pure and light (no model, no journey-v2 graph), so the store, the
 * Debt route and the actions engine can import it. The writer's payload and
 * prompt are lib/financial-plan-prompt.ts, the model call
 * lib/financial-plan-writer.ts, the row lib/financial-plan-store.ts. Read-only to the user. The daily actions are
 * written from it (insights-engine.ts `planPromptBlock`).
 */

// ── What the model answers, and what is stored ──────────────────────────────

export const planAnswerSchema = z.object({
  summary: z.string().min(1),
  allocations: z.array(
    z.object({
      amountMonthly: z.number(),
      purpose: z.string(),
      account: z.string(),
      why: z.string(),
      // A new goal's (purpose new-goal:<category>, user scenarios only).
      name: z.string().optional(),
      targetAmount: z.number().nullable().optional(),
      /** "2029-03". */
      wantedBy: z.string().nullable().optional(),
      /** Cash moved into this goal now, once, from above the emergency fund (phase 1 only). */
      movedNow: z.number().nullable().optional(),
    }),
  ),
  timeline: z.array(z.object({ when: z.string(), milestone: z.string() })),
});
export type PlanAnswer = z.infer<typeof planAnswerSchema>;

/** The `document` of the system plan's financial_plans row. */
export const storedPlanSchema = planAnswerSchema.extend({
  version: z.literal(1),
  /** The money left each month the plan was written against. */
  monthlyFreeCash: z.number(),
  /** `planFingerprint` when it was written. A different one later means a big change. */
  fingerprint: z.string(),
  model: z.string(),
  writtenAt: z.string(),
});
export type StoredFinancialPlan = z.infer<typeof storedPlanSchema>;

// ── Purposes ────────────────────────────────────────────────────────────────

export const NEW_GOAL_PREFIX = 'new-goal:';
/**
 * The goal categories a scenario may start (web pages/goal-shared.tsx
 * GOAL_PRESETS). Not retirement, the emergency fund or debt payoff: those are
 * journey stages, which already have purposes.
 */
export const NEW_GOAL_CATEGORIES = [
  'home_purchase', 'car', 'education', 'vacation', 'wedding', 'home_repair', 'major_purchase', 'life_event', 'savings',
] as const;
export type NewGoalCategory = (typeof NEW_GOAL_CATEGORIES)[number];
const NEW_GOAL_SET: ReadonlySet<string> = new Set(NEW_GOAL_CATEGORIES);

export type PlanPurposeKind = 'stage' | 'goal' | 'protection' | 'new-goal';

export function purposeKind(purpose: string): PlanPurposeKind | null {
  if (isStageKey(purpose)) return 'stage';
  if (purpose.startsWith(GOAL_PREFIX) && purpose.length > GOAL_PREFIX.length) return 'goal';
  if (purpose.startsWith(PROTECTION_PREFIX) && isProtectionItem(purpose.slice(PROTECTION_PREFIX.length))) return 'protection';
  if (purpose.startsWith(NEW_GOAL_PREFIX) && NEW_GOAL_SET.has(purpose.slice(NEW_GOAL_PREFIX.length))) return 'new-goal';
  return null;
}

/**
 * What a plan may put money toward: every stage not done (the current one and
 * the ones ahead), the goals that have unlocked (spec §5, locked goals get
 * nothing), and the protection items that apply and are not ticked.
 */
export function allowedPurposes(
  view: Pick<JourneyView, 'stages'>,
  unlockedGoalIds: readonly string[],
  protection: readonly ProtectionEntry[],
): Set<string> {
  return new Set<string>([
    ...view.stages.filter((s) => s.status !== 'done').map((s) => s.key),
    ...unlockedGoalIds.map((id) => `${GOAL_PREFIX}${id}`),
    ...protection.filter((p) => !p.done).map((p) => p.key),
  ]);
}

// ── The check ────────────────────────────────────────────────────────────────

/**
 * Why this split cannot be stored, in words the model is shown on its retry,
 * or null when it can. The spec's check: the amounts add up to no more than the
 * money left each month (none when nothing is left). Also: every purpose is one
 * it was given and no amount is negative. Schema 3 runs it on phase 1
 * (checkPlanV3). The model timeline and its milestone check are retired: code
 * dates every phase (lib/phase-projector.ts).
 */
export function checkPlan(answer: Pick<PlanAnswer, 'allocations'>, monthlyFreeCash: number, allowed: ReadonlySet<string>): string | null {
  const unknown = [...new Set(answer.allocations.map((a) => a.purpose).filter((p) => !allowed.has(p)))];
  if (unknown.length > 0) {
    return `These purposes are not in allowedPurposes: ${unknown.join(', ')}. Use only the keys listed there, copied exactly.`;
  }
  if (answer.allocations.some((a) => !(a.amountMonthly >= 0))) return 'Every amountMonthly must be zero or more.';
  const total = Math.round(answer.allocations.reduce((sum, a) => sum + a.amountMonthly, 0));
  const room = Math.max(0, Math.round(monthlyFreeCash));
  if (total > room) {
    return `The allocations add up to $${total} a month, more than the $${room} they have left each month. Bring the total to $${room} or less.`;
  }
  return null;
}

// The copy rule (no em dashes, en dashes, middots or semicolons), applied
// after parsing, as insights-engine.ts normalizePunctuation does for actions.
// That function is not imported because it lives in the actions engine, whose
// imports this pure module must not pull in. Semicolons are added here.
export function cleanCopy(text: string): string {
  return text
    .trim()
    .replace(/\s+[—–]\s+/g, ', ')
    .replace(/(\d)\s*[—–]\s*(\d)/g, '$1 to $2')
    .replace(/[—–]/g, ', ')
    .replace(/\s*·\s*/g, ', ')
    .replace(/\s*;\s*/g, ', ');
}

/** The line as a sentence starts: "your workplace plan" reads "Your workplace plan". */
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Whole dollars, no zero rows, the copy rule applied, account lines capitalized. */
export function cleanPlan(answer: PlanAnswer): PlanAnswer {
  return {
    summary: cleanCopy(answer.summary),
    allocations: cleanAllocations(answer.allocations),
    timeline: answer.timeline.map((t) => ({ when: cleanCopy(t.when), milestone: cleanCopy(t.milestone) })),
  };
}

function cleanAllocations(allocations: PlanAnswer['allocations']): PlanAnswer['allocations'] {
  return allocations
      .map((a) => ({
        amountMonthly: Math.round(a.amountMonthly),
        purpose: a.purpose.trim(),
        account: capitalize(cleanCopy(a.account)),
        why: cleanCopy(a.why),
        ...(a.name !== undefined ? { name: cleanCopy(a.name) } : {}),
        ...(a.targetAmount != null ? { targetAmount: Math.round(a.targetAmount) } : {}),
        ...(a.wantedBy ? { wantedBy: a.wantedBy.trim() } : {}),
        ...(a.movedNow != null && a.movedNow > 0 ? { movedNow: Math.round(a.movedNow) } : {}),
      }))
      .filter((a) => a.amountMonthly !== 0);
}

// ── Schema 3: the plan in phases (slice 7b, content design §1 row 5) ───────

const allocationAnswer = planAnswerSchema.shape.allocations.element;
const endsWhenAnswer = z.union([
  z.object({ kind: z.literal('stage-done'), stage: z.string() }),
  z.object({ kind: z.literal('goal-reached'), goal: z.string() }),
  z.object({ kind: z.literal('debt-paid'), debt: z.string(), label: z.string().optional() }),
  z.object({ kind: z.literal('ongoing') }),
]);

/** What the plan writer answers from slice 7b on. Dates are never asked for: code works them out. */
export const planAnswerSchemaV3 = z.object({
  summary: z.string().min(1),
  goalPriority: z.array(z.object({ key: z.string(), why: z.string() })).default([]),
  phases: z
    .array(
      z.object({
        key: z.string().optional(),
        title: z.string().min(1),
        focus: z.string(),
        endsWhen: endsWhenAnswer,
        allocations: z.array(allocationAnswer),
      }),
    )
    .min(1),
  nowSteps: z.array(z.object({ purpose: z.string(), title: z.string().min(1), detail: z.string() })).default([]),
});
export type PlanAnswerV3 = z.infer<typeof planAnswerSchemaV3>;

/** cleanPlan for every phase: whole dollars, no zero rows, the copy rule on every piece of text. */
export function cleanPlanV3<T extends PlanAnswerV3>(answer: T): T {
  return {
    ...answer,
    summary: cleanCopy(answer.summary),
    goalPriority: answer.goalPriority.map((g) => ({ key: g.key.trim(), why: cleanCopy(g.why) })),
    phases: answer.phases.map((p) => ({ ...p, title: cleanCopy(p.title), focus: cleanCopy(p.focus), allocations: cleanAllocations(p.allocations) })),
    // A repeated purpose keeps its first step (eval 2026-11-29: two steps for one purpose cost a retry). No amount is touched.
    nowSteps: answer.nowSteps
      .map((n) => ({ purpose: n.purpose.trim(), title: cleanCopy(n.title), detail: cleanCopy(n.detail) }))
      .filter((n, i, all) => all.findIndex((m) => m.purpose === n.purpose) === i),
  };
}

/** A now-step for a household that spends more than it takes home: a concrete cut, from the spending data. Never an allocation. */
export const SPENDING_GAP_KEY = 'spending-gap';

export const MAX_PHASES = 5;
export const MAX_NOW_STEPS_ANSWER = 8;

/** A month and year, a YYYY-MM or a calendar year (never an amount: not after $, not before "a month" or "dollars"): dates are code's, never the model's. */
const STATES_A_DATE =
  /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)\.?\s+(of\s+)?\d{4}\b|\b\d{4}-\d{2}\b|(?<![$\d,.])\b(19|20)\d{2}\b(?!\s*(a month|per month|a year|per year|\/mo|dollars|,\d))/i;

/** What the v3 check needs beyond the answer. Built from the writer's payload (financial-plan-prompt.ts planCheckContext). */
export interface PlanCheckContext {
  /** Phase 1's purposes: allowedPurposes as the payload lists them (a scenario's new goals included). */
  allowed: ReadonlySet<string>;
  freeCash: number;
  currentStage: StageKey;
  /** The household's goals (goal:<id>) with the month they want each by. */
  goals: ReadonlyArray<{ key: string; wantedBy: string | null }>;
  protection: ReadonlyArray<{ key: string; done: boolean }>;
  /** A scenario write: new-goal purposes may be funded in any phase. */
  newGoals: boolean;
  inputs: ProjectionInputs;
  /** The grounding and tax gates on one piece of text (financial-plan-prompt.ts), or none. */
  textGate?: (text: string) => string | null;
  /** Years the household named (a scenario's words and feedback, a new goal's date): the model may name these. */
  givenYears?: ReadonlySet<string>;
  /** They spend more than they take home: the plan must give a spending-gap step. */
  spendingGap?: boolean;
  /** The invest-multiple target's multiple, as code words it (howPhasesEnd.investMultiple). */
  investMultiple?: { multiple: number; phrase: string; netOfRent: boolean; describedAs?: string; target?: number | null; investedNow?: number };
  /** Each account type's monthly most from its yearly limit (facts.contributionRoom). */
  contributionCaps?: ReadonlyArray<{ type: 'ira' | 'workplace' | 'hsa' | 'sep' | 'solo'; label: string; monthlyMax: number; yearly: string; next: string }>;
  /** What they have now and the targets, so a target is never called theirs. */
  figures?: { investedNow: number; current: readonly number[]; targets: readonly number[] };
  /** The debts a phase may end on (debt-paid), key to their kind in words. */
  debtKeys?: Readonly<Record<string, string>>;
  /** A Roth IRA is open to them (under its income limit). Absent: not checked. */
  rothAllowed?: boolean;
  /** The emergency fund's target: cash moved now (movedNow) comes only from above it. */
  emergencyFundTarget?: number | null;
  /** Lengths of time code knows besides the phases: months and years. */
  knownSpans?: { months: readonly number[]; years: readonly number[] };
}

/** The kind of tax-advantaged account an allocation's words name, or null. A self-employed plan has its own limits. */
export function accountType(words: string): 'ira' | 'workplace' | 'hsa' | 'sep' | 'solo' | null {
  if (/\bsep\b/i.test(words)) return 'sep';
  if (/\b(solo|individual) 401/i.test(words)) return 'solo';
  if (/\bsimple\b/i.test(words)) return null;
  if (/health savings|\bhsa\b/i.test(words)) return 'hsa';
  if (/\bira\b/i.test(words)) return 'ira';
  if (/workplace|employer|\b401\s?\(?k\)?|\b403\s?\(?b\)?|\b457\b/i.test(words)) return 'workplace';
  return null;
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const STATES_A_LENGTH = /\b(?:in|within|takes?|taking|over the next)\s+(?:about\s+|around\s+|roughly\s+|just\s+|under\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(months?|years?)\b(?!\s+of\b)/gi;
// A dollar figure said to be what they have: "you already have $X", "$X invested now". Only the figure the words are about.
const DOLLARS = '\\$(\\d{1,3}(?:,\\d{3})+|\\d+)';
const SAYS_HAVE = new RegExp(`\\b(?:you(?: already)? have|you've (?:got|saved)|you hold|have saved)\\s+(?:about\\s+)?${DOLLARS}|${DOLLARS}\\s+(?:invested|saved)\\s+(?:now|so far|today)\\b`, 'gi');

/**
 * Contributions that keep going once their stage is done: a later phase may
 * go on funding one an earlier phase funds (the match contribution stays in,
 * investing goes on). A cash or debt stage, once done, has nothing left to fund.
 */
const CONTINUING: ReadonlySet<string> = new Set(['employer-match', 'invest-rate', 'invest-multiple']);

/** Money into retirement accounts, the purposes the invest rate is kept by. */
const INVESTING: ReadonlySet<string> = new Set(['employer-match', 'invest-rate', 'invest-multiple', 'financial-independence']);

/** What a phase may leave unassigned: $100, or 5% of its money when that is more (owner run 2026-11-29 left $6,500 a month idle). */
export const unassignedAllowance = (free: number) => Math.max(100, Math.round(free * 0.05));

function unassignedProblem(phase: number, allocations: ReadonlyArray<{ amountMonthly: number }>, free: number): string | null {
  const left = Math.round(free - allocations.reduce((s, a) => s + a.amountMonthly, 0));
  if (free <= 0 || left <= unassignedAllowance(free)) return null;
  return `Phase ${phase} leaves $${left} a month of the $${free} it has unassigned. Put it to work in this phase: at most $${unassignedAllowance(free)} may stay unassigned.`;
}

/**
 * Once invest-rate is done, every phase keeps investing at the level that
 * holds them at its target: the target's share of gross pay less what a
 * workplace plan already takes, capped at the phase's money (half of it when
 * the phase works on a stage that is not investing, so a debt or cash stage
 * still gets its share). A long debt phase can then never zero out investing.
 */
function investingProblem(phase: number, allocations: ReadonlyArray<{ purpose: string; amountMonthly: number }>, free: number, startsOn: string, allowed: ReadonlySet<string>, inputs: ProjectionInputs): string | null {
  const required = Math.max(0, Math.round(((inputs.investRate.targetPct - (inputs.contributionPct ?? 0)) / 100) * inputs.grossMonthly));
  const floor = Math.min(required, INVESTING.has(startsOn) ? free : Math.floor(free / 2));
  const invested = Math.round(allocations.filter((a) => INVESTING.has(a.purpose)).reduce((s, a) => s + a.amountMonthly, 0));
  if (floor <= 0 || invested >= floor) return null;
  const names = [...allowed].filter((p) => INVESTING.has(p));
  return `Phase ${phase} puts $${invested} a month into retirement investing. invest-rate is done, so keep at least $${floor} a month going to retirement (${names.join(', ')}) in every phase from here on.`;
}

function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
}

/**
 * The purposes a phase may fund once it starts on `p`: unlockedGoals and
 * allowedPurposes against the projected stage, a goal counted as near when it
 * is due within 3 years of the phase's start.
 */
export function phaseAllowedPurposes(p: Pick<ProjectedPhase, 'startsMonth' | 'stageAtStart' | 'doneAtStart'>, ctx: PlanCheckContext): Set<string> {
  const done = new Set<string>(p.doneAtStart);
  const stagesDone = STAGE_KEYS.indexOf(p.stageAtStart);
  const goals = ctx.goals.filter((g) =>
    g.wantedBy != null && monthsBetween(p.startsMonth, g.wantedBy) <= NEAR_GOAL_YEARS * 12 ? stagesDone >= 3 : stagesDone >= 4,
  );
  return new Set<string>([
    ...STAGE_KEYS.filter((k) => !done.has(k)),
    ...goals.map((g) => g.key),
    ...ctx.protection.filter((x) => !x.done).map((x) => x.key),
    ...(ctx.newGoals ? NEW_GOAL_CATEGORIES.map((c) => `${NEW_GOAL_PREFIX}${c}`) : []),
  ]);
}

/**
 * Why a schema 3 answer cannot be stored (the first problem, as the retry is
 * shown it), or its phases dated by code. The content design's plan and
 * now-step checks, in the order the plan lists them (slice 7b Task 7b.4).
 */
export function checkPlanV3(answer: PlanAnswerV3, ctx: PlanCheckContext): { error: string } | { phases: ProjectedPhase[] } {
  const fail = (error: string) => ({ error });
  const phases = answer.phases;
  if (phases.length > MAX_PHASES) return fail(`The plan has ${phases.length} phases. Use at most ${MAX_PHASES}.`);
  if (phases.length > 0 && phases[phases.length - 1]!.endsWhen.kind !== 'ongoing') {
    const n = phases.length;
    return fail(`The last phase must be { "kind": "ongoing" }: the plan runs on after phase ${n} ends. Add a last phase that is "ongoing", or make phase ${n} "ongoing".`);
  }
  const funded = new Set(phases.flatMap((p) => p.allocations.filter((a) => a.amountMonthly > 0).map((a) => a.purpose)));
  const goalKeys = new Set(ctx.goals.map((g) => g.key));
  for (const [i, p] of phases.entries()) {
    const e = p.endsWhen;
    if (e.kind === 'ongoing' && i < phases.length - 1) return fail(`Only the last phase may be "ongoing". Phase ${i + 1} is "ongoing" and is not the last.`);
    if (e.kind === 'stage-done' && !isStageKey(e.stage)) return fail(`Phase ${i + 1} ends on stage "${e.stage}", which is not a stage key. Use a key from journey.stages.`);
    if (e.kind === 'debt-paid' && !(ctx.debtKeys && e.debt in ctx.debtKeys)) {
      return fail(`Phase ${i + 1} ends when ${e.debt} is paid off, which is not a key in debts. Use a debt key from debts.`);
    }
    if (e.kind === 'goal-reached' && !goalKeys.has(e.goal) && !(e.goal.startsWith(NEW_GOAL_PREFIX) && funded.has(e.goal))) {
      return fail(`Phase ${i + 1} ends when ${e.goal} is reached, which is not one of their goals or a new goal the plan funds.`);
    }
  }
  const viewDone = new Set(ctx.inputs.stages.filter((s) => s.status === 'done').map((s) => s.key as string));
  let last: { stage: string; phase: number } | null = null;
  for (const [i, p] of phases.entries()) {
    if (p.endsWhen.kind !== 'stage-done') continue;
    const stage = p.endsWhen.stage;
    if (viewDone.has(stage)) return fail(`Phase ${i + 1} ends on ${stage}, which is already done.`);
    if (last && STAGE_KEYS.indexOf(stage as StageKey) <= STAGE_KEYS.indexOf(last.stage as StageKey)) {
      return fail(`Phase ${i + 1} ends on ${stage}, which comes before ${last.stage} where phase ${last.phase} ends. Put the phases in journey order.`);
    }
    last = { stage, phase: i + 1 };
  }
  const first = checkPlan(phases[0]!, ctx.freeCash, ctx.allowed);
  if (first) return fail(`Phase 1: ${first}`);
  // A match they cannot get (no workplace plan, no match) asks nothing of the plan.
  const matchOnly = ctx.currentStage === 'employer-match' && !ctx.inputs.matchApplies;
  if (ctx.freeCash > 0 && !matchOnly && !phases[0]!.allocations.some((a) => a.purpose === ctx.currentStage && a.amountMonthly > 0)) {
    return fail(`Phase 1 puts nothing toward ${ctx.currentStage}, the stage they are on (journey.currentStageKey). Give it money.`);
  }
  const idle1 = unassignedProblem(1, phases[0]!.allocations, ctx.freeCash);
  if (idle1) return fail(idle1);
  if (viewDone.has('invest-rate')) {
    const invest1 = investingProblem(1, phases[0]!.allocations, ctx.freeCash, ctx.currentStage, new Set([...ctx.allowed].filter((x) => !viewDone.has(x))), ctx.inputs);
    if (invest1) return fail(invest1);
  }
  const projected = projectPhases(
    phases.map((p) => ({ title: p.title, endsWhen: p.endsWhen as ProjectedEnds, allocations: p.allocations })),
    ctx.inputs,
  );
  if ('error' in projected) return projected;
  for (const [i, p] of projected.phases.entries()) {
    if (i === 0) continue;
    const allowed = phaseAllowedPurposes(p, ctx);
    for (const q of phases.slice(0, i)) for (const a of q.allocations) if (CONTINUING.has(a.purpose) && a.amountMonthly > 0) allowed.add(a.purpose);
    const bad = [...new Set(phases[i]!.allocations.map((a) => a.purpose).filter((x) => !allowed.has(x)))];
    if (bad.length > 0) {
      const done = bad.filter((x) => (p.doneAtStart as string[]).includes(x));
      const why = done.length === bad.length ? `already done by the time phase ${i + 1} starts` : 'not open when it starts';
      return fail(`Phase ${i + 1} funds ${bad.join(', ')}, which is ${why}. Phase ${i + 1} may fund: ${[...allowed].join(', ')}.`);
    }
    if (phases[i]!.allocations.some((a) => !(a.amountMonthly >= 0))) return fail(`Phase ${i + 1}: every amountMonthly must be zero or more.`);
    // Every phase works on the stage it starts on, as phase 1 does, so the
    // journey's current stage is always in the read-time current phase.
    const startOn = p.stageAtStart;
    const free = !(startOn === 'employer-match' && !ctx.inputs.matchApplies) && p.freeCash > 0;
    if (free && !phases[i]!.allocations.some((a) => a.purpose === startOn && a.amountMonthly > 0)) {
      return fail(`Phase ${i + 1} starts on ${startOn}, the stage they will be on then, and puts nothing toward it. Give it money.`);
    }
    const total = Math.round(phases[i]!.allocations.reduce((s, a) => s + a.amountMonthly, 0));
    if (total > p.freeCash) {
      return fail(`Phase ${i + 1} adds up to $${total} a month, more than the $${p.freeCash} it has (what is left each month plus the minimums of the debts paid off before it). Bring it to $${p.freeCash} or less.`);
    }
    const idle = unassignedProblem(i + 1, phases[i]!.allocations, p.freeCash);
    if (idle) return fail(idle);
    if ((p.doneAtStart as string[]).includes('invest-rate')) {
      const invest = investingProblem(i + 1, phases[i]!.allocations, p.freeCash, p.stageAtStart, allowed, ctx.inputs);
      if (invest) return fail(invest);
    }
  }
  // A Roth IRA only under its income limit (loop 3).
  if (ctx.rothAllowed === false) {
    for (const [i, p] of phases.entries()) {
      if (p.allocations.some((a) => a.amountMonthly > 0 && /\broth ira\b/i.test(a.account) && !/backdoor/i.test(a.account))) {
        return fail(`Phase ${i + 1} puts money into a Roth IRA, but their income is over the Roth IRA limit (facts.contributionRoom.ira.roth). Use a traditional IRA, or a backdoor Roth IRA (a traditional IRA contribution moved into a Roth), and say which.`);
      }
    }
  }
  // Cash moved now into a goal comes from above the emergency fund, in phase 1 only (loop 3).
  const moved = phases.map((p) => p.allocations.reduce((s, a) => s + Math.max(0, a.movedNow ?? 0), 0));
  if (moved.slice(1).some((x) => x > 0)) return fail('Only phase 1 may move cash now (movedNow). Move it in phase 1.');
  const movedTo = phases[0]?.allocations.filter((a) => (a.movedNow ?? 0) > 0 && !(a.purpose.startsWith(GOAL_PREFIX) || a.purpose.startsWith(NEW_GOAL_PREFIX) || a.purpose === 'high-interest-debt' || a.purpose === 'low-interest-debt')) ?? [];
  if (movedTo.length > 0) return fail(`movedNow goes only onto a goal or a debt, not ${movedTo[0]!.purpose}.`);
  if (moved[0]! > 0) {
    const spare = Math.max(0, Math.round(ctx.inputs.cash - (ctx.emergencyFundTarget ?? 0)));
    if (moved[0]! > spare) return fail(`Phase 1 moves $${Math.round(moved[0]!).toLocaleString('en-US')} of cash now (movedNow), more than the $${spare.toLocaleString('en-US')} of cash above the emergency fund target. Move at most $${spare.toLocaleString('en-US')}.`);
  }
  // A yearly limit, as a monthly most, on each tax-advantaged account type (loop 2: $26,246 into a Roth IRA at once).
  for (const [i, p] of phases.entries()) {
    for (const cap of ctx.contributionCaps ?? []) {
      const put = Math.round(p.allocations.filter((a) => accountType(a.account) === cap.type).reduce((s, a) => s + a.amountMonthly, 0));
      if (put > cap.monthlyMax + 1) {
        return fail(`Phase ${i + 1} puts $${put.toLocaleString('en-US')} a month into ${cap.label}, more than the $${cap.monthlyMax.toLocaleString('en-US')} a month its yearly limit of ${cap.yearly} allows (facts.contributionRoom). Put the rest in the next account in line: ${cap.next}.`);
      }
    }
  }
  const priority = [...ctx.goals.map((g) => g.key), ...[...funded].filter((x) => x.startsWith(NEW_GOAL_PREFIX))];
  const given = answer.goalPriority.map((g) => g.key);
  if (given.length !== priority.length || new Set(given).size !== given.length || !priority.every((k) => given.includes(k))) {
    return fail(`goalPriority must list each of these keys once: ${priority.join(', ') || 'none (an empty list)'}.`);
  }
  if (answer.nowSteps.length > MAX_NOW_STEPS_ANSWER) return fail(`nowSteps has ${answer.nowSteps.length} steps. Use at most ${MAX_NOW_STEPS_ANSWER}.`);
  const phase1 = [...new Set(phases[0]!.allocations.filter((a) => a.amountMonthly > 0).map((a) => a.purpose))];
  const open = ctx.protection.filter((x) => !x.done && !phase1.includes(x.key)).map((x) => x.key);
  const seen = new Set<string>();
  for (const n of answer.nowSteps) {
    if (n.purpose === SPENDING_GAP_KEY && ctx.spendingGap) {
      seen.add(n.purpose);
      continue;
    }
    if (!phase1.includes(n.purpose) && !open.includes(n.purpose)) {
      return fail(`nowSteps has a step for ${n.purpose}, which phase 1 does not fund and is not an open protection item.`);
    }
    if (seen.has(n.purpose)) return fail(`nowSteps has two steps for ${n.purpose}. Give each purpose one step.`);
    seen.add(n.purpose);
  }
  // Every allocation, then the open protection items in checklist order, as far as 8 steps go.
  const required = [...phase1, ...open].slice(0, Math.max(phase1.length, MAX_NOW_STEPS_ANSWER));
  const missing = required.find((k) => !seen.has(k));
  if (missing) return fail(`nowSteps has no step for ${missing}. Every phase 1 allocation and every open protection item gets one step.`);
  if (ctx.spendingGap && !seen.has(SPENDING_GAP_KEY)) {
    return fail(`They spend more than they take home. Add at least one nowSteps step with purpose "${SPENDING_GAP_KEY}": a concrete cut this month, naming the category or merchant and the amount from the spending data.`);
  }

  const texts: Array<[string, string]> = [
    ['summary', answer.summary],
    ...phases.flatMap((p, i): Array<[string, string]> => [
      [`phases[${i}].title`, p.title],
      [`phases[${i}].focus`, p.focus],
      ...p.allocations.map((a, j): [string, string] => [`phases[${i}].allocations[${j}].why`, a.why]),
    ]),
    ...answer.goalPriority.map((g, i): [string, string] => [`goalPriority[${i}].why`, g.why]),
    ...answer.nowSteps.flatMap((n, i): Array<[string, string]> => [[`nowSteps[${i}].title`, n.title], [`nowSteps[${i}].detail`, n.detail]]),
  ];
  // The years code worked out (each phase's start and end) may be named too: they are the plan's own dates.
  const codeYears = projected.phases.flatMap((p) => [p.startsMonth, p.endsMonth ?? ''].filter(Boolean).map((m) => m.slice(0, 4)));
  const givenYears = new Set<string>([...(ctx.givenYears ?? []), ...codeYears]);
  const statesADate = (t: string) =>
    [...t.matchAll(new RegExp(STATES_A_DATE.source, 'gi'))].some((m) => !givenYears.has(/(19|20)\d{2}/.exec(m[0])?.[0] ?? ''));
  const dated = texts.filter(([, t]) => statesADate(t)).map(([, t]) => `"${t}"`);
  if (dated.length > 0) return fail(`These state a date: ${[...new Set(dated)].join(', ')}. Code dates every phase, so write no month, year or date.`);
  // A goal the plan reaches after the date they want it by is never promised by that date (eval 2026-11-29: "by 2029" for a phase that ends in 2030).
  const wanted = new Map<string, string>([
    ...ctx.goals.flatMap((g): Array<[string, string]> => (g.wantedBy ? [[g.key, g.wantedBy]] : [])),
    ...phases.flatMap((p) => p.allocations.flatMap((a): Array<[string, string]> => (a.wantedBy ? [[a.purpose, a.wantedBy]] : []))),
  ]);
  for (const [i, p] of phases.entries()) {
    if (p.endsWhen.kind !== 'goal-reached') continue;
    const by = wanted.get(p.endsWhen.goal);
    const reach = projected.phases[i]?.endsMonth;
    if (!by || !reach || reach.slice(0, 7) <= by.slice(0, 7)) continue;
    const byYear = by.slice(0, 4);
    const reachYear = reach.slice(0, 4);
    if (byYear === reachYear) continue;
    for (const [name, t] of texts) {
      if (new RegExp(`\\b${byYear}\\b`).test(t) && !new RegExp(`\\b${reachYear}\\b`).test(t)) {
        return fail(`${name}: it says ${byYear}, but the plan reaches ${p.endsWhen.goal} in ${reachYear}, later than the ${by.slice(0, 7)} they want it by. Say plainly that it comes later than they hoped, or change the amounts so it is reached in time.`);
      }
    }
  }
  // A multiple of their spending is code's (the invest-multiple target), never the model's own.
  if (ctx.investMultiple) {
    const m = ctx.investMultiple;
    for (const [name, t] of texts) {
      const hit = /\b(\d+(?:\.\d+)?)\s+times\b[^.]{0,50}\bspend/i.exec(t);
      if (!hit) continue;
      const wrong = Math.round(Number(hit[1])) !== Math.round(m.multiple);
      if (wrong || (m.netOfRent && !/\brent/i.test(t))) {
        return fail(`${name}: it says ${hit[1]} times their spending. The target is ${m.phrase}, as howPhasesEnd.investMultiple.describedAs says. Use those words, never a multiple of your own.`);
      }
      // The figures beside it are the target on this basis (with the suggestions counted), never one from before (loop 3).
      if (m.describedAs) {
        const allowedNums = new Set([...m.describedAs.matchAll(/\$([\d,]+)/g)].map((x) => Number(x[1]!.replace(/,/g, ''))));
        if (m.investedNow != null) allowedNums.add(m.investedNow);
        // Only the figure the multiple is about: the last one just before "N times" ("$746,016, which is 25 times").
        const before = t.slice(Math.max(0, hit.index - 45), hit.index);
        const near = [...before.matchAll(/\$(\d{1,3}(?:,\d{3})+|\d+)/g)].pop();
        const stray = near && !allowedNums.has(Number(near[1]!.replace(/,/g, ''))) ? near : undefined;
        if (stray) return fail(`${name}: it names $${stray[1]} with the target, but on the money this plan is checked on the target is ${m.describedAs}. Use those figures.`);
      }
    }
  }
  if (ctx.figures) {
    const f = ctx.figures;
    const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.005);
    for (const [name, t] of texts) {
      for (const m of t.matchAll(SAYS_HAVE)) {
        const figure = m[1] ?? m[2]!;
        const n = Number(figure.replace(/,/g, ''));
        // "until you have $X" names the target, as it should.
        const until = /\b(until|once|when|by the time)\s*$/i.test(t.slice(0, m.index));
        if (!until && f.targets.some((x) => near(n, x)) && !f.current.some((x) => near(n, x))) {
          return fail(`${name}: it calls $${figure} what they have now, but $${figure} is a target. They have $${f.investedNow.toLocaleString('en-US')} invested now (howPhasesEnd.investMultiple.investedNow).`);
        }
      }
    }
  }
  // Every figure named as a target is a target on this basis, never one from before the corrections (loop 4).
  if (ctx.figures && ctx.figures.targets.length > 0) {
    const f = ctx.figures;
    const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.005);
    const own = new Set(phases.flatMap((p) => p.allocations.flatMap((a) => [a.amountMonthly, a.amountMonthly * 12, a.targetAmount ?? -1, a.movedNow ?? -1])));
    const AS_TARGET = /\b(?:target(?: of)?|until (?:it|they|you|your [a-z ]{1,25}) (?:reach(?:es)?|ha(?:s|ve)|hold(?:s)?)|reach(?:es)?|goal of|cushion of|fund of)\s+(?:about\s+)?\$(\d{1,3}(?:,\d{3})+|\d+)/gi;
    for (const [name, t] of texts) {
      for (const m of t.matchAll(AS_TARGET)) {
        const n = Number(m[1]!.replace(/,/g, ''));
        if (f.targets.some((x) => near(n, x)) || f.current.some((x) => near(n, x)) || own.has(n)) continue;
        const usd = (x: number) => `$${Math.round(x).toLocaleString('en-US')}`;
        return fail(`${name}: it names $${m[1]} as a target, but no target on the money this plan is checked on is $${m[1]}. The targets are ${[...new Set(f.targets)].map(usd).join(', ')}.`);
      }
    }
  }
  // A length of time in the model's words is one code worked out: a phase's run, or a span it was given (loop 2).
  const spans = projected.phases.flatMap((p) => (p.endIndex == null ? [] : [p.endIndex - p.startIndex]));
  const okMonths = new Set<number>([...spans, ...projected.phases.flatMap((p) => (p.endIndex == null ? [] : [p.endIndex])), ...(ctx.knownSpans?.months ?? [])]);
  const okYears = new Set<number>([...[...okMonths].flatMap((m) => [Math.floor(m / 12), Math.round(m / 12), Math.ceil(m / 12)]), ...(ctx.knownSpans?.years ?? [])]);
  for (const [name, t] of texts) {
    for (const m of t.matchAll(STATES_A_LENGTH)) {
      const n = NUMBER_WORDS[m[1]!.toLowerCase()] ?? Number(m[1]);
      const years = m[2]!.toLowerCase().startsWith('year');
      const ok = years ? okYears.has(n) : [n - 1, n, n + 1].some((x) => okMonths.has(x));
      if (!ok) return fail(`${name}: it says ${m[1]} ${m[2]}, which is not how long any phase runs. Code dates the phases: say how long only as a phase runs (${spans.join(', ')} months).`);
    }
  }
  const prose = texts.filter(([k]) => !k.endsWith('.title'));
  const long = sentenceViolations(Object.fromEntries(prose));
  if (long.length > 0) {
    // Which text and how it starts, so the retry knows exactly what to shorten.
    const name = long[0]!.split(' ')[0]!;
    const t = prose.find(([k]) => k === name)?.[1] ?? '';
    return fail(`${long[0]!.replace('Write at most 4.', `Write at most 4: join two of them or cut one.`)} It starts "${t.slice(0, 70)}${t.length > 70 ? '...' : ''}".`);
  }
  for (const [name, t] of texts) {
    const jargon = jargonProblem(t);
    if (jargon) return fail(`${name}: ${jargon}`);
  }
  if (ctx.textGate) {
    for (const [name, t] of texts) {
      const problem = ctx.textGate(t);
      if (problem) return fail(`${name}: ${problem}`);
    }
  }
  return { phases: projected.phases };
}
type ProjectedEnds = Parameters<typeof projectPhases>[0][number]['endsWhen'];

// ── When it is written ──────────────────────────────────────────────────────

/** A day, short by the daily run's slack (DUE_SLACK_MS in actions-refresh.ts), so the next day's run finds it due. */
export const PLAN_DEBOUNCE_MS = 20 * 60 * 60 * 1000;
/** Annual income is compared in steps of this much, so a small raise is not a big change. */
const INCOME_STEP = 5000;

/**
 * The digest of what makes a plan out of date (spec §3): the debt accounts,
 * the goals, income rounded to $5,000 a year, dependents, the employer match,
 * the retirement age they set, and their workplace plan contribution. An
 * unanswered contribution is left out (JSON.stringify drops undefined), so
 * only households that answered get a new fingerprint. The stage reached is
 * not in it (slice 7c): the phase they are in is read, so a phase that ends as
 * planned needs no rewrite, and `planIsStale` catches a stage the plan did not
 * foresee.
 */
export function planFingerprint(ctx: PathContext): string {
  return digest(fingerprintFacts(ctx));
}

/** The fingerprint every plan before slice 7c was written with: `planFingerprint` plus the stage reached. A stored one that still matches counts as unchanged. */
export function legacyPlanFingerprint(ctx: PathContext, view: Pick<JourneyView, 'currentStageKey'>): string {
  const { contribution, ...facts } = fingerprintFacts(ctx);
  return digest({ ...facts, stage: view.currentStageKey, contribution });
}

function fingerprintFacts(ctx: PathContext) {
  return {
    debts: ctx.debtAccounts.map((a) => a.id).sort(),
    goals: ctx.goals.map((g) => g.id).sort(),
    income: Math.round(ctx.annualIncome / INCOME_STEP),
    dependents: ctx.dependentCount,
    match: ctx.employerMatchPct,
    retirementAge: ctx.retirementAgeSet ? ctx.retirementAge : null,
    contribution: ctx.workplaceContributionPct ?? undefined,
  };
}

function digest(facts: object): string {
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}

/**
 * Whether the phase they are in no longer fits the journey: it puts money
 * somewhere but nothing toward the stage they are on (a stage marked by hand,
 * or one come undone). The match stage is exempt, as in `checkPlanV3`, since
 * it may cost nothing.
 */
export function planIsStale(allocations: ReadonlyArray<{ purpose: string; amountMonthly: number }>, stage: string): boolean {
  if (stage === 'employer-match') return false;
  const funded = allocations.filter((a) => a.amountMonthly > 0);
  return funded.length > 0 && !funded.some((a) => a.purpose === stage);
}

/** The household's day of the month (1 to 28) for its monthly rewrite: the tenant id's hash mod 28, so rewrites spread over the month. */
export function planDueDay(tenantId: string): number {
  return (parseInt(createHash('sha256').update(tenantId).digest('hex').slice(0, 8), 16) % 28) + 1;
}

/** The latest midnight UTC on `dueDay` at or before `now`. */
export function lastDueDate(now: Date, dueDay: number): Date {
  const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), dueDay));
  return now.getTime() >= thisMonth.getTime()
    ? thisMonth
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, dueDay));
}

/** Whether the stored plan's fingerprint is still the household's: today's, or the legacy one it was written with before slice 7c. */
export function fingerprintHolds(stored: Pick<StoredFinancialPlan, 'fingerprint'>, fingerprint: string, legacyFingerprint?: string): boolean {
  return stored.fingerprint === fingerprint || (legacyFingerprint !== undefined && stored.fingerprint === legacyFingerprint);
}

/**
 * Whether the plan should be written now: there is none, or (at least a day
 * after the last write) the plan is stale (`planIsStale`), the fingerprint
 * changed (`fingerprintHolds`), or the household's due day has come round
 * since it was written.
 */
export function planIsDue(input: {
  stored: Pick<StoredFinancialPlan, 'writtenAt' | 'fingerprint'> | null;
  fingerprint: string;
  legacyFingerprint?: string;
  stale?: boolean;
  now: Date;
  dueDay: number;
}): boolean {
  const { stored, fingerprint, legacyFingerprint, stale = false, now, dueDay } = input;
  if (!stored) return true;
  const writtenAt = new Date(stored.writtenAt);
  if (now.getTime() - writtenAt.getTime() < PLAN_DEBOUNCE_MS) return false;
  if (stale || !fingerprintHolds(stored, fingerprint, legacyFingerprint)) return true;
  return writtenAt.getTime() < lastDueDate(now, dueDay).getTime();
}

/**
 * How long a retry waits once PLAN_BACKOFF_AFTER_FAILURES writes in a row have
 * failed (owner decision 2026-11-26): 3 days, short by the daily run's slack
 * like PLAN_DEBOUNCE_MS, so the third day's run finds it due. The first failure
 * is retried on the next daily run (PLAN_DEBOUNCE_MS). The claim applies both
 * (financial-plan-store.ts claimPlanAttempt).
 */
export const PLAN_RETRY_BACKOFF_MS = 3 * 24 * 60 * 60 * 1000 - 4 * 60 * 60 * 1000;
export const PLAN_BACKOFF_AFTER_FAILURES = 2;

/**
 * What a household with no plan and nothing missing is told it waits on.
 * `pending` (the copy says within a day) only while no write has failed, since
 * a failure means the next try may be 3 days off. `delayed` after that.
 */
export function pendingStatus(failures: number): 'pending' | 'delayed' {
  return failures > 0 ? 'delayed' : 'pending';
}

/** What a household lacks before a plan can be written, or null when nothing. Nothing connected, or no spending yet, means no money left each month to split. */
export function planWaitingOn(ctx: Pick<PathContext, 'accountCount' | 'netMonthlySavings'>): 'needs-accounts' | 'needs-spending' | null {
  if (ctx.accountCount === 0) return 'needs-accounts';
  if (ctx.netMonthlySavings === null) return 'needs-spending';
  return null;
}

// ── The read-only view ───────────────────────────────────────────────────────

export interface PlanGroup {
  purpose: string;
  kind: PlanPurposeKind;
  /** The stage's title as the journey shows it, the goal's name, or the protection item's title. */
  title: string;
  /** The stage's position, 1 based. Null on a goal or a protection item. */
  step: number | null;
  totalMonthly: number;
  allocations: Array<{ amountMonthly: number; account: string; why: string }>;
  /** A new goal's category, target and date (kind 'new-goal'). Null on every other kind. */
  newGoal: { category: NewGoalCategory; targetAmount: number | null; wantedBy: string | null } | null;
}

export interface FinancialPlanView {
  summary: string;
  monthlyFreeCash: number;
  /** The total of the groups shown, so the page's line adds up to what it lists. */
  allocatedMonthly: number;
  writtenAt: string;
  groups: PlanGroup[];
  timeline: Array<{ when: string; milestone: string }>;
}

/**
 * The plan as the Plans page shows it: allocations grouped by purpose, stages
 * in journey order, then goals in the plan's order, then a scenario's new goals
 * (by name, dropped without one), then protection items in
 * the checklist's order. A stage is titled as `journey` (the household's
 * evaluated journey) titles it, so the two pages name it the same. A goal no
 * longer active (`goalNames` has no entry) is left out, and the next run
 * rewrites the plan without it (its id leaves the fingerprint).
 */
export function planView(
  plan: StoredFinancialPlan,
  goalNames: ReadonlyMap<string, string>,
  journey: Pick<JourneyView, 'stages'>,
): FinancialPlanView {
  const stageTitles = new Map<string, string>(journey.stages.map((s) => [s.key, s.title]));
  const groups = new Map<string, PlanGroup & { rank: number }>();
  plan.allocations.forEach((a, index) => {
    const kind = purposeKind(a.purpose);
    if (!kind) return;
    let title: string;
    let step: number | null = null;
    let rank: number;
    if (kind === 'stage') {
      const i = STAGE_KEYS.indexOf(a.purpose as (typeof STAGE_KEYS)[number]);
      title = stageTitles.get(a.purpose)!;
      step = i + 1;
      rank = i;
    } else if (kind === 'goal') {
      const name = goalNames.get(a.purpose.slice(GOAL_PREFIX.length));
      if (name === undefined) return;
      title = name;
      rank = 100 + index;
    } else if (kind === 'new-goal') {
      if (!a.name) return;
      title = a.name;
      rank = 500 + index;
    } else {
      const item = a.purpose.slice(PROTECTION_PREFIX.length) as (typeof PROTECTION_ITEMS)[number];
      title = PROTECTION_COPY[item].title;
      rank = 1000 + PROTECTION_ITEMS.indexOf(item);
    }
    const newGoal =
      kind === 'new-goal'
        ? { category: a.purpose.slice(NEW_GOAL_PREFIX.length) as NewGoalCategory, targetAmount: a.targetAmount ?? null, wantedBy: a.wantedBy ?? null }
        : null;
    const group = groups.get(a.purpose) ?? { purpose: a.purpose, kind, title, step, totalMonthly: 0, allocations: [], newGoal, rank };
    group.totalMonthly += a.amountMonthly;
    group.allocations.push({ amountMonthly: a.amountMonthly, account: a.account, why: a.why });
    groups.set(a.purpose, group);
  });
  const ordered = [...groups.values()].sort((x, y) => x.rank - y.rank).map(({ rank, ...g }) => {
    void rank;
    return g;
  });
  return {
    summary: plan.summary,
    monthlyFreeCash: plan.monthlyFreeCash,
    allocatedMonthly: ordered.reduce((sum, g) => sum + g.totalMonthly, 0),
    writtenAt: plan.writtenAt,
    groups: ordered,
    timeline: plan.timeline,
  };
}

/**
 * What the Debt page suggests above the minimums: the plan's debt money, both
 * debt stages, or null when it puts none there. One pool, paid highest rate
 * first, exactly as the phase projector pays it (phase-projector.ts), so the
 * Debt page's payoff months are the plan's.
 */
export function highInterestExtra(plan: StoredFinancialPlan): number | null {
  const total = plan.allocations
    .filter((a) => a.purpose === 'high-interest-debt' || a.purpose === 'low-interest-debt')
    .reduce((sum, a) => sum + a.amountMonthly, 0);
  return total > 0 ? Math.round(total) : null;
}
