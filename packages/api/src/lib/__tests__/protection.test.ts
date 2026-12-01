import { describe, it, expect } from 'vitest';
import {
  PROTECTION_ITEMS,
  hasInvestmentAccount,
  isProtectionItem,
  protectionChecklist,
  protectionKey,
  type ProtectionFacts,
  type ProtectionItem,
} from '../protection.js';

const facts = (over: Partial<ProtectionFacts> = {}): ProtectionFacts => ({
  dependentCount: null,
  netWorth: 0,
  hasInvestmentAccount: false,
  ...over,
});
const shown = (f: ProtectionFacts) => protectionChecklist(f, new Set()).map((e) => e.item);
const ALWAYS = ['will', 'disability-insurance', 'health-insurance'];

describe('which protection items a household sees', () => {
  it('always asks for a will, disability insurance and health insurance', () => {
    expect(shown(facts())).toEqual(ALWAYS);
  });

  it('asks for term life and a trust only with dependents, and reads a skipped answer as none', () => {
    expect(shown(facts({ dependentCount: 2 }))).toEqual(['term-life', 'will', 'trust', 'disability-insurance', 'health-insurance']);
    expect(shown(facts({ dependentCount: 0 }))).toEqual(ALWAYS);
    expect(shown(facts({ dependentCount: null }))).toEqual(ALWAYS);
  });

  it('asks for a trust from $1M of net worth', () => {
    expect(shown(facts({ netWorth: 1_000_000 }))).toContain('trust');
    expect(shown(facts({ netWorth: 999_999 }))).not.toContain('trust');
  });

  it('asks for beneficiaries once there is an investment account', () => {
    expect(shown(facts({ hasInvestmentAccount: true }))).toContain('beneficiaries');
  });

  it('asks for an umbrella policy from $500k of net worth', () => {
    expect(shown(facts({ netWorth: 500_000 }))).toContain('umbrella');
    expect(shown(facts({ netWorth: 499_999 }))).not.toContain('umbrella');
  });

  it('lists every item, in one fixed order, for a household every rule applies to', () => {
    const all = facts({ dependentCount: 1, netWorth: 2_000_000, hasInvestmentAccount: true });
    expect(shown(all)).toEqual([...PROTECTION_ITEMS]);
  });
});

describe('the checklist', () => {
  const all = facts({ dependentCount: 1, netWorth: 2_000_000, hasInvestmentAccount: true });

  it('keys each item protection:<item> and marks the ticked ones done', () => {
    const list = protectionChecklist(all, new Set<ProtectionItem>(['will']));
    expect(list.find((e) => e.item === 'will')).toMatchObject({ key: 'protection:will', done: true });
    expect(list.find((e) => e.item === 'umbrella')).toMatchObject({ key: 'protection:umbrella', done: false });
    expect(protectionKey('term-life')).toBe('protection:term-life');
  });

  it('knows its own items, by name and never by key', () => {
    expect(isProtectionItem('will')).toBe(true);
    expect(isProtectionItem('protection:will')).toBe(false);
    expect(isProtectionItem('nope')).toBe(false);
  });

  it('writes every line without dashes, middots or semicolons', () => {
    for (const e of protectionChecklist(all, new Set())) {
      expect(`${e.title} ${e.detail}`).not.toMatch(/[—–·;]/);
    }
  });
});

describe('what counts as an account to name beneficiaries on', () => {
  const acct = (type: string, subtype: string | null, excludeFromNetWorth = false) => ({ type, subtype, excludeFromNetWorth });

  it('counts any investment account, and a cash HSA the bank types as depository', () => {
    expect(hasInvestmentAccount([acct('investment', 'brokerage')])).toBe(true);
    expect(hasInvestmentAccount([acct('investment', null)])).toBe(true);
    expect(hasInvestmentAccount([acct('depository', 'checking'), acct('depository', 'hsa')])).toBe(true);
  });

  it('ignores cash, debt, and accounts left out of net worth', () => {
    expect(hasInvestmentAccount([])).toBe(false);
    expect(hasInvestmentAccount([acct('depository', 'checking'), acct('depository', 'savings'), acct('credit', 'credit card')])).toBe(false);
    expect(hasInvestmentAccount([acct('investment', 'brokerage', true), acct('depository', 'hsa', true)])).toBe(false);
  });
});
