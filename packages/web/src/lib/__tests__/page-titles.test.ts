import { describe, it, expect } from 'vitest';
import { titleForPath } from '../page-titles';

describe('titleForPath', () => {
  it('names the scenario pages', () => {
    expect(titleForPath('/scenarios')).toBe('Financial scenarios');
    expect(titleForPath('/scenarios/abc')).toBe('Financial scenario');
  });

  it('keeps a goal page a goal', () => {
    expect(titleForPath('/plans/savings/g1')).toBe('Goal');
  });
});
