/**
 * Take-home pay and the net figures the plan and stage 5 are built on: the
 * paychecks and deposits that land (income categories, transfers left out,
 * as the Spending page counts income) in a typical month, and an
 * after-tax estimate of the profile income when none have landed.
 *
 * Requires a running Postgres reachable via DATABASE_URL, e.g.
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test take-home-db
 * Self-skips when the DB is unreachable. Throwaway tenants, synthetic rows only.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  eq, and, tenants, users, userProfiles, financialProfiles, plaidItems, accounts, categories, transactions,
  seedTaxonomyForTenant,
} from "@lasagna/core";
import { db } from "../db.js";
import { buildPathContext } from "../path-context.js";
import { estimatedAfterTaxIncome } from "../../services/tax-model.js";

const now = new Date();
// Noon on the 15th of a month `back` months ago.
const monthDate = (back: number, day = 15) => new Date(now.getFullYear(), now.getMonth() - back, day, 12);

const made: string[] = [];
let dbAvailable = false;

async function catId(tid: string, systemKey: string) {
  const [row] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.tenantId, tid), eq(categories.systemKey, systemKey)));
  return row.id;
}

/** A household on $96,000 a year (single) spending $4,000 a month, with these deposits. */
async function household(name: string, deposits: (tid: string, accountId: string) => Promise<object[]>) {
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
  const groceries = await catId(t.id, "groceries");
  const rows: object[] = [1, 2, 3].map((back) => ({
    tenantId: t.id, accountId: checking.id, categoryId: groceries, date: monthDate(back), name: "Synthetic grocer", amount: "4000.00",
  }));
  rows.push(...(await deposits(t.id, checking.id)));
  await db.insert(transactions).values(rows as never);
  return { tenantId: t.id, userId: u.id };
}

let paid: { tenantId: string; userId: string };
let unpaid: { tenantId: string; userId: string };
let landlord: { tenantId: string; userId: string };

beforeAll(async () => {
  try {
    paid = await household("take-home-paid", async (tid, accountId) => {
      const income = await catId(tid, "income");
      const transfer = await catId(tid, "transfer");
      return [
        // Two paychecks a month, $2,800 and $2,900: $5,700 a month lands. Inflows are negative.
        ...[1, 2, 3].flatMap((back) => [
          { tenantId: tid, accountId, categoryId: income, date: monthDate(back, 1), name: "Synthetic payroll", amount: "-2800.00" },
          { tenantId: tid, accountId, categoryId: income, date: monthDate(back, 15), name: "Synthetic payroll", amount: "-2900.00" },
        ]),
        // A transfer in from their own savings is not income.
        { tenantId: tid, accountId, categoryId: transfer, date: monthDate(2), name: "Synthetic transfer from savings", amount: "-9000.00" },
        // A paycheck this month is outside the full months.
        { tenantId: tid, accountId, categoryId: income, date: new Date(now.getFullYear(), now.getMonth(), 1, 12), name: "Synthetic payroll", amount: "-2800.00" },
        // A row the user hid counts nowhere.
        { tenantId: tid, accountId, categoryId: income, date: monthDate(1), name: "Synthetic hidden", amount: "-5000.00", excludedAt: new Date() },
      ];
    });
    unpaid = await household("take-home-unpaid", async () => []);
    landlord = await household("take-home-landlord", async (tid, accountId) => {
      const income = await catId(tid, "income");
      // Two rentals. The first's $2,000 rent lands each month, so its costs are
      // the ones in the transactions (none here). The second's $1,500 never
      // lands: it counts net of its $2,400 a year of costs on file.
      const [item] = await db.select({ id: plaidItems.id }).from(plaidItems).where(eq(plaidItems.tenantId, tid));
      await db.insert(accounts).values([
        { tenantId: tid, plaidItemId: item.id, plaidAccountId: "t-rental-a", name: "Synthetic rental A", type: "real_estate", subtype: "rental", metadata: JSON.stringify({ monthlyRent: 2000, annualInsurance: 1200, annualMaintenance: 1200 }) },
        { tenantId: tid, plaidItemId: item.id, plaidAccountId: "t-rental-b", name: "Synthetic rental B", type: "real_estate", subtype: "rental", metadata: JSON.stringify({ monthlyRent: 1500, annualInsurance: 1200, annualMaintenance: 1200 }) },
      ] as never);
      return [1, 2, 3].flatMap((back) => [
        { tenantId: tid, accountId, categoryId: income, date: monthDate(back, 1), name: "Synthetic payroll", amount: "-5700.00" },
        { tenantId: tid, accountId, categoryId: income, date: monthDate(back, 3), name: "Synthetic tenant", amount: "-2000.00" },
      ]);
    });
    dbAvailable = true;
  } catch (e) {
    console.warn("take-home-db setup failed:", e);
    dbAvailable = false;
  }
});

afterAll(async () => {
  for (const tid of made) await db.delete(tenants).where(eq(tenants.id, tid)).catch(() => {});
});

describe("take-home pay", () => {
  it("is a typical month of the paychecks and deposits, transfers and hidden rows left out", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const ctx = await buildPathContext(paid.tenantId, paid.userId);
    expect(ctx).toMatchObject({
      monthlyIncome: 8000,
      stableMonthlyExpenses: 4000,
      // The gross figures every other surface reads are unchanged.
      monthlySurplus: 4000,
      savingsRate: 50,
      takeHomeMonthlyIncome: 5700,
      takeHomeSource: "deposits",
      netMonthlySavings: 1700,
      // Net savings as a share of gross income: 1,700 / 8,000.
      netSavingsRate: 21,
    });
  });

  it("falls back to an after-tax estimate of the profile income when no deposits landed", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const ctx = await buildPathContext(unpaid.tenantId, unpaid.userId);
    const estimate = estimatedAfterTaxIncome(96_000, "single") / 12;
    expect(ctx.takeHomeSource).toBe("estimate");
    expect(ctx.takeHomeMonthlyIncome).toBeCloseTo(estimate, 6);
    expect(ctx.netMonthlySavings).toBeCloseTo(estimate - 4000, 6);
    expect(ctx.netSavingsRate).toBe(Math.round(((estimate - 4000) / 8000) * 100));
    expect(ctx.workplaceContributionPct).toBeNull();
  });

  it("takes their workplace plan contribution out of the estimate before tax, so it is not counted twice", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await db.update(userProfiles).set({ workplaceContribution: "10.00" }).where(eq(userProfiles.userId, unpaid.userId));
    const ctx = await buildPathContext(unpaid.tenantId, unpaid.userId);
    const estimate = estimatedAfterTaxIncome(96_000, "single", 9_600) / 12;
    expect(ctx.workplaceContributionPct).toBe(10);
    expect(ctx.takeHomeMonthlyIncome).toBeCloseTo(estimate, 6);
    expect(ctx.netMonthlySavings).toBeCloseTo(estimate - 4000, 6);
  });

  it("leaves take-home from paychecks as it is, since they land net of the contribution", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await db.update(userProfiles).set({ workplaceContribution: "10.00" }).where(eq(userProfiles.userId, paid.userId));
    const ctx = await buildPathContext(paid.tenantId, paid.userId);
    expect(ctx).toMatchObject({ workplaceContributionPct: 10, takeHomeMonthlyIncome: 5700, netSavingsRate: 21 });
  });
});

describe("rental income", () => {
  it("counts each rental's rent once as household income, net of its costs on file when its rent does not land", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const ctx = await buildPathContext(landlord.tenantId, landlord.userId);
    // $2,000 (lands, no costs in the transactions) + $1,500 less $200 a month of costs on file.
    expect(ctx.rentalMonthlyIncome).toBe(3300);
    expect(ctx).toMatchObject({
      stableMonthlyExpenses: 4000,
      // $5,700 of pay (the $2,000 rent deposits are not pay) plus $3,300 of rent.
      takeHomeMonthlyIncome: 9000,
      takeHomeSource: "deposits",
      netMonthlySavings: 5000,
      // 5,000 of 8,000 gross pay plus 3,300 rent.
      netSavingsRate: 44,
      monthlySurplus: 7300,
    });
  });

  it("is nothing for a household with no rental", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await buildPathContext(paid.tenantId, paid.userId)).rentalMonthlyIncome).toBe(0);
  });
});
