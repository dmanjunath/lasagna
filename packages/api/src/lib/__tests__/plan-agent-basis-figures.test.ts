import { describe, it, expect } from 'vitest';
import { basisFigures } from '../plan-agent-answer.js';
import { buildPathContextDefaults } from '../path-context.js';
import { evaluateJourney } from '../journey-stages.js';

/**
 * The money basis preview_money_basis shows, before and after suggestions
 * (loop 2: a landlord plan restated the target from before its own
 * corrections). It carries the invest-multiple target in code's words, so
 * the model can say the corrected figures.
 */
describe('basisFigures', () => {
  it('carries the invest-multiple target and what they have invested, in code\'s words', () => {
    const ctx = buildPathContextDefaults({ accountCount: 3, annualIncome: 96_000, monthlyIncome: 8_000, stableMonthlyExpenses: 4_000, monthlyExpenses: 4_000, takeHomeMonthlyIncome: 6_900, netMonthlySavings: 2_900, cashTotal: 30_000, rentalMonthlyIncome: 1_000 });
    const view = evaluateJourney({ ctx, marks: {}, investRatePct: 18 });
    const out = basisFigures(ctx, view);
    expect(out.spendingMonthly).toBe(4000);
    expect(out.investMultiple.netOfRent).toBe(true);
    expect(out.investMultiple.describedAs).toBe('$900,000, which is 25 times the $36,000 a year of spending your rent does not cover ($48,000 of spending less $12,000 of rent)');
    expect(out.investMultiple.investedNow).toBe(0);
  });
});
