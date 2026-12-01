import { llmClaudeCli } from '../../lib/llm.js';

/**
 * The rubric grader for reasons: one `claude -p --json-schema` call per
 * household (the developer's subscription, through lib/llm.ts) that scores
 * each stored suggestion as the household reads it, 1 to 5, on whether its
 * reason helps them decide: clear to anyone, specific to their data, and
 * convincing that the change is right.
 */

export interface ReasonScore { index: number; usefulness: number; why: string }
export interface RubricGrade { scores: ReasonScore[]; mean: number | null; worst: string; model: string }

export const RUBRIC_SYSTEM = `You grade the suggestions a personal finance app shows one household, each a fix to how their data is filed, with Approve and Deny. You are a strict product reviewer who cares whether a real person can decide in five seconds.

For each suggestion score usefulness from 1 to 5:
5: the reason says plainly what the data shows and why the change is right, in words anyone understands, specific to this household.
3: understandable but vague, generic, or leaves the reader unsure why.
1: confusing, wrong, jargon, internal names, or it would make a careful person deny a correct fix.
Give "why" in one short sentence. Then "worst": the single weakest suggestion, in one sentence. Use the whole scale.`;

const SCHEMA = {
  type: 'object',
  properties: {
    scores: { type: 'array', items: { type: 'object', properties: { index: { type: 'integer' }, usefulness: { type: 'integer', minimum: 1, maximum: 5 }, why: { type: 'string' } }, required: ['index', 'usefulness', 'why'] } },
    worst: { type: 'string' },
  },
  required: ['scores', 'worst'],
};

export async function gradeReasons(input: { tenantId: string; model: string; items: Array<{ subject?: string; change?: string; reason: string }> }): Promise<RubricGrade | null> {
  if (input.items.length === 0) return null;
  const res = await llmClaudeCli(
    // Synthetic households, and the text is already what the household reads: no aliasing.
    { tenantId: input.tenantId, source: 'plan-eval', descrubOutput: false, aliasMap: { forward: new Map(), reverse: new Map() } },
    {
      model: input.model,
      system: RUBRIC_SYSTEM,
      prompt: `The suggestions, as shown:\n${input.items.map((s, i) => `${i}. ${s.subject ?? ''}: ${s.change ?? ''}. Why: ${s.reason}`).join('\n')}`,
      jsonSchema: SCHEMA,
      timeoutMs: 4 * 60 * 1000,
    },
  );
  return parseRubric(res.structured, res.model, input.items.length);
}

export function parseRubric(raw: unknown, model: string, n: number): RubricGrade {
  const o = (raw ?? {}) as { scores?: Array<{ index?: unknown; usefulness?: unknown; why?: unknown }>; worst?: unknown };
  const scores = (o.scores ?? [])
    .map((s) => ({ index: Number(s.index), usefulness: Math.min(5, Math.max(1, Math.round(Number(s.usefulness) || 1))), why: String(s.why ?? '') }))
    .filter((s) => Number.isInteger(s.index) && s.index >= 0 && s.index < n);
  const mean = scores.length ? Math.round((scores.reduce((t, s) => t + s.usefulness, 0) / scores.length) * 100) / 100 : null;
  return { scores, mean, worst: String(o.worst ?? ''), model };
}
