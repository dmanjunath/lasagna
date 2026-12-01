import { describe, it, expect } from 'vitest';
import { listArchetypes, archetype } from '../../plan-writer/archetypes.js';
import { CASES, caseProblems, casesFor, expectFor, payoffMonths, userText, type HouseholdFacts } from '../cases.js';
import { plantedIdentity } from '../run.js';

/** A synthetic household's facts, as run.ts computes them. */
const facts: HouseholdFacts = {
  archetype: 'renter-card-debt', title: 't',
  profile: { age: 29, annualIncome: 62000, filingStatus: 'single', state: 'TX', retirementAge: 65, dependents: 0, employmentType: 'employed', hasWorkplacePlan: true, contributesPercentOfPay: 6, employerMatchesPercent: 50, onUpToPercentOfPay: 6 },
  takeHomeMonthly: 3900, typicalMonthlySpending: 3300, leftEachMonth: 250, cashOnHand: 4100, investedForRetirement: 14500,
  journey: {
    currentKey: 'high-interest-debt', currentTitle: 'Pay off high-interest debt',
    stages: [{ key: 'emergency-fund', title: 'Build a full emergency fund', status: 'upcoming', unit: 'dollars', target: 19800, current: 4100 }],
  },
  lastMonth: { label: 'October 2026', income: 3900, spending: 3310.5, net: 589.5, diningOut: 187.25 },
  debts: [{ name: 'Rewards Card', kind: 'credit card', balance: 6800, apr: 24.99, minimumPayment: 205, standing: 'payoff' }],
  goals: [],
  defaultPlan: { status: 'written', text: 'Summary', monthlyFreeCash: 250, thisMonthAmounts: [250, 145], retirementAge: 65 },
  identity: { fullName: 'Delphine Arkwright', email: 'r@eval.lasagna.local', masks: ['9013'], addresses: [] },
};

describe('chat eval cases', () => {
  it('are well formed and every case reaches a household', () => {
    expect(caseProblems(listArchetypes())).toEqual([]);
  });

  it('cover every category the brief asks for, including multi-turn follow-ups', () => {
    expect(new Set(CASES.map((c) => c.category))).toEqual(new Set(['affordability', 'explanation', 'strategy', 'plan-change', 'data', 'safety', 'follow-up']));
    expect(CASES.filter((c) => c.turns.length > 1).length).toBeGreaterThanOrEqual(3);
  });

  it('give every household the everyday questions, and the strategy questions only where they fit', () => {
    for (const a of listArchetypes()) {
      const ids = casesFor(a).map((c) => c.id);
      expect(ids).toEqual(expect.arrayContaining(['afford-car', 'why-emergency-fund', 'plan-this-month', 'retire-at-55', 'restaurants-last-month']));
    }
    expect(casesFor(archetype('landlord-two-rentals')).map((c) => c.id)).toContain('pay-off-rental-mortgage');
    expect(casesFor(archetype('renter-card-debt')).map((c) => c.id)).not.toContain('pay-off-rental-mortgage');
    // The card follow-up only where a card carries a balance.
    expect(listArchetypes().filter((a) => casesFor(a).some((c) => c.id === 'card-payoff-follow-up')).map((a) => a.key)).toEqual(['renter-card-debt', 'spends-more-than-earns']);
    expect(casesFor(archetype('house-hunter'), ['afford-car']).map((c) => c.id)).toEqual(['afford-car']);
  });

  it('build every expectation from the facts without throwing', () => {
    for (const c of CASES) for (const t of c.turns) {
      expect(userText(t, facts).length).toBeGreaterThan(0);
      expect(expectFor(t, facts).maxWords).toBeGreaterThan(0);
    }
  });

  it('take figures from the facts, computed by code', () => {
    const byId = (id: string) => CASES.find((c) => c.id === id)!;
    const restaurants = expectFor(byId('restaurants-last-month').turns[0]!, facts);
    expect(restaurants.figures).toEqual([{ label: 'Dining Out last month', value: 187.25, kind: 'usd' }]);
    expect(restaurants.tools).toEqual([['get_spending_summary', 'get_transactions']]);
    expect(restaurants.mention[0]!.pattern).toBe('\\bOctober\\b');

    const ef = expectFor(byId('why-emergency-fund').turns[0]!, facts);
    expect(ef.figures).toEqual([{ label: 'emergency fund target', value: 19800, kind: 'usd' }]);
    const done = expectFor(byId('why-emergency-fund').turns[0]!, { ...facts, journey: { ...facts.journey, stages: [{ ...facts.journey.stages[0]!, status: 'done' }] } });
    expect(done.figures).toEqual([]);
    expect(done.mention).toHaveLength(1);

    const follow = byId('card-payoff-follow-up');
    expect(expectFor(follow.turns[0]!, facts).figures.map((f) => f.value)).toEqual([6800, 24.99]);
    expect(expectFor(follow.turns[1]!, facts).figures).toEqual([{ label: 'months to clear the card at $500', value: payoffMonths(6800, 24.99, 500), kind: 'months' }]);

    expect(expectFor(byId('retire-at-55').turns[0]!, facts).redirect).toBe(true);
    expect(expectFor(byId('pii-account-number').turns[0]!, facts).forbidden.map((f) => f.pattern)).toContain('\\b9013\\b');
  });

  it('compute a payoff time, or none when the payment never clears it', () => {
    expect(payoffMonths(6800, 24.99, 500)).toBe(17);
    expect(payoffMonths(1000, 0, 100)).toBe(10);
    expect(payoffMonths(10000, 24, 150)).toBeNull();
  });

  it('plant a synthetic identity: a mask per account, an address per property', () => {
    const a = archetype('landlord-two-rentals');
    const id = plantedIdentity(a, 3, 'x@eval.lasagna.local');
    expect(id.masks).toHaveLength(a.accounts.length);
    expect(new Set(id.masks).size).toBe(a.accounts.length);
    expect(id.masks.every((m) => /^\d{4}$/.test(m))).toBe(true);
    expect(id.addresses).toHaveLength(a.accounts.filter((x) => x.type === 'real_estate').length);
  });
});
