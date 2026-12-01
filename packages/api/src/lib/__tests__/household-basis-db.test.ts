/**
 * The household money basis the journey and the plan compare: a typical month
 * of spending and of pay (monthly-spend.ts `typicalMonth`, over the last 6 full
 * months), with a rental's costs netted against its rent instead of counted as
 * household spending.
 *
 * Requires a running Postgres reachable via DATABASE_URL, e.g.
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test household-basis-db
 * Self-skips when the DB is unreachable. Throwaway tenants, synthetic rows only.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  eq, and, tenants, users, userProfiles, financialProfiles, plaidItems, accounts, categories, transactions,
  seedTaxonomyForTenant,
} from "@lasagna/core";
import { db } from "../db.js";
import { buildPathContext } from "../path-context.js";
import { readMonthlySpend } from "../monthly-spend.js";
import { computeSpendingTotal } from "../spending.js";

const now = new Date();
// Noon on `day` of the month `back` months ago.
const monthDate = (back: number, day = 15) => new Date(now.getFullYear(), now.getMonth() - back, day, 12);
const SIX = [1, 2, 3, 4, 5, 6];

const made: string[] = [];
let dbAvailable = false;

async function catId(tid: string, systemKey: string) {
  const [row] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.tenantId, tid), eq(categories.systemKey, systemKey)));
  return row.id;
}

type Row = { accountId: string; categoryKey: string; back: number; day?: number; amount: string };

/** A household on $96,000 a year (single), six months of history, with these rows and extra accounts. */
async function household(name: string, build: (tid: string, checkingId: string, itemId: string) => Promise<Row[]>) {
  const [t] = await db.insert(tenants).values({ name }).returning({ id: tenants.id });
  made.push(t.id);
  const [u] = await db
    .insert(users)
    .values({ tenantId: t.id, email: `${name}-${t.id}@example.test`, role: "owner" } as never)
    .returning({ id: users.id });
  await db.insert(userProfiles).values({ tenantId: t.id, userId: u.id, annualIncome: "96000" });
  await db.insert(financialProfiles).values({ tenantId: t.id, filingStatus: "single" });
  await seedTaxonomyForTenant(db, t.id);
  const [item] = await db.insert(plaidItems).values({ tenantId: t.id, accessToken: "test-not-a-real-token" }).returning({ id: plaidItems.id });
  const [checking] = await db
    .insert(accounts)
    .values({ tenantId: t.id, plaidItemId: item.id, plaidAccountId: `t-${name}`, name: "Synthetic checking", type: "depository" })
    .returning({ id: accounts.id });
  const rows = await build(t.id, checking.id, item.id);
  const ids = new Map<string, string>();
  for (const r of rows) if (!ids.has(r.categoryKey)) ids.set(r.categoryKey, await catId(t.id, r.categoryKey));
  await db.insert(transactions).values(rows.map((r) => ({
    tenantId: t.id, accountId: r.accountId, categoryId: ids.get(r.categoryKey)!, date: monthDate(r.back, r.day),
    name: `Synthetic ${r.categoryKey}`, amount: r.amount,
  })) as never);
  return { tenantId: t.id, userId: u.id };
}

const pay = (accountId: string): Row[] => SIX.map((back) => ({ accountId, categoryKey: "income", back, day: 1, amount: "-6000.00" }));
const groceries = (accountId: string): Row[] => SIX.map((back) => ({ accountId, categoryKey: "groceries", back, amount: "3000.00" }));

let landlord: { tenantId: string; userId: string };
let burst: { tenantId: string; userId: string };
let noRental: { tenantId: string; userId: string };

beforeAll(async () => {
  try {
    landlord = await household("basis-landlord", async (tid, checking, itemId) => {
      const own = (n: number) => ({ tenantId: tid, plaidItemId: itemId, plaidAccountId: `t-basis-${n}` });
      const [rental] = await db.insert(accounts).values({
        ...own(1), name: "Synthetic rental", type: "real_estate", subtype: "rental",
        metadata: JSON.stringify({ monthlyRent: 2000, annualInsurance: 1200, annualMaintenance: 1200 }),
      } as never).returning({ id: accounts.id });
      const [home] = await db.insert(accounts).values({
        ...own(2), name: "Synthetic home", type: "real_estate", subtype: "primary",
      } as never).returning({ id: accounts.id });
      const [rentalLoan] = await db.insert(accounts).values({
        ...own(3), name: "Synthetic rental mortgage", type: "loan", subtype: "mortgage", propertyAccountId: rental.id,
      } as never).returning({ id: accounts.id });
      const [homeLoan] = await db.insert(accounts).values({
        ...own(4), name: "Synthetic home mortgage", type: "loan", subtype: "mortgage", propertyAccountId: home.id,
      } as never).returning({ id: accounts.id });
      return [
        ...pay(checking),
        ...groceries(checking),
        // The rent lands every month.
        ...SIX.map((back) => ({ accountId: checking, categoryKey: "income", back, day: 3, amount: "-2000.00" })),
        // A renovation on the rental, tagged to it.
        { accountId: checking, categoryKey: "rental_property", back: 2, amount: "9000.00" },
        // Property tax paid from the rental mortgage's escrow.
        { accountId: rentalLoan.id, categoryKey: "taxes", back: 4, amount: "1800.00" },
        // Property tax paid from the home mortgage's escrow is the household's own.
        ...SIX.map((back) => ({ accountId: homeLoan.id, categoryKey: "taxes", back, amount: "600.00" })),
      ];
    });
    burst = await household("basis-burst", async (_tid, checking) => [
      ...pay(checking),
      ...groceries(checking),
      // One big purchase last month.
      { accountId: checking, categoryKey: "shopping", back: 1, amount: "12000.00" },
    ]);
    noRental = await household("basis-no-rental", async (_tid, checking) => [
      ...pay(checking),
      ...groceries(checking),
      // Tagged to a rental, but no rental is on file: it is still their spending.
      ...SIX.map((back) => ({ accountId: checking, categoryKey: "rental_property", back, amount: "1000.00" })),
    ]);
    dbAvailable = true;
  } catch (e) {
    console.warn("household-basis-db setup failed:", e);
    dbAvailable = false;
  }
});

afterAll(async () => {
  for (const tid of made) await db.delete(tenants).where(eq(tenants.id, tid)).catch(() => {});
});

describe("a typical month", () => {
  it("one big month does not set the spending or the savings rate", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await readMonthlySpend(burst.tenantId)).stableMonthlyExpenses).toBe(3000);
    expect(await buildPathContext(burst.tenantId, burst.userId)).toMatchObject({
      stableMonthlyExpenses: 3000,
      takeHomeMonthlyIncome: 6000,
      takeHomeSource: "deposits",
      netMonthlySavings: 3000,
      // 3,000 of 8,000 gross.
      netSavingsRate: 38,
    });
  });
});

describe("rental costs", () => {
  it("are the rental's costs, netted against its rent, not household spending", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    // Groceries plus the home's escrowed tax. The renovation and the rental's escrowed tax are not in it.
    expect((await readMonthlySpend(landlord.tenantId)).stableMonthlyExpenses).toBe(3600);
    const ctx = await buildPathContext(landlord.tenantId, landlord.userId);
    // Rental costs a month: 9,000, 1,800 and four empty months. Typical: (0+0+0+1,800)/4 = 450.
    expect(ctx.rentalMonthlyIncome).toBe(1550);
    expect(ctx).toMatchObject({
      stableMonthlyExpenses: 3600,
      // 6,000 of pay (the rent deposits are not pay) plus 1,550 of rent net of costs.
      takeHomeMonthlyIncome: 7550,
      netMonthlySavings: 3950,
      // 3,950 of 8,000 gross pay plus 1,550 of rent.
      netSavingsRate: 41,
    });
  });

  it("still show on the Spending page, which counts all money out", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const start = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    const end = new Date(new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime() - 1);
    expect(await computeSpendingTotal(landlord.tenantId, start, end)).toBe(3000 + 600 + 9000);
  });

  it("stay household spending when no rental is on file", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const ctx = await buildPathContext(noRental.tenantId, noRental.userId);
    expect(ctx).toMatchObject({ stableMonthlyExpenses: 4000, rentalMonthlyIncome: 0, takeHomeMonthlyIncome: 6000 });
  });
});
