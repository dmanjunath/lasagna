import { z } from 'zod';
import { and, eq, sql, notInArray, inArray, or, transactions, categories, categoryGroups, parsePropertyMetadata } from '@lasagna/core';
import { db } from '../../../lib/db.js';
import { excludedTxnAccountIds, fetchAccountsWithBalances } from '../../../lib/account-balances.js';
import { payoffStanding } from '../../../lib/debt-accounts.js';
import { classifyDebtKind } from '../../../lib/path-candidates.js';
import { monthsToPayOff, simulatePayoff, standInApr } from '@lasagna/core/debt-payoff';
import type { AgentTools } from '../../../lib/plan-agent.js';
import type { RunState } from '../../../lib/plan-agent-refs.js';
import { cents, windowMonths, type PlanToolsContext } from './context.js';

/** The writer's account tools: properties, debts and every account's flags. Refs only, never names of banks or addresses. */

const CASH_SUBTYPES = new Set(['checking', 'savings', 'money market', 'cd', 'cash management', 'hsa']);

export function accountTools(t: PlanToolsContext): AgentTools {
  return {
    get_properties: {
      description:
        'Each property (an account ref): its value, whether it counts toward net worth, the rent, insurance and upkeep on file, the loans linked to it (account refs), money in by month within 10% of the rent on file (the rent that actually arrives), and the rental costs by month (spending in the Rental property group or on a loan linked to a rental).',
      inputSchema: z.object({}),
      execute: async (_input, run: RunState) => {
        const all = await fetchAccountsWithBalances(t.tenantId);
        const props = all.filter((a) => a.type === 'real_estate');
        if (props.length === 0) return { properties: [] };
        const months = windowMonths(t.now);
        const start = months[0]!.start;
        const end = months[months.length - 1]!.end;
        const excluded = await excludedTxnAccountIds(t.tenantId);
        const inflows = await db
          .select({ id: transactions.id, month: sql<string>`to_char(${transactions.date}, 'YYYY-MM')`, amount: transactions.amount })
          .from(transactions)
          .where(and(
            eq(transactions.tenantId, t.tenantId),
            sql`${transactions.date} >= ${start.toISOString()}::timestamptz`,
            sql`${transactions.date} <= ${end.toISOString()}::timestamptz`,
            sql`${transactions.excludedAt} is null`,
            sql`${transactions.amount} < 0`,
            ...(excluded.length ? [notInArray(transactions.accountId, excluded)] : []),
          ));
        const rentalLoans = all.filter((a) => a.propertyAccountId && props.some((p) => p.id === a.propertyAccountId)).map((a) => a.id);
        const costs = await db
          .select({ month: sql<string>`to_char(${transactions.date}, 'YYYY-MM')`, total: sql<string>`sum(${transactions.amount})` })
          .from(transactions)
          .innerJoin(categories, eq(transactions.categoryId, categories.id))
          .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
          .where(and(
            eq(transactions.tenantId, t.tenantId),
            sql`${transactions.date} >= ${start.toISOString()}::timestamptz`,
            sql`${transactions.date} <= ${end.toISOString()}::timestamptz`,
            sql`${transactions.excludedAt} is null`,
            sql`${categoryGroups.type} <> 'transfer'`,
            or(eq(categoryGroups.systemKey, 'rental_property'), ...(rentalLoans.length ? [inArray(transactions.accountId, rentalLoans)] : [])),
          ))
          .groupBy(sql`to_char(${transactions.date}, 'YYYY-MM')`);
        const costByMonth = new Map(costs.map((c) => [c.month, parseFloat(c.total)]));
        return {
          months: months.map((m) => m.key),
          rentalCostsByMonth: months.map((m) => cents(costByMonth.get(m.key) ?? 0)),
          properties: props.map((p) => {
            const meta = parsePropertyMetadata(p.metadata) ?? {};
            const rent = meta.monthlyRent ?? null;
            const near = rent ? inflows.filter((d) => Math.abs(-parseFloat(d.amount) - rent) <= rent * 0.1) : [];
            return {
              ref: run.ref('account', p.id),
              kind: p.subtype ?? 'property',
              value: Math.round(p.effectiveBalance),
              countsTowardNetWorth: !p.excludeFromNetWorth,
              monthlyRentOnFile: rent,
              annualInsuranceOnFile: meta.annualInsurance ?? null,
              annualMaintenanceOnFile: meta.annualMaintenance ?? null,
              linkedLoans: all.filter((a) => a.propertyAccountId === p.id).map((a) => run.ref('account', a.id)),
              moneyInNearTheRent: near.map((d) => ({ ref: run.ref('transaction', d.id), month: d.month, amount: cents(-parseFloat(d.amount)) })),
            };
          }),
          unlinkedLoans: all
            .filter((a) => a.type === 'loan' && !a.propertyAccountId && /mortgage|home|heloc/i.test(`${a.subtype ?? ''}`))
            .map((a) => ({ ref: run.ref('account', a.id), kind: a.subtype ?? 'loan', balance: Math.round(Math.abs(a.effectiveBalance)) })),
        };
      },
    },

    get_debts_with_payoff: {
      description:
        'Each debt (an account ref): kind, balance, APR, minimum payment (and whether it was estimated), its standing on the payoff plan (payoff, clears-monthly or needs-rate), what the card check found (pays-in-full, carries-balance, not-sure), whether they said it is paid in full, the last statement and payment, the linked property ref, and the months to pay it off on the minimum alone. With extraMonthly, the months each payoff debt clears with that extra a month, highest rate first (the Debt page\'s math).',
      inputSchema: z.object({ extraMonthly: z.number().min(0).max(100000).optional() }),
      execute: async (input: { extraMonthly?: number }, run: RunState) => {
        const debts = t.ctx.debtAccounts.filter((d) => d.balance > 0);
        const payoff = debts.filter((d) => payoffStanding(d) === 'payoff');
        const sim = input.extraMonthly != null
          ? simulatePayoff(payoff.map((d) => ({ id: d.id, balance: d.balance, apr: standInApr({ apr: d.apr, type: d.type, subtype: d.subtype, name: d.name }), minPayment: d.minimumPayment })), 'avalanche', input.extraMonthly)
          : null;
        return {
          debts: debts.map((d) => {
            const atMin = monthsToPayOff(d.balance, d.minimumPayment, d.apr);
            const withExtra = sim?.monthsById[d.id];
            return {
              ref: run.ref('account', d.id),
              kind: classifyDebtKind(d).replace(/_/g, ' '),
              balance: Math.round(d.balance),
              apr: d.apr,
              minimumPayment: Math.round(d.minimumPayment),
              ...(d.minimumPaymentEstimated ? { minimumEstimated: true } : {}),
              standing: payoffStanding(d),
              cardCheck: d.type === 'credit' ? (d.carryStatus ?? 'never checked') : null,
              saidPaidInFull: d.type === 'credit' ? d.paidInFullMonthly : null,
              saidCarriesBalance: d.type === 'credit' ? d.carryByUser === true : null,
              lastStatementBalance: d.lastStatementBalance,
              lastPaymentAmount: d.lastPaymentAmount,
              linkedProperty: d.propertyAccountId ? run.ref('account', d.propertyAccountId) : null,
              monthsOnMinimumAlone: Number.isFinite(atMin) ? atMin : null,
              ...(withExtra !== undefined ? { monthsWithExtra: Number.isFinite(withExtra) ? withExtra : null } : {}),
            };
          }),
        };
      },
    },

    get_accounts_basis: {
      description:
        'Every account (a ref): type, subtype, balance, its flags (counts toward net worth, transactions hidden from spending, paid in full, the card check) and what it counts toward in the plan: emergency cash (checking and savings), retirement, debt, property, or other investing.',
      inputSchema: z.object({}),
      execute: async (_input, run: RunState) => {
        const all = await fetchAccountsWithBalances(t.tenantId);
        return {
          accounts: all.map((a) => {
            const sub = (a.subtype ?? '').toLowerCase();
            const countsToward =
              a.excludeFromNetWorth ? 'nothing (left out of net worth)'
              : a.type === 'depository' && CASH_SUBTYPES.has(sub) ? 'emergency cash'
              : a.type === 'depository' ? 'cash'
              : a.type === 'credit' || a.type === 'loan' ? 'debt'
              : a.type === 'real_estate' ? 'property'
              : a.type === 'investment' && /401|403|457|ira|roth|pension|tsp|sep|simple/.test(sub) ? 'retirement'
              : a.type === 'investment' ? 'other investing'
              : 'other';
            return {
              ref: run.ref('account', a.id),
              type: a.type,
              subtype: a.subtype,
              balance: Math.round(a.effectiveBalance),
              countsTowardNetWorth: !a.excludeFromNetWorth,
              transactionsHiddenFromSpending: a.excludeTransactions,
              ...(a.type === 'credit' ? { saidPaidInFull: a.paidInFullMonthly } : {}),
              ...(a.propertyAccountId ? { linkedProperty: run.ref('account', a.propertyAccountId) } : {}),
              countsToward,
            };
          }),
        };
      },
    },
  };
}
