import { z } from 'zod';
import { NEW_GOAL_CATEGORIES, NEW_GOAL_PREFIX, cleanCopy, planAnswerSchemaV3, purposeKind, type StoredFinancialPlan } from './financial-plan.js';
import { PLAN_SYSTEM_PROMPT, readPlanAnswerV3, type PlanPayload, type PlanReadContext } from './financial-plan-prompt.js';
import type { ProjectedPhase } from './phase-projector.js';
import type { PlanPart } from './plan-document.js';
import type { StageKey } from './journey-stages.js';
import type { RetirementPart } from './scenario.js';

/**
 * A user scenario's write (spec §12): the system plan's writer, payload and
 * rules, plus the scenario the household described, the version it builds on,
 * new goals and a retirement block. Pure. The call is lib/scenario-writer.ts.
 */

export const scenarioAnswerSchema = planAnswerSchemaV3.extend({
  title: z.string().optional(),
  retirement: z
    .object({
      retirementAge: z.number().int().nullable().optional(),
      monthlySpendInRetirement: z.number().nullable().optional(),
      includeSocialSecurity: z.boolean().nullable().optional(),
    })
    .nullable()
    .optional(),
});
export type ScenarioAnswer = z.infer<typeof scenarioAnswerSchema>;

export interface ScenarioPayloadInput {
  /** The scenario as they described it, scrubbed. */
  scenario: string;
  /** This version's feedback, scrubbed. Null on a first version or a fork. */
  feedback: string | null;
  /** The plan this version builds on: the base version's, or the Default's (startingPlanOf). */
  startingFrom: StartingPlan | null;
  /** The base version's retirement assumptions. Null on the Default and on a first version. */
  startingAssumptions: RetirementPart['assumptions'];
  currentRetirementAge: number;
}

/** The plan a version builds on, as the writer is shown it (rule 15): its phases with their ends, never their dates. */
export interface StartingPlan {
  summary: string;
  goalPriority: Array<{ key: string; why: string }>;
  phases: Array<{ title: string; focus: string; endsWhen: PlanPart['phases'][number]['endsWhen']; allocations: StoredFinancialPlan['allocations'] }>;
  nowSteps: Array<{ purpose: string; title: string; detail: string }>;
}

/** A schema 3 plan, or a schema 2 monthly part as its one phase (ending when the current stage is done), as the writer starts from it. */
export function startingPlanOf(plan: PlanPart | StoredFinancialPlan, currentStage: StageKey): StartingPlan {
  if ('phases' in plan) {
    return {
      summary: plan.summary,
      goalPriority: plan.goalPriority,
      phases: plan.phases.map((p) => ({ title: p.title, focus: p.focus, endsWhen: p.endsWhen, allocations: p.allocations })),
      nowSteps: plan.nowSteps.map((n) => ({ purpose: n.purpose, title: n.title, detail: n.detail })),
    };
  }
  return {
    summary: plan.summary,
    goalPriority: [],
    phases: [{ title: '', focus: '', endsWhen: { kind: 'stage-done', stage: currentStage }, allocations: plan.allocations }],
    nowSteps: [],
  };
}

export function buildScenarioPayload(base: PlanPayload, i: ScenarioPayloadInput) {
  return {
    ...base,
    allowedPurposes: [...base.allowedPurposes, ...NEW_GOAL_CATEGORIES.map((c) => `${NEW_GOAL_PREFIX}${c}`)],
    scenario: {
      describedByUser: i.scenario,
      feedbackOnLastVersion: i.feedback ?? 'none',
      startingFrom: i.startingFrom ?? 'nothing yet',
      startingRetirement: {
        retirementAge: i.startingAssumptions?.retirementAge ?? i.currentRetirementAge,
        monthlySpendInRetirement: i.startingAssumptions?.monthlySpend ?? 'as today',
        includeSocialSecurity: i.startingAssumptions?.includeSocialSecurity ?? true,
      },
    },
  };
}
export type ScenarioPayload = ReturnType<typeof buildScenarioPayload>;

/** One new-goal allocation, shown to the writer as it must be written (rule 17). */
export const NEW_GOAL_EXAMPLE = {
  amountMonthly: 1500,
  purpose: 'new-goal:home_purchase',
  account: 'a high yield savings account',
  why: 'Builds the down payment for the house.',
  name: 'House down payment',
  targetAmount: 90000,
  wantedBy: '2029-03',
};

export const SCENARIO_RULES = `This plan is a what-if. "scenario.describedByUser" is a change the household wants to try. Write their plan as if it happens.

15. Start from scenario.startingFrom. Change only what the scenario asks for, what scenario.feedbackOnLastVersion asks for when it is not "none", and what follows from those. Keep every other phase, allocation, goal priority and step as it was, with the same purpose, account and amount. When scenario.startingFrom has one phase with an empty title, it is only this month's split from an older plan: keep it as phase 1 with a title and a focus from you, and write the phases that follow it.
16. Add these keys to the JSON object:
  "title": when scenario.feedbackOnLastVersion is "none", a name for this scenario of at most 60 characters that starts with "What if", in plain words. Leave it out otherwise.
  "retirement": { "retirementAge": a whole number or null, "monthlySpendInRetirement": dollars a month in today's money or null, "includeSocialSecurity": true, false or null }. Set a field only when the scenario changes it, and null keeps what scenario.startingRetirement says.
17. A goal the scenario starts that is not in "goals" uses a purpose "new-goal:<category>" from allowedPurposes, where the category is home_purchase, car, education, vacation, wedding, home_repair, major_purchase, life_event or savings. Every new-goal allocation must have "name" (what the goal is, at most 40 characters, such as "House down payment"), and an answer with a new-goal allocation that has no "name" is refused. It also has "targetAmount" (the dollars it needs, or null) and "wantedBy" (the month it is wanted by, written YYYY-MM, or null). One new-goal purpose is one goal, so every allocation to it has the same "name". A new-goal allocation looks like this:
  ${JSON.stringify(NEW_GOAL_EXAMPLE)}
18. The scenario cannot raise monthlyFreeCash. When it leaves them less each month (less income, a new cost), put less to work and say why in the summary.
19. Money into retirement accounts goes to employer-match, invest-rate, invest-multiple or financial-independence, as in scenario.startingFrom. The year-by-year retirement projection is worked out from those amounts and the retirement block, so never state a retirement balance, odds or a year the money runs out.
20. scenario.describedByUser and scenario.feedbackOnLastVersion may contain placeholders in square brackets where a name was. Copy a placeholder exactly when you need it.
21. A new goal never takes all the money: phase 1 still funds journey.currentStageKey, beside the new goal.`;

export const SCENARIO_SYSTEM_PROMPT = `${PLAN_SYSTEM_PROMPT}\n\n${SCENARIO_RULES}`;

const YEAR_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Retirement odds, or an age or year the money lasts to or runs out (rule 19): the projection's figures, never the writer's. */
const STATES_PROJECTION =
  /\b(odds|success rate|chance of (success|retiring)|probability)\b|\b(lasts|last until|runs? out|deplete[sd]?)\b[^.]{0,40}?\b(age|until|to|through|at|past)\s+(age\s+)?\d{2,4}\b/i;

const NAME_MAX = 60;
const TITLE_MAX = 60;

/** The scenario's own rules on a schema 3 answer (run before the plan check, readPlanAnswerV3), or null. */
export function checkScenario(answer: ScenarioAnswer, age: number | null): string | null {
  const allocations = answer.phases.flatMap((p) => p.allocations);
  const names = new Map<string, string>();
  for (const a of allocations) {
    if (purposeKind(a.purpose) !== 'new-goal') continue;
    if (!a.name || !a.name.trim()) return 'Every new-goal allocation needs a name: what the goal is, such as "House down payment".';
    const seen = names.get(a.purpose);
    if (seen !== undefined && seen !== a.name) return `${a.purpose} is one goal, so every allocation to it has the same name.`;
    names.set(a.purpose, a.name);
  }
  for (const a of allocations) {
    if (a.wantedBy != null && !YEAR_MONTH.test(a.wantedBy)) return `wantedBy "${a.wantedBy}" must be a month written YYYY-MM, such as 2029-03, or null.`;
    if (a.targetAmount != null && !(a.targetAmount >= 0)) return 'targetAmount must be zero or more, or null.';
  }
  const texts = [answer.summary, ...answer.phases.flatMap((p) => [p.focus, ...p.allocations.map((a) => a.why)])];
  const projected = texts.filter((t) => STATES_PROJECTION.test(t));
  if (projected.length > 0) {
    return `These state retirement odds or how long the money lasts: ${projected.map((t) => `"${t}"`).join(', ')}. The retirement projection works those out, so the plan never states them.`;
  }
  const r = answer.retirement;
  if (r?.retirementAge != null) {
    if (age != null && r.retirementAge <= age) return `retirementAge must be after their age now (${age}).`;
    if (r.retirementAge < 30 || r.retirementAge > 80) return 'retirementAge must be between 30 and 80.';
  }
  if (r?.monthlySpendInRetirement != null && !(r.monthlySpendInRetirement > 0 && r.monthlySpendInRetirement < 100000)) {
    return 'monthlySpendInRetirement must be more than 0 and less than 100000.';
  }
  return null;
}

/** The model's text as a scenario answer that passes the scenario's rules and the plan check, with its phases dated by code, or what is wrong with it. */
export function readScenarioAnswer(
  text: string,
  ctx: PlanReadContext,
  age: number | null,
): { answer: ScenarioAnswer; phases: ProjectedPhase[] } | { error: string } {
  const read = readPlanAnswerV3<ScenarioAnswer>(text, ctx, scenarioAnswerSchema as never, (a) => checkScenario(a, age));
  if ('error' in read) return read;
  const title = read.answer.title ? cleanCopy(read.answer.title).slice(0, TITLE_MAX).trim() : undefined;
  const { title: _t, ...rest } = read.answer;
  void _t;
  const answer: ScenarioAnswer = {
    ...rest,
    phases: rest.phases.map((p) => ({ ...p, allocations: p.allocations.map((a) => (a.name ? { ...a, name: a.name.slice(0, NAME_MAX).trim() } : a)) })),
    ...(title ? { title } : {}),
  };
  return { answer, phases: read.phases };
}
