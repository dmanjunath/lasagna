/**
 * The overlay (spec §6.1) on a synthetic household: for every field a
 * suggestion may change, the money basis read with the item overlaid equals
 * the basis read after a real Yes, and the overlay leaves the data as it was.
 * Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, categories, categoryGroups, goals, holdings, securities, transactions } from '@lasagna/core';
import { db } from '../db.js';
import { readFixedJourney } from '../journey-state.js';
import { EDIT_REGISTRY, editFor } from '../edits/registry.js';
import { withOverlay } from '../plan-overlay.js';
import { createPlantedHousehold, deleteTenant, type PlantedHousehold } from './helpers/planted-household.js';

let h: PlantedHousehold;
let ok = false;
let goalId = '';
let sideCategoryId = '';
let sideGroupId = '';
let rentalCategoryId = '';
let holdingId = '';
const SEC = `overlay-test-${Math.random().toString(36).slice(2)}`;

beforeAll(async () => {
  try {
    h = await createPlantedHousehold('overlay');
    const [g] = await db.insert(goals).values({ tenantId: h.tenantId, name: 'Synthetic trip', targetAmount: '6000', currentAmount: '500', category: 'vacation' } as never).returning({ id: goals.id });
    goalId = g!.id;
    const [grp] = await db.insert(categoryGroups).values({ tenantId: h.tenantId, name: 'Side costs', type: 'expense', sortOrder: 99 } as never).returning({ id: categoryGroups.id });
    sideGroupId = grp!.id;
    const [cat] = await db.insert(categories).values({ tenantId: h.tenantId, groupId: sideGroupId, name: 'Side costs', sortOrder: 1 }).returning({ id: categories.id });
    sideCategoryId = cat!.id;
    const now = new Date();
    await db.insert(transactions).values([1, 2, 3, 4, 5, 6].map((back) => ({
      tenantId: h.tenantId, accountId: h.checkingId, categoryId: sideCategoryId, date: new Date(now.getFullYear(), now.getMonth() - back, 22, 12), name: 'Synthetic side', merchantName: 'Side shop', amount: '150.00',
    })) as never);
    rentalCategoryId = (await db.query.categories.findFirst({ where: and(eq(categories.tenantId, h.tenantId), eq(categories.systemKey, 'rental_property')) }))!.id;
    const [sec] = await db.insert(securities).values({ plaidSecurityId: SEC, name: 'Synthetic Realty Fund', tickerSymbol: 'ZZOVR', type: 'etf' }).returning({ id: securities.id });
    holdingId = (await db.insert(holdings).values({ tenantId: h.tenantId, accountId: h.collegeId, securityId: sec!.id, quantity: '1', institutionValue: '100' }).returning({ id: holdings.id }))[0]!.id;
    ok = true;
  } catch (e) {
    console.warn('plan-overlay-db setup failed:', e);
  }
});
afterAll(async () => {
  if (h) await deleteTenant(h.tenantId);
  await db.delete(securities).where(eq(securities.plaidSecurityId, SEC)).catch(() => {});
});

/** The basis the plan is written and checked on. */
async function basis() {
  const { ctx, view } = await readFixedJourney(h.tenantId, h.userId);
  return {
    takeHome: ctx.takeHomeMonthlyIncome, spending: ctx.stableMonthlyExpenses, free: ctx.netMonthlySavings, rental: ctx.rentalMonthlyIncome, cash: ctx.cashTotal,
    match: [ctx.workplaceContributionPct, ctx.employerMatchRatePct, ctx.employerMatchLimitPct, ctx.employerMatchPct],
    debts: ctx.debtAccounts.map((d) => [d.id, d.balance, d.apr, d.minimumPayment, d.paidInFullMonthly, d.propertyAccountId, d.carryStatus ?? null]).sort(),
    goals: ctx.goals.map((g) => [g.id, g.targetAmount, g.deadline?.toISOString() ?? null, g.monthlyContribution ?? null]),
    stages: view.stages.map((s) => [s.key, s.status, s.target, s.current]),
    current: view.currentStageKey,
  };
}

describe('overlay equals Yes', () => {
  it('for every field in the registry', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const cases: Array<[string, string, unknown]> = [
      ['transaction.category', h.repairTxnIds[0]!, rentalCategoryId],
      ['transaction.excluded', h.burstTxnId, true],
      ['account.excludeFromNetWorth', h.collegeId, true],
      ['account.excludeTransactions', h.cardId, true],
      ['account.paidInFullMonthly', h.cardId, true],
      ['account.carriesBalance', h.cardId, true],
      ['account.propertyAccountId', h.rentalLoanId, h.rentalId],
      ['account.subtype', h.savingsId, 'money market'],
      ['debt.interestRatePercentage', h.rentalLoanId, 5.5],
      ['debt.minimumPaymentAmount', h.cardId, 60],
      ['property.monthlyRent', h.rentalId, 1950],
      ['property.annualInsurance', h.rentalId, 1500],
      ['property.annualMaintenance', h.rentalId, 1000],
      ['category.groupId', h.repairsCategoryId, h.rentalGroupId],
      ['category_group.type', sideGroupId, 'transfer'],
      ['goal.targetAmount', goalId, 9000],
      ['goal.deadline', goalId, '2028-06-01'],
      ['goal.monthlyContribution', goalId, 300],
      ['profile.workplaceContributionPercent', h.userId, 8],
      ['profile.employerMatchRatePct', h.userId, 100],
      ['profile.employerMatchLimitPct', h.userId, 4],
      ['holding.assetClass', holdingId, 'REITs'],
    ];
    expect(cases.map((c) => c[0]).sort()).toEqual([...EDIT_REGISTRY.keys()].sort());
    const moved: string[] = [];
    for (const [key, id, value] of cases) {
      const [entity, field] = key.split('.') as [string, string];
      const edit = editFor(entity, field)!;
      const parsed = await edit.parse(h.tenantId, value, [id]);
      expect(parsed, key).toHaveProperty('ok');
      const v = (parsed as { ok: unknown }).ok;
      const old = (await edit.read(h.tenantId, [id])).get(id);
      const before = await basis();
      const overlaid = await withOverlay(h.tenantId, [{ entity, field, entityId: id, newValue: v }], async () => ({ basis: await basis(), field: (await edit.read(h.tenantId, [id])).get(id) }));
      expect(overlaid.field, key).toEqual(v);
      expect(await basis(), `${key} leaves the data alone`).toEqual(before);
      await edit.apply(h.tenantId, [id], v);
      expect(await basis(), `${key} overlay equals Yes`).toEqual(overlaid.basis);
      if (JSON.stringify(overlaid.basis) !== JSON.stringify(before)) moved.push(key);
      await edit.apply(h.tenantId, [id], old);
    }
    // The fields that feed the basis move it (the rest are still the same Yes).
    // The rent on file no longer moves it: the $1,950 that arrives is what counts either way (review 7g #1).
    expect(moved).toEqual(expect.arrayContaining(['category.groupId', 'account.paidInFullMonthly', 'profile.workplaceContributionPercent', 'goal.targetAmount']));
    expect(moved).not.toContain('property.monthlyRent');
  }, 180_000);
});
