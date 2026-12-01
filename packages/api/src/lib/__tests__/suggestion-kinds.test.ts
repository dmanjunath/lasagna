import { describe, it, expect } from 'vitest';
import { AUTO_APPLY_POLICY, KIND_GROUPS, SUGGESTION_KINDS, autoApplyEligible, kindOf } from '../suggestion-kinds.js';

describe('kindOf', () => {
  it('names each field\'s kind, and a recategorize into a transfer category a transfer', () => {
    const transfer = (id: string) => id === 'cat-transfer';
    expect(kindOf('transaction', 'category', 'cat-groceries', transfer)).toBe('recategorize');
    expect(kindOf('transaction', 'category', 'cat-transfer', transfer)).toBe('transfer');
    expect(kindOf('transaction', 'excluded', true)).toBe('exclude-transaction');
    expect(kindOf('holding', 'assetClass', 'REITs')).toBe('holding-class');
    expect(kindOf('account', 'propertyAccountId', 'x')).toBe('property-link');
    expect(kindOf('account', 'paidInFullMonthly', true)).toBe('account-flag');
    expect(kindOf('property', 'monthlyRent', 1950)).toBe('property-costs');
    expect(kindOf('debt', 'interestRatePercentage', 6)).toBe('debt-terms');
    expect(kindOf('category', 'groupId', 'g')).toBe('category-group');
    expect(kindOf('goal', 'deadline', null)).toBe('goal');
    expect(kindOf('profile', 'employerMatchRatePct', 50)).toBe('profile');
  });
  it('every kind sits in exactly one group', () => {
    const grouped = KIND_GROUPS.flatMap((g) => g.kinds);
    expect([...grouped].sort()).toEqual([...SUGGESTION_KINDS].sort());
  });
});

describe('auto-apply (designed, not on)', () => {
  const item = { kind: 'holding-class', confidence: 0.99, entity: 'holding' };
  it('every kind is manual in the code policy, so nothing is eligible even when the household opts in', () => {
    for (const k of SUGGESTION_KINDS) expect(AUTO_APPLY_POLICY[k]).toBe('manual');
    expect(autoApplyEligible(item, { 'holding-class': 'auto' })).toBe(false);
  });
  it('with a policy that allows a kind: needs the household\'s opt-in and enough confidence, never a profile edit', () => {
    const policy = { ...AUTO_APPLY_POLICY, 'holding-class': { minConfidence: 0.9 }, profile: { minConfidence: 0 } };
    expect(autoApplyEligible(item, { 'holding-class': 'auto' }, policy)).toBe(true);
    expect(autoApplyEligible(item, {}, policy)).toBe(false);
    expect(autoApplyEligible({ ...item, confidence: 0.8 }, { 'holding-class': 'auto' }, policy)).toBe(false);
    expect(autoApplyEligible({ ...item, confidence: null }, { 'holding-class': 'auto' }, policy)).toBe(false);
    expect(autoApplyEligible({ kind: 'profile', confidence: 1, entity: 'profile' }, { profile: 'auto' }, policy)).toBe(false);
  });
});
