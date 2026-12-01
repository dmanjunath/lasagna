import { describe, it, expect, vi, beforeEach } from 'vitest';

// No database: the suggestions checker must never be reached from a plan write.
vi.mock('../plan-suggestions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../plan-suggestions.js')>()),
  validateSuggestions: vi.fn(async () => {
    throw new Error('the plan writer must not validate suggestions');
  }),
}));

import { agentReader, type Basis } from '../plan-agent-answer.js';
import { RunState } from '../plan-agent-refs.js';
import type { PlanReadContext } from '../financial-plan-prompt.js';

/**
 * The plan writer proposes no suggestions (they are the suggestions job's,
 * lib/suggestions-job.ts). Its reader checks the plan once, on the basis it
 * was given (which already counts every pending suggestion in "apply, then
 * tell"), and ignores any "suggestions" the model writes anyway.
 */

type B = Basis<{ monthlyFreeCash: number }>;
const basis = (free: number): B => ({ payload: { monthlyFreeCash: free }, check: { freeCash: free, grounding: new Set([free]) } as unknown as PlanReadContext });
const BASE = 7934;
const readAnswer = vi.fn((text: string, check: PlanReadContext) => {
  const { puts } = JSON.parse(text) as { puts: number };
  if (puts > check.freeCash) return { error: `It puts $${puts}, more than the $${check.freeCash} it has.` };
  return { answer: { puts }, phases: [] };
});
const answer = (puts: number, extra: Record<string, unknown> = {}) => JSON.stringify({ puts, ...extra });
const reader = () => agentReader({ base: basis(BASE), readAnswer });

describe('agentReader (no suggestions)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('checks the plan once, on the basis it was given', async () => {
    const out = await reader()(answer(BASE), new RunState());
    if ('error' in out) throw new Error(out.error);
    expect(out.answer.basis.payload.monthlyFreeCash).toBe(BASE);
    expect(readAnswer).toHaveBeenCalledTimes(1);
    expect(readAnswer.mock.calls[0]![1].freeCash).toBe(BASE);
  });

  it('ignores suggestions the model writes anyway', async () => {
    const out = await reader()(answer(BASE, { suggestions: [{ entity: 'category', ref: 'c1', field: 'groupId', value: 'cg4', reason: 'Rental costs.' }] }), new RunState());
    if ('error' in out) throw new Error(out.error);
    expect(out.answer).not.toHaveProperty('suggestions');
  });

  it('returns the check\'s error as it is', async () => {
    expect(await reader()(answer(BASE + 1), new RunState())).toEqual({ error: `It puts $${BASE + 1}, more than the $${BASE} it has.` });
  });

  it('keeps observations whose refs the run issued', async () => {
    const run = new RunState();
    const a = run.ref('account', '11111111-1111-4111-8111-111111111111');
    const out = await reader()(answer(BASE, { observations: [{ type: 'set-aside', text: 'This account is kept for college.', refs: [a] }] }), run);
    if ('error' in out) throw new Error(out.error);
    expect(out.answer.observations).toHaveLength(1);
  });

  it('the one-shot path (no run) has no observations', async () => {
    const out = await reader()(answer(BASE), undefined);
    if ('error' in out) throw new Error(out.error);
    expect(out.answer.observations).toEqual([]);
  });
});
