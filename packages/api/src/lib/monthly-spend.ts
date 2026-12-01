import { eq, sql, accounts, transactions, type PropertyMetadata } from "@lasagna/core";
import { db } from "./db.js";
import { excludedTxnAccountIds } from "./account-balances.js";
import { computeSpendingTotal, householdMonth, incomeDeposits } from "./spending.js";
import { rentalMetadata, type IncomeDeposit } from "./rental-income.js";

/**
 * Single source of truth for "how much does this household spend a month".
 *
 * One definition: a TYPICAL month (`typicalMonth`) of the last 6 full calendar
 * months. Anything that prices a target in months of spending (the priorities
 * ladder's emergency-fund layer, an emergency-fund goal, the retirement plan's
 * starting spend) or sets spending against income (the journey's savings rate
 * and investment multiple, the plan's free cash) must read `stableMonthlyExpenses`
 * from here, and take-home pay is read the same way (path-context.ts). Two code
 * paths averaging spend their own way is exactly how the app ends up quoting
 * two different numbers for the same thing.
 *
 * Spending is counted as the Spending page counts it (`computeSpendingTotal`):
 * expense-type categories only, hidden rows and excluded accounts left out, so
 * savings transfers are never spending. Except for one thing: what a rental
 * property costs is that property's, netted against its rent
 * (rental-income.ts), not household spending. The Spending page still lists it,
 * since it is money out.
 */

/** The window a typical month is read from: the last 6 full calendar months. */
export const TYPICAL_MONTHS = 6;

/**
 * A typical month: the months' average with the highest and the lowest month
 * left out, so one burst (a renovation, a big purchase, a one-off deposit)
 * does not set it, and a three-paycheck month still counts. With 3 months this
 * is the middle one, and with 1 or 2 it is their plain average. Null with none.
 */
export function typicalMonth(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const kept = sorted.length >= 3 ? sorted.slice(1, -1) : sorted;
  return Math.round((kept.reduce((sum, v) => sum + v, 0) / kept.length) * 100) / 100;
}

export interface HouseholdMonths {
  /** Each full month of history in the window, oldest first. A month before the first transaction is not history, so it never reads as a month of zero. */
  spending: number[];
  rentalCosts: number[];
  income: number[];
  /** Income inflows over those months, as positive dollars, with the index of their month, so rent can be told from pay. */
  deposits: IncomeDeposit[];
  /** The rentals on file (rental-income.ts `rentalMetadata`). */
  rentals: PropertyMetadata[];
}

export interface MonthlySpend {
  /** Spending over the last 30 days. Null when there is none. */
  monthlyExpenses: number | null;
  /**
   * A typical month of household spending (`typicalMonth` of `household.spending`),
   * so a target priced from it doesn't drift day to day or jump with one big
   * month. Falls back to the 30-day figure when there's no full-month history
   * yet, and is null when there is no categorized spending at all.
   */
  stableMonthlyExpenses: number | null;
  /** The months it was read from, for the figures set against it. */
  household: HouseholdMonths;
}

export async function readMonthlySpend(tenantId: string, now: Date = new Date()): Promise<MonthlySpend> {
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const [recentTotal, household] = await Promise.all([
    computeSpendingTotal(tenantId, thirtyDaysAgo, now),
    readHouseholdMonths(tenantId, now),
  ]);

  const monthlyExpenses = recentTotal > 0 ? recentTotal : null;
  const typical = typicalMonth(household.spending);
  const stableMonthlyExpenses = typical != null && typical > 0 ? typical : monthlyExpenses;

  return { monthlyExpenses, stableMonthlyExpenses, household };
}

/** The last TYPICAL_MONTHS full calendar months that hold history, oldest first. */
async function historyMonths(tenantId: string, now: Date): Promise<{ start: Date; end: Date }[]> {
  const [first] = await db
    .select({ earliest: sql<string | null>`min(${transactions.date})` })
    .from(transactions)
    .where(eq(transactions.tenantId, tenantId));
  if (!first?.earliest) return [];
  const earliest = new Date(first.earliest).getTime();
  const months: { start: Date; end: Date }[] = [];
  for (let back = TYPICAL_MONTHS; back >= 1; back--) {
    const start = new Date(now.getFullYear(), now.getMonth() - back, 1);
    const end = new Date(new Date(now.getFullYear(), now.getMonth() - back + 1, 1).getTime() - 1);
    if (earliest <= end.getTime()) months.push({ start, end });
  }
  return months;
}

async function readHouseholdMonths(tenantId: string, now: Date): Promise<HouseholdMonths> {
  const [months, accts, excludedIds] = await Promise.all([
    historyMonths(tenantId, now),
    db.query.accounts.findMany({ where: eq(accounts.tenantId, tenantId) }),
    excludedTxnAccountIds(tenantId),
  ]);
  const rentalIds = new Set<string>();
  const rentals: PropertyMetadata[] = [];
  for (const a of accts) {
    const meta = rentalMetadata(a);
    if (meta) {
      rentalIds.add(a.id);
      rentals.push(meta);
    }
  }
  const rentalLoanIds = accts.filter((a) => a.propertyAccountId != null && rentalIds.has(a.propertyAccountId)).map((a) => a.id);
  if (months.length === 0) return { spending: [], rentalCosts: [], income: [], deposits: [], rentals };

  const [perMonth, inflows] = await Promise.all([
    Promise.all(months.map((m) => householdMonth(tenantId, m.start, m.end, { excludedIds, rentalLoanIds, hasRental: rentals.length > 0 }))),
    incomeDeposits(tenantId, months[0]!.start, months[months.length - 1]!.end, excludedIds),
  ]);
  const deposits = inflows.map((d) => ({
    amount: d.amount,
    month: months.findIndex((m) => d.date.getTime() >= m.start.getTime() && d.date.getTime() <= m.end.getTime()),
  }));
  return {
    spending: perMonth.map((m) => m.spending),
    rentalCosts: perMonth.map((m) => m.rentalCosts),
    income: perMonth.map((m) => m.income),
    deposits,
    rentals,
  };
}
