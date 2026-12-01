import { describe, it, expect, vi } from 'vitest';
import { applyFields, sameFacts, textFields, withClarity } from '../plan-clarity.js';

/**
 * The single clarity pass (owner, 2026-11-30): after a plan passes every
 * check, one bounded rewrite of the model-written text for an average reader.
 * No new facts, no number or date changed, every check run again on the
 * result, the original kept on any doubt, and never a second pass.
 */

const answer = {
  summary: 'Pay off your $6,800 card at 24.99% first. Then build savings.',
  goalPriority: [{ key: 'goal:g1', why: 'It has a date in 2028.' }],
  phases: [{ title: 'Pay off the card', focus: 'Clear the card first.', endsWhen: { kind: 'ongoing' }, allocations: [{ amountMonthly: 1300, purpose: 'high-interest-debt', account: 'The card with the highest rate', why: 'It charges 24.99%.' }] }],
  nowSteps: [{ purpose: 'high-interest-debt', title: 'Pay $1,300 to the card', detail: 'Set up an automatic payment.' }],
  suggestions: [{ entity: 'account', field: 'paidInFullMonthly', ref: 'a1', value: true, reason: 'Paid in full.' }],
};
const text = JSON.stringify(answer);

describe('clarity pass', () => {
  it('reads and writes back only the model-written text, never amounts, keys or suggestions', () => {
    const fields = textFields(answer);
    expect(fields).toEqual({
      summary: answer.summary,
      'goalPriority.0.why': 'It has a date in 2028.',
      'phases.0.title': 'Pay off the card',
      'phases.0.focus': 'Clear the card first.',
      'phases.0.allocations.0.why': 'It charges 24.99%.',
      'nowSteps.0.title': 'Pay $1,300 to the card',
      'nowSteps.0.detail': 'Set up an automatic payment.',
    });
    const back = applyFields(answer, { ...fields, summary: 'First pay off your $6,800 card. It charges 24.99%.' });
    expect(back.summary).toBe('First pay off your $6,800 card. It charges 24.99%.');
    expect(back.phases[0]!.allocations[0]!.amountMonthly).toBe(1300);
    expect(back.suggestions).toEqual(answer.suggestions);
  });

  it('allows a rewrite only when every number and date in a field stays the same', () => {
    expect(sameFacts('Pay $1,300 to the card by 2028.', 'By 2028, pay the card $1,300.')).toBe(true);
    expect(sameFacts('Pay $1,300 to the card.', 'Pay $1,350 to the card.')).toBe(false);
    expect(sameFacts('Pay $1,300 to the card.', 'Pay $1,300 to the card, about 24% of what is left.')).toBe(false);
    expect(sameFacts('It charges 24.99%.', 'Its rate is 24.99%.')).toBe(true);
  });

  it('uses the rewrite when the numbers hold and every check passes on it, once', async () => {
    const rewrite = vi.fn(async (f: Record<string, string>) => ({ ...f, summary: 'First pay off your $6,800 card at 24.99%. Then build savings.' }));
    const read = vi.fn(async (t: string) => ({ answer: JSON.parse(t) as typeof answer }));
    const onDone = vi.fn();
    const clear = withClarity(read, { rewrite, onDone });
    const out = await clear(text);
    expect('answer' in out && out.answer.summary).toBe('First pay off your $6,800 card at 24.99%. Then build savings.');
    expect(rewrite).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith({ outcome: 'applied', changed: 1 });
    await clear(text);
    expect(rewrite).toHaveBeenCalledTimes(1);
  });

  it('keeps the original when a number changes, a check fails on the rewrite, or the call fails', async () => {
    const read = async (t: string) => ((JSON.parse(t) as typeof answer).summary.includes('quickly') ? { error: 'summary has 5 sentences.' } : { answer: JSON.parse(t) as typeof answer });
    const outcomes: unknown[] = [];
    const run = async (rewrite: (f: Record<string, string>) => Promise<Record<string, string> | null>) => {
      const out = await withClarity(read, { rewrite, onDone: (o) => outcomes.push(o.outcome) })(text);
      return 'answer' in out ? (out.answer as typeof answer).summary : out.error;
    };
    expect(await run(async (f) => ({ ...f, summary: 'Pay off your $7,000 card first.' }))).toBe(answer.summary);
    expect(await run(async (f) => ({ ...f, summary: 'Pay off your $6,800 card at 24.99% quickly. Then build savings.' }))).toBe(answer.summary);
    expect(await run(async () => { throw new Error('down'); })).toBe(answer.summary);
    expect(outcomes).toEqual(['kept-number-changed', 'kept-check-failed', 'kept-call-failed']);
  });

  it('passes a failing answer through untouched, with no rewrite', async () => {
    const rewrite = vi.fn();
    const out = await withClarity(async () => ({ error: 'no' }), { rewrite })(text);
    expect(out).toEqual({ error: 'no' });
    expect(rewrite).not.toHaveBeenCalled();
  });
});
