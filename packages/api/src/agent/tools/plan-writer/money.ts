import { z } from 'zod';
import { and, eq, sql, notInArray, transactions, categories, categoryGroups, accounts } from '@lasagna/core';
import { db } from '../../../lib/db.js';
import { excludedTxnAccountIds } from '../../../lib/account-balances.js';
import { typicalMonth } from '../../../lib/monthly-spend.js';
import { rentalMetadata } from '../../../lib/rental-income.js';
import type { AgentTools } from '../../../lib/plan-agent.js';
import type { RunState } from '../../../lib/plan-agent-refs.js';
import { cents, monthKey, windowMonths, type PlanToolsContext } from './context.js';

/**
 * The writer's money tools: categories, transactions, months, deposits. Every
 * row is named by a ref (plan-agent-refs.ts), never an id. A transaction is
 * described by its merchant only, never the bank's raw name (Zelle and wire
 * memos carry people's names), and never its notes. The loop scrubs names.
 * Amounts follow the app's sign: money out positive, money in negative, here
 * shown as a positive `amount` with `in: true` for money in.
 */

const REF = z.string().max(12);

function bounds(t: PlanToolsContext) {
  const months = windowMonths(t.now);
  return { months, start: months[0]!.start, end: months[months.length - 1]!.end };
}

export function moneyTools(t: PlanToolsContext): AgentTools {
  return {
    list_categories: {
      description:
        'Every category group (with its type: expense, income or transfer) and every category with money in the last 6 full months: its ref, name, group ref, the 6 monthly totals (money out positive), the typical month (highest and lowest month left out) and how many transactions. Use it to find categories whose money is in the wrong place, such as rental repairs under a home group.',
      inputSchema: z.object({}),
      execute: async (_input, run: RunState) => {
        const { months, start, end } = bounds(t);
        const excluded = await excludedTxnAccountIds(t.tenantId);
        const [groups, rows] = await Promise.all([
          db.select({ id: categoryGroups.id, name: categoryGroups.name, type: categoryGroups.type, systemKey: categoryGroups.systemKey }).from(categoryGroups).where(eq(categoryGroups.tenantId, t.tenantId)),
          db
            .select({
              id: categories.id,
              name: categories.name,
              groupId: categories.groupId,
              month: sql<string>`to_char(${transactions.date}, 'YYYY-MM')`,
              total: sql<string>`sum(${transactions.amount})`,
              count: sql<number>`count(*)::int`,
            })
            .from(transactions)
            .innerJoin(categories, eq(transactions.categoryId, categories.id))
            .where(and(
              eq(transactions.tenantId, t.tenantId),
              sql`${transactions.date} >= ${start.toISOString()}::timestamptz`,
              sql`${transactions.date} <= ${end.toISOString()}::timestamptz`,
              sql`${transactions.excludedAt} is null`,
              ...(excluded.length ? [notInArray(transactions.accountId, excluded)] : []),
            ))
            .groupBy(categories.id, categories.name, categories.groupId, sql`to_char(${transactions.date}, 'YYYY-MM')`),
        ]);
        const byCat = new Map<string, { name: string; groupId: string; totals: Map<string, number>; count: number }>();
        for (const r of rows) {
          const c = byCat.get(r.id) ?? { name: r.name, groupId: r.groupId, totals: new Map(), count: 0 };
          c.totals.set(r.month, (c.totals.get(r.month) ?? 0) + parseFloat(r.total));
          c.count += r.count;
          byCat.set(r.id, c);
        }
        return {
          months: months.map((m) => m.key),
          groups: groups.map((g) => ({ ref: run.ref('category_group', g.id), name: g.name, type: g.type, ...(g.systemKey === 'rental_property' ? { isRentalPropertyGroup: true } : {}) })),
          categories: [...byCat.entries()]
            .sort((a, b) => Math.abs([...b[1].totals.values()].reduce((s, v) => s + v, 0)) - Math.abs([...a[1].totals.values()].reduce((s, v) => s + v, 0)))
            .map(([id, c]) => {
              const monthly = months.map((m) => cents(c.totals.get(m.key) ?? 0));
              return { ref: run.ref('category', id), name: c.name, group: run.ref('category_group', c.groupId), monthly, typicalMonth: typicalMonth(monthly), transactions: c.count };
            }),
        };
      },
    },

    transactions_worth_a_look: {
      description:
        'Spending that may be filed wrong or may be one-time, grouped by merchant, over the last 6 full months and this month: money moved to their own accounts but filed as spending (savings, 529, IRA, brokerage, transfers), regular payments filed as Other, and single large payments. Each group has the merchant exactly as a bulk suggestion\'s filter needs it, its category ref, how many payments and in how many months, the typical and largest amount, the total, up to 3 transaction refs, countForMerchantFilter (the exact count a { merchant } bulk suggestion needs) and why it is listed.',
      inputSchema: z.object({}),
      execute: async (_input, run: RunState) => {
        const { start } = bounds(t);
        const merchant = sql<string>`coalesce(${transactions.merchantName}, ${transactions.name})`;
        const rows = await db
          .select({
            id: transactions.id,
            month: sql<string>`to_char(${transactions.date}, 'YYYY-MM')`,
            amount: transactions.amount,
            merchant,
            name: transactions.name,
            categoryId: transactions.categoryId,
            categoryKey: categories.systemKey,
            categoryName: categories.name,
          })
          .from(transactions)
          .innerJoin(categories, eq(transactions.categoryId, categories.id))
          .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
          .where(and(
            eq(transactions.tenantId, t.tenantId),
            sql`${transactions.date} >= ${start.toISOString()}::timestamptz`,
            sql`${transactions.date} <= ${t.now.toISOString()}::timestamptz`,
            sql`${transactions.excludedAt} is null`,
            sql`${transactions.amount} > 0`,
            sql`${categoryGroups.type} = 'expense'`,
          ));
        const OWN_MONEY = /\b(transfer|savings|saving|529|ira|401\(?k\)?|brokerage|invest(ment)?s?|contribution|to my|to our)\b/i;
        const groups = new Map<string, typeof rows>();
        for (const r of rows) groups.set(`${r.merchant}|${r.categoryId}`, [...(groups.get(`${r.merchant}|${r.categoryId}`) ?? []), r]);
        const listed: Array<{ score: number; item: Record<string, unknown>; merchant: string }> = [];
        for (const g of groups.values()) {
          const amounts = g.map((r) => parseFloat(r.amount)).sort((a, b) => a - b);
          const months = new Set(g.map((r) => r.month)).size;
          const largest = amounts[amounts.length - 1]!;
          const typical = amounts[Math.floor(amounts.length / 2)]!;
          const why: string[] = [];
          if (OWN_MONEY.test(`${g[0]!.merchant} ${g[0]!.name}`)) why.push('looks like money moved to their own account, filed as spending');
          if (g[0]!.categoryKey === 'other' && months >= 3) why.push('a regular payment filed as Other');
          if (largest >= 2500 && months <= 2) why.push('one large payment');
          if (why.length === 0) continue;
          listed.push({
            score: (why[0]!.startsWith('looks like') ? 3 : why[0]!.startsWith('a regular') ? 2 : 1) * 1e7 + amounts.reduce((s, a) => s + a, 0),
            merchant: g[0]!.merchant,
            item: {
              merchant: g[0]!.merchant,
              category: run.ref('category', g[0]!.categoryId),
              categoryName: g[0]!.categoryName,
              payments: g.length,
              months,
              typicalAmount: cents(typical),
              largest: cents(largest),
              total: cents(amounts.reduce((s, a) => s + a, 0)),
              refs: g.slice(0, 3).map((r) => run.ref('transaction', r.id)),
              why,
            },
          });
        }
        const top = listed.sort((a, b) => b.score - a.score).slice(0, 15);
        // The exact count a bulk { merchant } suggestion is checked against (txn-filter.ts: every date, this merchant).
        const counts = top.length === 0 ? [] : await db
          .select({ merchant, n: sql<number>`count(*)::int` })
          .from(transactions)
          .where(and(eq(transactions.tenantId, t.tenantId), sql`${merchant} in (${sql.join(top.map((x) => sql`${x.merchant}`), sql`, `)})`))
          .groupBy(merchant);
        const countOf = new Map(counts.map((c) => [c.merchant, c.n]));
        return { merchants: top.map((x) => ({ ...x.item, countForMerchantFilter: countOf.get(x.merchant) ?? 0 })) };
      },
    },

    find_transactions: {
      description:
        'Transactions matching a filter, newest first, at most 100. Each has its ref, date, amount, merchant, category ref, account ref and flags (transfer, excluded, pending, inAccountWhoseTransactionsAreHidden). kind: spending (money out outside transfers), income (money in), or all. Dates are YYYY-MM-DD. Defaults to the last 6 full months and this month.',
      inputSchema: z.object({
        category: REF.optional().describe('a category ref'),
        merchant: z.string().max(80).optional().describe('part of the merchant name'),
        account: REF.optional().describe('an account ref'),
        kind: z.enum(['spending', 'income', 'all']).optional(),
        minAmount: z.number().min(0).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      execute: async (input: { category?: string; merchant?: string; account?: string; kind?: 'spending' | 'income' | 'all'; minAmount?: number; from?: string; to?: string; limit?: number }, run: RunState) => {
        const { start } = bounds(t);
        const conds = [
          eq(transactions.tenantId, t.tenantId),
          sql`${transactions.date} >= ${(input.from ? new Date(`${input.from}T00:00:00`) : start).toISOString()}::timestamptz`,
          sql`${transactions.date} <= ${(input.to ? new Date(`${input.to}T23:59:59`) : t.now).toISOString()}::timestamptz`,
        ];
        if (input.category) {
          const id = run.resolveAs(input.category, ['category']);
          if (!id) return { error: `${input.category} is not a category ref from this run.` };
          conds.push(eq(transactions.categoryId, id));
        }
        if (input.account) {
          const id = run.resolveAs(input.account, ['account']);
          if (!id) return { error: `${input.account} is not an account ref from this run.` };
          conds.push(eq(transactions.accountId, id));
        }
        if (input.merchant) conds.push(sql`coalesce(${transactions.merchantName}, '') ilike ${`%${input.merchant}%`}`);
        if (input.kind === 'spending') conds.push(sql`${transactions.amount} > 0`, sql`coalesce(${categoryGroups.type}::text, 'expense') <> 'transfer'`);
        if (input.kind === 'income') conds.push(sql`${transactions.amount} < 0`);
        if (input.minAmount != null) conds.push(sql`abs(${transactions.amount}) >= ${input.minAmount}`);
        const rows = await db
          .select({
            id: transactions.id,
            date: transactions.date,
            amount: transactions.amount,
            merchant: transactions.merchantName,
            categoryId: transactions.categoryId,
            accountId: transactions.accountId,
            groupType: categoryGroups.type,
            excludedAt: transactions.excludedAt,
            pending: transactions.pending,
            hidden: accounts.excludeTransactions,
          })
          .from(transactions)
          .innerJoin(categories, eq(transactions.categoryId, categories.id))
          .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
          .innerJoin(accounts, eq(transactions.accountId, accounts.id))
          .where(and(...conds))
          .orderBy(sql`${transactions.date} desc`)
          .limit(input.limit ?? 50);
        return {
          transactions: rows.map((r) => {
            const amount = parseFloat(r.amount);
            return {
              ref: run.ref('transaction', r.id),
              date: r.date.toISOString().slice(0, 10),
              amount: cents(Math.abs(amount)),
              ...(amount < 0 ? { in: true } : {}),
              merchant: r.merchant ?? 'no merchant name',
              category: run.ref('category', r.categoryId),
              account: run.ref('account', r.accountId),
              ...(r.groupType === 'transfer' ? { transfer: true } : {}),
              ...(r.excludedAt ? { excluded: true } : {}),
              ...(r.pending ? { pending: true } : {}),
              ...(r.hidden ? { inAccountWhoseTransactionsAreHidden: true } : {}),
            };
          }),
        };
      },
    },

    spending_by_month: {
      description:
        'Money out by month over the last 6 full months, for one category (a ref) or for all household spending (no category, rentals included, transfers left out). Gives each month, the typical month (highest and lowest left out) and marks the highest and lowest month, so a one-time burst shows.',
      inputSchema: z.object({ category: REF.optional() }),
      execute: async (input: { category?: string }, run: RunState) => {
        const { months, start, end } = bounds(t);
        const excluded = await excludedTxnAccountIds(t.tenantId);
        const conds = [
          eq(transactions.tenantId, t.tenantId),
          sql`${transactions.date} >= ${start.toISOString()}::timestamptz`,
          sql`${transactions.date} <= ${end.toISOString()}::timestamptz`,
          sql`${transactions.excludedAt} is null`,
          ...(excluded.length ? [notInArray(transactions.accountId, excluded)] : []),
        ];
        if (input.category) {
          const id = run.resolveAs(input.category, ['category']);
          if (!id) return { error: `${input.category} is not a category ref from this run.` };
          conds.push(eq(transactions.categoryId, id));
        } else {
          conds.push(sql`coalesce(${categoryGroups.type}::text, 'expense') not in ('income', 'transfer')`);
        }
        const rows = await db
          .select({ month: sql<string>`to_char(${transactions.date}, 'YYYY-MM')`, total: sql<string>`sum(${transactions.amount})` })
          .from(transactions)
          .leftJoin(categories, eq(transactions.categoryId, categories.id))
          .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
          .where(and(...conds))
          .groupBy(sql`to_char(${transactions.date}, 'YYYY-MM')`);
        const byMonth = new Map(rows.map((r) => [r.month, parseFloat(r.total)]));
        const values = months.map((m) => cents(byMonth.get(m.key) ?? 0));
        const hi = Math.max(...values);
        const lo = Math.min(...values);
        return {
          months: months.map((m, i) => ({ month: m.key, total: values[i], ...(values[i] === hi ? { highest: true } : {}), ...(values[i] === lo ? { lowest: true } : {}) })),
          typicalMonth: typicalMonth(values),
        };
      },
    },

    income_deposits: {
      description:
        'Money in over the last 6 full months in income categories, one row per deposit (ref, date, amount, merchant, category ref, account ref) with what code read it as: rent for a property ref (within 10% of the rent on file) or pay and other income. Also how take-home pay was worked out and the gross pay on file, so a workplace plan contribution can be inferred from the gap.',
      inputSchema: z.object({}),
      execute: async (_input, run: RunState) => {
        const { start, end } = bounds(t);
        const excluded = await excludedTxnAccountIds(t.tenantId);
        const [rows, accts] = await Promise.all([
          db
            .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, merchant: transactions.merchantName, categoryId: transactions.categoryId, accountId: transactions.accountId })
            .from(transactions)
            .innerJoin(categories, eq(transactions.categoryId, categories.id))
            .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
            .where(and(
              eq(transactions.tenantId, t.tenantId),
              sql`${transactions.date} >= ${start.toISOString()}::timestamptz`,
              sql`${transactions.date} <= ${end.toISOString()}::timestamptz`,
              sql`${transactions.excludedAt} is null`,
              sql`${categoryGroups.type} = 'income'`,
              sql`${transactions.amount} < 0`,
              ...(excluded.length ? [notInArray(transactions.accountId, excluded)] : []),
            ))
            .orderBy(sql`${transactions.date} asc`)
            .limit(400),
          db.query.accounts.findMany({ where: and(eq(accounts.tenantId, t.tenantId), eq(accounts.type, 'real_estate')) }),
        ]);
        const rents = accts.flatMap((a) => {
          const m = rentalMetadata(a);
          return m?.monthlyRent ? [{ id: a.id, rent: m.monthlyRent }] : [];
        });
        return {
          takeHome: {
            monthly: Math.round(t.ctx.takeHomeMonthlyIncome),
            readFrom: t.ctx.takeHomeSource === 'deposits' ? 'a typical month of these deposits, rent counted separately' : 'an estimate from gross income, since no deposits are on file',
            grossMonthlyOnFile: Math.round(t.ctx.monthlyIncome),
            workplaceContributionPercentOnFile: t.ctx.workplaceContributionPct ?? 'not on file',
          },
          deposits: rows.map((r) => {
            const amount = -parseFloat(r.amount);
            // The rule rental-income.ts reads rent by: within 10% of the rent on file.
            const rent = rents.find((p) => Math.abs(amount - p.rent) <= Math.max(1, p.rent * 0.1));
            return {
              ref: run.ref('transaction', r.id),
              date: r.date.toISOString().slice(0, 10),
              month: monthKey(r.date),
              amount: cents(amount),
              merchant: r.merchant ?? 'no merchant name',
              category: run.ref('category', r.categoryId),
              account: run.ref('account', r.accountId),
              readAs: rent ? `rent for ${run.ref('account', rent.id)}` : 'pay or other income',
            };
          }),
        };
      },
    },
  };
}

