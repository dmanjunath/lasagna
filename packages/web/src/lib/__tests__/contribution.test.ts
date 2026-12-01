import { describe, it, expect } from 'vitest';
import { contributionInRange, contributionLine, contributionPercent } from '../contribution';

describe('contributionPercent', () => {
  it('reads a percent of pay as it is', () => {
    expect(contributionPercent('6', 'pct', 120_000)).toBe(6);
    expect(contributionPercent('4.5', 'pct', null)).toBe(4.5);
  });

  it('turns dollars a month into a percent of gross pay', () => {
    // $500 of $10,000 a month.
    expect(contributionPercent('500', 'usd', 120_000)).toBe(5);
    expect(contributionPercent('333', 'usd', 100_000)).toBe(4);
  });

  it('is null when blank, or dollars with no income to take a share of', () => {
    expect(contributionPercent('', 'pct', 120_000)).toBeNull();
    expect(contributionPercent(' ', 'usd', 120_000)).toBeNull();
    expect(contributionPercent('500', 'usd', 0)).toBeNull();
    expect(contributionPercent('500', 'usd', null)).toBeNull();
  });

  it('states a figure over all of their pay as it is, for the form to refuse', () => {
    expect(contributionPercent('150', 'pct', 120_000)).toBe(150);
    expect(contributionPercent('25000', 'usd', 120_000)).toBe(250);
    expect(contributionInRange(250)).toBe(false);
    expect(contributionInRange(100)).toBe(true);
    expect(contributionInRange(0)).toBe(true);
  });
});

describe('contributionLine', () => {
  it('says it like the employer match beside it', () => {
    expect(contributionLine(6)).toBe('6%');
    expect(contributionLine(null)).toBeNull();
  });
});
