import { describe, expect, it } from 'vitest';
import { basisChangedFor, dedupeKey, readExtras, textProblem, validateObservations } from '../plan-suggestions.js';
import { RunState } from '../plan-agent-refs.js';
import { EDIT_REGISTRY } from '../edits/registry.js';
import { PLAN_AGENT_ADDENDUM } from '../financial-plan-prompt.js';
import { SUGGESTION_FIELDS } from '../suggestions-prompt.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const grounding = new Set([1950, 2000, 9000]);

describe('textProblem', () => {
  it('passes one plain sentence with figures a tool returned', () => {
    expect(textProblem('The rent that arrives each month is $1,950, not $2,000.', grounding, 1)).toBeNull();
  });
  it('refuses two sentences, a dash, a semicolon, a ref and a figure from nowhere', () => {
    expect(textProblem('One. Two.', grounding, 1)).toMatch(/2 sentences/);
    expect(textProblem('It is rent — every month.', grounding, 1)).toMatch(/dash/);
    expect(textProblem('It is rent; every month.', grounding, 1)).toMatch(/semicolon/);
    expect(textProblem('Move t12 to rentals.', grounding, 1)).toMatch(/ref/);
    expect(textProblem('It costs $123,457 a month.', grounding, 1)).toMatch(/\$123,457/);
  });
});

describe('readExtras', () => {
  it('reads the two arrays from the answer and nothing else', () => {
    const text = '```json\n{"summary":"x","suggestions":[{"entity":"account"}],"observations":[{"type":"set-aside"}]}\n```';
    expect(readExtras(text)).toEqual({ suggestions: [{ entity: 'account' }], observations: [{ type: 'set-aside' }] });
    expect(readExtras('{"summary":"x"}')).toEqual({ suggestions: [], observations: [] });
    expect(readExtras('not json')).toEqual({ suggestions: [], observations: [] });
  });
});

describe('dedupeKey', () => {
  it('is the same for the same edit and differs by value', () => {
    expect(dedupeKey('account', U1, 'paidInFullMonthly', true)).toBe(dedupeKey('account', U1, 'paidInFullMonthly', true));
    expect(dedupeKey('account', U1, 'paidInFullMonthly', true)).not.toBe(dedupeKey('account', U1, 'paidInFullMonthly', false));
    expect(dedupeKey('account', U1, 'x', true)).toHaveLength(64);
  });
});

describe('validateObservations', () => {
  it('keeps a known type with refs from this run and drops the rest', () => {
    const run = new RunState();
    const a = run.ref('account', U1);
    const { accepted, dropped } = validateObservations(
      [
        { type: 'set-aside', text: 'This 529 account is for college, not for emergencies.', refs: [a] },
        { type: 'made-up', text: 'Something.', refs: [] },
        { type: 'one-time-spending', text: 'A roof.', refs: ['t9'] },
      ],
      run,
      grounding,
    );
    expect(accepted).toEqual([{ type: 'set-aside', text: 'This 529 account is for college, not for emergencies.', refs: [{ entity: 'account', id: U1 }] }]);
    expect(dropped).toEqual(['observation 2 was not used: made-up is not an observation type.', 'observation 3 was not used: its ref t9 is not from this write.']);
  });
  it('keeps at most 5', () => {
    const run = new RunState();
    const six = Array.from({ length: 6 }, () => ({ type: 'other', text: 'A note.' }));
    expect(validateObservations(six, run, grounding).accepted).toHaveLength(5);
  });
});

describe('basisChangedFor (decision 4)', () => {
  const written = new Date('2026-11-20T00:00:00Z');
  const after = new Date('2026-11-21T00:00:00Z');
  const before = new Date('2026-11-19T00:00:00Z');
  it('apply, then tell: a No on a used item makes the plan due, a Yes does not', () => {
    expect(basisChangedFor(['i1'], [{ id: 'i1', status: 'dismissed', decidedAt: after }], written, 'apply-then-tell')).toBe(true);
    expect(basisChangedFor(['i1'], [{ id: 'i1', status: 'approved', decidedAt: after }], written, 'apply-then-tell')).toBe(false);
    expect(basisChangedFor(['i1'], [{ id: 'i1', status: 'pending', decidedAt: null }], written, 'apply-then-tell')).toBe(false);
    // A used item gone stale (the user changed the field) is not counted any more either.
    expect(basisChangedFor(['i1'], [{ id: 'i1', status: 'stale', decidedAt: null }], written, 'apply-then-tell')).toBe(true);
  });
  it('apply, then tell: an Undo of an older No brings an item back into the basis', () => {
    expect(basisChangedFor([], [{ id: 'i2', status: 'pending', decidedAt: after }], written, 'apply-then-tell')).toBe(true);
    expect(basisChangedFor([], [{ id: 'i2', status: 'pending', decidedAt: before }], written, 'apply-then-tell')).toBe(false);
    // A new pending item from a what-if, never decided, waits for the next write.
    expect(basisChangedFor([], [{ id: 'i3', status: 'pending', decidedAt: null }], written, 'apply-then-tell')).toBe(false);
  });
  it('ask first: only a Yes since the write makes it due', () => {
    expect(basisChangedFor(['i1'], [{ id: 'i1', status: 'approved', decidedAt: after }], written, 'ask-first')).toBe(true);
    expect(basisChangedFor(['i1'], [{ id: 'i1', status: 'dismissed', decidedAt: after }], written, 'ask-first')).toBe(false);
  });
});

describe('the plan writer no longer proposes suggestions', () => {
  it('its addendum names no suggestion field and asks for none', () => {
    for (const f of SUGGESTION_FIELDS) expect(PLAN_AGENT_ADDENDUM).not.toContain(f);
    expect(PLAN_AGENT_ADDENDUM).toContain('never put "suggestions" in the answer');
    expect(PLAN_AGENT_ADDENDUM).toContain('"observations"');
  });
  it('the suggestion fields are exactly the registry\'s', () => {
    expect([...SUGGESTION_FIELDS].sort()).toEqual([...EDIT_REGISTRY.keys()].sort());
  });
});
