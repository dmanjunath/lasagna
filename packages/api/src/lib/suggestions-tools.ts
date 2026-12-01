import { z } from 'zod';
import { and, eq, sql, transactions, categories, categoryGroups, holdings, accounts, ASSET_CLASSES } from '@lasagna/core';
import { db } from './db.js';
import type { AgentTool, AgentTools } from './plan-agent.js';
import type { RunState } from './plan-agent-refs.js';
import { createPlanWriterTools, type PlanToolsContext } from '../agent/tools/plan-writer/index.js';
import { cents, windowMonths } from '../agent/tools/plan-writer/context.js';
import { holdingClassesWithSource } from './edits/holdings.js';

/**
 * The suggestions job's tools (spec §2.4), every one a read. The plan
 * writer's reads it needs, by name, plus two of its own: merchants with the
 * categories they are filed under, and the portfolio's positions with the
 * class each shows in and where that class came from. Rows are named by refs
 * (plan-agent-refs.ts), a transaction by its merchant only (never the bank's
 * raw text), and the loop scrubs names from every result.
 */

/** The plan writer's reads this job uses. */
const REUSED = ['list_categories', 'find_transactions', 'income_deposits', 'get_properties', 'get_debts_with_payoff', 'get_accounts_basis', 'get_goals', 'spending_by_month'] as const;

/** The reads code runs before the first step and sends in the first message. */
export const SUGGESTION_BASE_READS = ['merchant_categories', 'list_categories', 'list_holdings', 'get_accounts_basis', 'get_properties'] as const;

const OWN_MONEY = /\b(transfer|savings|saving|529|ira|roth|401\(?k\)?|brokerage|invest(ment)?s?|contribution|to my|to our)\b/i;

function merchantCategories(t: PlanToolsContext): AgentTool {
  return {
    description:
      'Every merchant with money out or in over the last 6 full months and this month (the largest 40 by total), each with the categories its transactions are filed under: category ref and name, the group\'s type, how many transactions and the total, how many of them the household set themselves (never changed by a suggestion), and countForMerchantFilter: the exact count a bulk { "merchant" } suggestion must give (every transaction of the merchant at any date, less the ones the household set). Also flags: splitAcrossCategories, looksLikeOwnMoney (savings, IRA, brokerage, 529 or transfer words), and inOtherCategory. everyCategory lists every category a merchant may move to (ref, name, group), with spending or not.',
    inputSchema: z.object({}),
    execute: async (_input, run: RunState) => {
      const start = windowMonths(t.now)[0]!.start;
      const merchant = sql<string>`coalesce(${transactions.merchantName}, ${transactions.name})`;
      const rows = await db
        .select({
          merchant,
          categoryId: transactions.categoryId,
          categoryName: categories.name,
          categoryKey: categories.systemKey,
          groupType: categoryGroups.type,
          n: sql<number>`count(*)::int`,
          total: sql<string>`sum(${transactions.amount})`,
          userSet: sql<number>`count(*) filter (where ${transactions.categorySource} in ('manual', 'rule'))::int`,
          months: sql<number>`count(distinct to_char(${transactions.date}, 'YYYY-MM'))::int`,
        })
        .from(transactions)
        .innerJoin(categories, eq(transactions.categoryId, categories.id))
        .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
        .where(and(eq(transactions.tenantId, t.tenantId), sql`${transactions.date} >= ${start.toISOString()}::timestamptz`, sql`${transactions.excludedAt} is null`))
        .groupBy(merchant, transactions.categoryId, categories.name, categories.systemKey, categoryGroups.type);
      // Every date, as the bulk filter matches (txn-filter.ts: this merchant, any date).
      const all = await db
        .select({ merchant, categoryId: transactions.categoryId, n: sql<number>`count(*)::int`, userSet: sql<number>`count(*) filter (where ${transactions.categorySource} in ('manual', 'rule'))::int` })
        .from(transactions)
        .where(eq(transactions.tenantId, t.tenantId))
        .groupBy(merchant, transactions.categoryId);
      const everyDate = new Map<string, { n: number; userSet: number; byCategory: Map<string, { n: number; userSet: number }> }>();
      for (const r of all) {
        const m = everyDate.get(r.merchant) ?? { n: 0, userSet: 0, byCategory: new Map() };
        m.n += r.n;
        m.userSet += r.userSet;
        m.byCategory.set(r.categoryId, { n: r.n, userSet: r.userSet });
        everyDate.set(r.merchant, m);
      }
      const byMerchant = new Map<string, typeof rows>();
      for (const r of rows) byMerchant.set(r.merchant, [...(byMerchant.get(r.merchant) ?? []), r]);
      const ranked = [...byMerchant.entries()]
        .map(([name, list]) => ({ name, list, size: list.reduce((s, r) => s + Math.abs(parseFloat(r.total)), 0) }))
        .sort((a, b) => b.size - a.size)
        .slice(0, 40);
      // Every category a merchant may move to, spending or not (list_categories has only those with money in them).
      const targets = await db
        .select({ id: categories.id, name: categories.name, groupId: categories.groupId, groupName: categoryGroups.name, groupType: categoryGroups.type })
        .from(categories)
        .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
        .where(and(eq(categories.tenantId, t.tenantId), sql`${categories.disabledAt} is null`));
      return {
        everyCategory: targets.map((c) => ({ ref: run.ref('category', c.id), name: c.name, group: c.groupName, groupType: c.groupType })),
        merchants: ranked.map(({ name, list }) => {
          const every = everyDate.get(name)!;
          return {
            merchant: name,
            moneyIn: list.every((r) => parseFloat(r.total) < 0) || undefined,
            months: Math.max(...list.map((r) => r.months)),
            filedUnder: list.map((r) => ({
              category: run.ref('category', r.categoryId),
              name: r.categoryName,
              groupType: r.groupType,
              transactions: r.n,
              total: cents(Math.abs(parseFloat(r.total))),
              ...(r.userSet > 0 ? { setByHousehold: r.userSet } : {}),
            })),
            // What a bulk { merchant } suggestion is checked against: every row of the merchant, any date, less those the household set.
            countForMerchantFilter: every.n - every.userSet,
            ...(list.length > 1 ? { splitAcrossCategories: true } : {}),
            ...(OWN_MONEY.test(name) && list.some((r) => r.groupType === 'expense') ? { looksLikeOwnMoney: true } : {}),
            ...(list.some((r) => r.categoryKey === 'other') ? { inOtherCategory: true } : {}),
          };
        }),
      };
    },
  };
}

function listHoldings(t: PlanToolsContext): AgentTool {
  return {
    description: `Every position in the portfolio (a holding ref): ticker, the fund or security name, its security type, value, the account ref, the asset class it shows in now and where that class came from: "ticker list" (the app knows the ticker, never change it), "set by you" (the household chose it, never change it), "looked up", "guessed from type" (from the security type alone, often wrong for a fund) or "unknown" (shows as Other). The classes are ${ASSET_CLASSES.join(', ')}.`,
    inputSchema: z.object({}),
    execute: async (_input, run: RunState) => {
      const classes = await holdingClassesWithSource(t.tenantId);
      if (classes.size === 0) return { holdings: [] };
      const rows = await db
        .select({ id: holdings.id, value: holdings.institutionValue, accountId: holdings.accountId, excluded: accounts.excludeFromNetWorth })
        .from(holdings)
        .innerJoin(accounts, eq(holdings.accountId, accounts.id))
        .where(eq(holdings.tenantId, t.tenantId));
      return {
        classes: ASSET_CLASSES,
        holdings: rows
          .filter((r) => !r.excluded && classes.has(r.id))
          .map((r) => {
            const c = classes.get(r.id)!;
            return { ref: run.ref('holding', r.id), ticker: c.ticker, name: c.name, securityType: c.type, value: Math.round(parseFloat(r.value ?? '0')), account: run.ref('account', r.accountId), showsIn: c.assetClass, classFrom: c.source };
          })
          .sort((a, b) => b.value - a.value),
      };
    },
  };
}

/** The plan writer's account basis, with each card's card check answer, so a flag the check already settles is never suggested. */
function accountsWithCardCheck(base: AgentTool, tenantId: string): AgentTool {
  return {
    ...base,
    description: `${base.description} Each card also has cardCheck: the daily card check's answer (pays-in-full, carries-balance or not-sure).`,
    execute: async (input, run) => {
      const out = (await base.execute(input, run)) as { accounts?: Array<Record<string, unknown> & { ref: string; type: string }> };
      if (!out.accounts) return out;
      const cards = await db.select({ id: accounts.id, carryStatus: accounts.carryStatus }).from(accounts).where(and(eq(accounts.tenantId, tenantId), eq(accounts.type, 'credit')));
      const byRef = new Map(cards.map((c) => [run.ref('account', c.id), c.carryStatus]));
      return { ...out, accounts: out.accounts.map((a) => (a.type === 'credit' ? { ...a, cardCheck: byRef.get(a.ref) ?? 'not checked' } : a)) };
    },
  };
}

export function createSuggestionTools(t: PlanToolsContext): AgentTools {
  const plan = createPlanWriterTools(t);
  const out: AgentTools = { merchant_categories: merchantCategories(t), list_holdings: listHoldings(t) };
  for (const name of REUSED) if (plan[name]) out[name] = plan[name]!;
  out.get_accounts_basis = accountsWithCardCheck(plan.get_accounts_basis!, t.tenantId);
  return out;
}

/** Every tool the job may be given. A test fails if the set grows without a read-only check. */
export const READ_ONLY_SUGGESTION_TOOLS = ['merchant_categories', 'list_holdings', ...REUSED] as const;
