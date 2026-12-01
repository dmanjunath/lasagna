import { eq, and, sql, notInArray, transactions, categories, categoryGroups } from "@lasagna/core";
import { db } from "./db.js";
import { excludedTxnAccountIds } from "./account-balances.js";

/**
 * Default spending window when no range is given: the previous calendar month —
 * matches the /transactions/spending-summary route (and the dashboard, which
 * calls getSpendingSummary() with no params).
 */
export function defaultSpendingWindow(now: Date = new Date()): {
  startDate: Date;
  endDate: Date;
} {
  return {
    startDate: new Date(now.getFullYear(), now.getMonth() - 1, 1),
    endDate: new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59),
  };
}

/**
 * Total spending over a date range: the sum of positive transaction amounts in
 * non-income, non-transfer categories, excluding hidden transactions and
 * excluded-transaction accounts.
 *
 * This REPLICATES the `totalSpending` computation inlined in the
 * /transactions/spending-summary route (packages/api/src/routes/transactions.ts,
 * which also needs the full per-category breakdown for its response and so keeps
 * its own loop). Keep the two in lockstep — the retirement resolver relies on
 * this returning the same number the dashboard's getSpendingSummary() shows.
 */
export async function computeSpendingTotal(
  tenantId: string,
  startDate: Date,
  endDate: Date,
): Promise<number> {
  const conditions = [
    eq(transactions.tenantId, tenantId),
    sql`${transactions.date} >= ${startDate.toISOString()}::timestamptz`,
    sql`${transactions.date} <= ${endDate.toISOString()}::timestamptz`,
    sql`${transactions.excludedAt} is null`,
  ];
  const excludedIds = await excludedTxnAccountIds(tenantId);
  if (excludedIds.length > 0) {
    conditions.push(notInArray(transactions.accountId, excludedIds));
  }

  // Per category, netted: a category refunded more than it spent counts
  // negative, so refunds reduce Spent, exactly as lib/cash-flow.ts counts it.
  const rows = await db
    .select({
      categoryId: categories.id,
      groupType: categoryGroups.type,
      total: sql<string>`sum(${transactions.amount})`,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(and(...conditions))
    .groupBy(categories.id, categoryGroups.type);

  let totalSpending = 0;
  for (const row of rows) {
    const total = parseFloat(row.total || "0");
    const gt = row.groupType ?? "expense";
    if (gt !== "income" && gt !== "transfer") {
      totalSpending += total;
    }
  }

  return Math.round(totalSpending * 100) / 100;
}

/** One month of household money, as the journey and the plan compare it. */
export interface HouseholdMonth {
  /** Spending as `computeSpendingTotal` counts it, less `rentalCosts`. */
  spending: number;
  /**
   * What the household's rentals cost: the spending in a category under the
   * "Rental property" group, and any spending on a loan secured by a rental
   * (the property tax and insurance its escrow pays). Always 0 with no rental.
   */
  rentalCosts: number;
  /** Income as lib/cash-flow.ts counts it: each income category's net, as a positive amount. */
  income: number;
}

/**
 * One month's spending, rental costs and income, over the same rows and
 * exclusions as `computeSpendingTotal`. `rentalLoanIds` are the loans secured
 * by a rental; `hasRental` says the household has one, since without a rental
 * there is no rent to net a cost against and it stays their spending.
 * `excludedIds` are the excluded-transaction accounts, read once by the caller.
 */
export async function householdMonth(
  tenantId: string,
  startDate: Date,
  endDate: Date,
  opts: { excludedIds: string[]; rentalLoanIds: string[]; hasRental: boolean },
): Promise<HouseholdMonth> {
  const conditions = [
    eq(transactions.tenantId, tenantId),
    sql`${transactions.date} >= ${startDate.toISOString()}::timestamptz`,
    sql`${transactions.date} <= ${endDate.toISOString()}::timestamptz`,
    sql`${transactions.excludedAt} is null`,
  ];
  if (opts.excludedIds.length > 0) conditions.push(notInArray(transactions.accountId, opts.excludedIds));
  const rentalLoans = new Set(opts.rentalLoanIds);

  const rows = await db
    .select({
      categoryId: categories.id,
      groupType: categoryGroups.type,
      groupKey: categoryGroups.systemKey,
      accountId: transactions.accountId,
      total: sql<string>`sum(${transactions.amount})`,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(and(...conditions))
    .groupBy(categories.id, categoryGroups.type, categoryGroups.systemKey, transactions.accountId);

  let spending = 0;
  let rentalCosts = 0;
  const incomeByCategory = new Map<string | null, number>();
  for (const row of rows) {
    const total = parseFloat(row.total || "0");
    const gt = row.groupType ?? "expense";
    if (gt === "income") {
      incomeByCategory.set(row.categoryId, (incomeByCategory.get(row.categoryId) ?? 0) + total);
    } else if (gt !== "transfer") {
      if (opts.hasRental && (row.groupKey === "rental_property" || rentalLoans.has(row.accountId))) rentalCosts += total;
      else spending += total;
    }
  }
  const income = [...incomeByCategory.values()].reduce((sum, t) => sum + Math.abs(t), 0);
  const cents = (n: number) => Math.round(n * 100) / 100;
  return { spending: cents(spending), rentalCosts: cents(rentalCosts), income: cents(income) };
}

/** The income-category inflows over a date range, one per transaction, as positive dollars with their date. Same exclusions as `householdMonth`. */
export async function incomeDeposits(
  tenantId: string,
  startDate: Date,
  endDate: Date,
  excludedIds: string[],
): Promise<{ amount: number; date: Date }[]> {
  const conditions = [
    eq(transactions.tenantId, tenantId),
    sql`${transactions.date} >= ${startDate.toISOString()}::timestamptz`,
    sql`${transactions.date} <= ${endDate.toISOString()}::timestamptz`,
    sql`${transactions.excludedAt} is null`,
    sql`${categoryGroups.type} = 'income'`,
    sql`${transactions.amount} < 0`,
  ];
  if (excludedIds.length > 0) conditions.push(notInArray(transactions.accountId, excludedIds));
  const rows = await db
    .select({ amount: transactions.amount, date: transactions.date })
    .from(transactions)
    .innerJoin(categories, eq(transactions.categoryId, categories.id))
    .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(and(...conditions));
  return rows.map((r) => ({ amount: -parseFloat(r.amount), date: new Date(r.date) }));
}

/**
 * The top spending categories over a date range, largest first. Same window +
 * exclusion + non-income/non-transfer, positive-total rules as
 * `computeSpendingTotal`, but keyed by category name for the plan grounding.
 * Returns at most `limit` rows; `null` category ids fold into "Uncategorized".
 */
export async function topSpendingCategories(
  tenantId: string,
  startDate: Date,
  endDate: Date,
  limit = 5,
): Promise<{ name: string; total: number }[]> {
  const conditions = [
    eq(transactions.tenantId, tenantId),
    sql`${transactions.date} >= ${startDate.toISOString()}::timestamptz`,
    sql`${transactions.date} <= ${endDate.toISOString()}::timestamptz`,
    sql`${transactions.excludedAt} is null`,
  ];
  const excludedIds = await excludedTxnAccountIds(tenantId);
  if (excludedIds.length > 0) {
    conditions.push(notInArray(transactions.accountId, excludedIds));
  }

  const rows = await db
    .select({
      name: categories.name,
      groupType: categoryGroups.type,
      total: sql<string>`sum(${transactions.amount})`,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(and(...conditions))
    .groupBy(categories.name, categoryGroups.type);

  return rows
    .map((r) => ({
      name: r.name ?? "Uncategorized",
      total: Math.round(parseFloat(r.total || "0") * 100) / 100,
      groupType: r.groupType ?? "expense",
    }))
    .filter((r) => r.groupType !== "income" && r.groupType !== "transfer" && r.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, limit)
    .map(({ name, total }) => ({ name, total }));
}
