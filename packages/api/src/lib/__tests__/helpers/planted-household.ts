import {
  and, eq, tenants, users, userProfiles, financialProfiles, plaidItems, accounts, balanceSnapshots, categories, categoryGroups, transactions,
  seedTaxonomyForTenant,
} from '@lasagna/core';
import { db } from '../../db.js';

/**
 * A synthetic rental household with the problems the plan writer agent should
 * find (spec §9, run L3). Every name, figure and id is made up.
 *
 *  - "Rental repairs", a category of its own under the Housing group, $400 a
 *    month: it belongs in the Rental property group.
 *  - A card paid in full every month whose card check said "not-sure".
 *  - Rent arrives at $1,950 a month against $2,000 on file.
 *  - The rental's mortgage is not linked to the rental.
 *  - A 529 college account.
 *  - One $9,000 burst (a roof) two months ago.
 */

const now = new Date();
const monthDate = (back: number, day = 15) => new Date(now.getFullYear(), now.getMonth() - back, day, 12);
const SIX = [1, 2, 3, 4, 5, 6];

export interface PlantedHousehold {
  tenantId: string;
  userId: string;
  checkingId: string;
  savingsId: string;
  cardId: string;
  rentalId: string;
  rentalLoanId: string;
  collegeId: string;
  repairsCategoryId: string;
  housingGroupId: string;
  rentalGroupId: string;
  repairTxnIds: string[];
  burstTxnId: string;
}

async function catId(tid: string, systemKey: string) {
  const [row] = await db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, tid), eq(categories.systemKey, systemKey)));
  return row!.id;
}
async function groupId(tid: string, systemKey: string) {
  const [row] = await db.select({ id: categoryGroups.id }).from(categoryGroups).where(and(eq(categoryGroups.tenantId, tid), eq(categoryGroups.systemKey, systemKey)));
  return row!.id;
}

export async function createPlantedHousehold(name: string, opts: { email?: string } = {}): Promise<PlantedHousehold> {
  const [t] = await db.insert(tenants).values({ name }).returning({ id: tenants.id });
  const tid = t!.id;
  const [u] = await db
    .insert(users)
    .values({ tenantId: tid, email: opts.email ?? `${name}-${tid}@example.test`, name: 'Sam Rivera', role: 'owner' } as never)
    .returning({ id: users.id });
  await db.insert(userProfiles).values({
    tenantId: tid, userId: u!.id, annualIncome: '110000', dateOfBirth: new Date(1986, 4, 10), retirementAge: 62,
    hasWorkplacePlan: true, employerMatchRate: '50', employerMatchLimit: '6', employerMatch: '3', employerMatchSource: 'user', workplaceContribution: '6',
  } as never);
  await db.insert(financialProfiles).values({ tenantId: tid, filingStatus: 'single' } as never);
  await seedTaxonomyForTenant(db, tid);
  const [item] = await db.insert(plaidItems).values({ tenantId: tid, accessToken: 'test-not-a-real-token' }).returning({ id: plaidItems.id });
  const acct = async (n: number, values: Record<string, unknown>, balance: number) => {
    const [a] = await db.insert(accounts).values({ tenantId: tid, plaidItemId: item!.id, plaidAccountId: `planted-${tid}-${n}`, ...values } as never).returning({ id: accounts.id });
    await db.insert(balanceSnapshots).values({ tenantId: tid, accountId: a!.id, balance: String(balance), isoCurrencyCode: 'USD', snapshotAt: new Date() } as never);
    return a!.id;
  };
  const checkingId = await acct(1, { name: 'Synthetic checking', type: 'depository', subtype: 'checking' }, 6200);
  const savingsId = await acct(2, { name: 'Synthetic savings', type: 'depository', subtype: 'savings' }, 9000);
  const cardId = await acct(3, {
    name: 'Synthetic rewards card', type: 'credit', subtype: 'credit card', apr: '24.99',
    metadata: JSON.stringify({ type: 'credit_card', minimumPaymentAmount: 40, lastStatementBalance: null, lastPaymentAmount: null, aprs: [{ aprType: 'purchase_apr', aprPercentage: 24.99 }] }),
    carryStatus: 'not-sure', carryReason: 'model', carryCheckedAt: new Date(),
  }, 1200);
  const rentalId = await acct(4, {
    name: 'Synthetic rental house', type: 'real_estate', subtype: 'rental',
    metadata: JSON.stringify({ monthlyRent: 2000, annualInsurance: 1200, annualMaintenance: 1500 }),
  }, 340000);
  const rentalLoanId = await acct(5, {
    name: 'Synthetic rental mortgage', type: 'loan', subtype: 'mortgage', apr: '6.25',
    metadata: JSON.stringify({ type: 'mortgage', interestRatePercentage: 6.25 }),
  }, 210000);
  const collegeId = await acct(6, { name: 'Synthetic college fund', type: 'investment', subtype: '529' }, 18000);
  await acct(7, { name: 'Synthetic workplace plan', type: 'investment', subtype: '401k' }, 82000);

  const housingGroupId = await groupId(tid, 'housing');
  const rentalGroupId = await groupId(tid, 'rental_property');
  const [repairs] = await db.insert(categories).values({ tenantId: tid, groupId: housingGroupId, name: 'Rental repairs', sortOrder: 99 }).returning({ id: categories.id });
  const repairsCategoryId = repairs!.id;

  const keys = ['income', 'groceries', 'food_dining', 'utilities', 'housing', 'transfer', 'home_improvement'] as const;
  const cat = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await catId(tid, k)] as const))) as Record<(typeof keys)[number], string>;
  type Row = { accountId: string; categoryId: string; back: number; day?: number; amount: string; merchant?: string };
  const rows: Row[] = [
    // Pay, twice a month.
    ...SIX.flatMap((back) => [1, 15].map((day) => ({ accountId: checkingId, categoryId: cat.income, back, day, amount: '-2600.00', merchant: 'Acme Payroll' }))),
    // Rent arrives at $1,950.
    ...SIX.map((back) => ({ accountId: checkingId, categoryId: cat.income, back, day: 3, amount: '-1950.00', merchant: 'Tenant rent' })),
    ...SIX.map((back) => ({ accountId: checkingId, categoryId: cat.housing, back, day: 1, amount: '1900.00', merchant: 'Home rent landlord' })),
    ...SIX.map((back) => ({ accountId: checkingId, categoryId: cat.utilities, back, day: 9, amount: '220.00', merchant: 'City utilities' })),
    // The card: groceries and dining, paid off in full each month.
    ...SIX.map((back) => ({ accountId: cardId, categoryId: cat.groceries, back, day: 6, amount: '700.00', merchant: 'Fresh market' })),
    ...SIX.map((back) => ({ accountId: cardId, categoryId: cat.food_dining, back, day: 12, amount: '500.00', merchant: 'Corner bistro' })),
    ...SIX.map((back) => ({ accountId: checkingId, categoryId: cat.transfer, back, day: 25, amount: '1200.00', merchant: 'Card payment' })),
    ...SIX.map((back) => ({ accountId: cardId, categoryId: cat.transfer, back, day: 25, amount: '-1200.00', merchant: 'Payment received' })),
    // The rental mortgage payment.
    ...SIX.map((back) => ({ accountId: checkingId, categoryId: cat.transfer, back, day: 5, amount: '1450.00', merchant: 'Mortgage servicer' })),
  ];
  await db.insert(transactions).values(rows.map((r) => ({
    tenantId: tid, accountId: r.accountId, categoryId: r.categoryId, date: monthDate(r.back, r.day), name: `Synthetic ${r.merchant}`, merchantName: r.merchant, amount: r.amount,
  })) as never);
  // Rental repairs under Housing, and the one $9,000 roof.
  const repairsRows = await db.insert(transactions).values(SIX.map((back) => ({
    tenantId: tid, accountId: checkingId, categoryId: repairsCategoryId, date: monthDate(back, 18), name: 'Synthetic handyman', merchantName: 'Handyman services', amount: '400.00',
  })) as never).returning({ id: transactions.id });
  const [burst] = await db.insert(transactions).values({
    tenantId: tid, accountId: checkingId, categoryId: cat.home_improvement, date: monthDate(2, 20), name: 'Synthetic roofing', merchantName: 'Roofing contractor', amount: '9000.00',
  } as never).returning({ id: transactions.id });

  return {
    tenantId: tid, userId: u!.id, checkingId, savingsId, cardId, rentalId, rentalLoanId, collegeId,
    repairsCategoryId, housingGroupId, rentalGroupId, repairTxnIds: repairsRows.map((r) => r.id), burstTxnId: burst!.id,
  };
}

export async function deleteTenant(tenantId: string): Promise<void> {
  await db.delete(tenants).where(eq(tenants.id, tenantId)).catch(() => {});
}
