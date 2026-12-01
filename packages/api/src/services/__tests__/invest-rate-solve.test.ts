import { describe, it, expect } from 'vitest';
import { runRetirementSim, type SimInputs } from '../retirement-sim.js';
import { solveSavingsRatePct, TARGET_SUCCESS } from '../retirement-readiness.js';

/**
 * Stage 5's X: the lowest whole percent of gross income that puts the real
 * Monte Carlo on track. Run against the engine, not a stub, so the percent it
 * names is one the engine was seen to clear. Same fixture as
 * path-readiness-solve.test.ts, dialled down to 200 runs for speed.
 */
const SHORT: SimInputs = {
  currentAge: 50,
  retirementAge: 65,
  planThroughAge: 90,
  startingBalance: 100_000,
  monthlySavings: 900,
  monthlySpend: 4700,
  strategy: 'constant_dollar',
  ssMonthly: 2900,
  ssClaimAge: 67,
  otherMonthly: 0,
  otherStartAge: 65,
  allocation: { usStocks: 0.5, intlStocks: 0.1, bonds: 0.25, reits: 0.05, cash: 0.1 },
  inflationAdjusted: true,
  numSimulations: 200,
};
const INCOME = 7083;
const pctAt = (inputs: SimInputs, income: number, pct: number) =>
  Math.round(runRetirementSim({ ...inputs, monthlySavings: (income * pct) / 100 }).successRate * 100);

describe('solveSavingsRatePct', () => {
  it('names a whole percent the engine reached the target on', () => {
    const { pct } = solveSavingsRatePct(SHORT, INCOME);
    expect(pct).not.toBeNull();
    expect(Number.isInteger(pct)).toBe(true);
    expect(pctAt(SHORT, INCOME, pct!)).toBeGreaterThanOrEqual(TARGET_SUCCESS);
  });

  it('is the smallest such percent, which is the continuous answer rounded up', () => {
    const { pct } = solveSavingsRatePct(SHORT, INCOME);
    expect(pct!).toBeGreaterThan(1);
    expect(pctAt(SHORT, INCOME, pct! - 1)).toBeLessThan(TARGET_SUCCESS);
  });

  it('is 1 when a household is on track with almost nothing going in', () => {
    expect(solveSavingsRatePct({ ...SHORT, startingBalance: 5_000_000 }, INCOME).pct).toBe(1);
  });

  it('is null when even all of their income falls short', () => {
    const hopeless = { ...SHORT, currentAge: 64, startingBalance: 0, monthlySpend: 20_000, ssMonthly: 0 };
    expect(solveSavingsRatePct(hopeless, 1000).pct).toBeNull();
  });

  it('is null, and runs nothing, with no income to take a share of', () => {
    expect(solveSavingsRatePct(SHORT, 0)).toEqual({ pct: null, runs: 0 });
  });

  it('is their own share, so a 4% employer match takes 4 points off it', () => {
    const own = solveSavingsRatePct(SHORT, INCOME).pct!;
    expect(own).toBeGreaterThan(5);
    expect(solveSavingsRatePct(SHORT, INCOME, 4).pct).toBe(own - 4);
  });

  it('counts the match in what the engine is given', () => {
    const { pct } = solveSavingsRatePct(SHORT, INCOME, 4);
    expect(pctAt(SHORT, INCOME, pct! + 4)).toBeGreaterThanOrEqual(TARGET_SUCCESS);
    expect(pctAt(SHORT, INCOME, pct! + 3)).toBeLessThan(TARGET_SUCCESS);
  });

  it('costs at most nine simulations', () => {
    expect(solveSavingsRatePct(SHORT, INCOME).runs).toBeLessThanOrEqual(9);
  });
});
