import { describe, it, expect } from 'vitest';
import { bodyOf, choiceOf, classChoices } from '../holding-class';

describe('the by-hand asset class', () => {
  it('offers the app\'s own pick first, then the six classes', () => {
    expect(classChoices().map((c) => c.label)).toEqual(['Let the app decide', 'US Stocks', 'International Stocks', 'Bonds', 'REITs', 'Cash', 'Other']);
  });
  it('shows a class only when the household set it on every position of the row', () => {
    expect(choiceOf([undefined])).toBe('auto');
    expect(choiceOf(['REITs', 'REITs'])).toBe('REITs');
    expect(choiceOf(['REITs', undefined])).toBe('auto');
    expect(choiceOf(['Real estate'])).toBe('auto');
  });
  it('sends null for the app\'s own pick', () => {
    expect(bodyOf('auto')).toBeNull();
    expect(bodyOf('Bonds')).toBe('Bonds');
  });
});
