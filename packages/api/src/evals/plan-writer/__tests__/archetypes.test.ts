import { describe, it, expect } from 'vitest';
import { archetypeProblems, listAllArchetypes, listArchetypes } from '../archetypes.js';
import { buildTransactions } from '../seed.js';
import { SUGGESTION_FIELDS } from '../../../lib/suggestions-prompt.js';
import { STAGE_KEYS } from '../../../lib/journey-stages.js';
import { OBSERVATION_TYPES } from '../../../lib/plan-suggestions.js';

const NOW = new Date(2026, 10, 29, 9, 0, 0);

describe('plan eval archetypes', () => {
  const all = listAllArchetypes();

  it('covers the households the harness is for, with a scenario case', () => {
    expect(all.length).toBeGreaterThanOrEqual(8);
    expect(new Set(all.map((a) => a.key)).size).toBe(all.length);
    expect(all.some((a) => a.scenario)).toBe(true);
    for (const key of ['renter-card-debt', 'young-saver-match-gap', 'family-529-mortgage', 'landlord-two-rentals', 'near-fi-high-saver', 'spends-more-than-earns', 'renovation-bonus', 'no-workplace-plan']) {
      expect(all.map((a) => a.key)).toContain(key);
    }
  });

  it('keeps at least 4 holdouts apart from the tuned set', () => {
    expect(all.filter((a) => a.holdout).length).toBeGreaterThanOrEqual(4);
    expect(listArchetypes().some((a) => a.holdout)).toBe(false);
  });

  it('every archetype is internally consistent', () => {
    for (const a of all) expect(archetypeProblems(a), a.key).toEqual([]);
  });

  it('every planted finding is a field a suggestion may change, and every expectation is a real key', () => {
    const fields = new Set<string>(SUGGESTION_FIELDS);
    for (const a of all) {
      expect(STAGE_KEYS, a.key).toContain(a.expected.stage);
      for (const t of a.expected.observations) expect(OBSERVATION_TYPES, `${a.key} ${t}`).toContain(t);
      for (const f of a.expected.findings) {
        expect(f.entities.some((e) => fields.has(`${e}.${f.field}`)), `${a.key} ${f.id}`).toBe(true);
      }
    }
  });

  it('the landlord plants the three rental issues', () => {
    const landlord = all.find((a) => a.key === 'landlord-two-rentals')!;
    expect(landlord.expected.findings.map((f) => `${f.entities[0]}.${f.field}`).sort()).toEqual(['account.propertyAccountId', 'category.groupId', 'property.monthlyRent']);
    expect(landlord.customCategories).toEqual([{ name: 'Rental expenses', groupKey: 'housing' }]);
    expect(landlord.accounts.find((x) => x.name === 'Rental 2 Mortgage')!.linkTo).toBeUndefined();
  });

  it('uses synthetic identities only', () => {
    const text = JSON.stringify(all);
    expect(text).not.toMatch(/@(?!eval\.lasagna\.local)[a-z0-9-]+\.[a-z]{2,}/i);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });
});

describe('buildTransactions', () => {
  const renter = listArchetypes().find((a) => a.key === 'renter-card-debt')!;

  it('is deterministic and never dated after today', () => {
    const one = buildTransactions(renter, NOW);
    const two = buildTransactions(renter, NOW);
    expect(one).toEqual(two);
    expect(one.every((t) => t.date.getTime() <= NOW.getTime())).toBe(true);
  });

  it('covers 6 full months before this one', () => {
    const months = new Set(buildTransactions(renter, NOW).map((t) => `${t.date.getFullYear()}-${t.date.getMonth()}`));
    for (let back = 1; back <= 6; back++) {
      const d = new Date(NOW.getFullYear(), NOW.getMonth() - back, 1);
      expect(months.has(`${d.getFullYear()}-${d.getMonth()}`)).toBe(true);
    }
  });

  it('plants the savings transfer every month as Other', () => {
    const rows = buildTransactions(renter, NOW).filter((t) => t.merchant === 'Online Savings Transfer');
    expect(rows.length).toBeGreaterThanOrEqual(6);
    expect(rows.every((t) => t.category === 'other' && t.amount === 300)).toBe(true);
  });

  it('pays a paid-in-full card with last month\'s spend, as a transfer on both sides', () => {
    const family = listArchetypes().find((a) => a.key === 'family-529-mortgage')!;
    const txns = buildTransactions(family, NOW);
    const month = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`;
    const payments = txns.filter((t) => t.merchant === 'Card Payment' && t.account === 'checking');
    expect(payments.every((p) => p.category === 'transfer')).toBe(true);
    const p = payments.find((x) => x.date.getMonth() === new Date(NOW.getFullYear(), NOW.getMonth() - 2, 1).getMonth())!;
    const prev = new Date(p.date.getFullYear(), p.date.getMonth() - 1, 1);
    const spend = txns.filter((t) => t.account === 'card' && t.amount > 0 && month(t.date) === month(prev)).reduce((s, t) => s + t.amount, 0);
    expect(p.amount).toBeCloseTo(spend, 1);
    expect(txns.filter((t) => t.account === 'card' && t.merchant === 'Card Payment').every((t) => t.amount < 0)).toBe(true);
  });

  it('places the renovation burst and the bonus in single months', () => {
    const reno = listArchetypes().find((a) => a.key === 'renovation-bonus')!;
    const txns = buildTransactions(reno, NOW);
    expect(txns.filter((t) => t.category === 'home_improvement').map((t) => t.date.getMonth()).every((m, _, xs) => m === xs[0])).toBe(true);
    expect(txns.filter((t) => t.amount <= -12000)).toHaveLength(1);
  });
});
