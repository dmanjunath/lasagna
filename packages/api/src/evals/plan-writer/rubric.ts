import { llmClaudeCli } from '../../lib/llm.js';

/**
 * The LLM rubric grader: one `claude -p --json-schema` call (the developer's
 * subscription, through lib/llm.ts) that scores a written plan 1 to 5 on five
 * dimensions, given the household's facts as code computes them and the plan
 * as the household reads it.
 */

export const RUBRIC_DIMENSIONS = ['soundness', 'clarity', 'completeness', 'consistency', 'actionability'] as const;
export type RubricDimension = (typeof RUBRIC_DIMENSIONS)[number];

export interface RubricGrade {
  scores: Record<RubricDimension, { score: number; reason: string }>;
  /** The single weakest thing in the plan, quoted or named. */
  worst: string;
  mean: number;
  model: string;
}

const SCORE = { type: 'object', properties: { score: { type: 'integer', minimum: 1, maximum: 5 }, reason: { type: 'string' } }, required: ['score', 'reason'] };

export const RUBRIC_SCHEMA = {
  type: 'object',
  properties: {
    ...Object.fromEntries(RUBRIC_DIMENSIONS.map((d) => [d, SCORE])),
    worst: { type: 'string' },
  },
  required: [...RUBRIC_DIMENSIONS, 'worst'],
};

export const RUBRIC_SYSTEM = `You grade one household's written financial plan. You are a strict, experienced financial planner reviewing a junior's work. You get the household's facts as our code computes them, and the plan exactly as the household reads it.

Score each dimension from 1 (poor) to 5 (excellent), with a reason of one or two short sentences that names the specific problem or strength:
- soundness: is the advice right for these facts? The order of priorities (cash cushion, employer match, high-interest debt, emergency fund, investing, low-interest debt), the amounts, the kinds of accounts, the risks. Penalize advice that is wrong or harmful for this household.
- clarity: would an average person with no finance background understand every part on its own? Plain words, terms explained, no internal labels such as "stage" or "step 3", no jargon.
- completeness: does it use what matters in the facts (each debt, the match, the goals, one-time events, data that looks wrong), and leave nothing important out?
- consistency: do the summary, the phases, the amounts and this month's steps agree with each other and with the facts? Do the numbers add up?
- actionability: does the reader know exactly what to do this month, with amounts and where the money goes?

Then "worst": the single weakest thing in the plan, in one sentence. Grade only what is written. Use the whole scale: a 5 is rare.`;

export async function gradeWithRubric(input: { tenantId: string; facts: unknown; planText: string; model: string }): Promise<RubricGrade> {
  const res = await llmClaudeCli(
    // An empty alias map: the plan text is already what the household reads, and the eval households
    // are synthetic. Scrubbing it with their aliases turned "a Roth IRA" (an account they own is named
    // that) into "a Account 3", and the grader marked the plan down for a placeholder it never had.
    { tenantId: input.tenantId, source: 'plan-eval', descrubOutput: false, aliasMap: { forward: new Map(), reverse: new Map() } },
    {
      model: input.model,
      system: RUBRIC_SYSTEM,
      prompt: `Household facts (from our code):\n${JSON.stringify(input.facts, null, 1)}\n\nThe plan as the household reads it:\n${input.planText}`,
      jsonSchema: RUBRIC_SCHEMA,
      timeoutMs: 5 * 60 * 1000,
    },
  );
  return parseRubric(res.structured, res.model);
}

/** The CLI's structured output as a grade, with scores clamped to 1..5. */
export function parseRubric(raw: unknown, model: string): RubricGrade {
  const o = (raw ?? {}) as Record<string, { score?: unknown; reason?: unknown } | unknown>;
  const scores = Object.fromEntries(
    RUBRIC_DIMENSIONS.map((d) => {
      const v = (o[d] ?? {}) as { score?: unknown; reason?: unknown };
      const score = Math.min(5, Math.max(1, Math.round(Number(v.score) || 1)));
      return [d, { score, reason: String(v.reason ?? '') }];
    }),
  ) as RubricGrade['scores'];
  const mean = RUBRIC_DIMENSIONS.reduce((s, d) => s + scores[d].score, 0) / RUBRIC_DIMENSIONS.length;
  return { scores, worst: String(o.worst ?? ''), mean: Math.round(mean * 100) / 100, model };
}
