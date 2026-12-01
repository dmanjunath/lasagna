import { describe, expect, it } from 'vitest';
import { jargonProblem } from '../plain-words.js';

describe('jargonProblem (owner: plain words, 2026-11-29)', () => {
  it('refuses stage, a numbered step and purpose keys', () => {
    expect(jargonProblem('This stage builds your cushion.')).toMatch(/"stage"/);
    expect(jargonProblem('Once the stages are done, invest.')).toMatch(/"stages"/);
    expect(jargonProblem('After step 4 you invest.')).toMatch(/"step 4"/);
    expect(jargonProblem('Money goes to invest-rate first.')).toMatch(/"invest-rate"/);
    expect(jargonProblem('Then low-interest-debt.')).toMatch(/"low-interest-debt"/);
    expect(jargonProblem('Saves for goal:g1.')).toMatch(/"goal:g1"/);
  });
  it('passes plain words, a plain "step" and ordinary hyphenated words', () => {
    expect(jargonProblem('Pay off your 24.99% card first, then build six months of spending in savings.')).toBeNull();
    expect(jargonProblem('Set up a monthly transfer. It is a small step that adds up.')).toBeNull();
    expect(jargonProblem('A high-interest card costs you the most.')).toBeNull();
  });
});
