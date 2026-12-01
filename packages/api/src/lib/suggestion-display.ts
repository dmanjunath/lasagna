import { and, eq, inArray, sql, accounts, categories, categoryGroups, goals, holdings, securities, transactions } from '@lasagna/core';
import { db } from './db.js';
import type { SuggestionItem } from './plan-suggestions.js';
import { effectiveHoldingClasses } from './edits/holdings.js';

/**
 * How a suggestion item reads to the household, in one place for every page
 * and both apps: the row it is about (real names, server side), a short tag
 * ("Rental property?"), the change in words, and the page it lives on.
 */

export interface ItemDisplay {
  /** The row: a merchant and amount, an account, a category, a goal, "Your profile". */
  subject: string;
  /** The tag on the row, a question. */
  label: string;
  /** What the row reads after Yes, one tense for every field ("Category: Rental property", "In the Rental property group", "Linked to Maple house"). */
  change: string;
  /** The page the row is on. */
  href: string;
  /** What Yes did, for the toast ("Rent set to $1,950 a month", "Moved into the Rental property group"). */
  done: string;
  /** The value now and after Yes, short, for "Dining Out → Healthcare". `from` is null where nothing reads as a value. */
  from: string | null;
  to: string;
  /** The row without its amount ("Green Basket Grocers"), and a transaction's amount (null otherwise), so a group can say its total. */
  name: string;
  amount: number | null;
}

/** A change's value part: "Category: Groceries" is "Groceries", "In REITs" is "REITs", "In the Rental property group" is "Rental property group". */
export function valueOf(change: string): string {
  const field = change.match(/^[^:]+: (.+)$/);
  if (field) return field[1]!;
  if (change.startsWith('In the ')) return change.slice('In the '.length);
  if (change.startsWith('In ')) return change.slice('In '.length);
  return change;
}

/** The change as something done: "Rent: $1,950 a month" is "Rent set to $1,950 a month", "In the X group" is "Moved into the X group", and a state ("Linked to X", "Paid in full each month") reads as it is. */
export function doneOf(change: string): string {
  const field = change.match(/^([^:]+): (.+)$/);
  if (field) return `${field[1]} set to ${field[2]}`;
  if (change.startsWith('In the ')) return `Moved into the ${change.slice('In the '.length)}`;
  if (change.startsWith('In ')) return `Moved to ${change.slice('In '.length)}`;
  return change;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
const pct = (n: number) => `${Number(n.toFixed(2))}%`;

async function names(tenantId: string, items: readonly SuggestionItem[]) {
  const ids = (entity: string[]) => [...new Set(items.filter((i) => entity.includes(i.entity)).map((i) => i.entityId))];
  // Only a value that names a row is looked up (a class name such as "REITs" is not an id).
  const valueIds = [...new Set(items.flatMap((i) => [i.newValue, i.oldValue]).filter((v): v is string => typeof v === 'string' && UUID.test(v)))];
  const txnIds = ids(['transaction']);
  const acctIds = [...ids(['account', 'debt', 'property']), ...valueIds];
  const catIds = [...ids(['category']), ...valueIds];
  const groupIds = [...ids(['category_group']), ...valueIds];
  const goalIds = ids(['goal']);
  const holdingIds = ids(['holding']);
  const [txns, accts, cats, groups, goalRows, holdingRows] = await Promise.all([
    txnIds.length ? db.select({ id: transactions.id, merchant: transactions.merchantName, name: transactions.name, amount: transactions.amount }).from(transactions).where(and(eq(transactions.tenantId, tenantId), inArray(transactions.id, txnIds))) : [],
    acctIds.length ? db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(and(eq(accounts.tenantId, tenantId), inArray(accounts.id, acctIds))) : [],
    catIds.length ? db.select({ id: categories.id, name: categories.name }).from(categories).where(and(eq(categories.tenantId, tenantId), inArray(categories.id, catIds))) : [],
    groupIds.length ? db.select({ id: categoryGroups.id, name: categoryGroups.name }).from(categoryGroups).where(and(eq(categoryGroups.tenantId, tenantId), inArray(categoryGroups.id, groupIds))) : [],
    goalIds.length ? db.select({ id: goals.id, name: goals.name }).from(goals).where(and(eq(goals.tenantId, tenantId), inArray(goals.id, goalIds))) : [],
    holdingIds.length ? db.select({ id: holdings.id, name: securities.name, ticker: securities.tickerSymbol }).from(holdings).innerJoin(securities, eq(holdings.securityId, securities.id)).where(and(eq(holdings.tenantId, tenantId), inArray(holdings.id, holdingIds))) : [],
  ]);
  return {
    txn: new Map(txns.map((t) => [t.id, `${t.merchant ?? t.name} ${usd(Math.abs(parseFloat(t.amount)))}`])),
    txnName: new Map(txns.map((t) => [t.id, t.merchant ?? t.name])),
    txnAmount: new Map(txns.map((t) => [t.id, Math.abs(parseFloat(t.amount))])),
    account: new Map(accts.map((a) => [a.id, a.name])),
    category: new Map(cats.map((c) => [c.id, c.name])),
    group: new Map(groups.map((g) => [g.id, g.name])),
    goal: new Map(goalRows.map((g) => [g.id, g.name])),
    holding: new Map(holdingRows.map((h) => [h.id, h.ticker && h.name ? `${h.name} (${h.ticker})` : h.name ?? h.ticker ?? 'A holding'])),
  };
}

type Names = Awaited<ReturnType<typeof names>>;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (ymd: string) => `${MONTHS[Number(ymd.slice(5, 7)) - 1] ?? ''} ${ymd.slice(0, 4)}`.trim();

/** The page link and the change in words, one tense for every field: what the row reads after Yes. */
function one(i: SuggestionItem, n: Names, months: ReadonlyMap<string, string>): Pick<ItemDisplay, 'subject' | 'label' | 'change' | 'href'> {
  const v = i.newValue;
  const account = n.account.get(i.entityId) ?? 'This account';
  const accountHref = `/accounts/${i.entityId}`;
  switch (`${i.entity}.${i.field}`) {
    case 'transaction.category': {
      const to = n.category.get(String(v)) ?? 'another category';
      return { subject: n.txn.get(i.entityId) ?? 'A transaction', label: `${to}?`, change: `Category: ${to}`, href: '/transactions?hasSuggestion=true' };
    }
    case 'transaction.excluded':
      return { subject: n.txn.get(i.entityId) ?? 'A transaction', label: v ? 'Leave out?' : 'Count it?', change: v ? 'Left out of spending' : 'Counted in spending', href: '/transactions?hasSuggestion=true' };
    case 'account.paidInFullMonthly':
      return { subject: account, label: v ? 'Paid in full?' : 'Carries a balance?', change: v ? 'Paid in full each month' : 'Not paid in full each month', href: accountHref };
    case 'account.carriesBalance':
      return { subject: account, label: v ? 'Carries a balance?' : 'Paid in full?', change: v ? 'Carries a balance' : 'Does not carry a balance', href: accountHref };
    case 'account.propertyAccountId':
      return { subject: account, label: v ? `Link to ${n.account.get(String(v)) ?? 'a property'}?` : 'Unlink?', change: v ? `Linked to ${n.account.get(String(v)) ?? 'a property'}` : 'Not linked to a property', href: accountHref };
    case 'account.excludeTransactions':
      return { subject: account, label: v ? 'Hide its spending?' : 'Count its spending?', change: v ? 'Its spending left out' : 'Its spending counted', href: accountHref };
    case 'account.excludeFromNetWorth':
      return { subject: account, label: v ? 'Leave out of net worth?' : 'Count in net worth?', change: v ? 'Left out of net worth' : 'Counted in net worth', href: accountHref };
    case 'account.subtype':
      return { subject: account, label: `${String(v ?? 'No subtype')}?`, change: `Type: ${String(v ?? 'none')}`, href: accountHref };
    case 'debt.interestRatePercentage':
      return { subject: account, label: `${pct(Number(v))} APR?`, change: `APR: ${pct(Number(v))}`, href: accountHref };
    case 'debt.minimumPaymentAmount':
      return { subject: account, label: `Minimum ${usd(Number(v))}?`, change: `Minimum payment: ${usd(Number(v))}`, href: accountHref };
    case 'property.monthlyRent':
      return { subject: account, label: `Rent ${usd(Number(v))}?`, change: `Rent: ${usd(Number(v))} a month`, href: accountHref };
    case 'property.annualInsurance':
      return { subject: account, label: `Insurance ${usd(Number(v))}?`, change: `Insurance: ${usd(Number(v))} a year`, href: accountHref };
    case 'property.annualMaintenance':
      return { subject: account, label: `Upkeep ${usd(Number(v))}?`, change: `Upkeep: ${usd(Number(v))} a year`, href: accountHref };
    case 'category.groupId': {
      const to = n.group.get(String(v)) ?? 'another group';
      return { subject: n.category.get(i.entityId) ?? 'A category', label: `${to} group?`, change: `In the ${to} group`, href: months.get(i.entityId) ? `/spending?month=${months.get(i.entityId)}` : '/spending' };
    }
    case 'category_group.type':
      return { subject: n.group.get(i.entityId) ?? 'A category group', label: `${String(v)}?`, change: `Counted as ${String(v)}`, href: '/spending' };
    case 'goal.targetAmount':
      return { subject: n.goal.get(i.entityId) ?? 'A goal', label: `Target ${usd(Number(v))}?`, change: `Target: ${usd(Number(v))}`, href: '/goals' };
    case 'goal.deadline':
      return { subject: n.goal.get(i.entityId) ?? 'A goal', label: v ? `By ${monthName(String(v))}?` : 'No date?', change: v ? `Wanted by ${monthName(String(v))}` : 'No date', href: '/goals' };
    case 'goal.monthlyContribution':
      return { subject: n.goal.get(i.entityId) ?? 'A goal', label: `${usd(Number(v ?? 0))} a month?`, change: `${usd(Number(v ?? 0))} a month toward it`, href: '/goals' };
    case 'profile.workplaceContributionPercent':
      return { subject: 'Your profile', label: `${pct(Number(v))} to your plan?`, change: `Workplace plan: ${pct(Number(v))} of pay`, href: '/profile#financial' };
    case 'profile.employerMatchRatePct':
      return { subject: 'Your profile', label: `Match ${pct(Number(v))}?`, change: `Employer match: ${pct(Number(v))} of what you put in`, href: '/profile#financial' };
    case 'profile.employerMatchLimitPct':
      return { subject: 'Your profile', label: `Match up to ${pct(Number(v))}?`, change: `Match on up to ${pct(Number(v))} of pay`, href: '/profile#financial' };
    case 'holding.assetClass':
      return { subject: n.holding.get(i.entityId) ?? 'A holding', label: v ? `${String(v)}?` : 'App\'s own class?', change: v ? `In ${String(v)}` : 'In the class the app picks', href: '/portfolio' };
    default:
      return { subject: 'A row', label: 'Change?', change: 'A change', href: '/' };
  }
}

/** The latest month (YYYY-MM) each category in a category suggestion has spending in, so its link opens Spending on a month that shows it. */
async function latestMonths(tenantId: string, items: readonly SuggestionItem[]): Promise<Map<string, string>> {
  const ids = [...new Set(items.filter((i) => i.entity === 'category').map((i) => i.entityId))];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: transactions.categoryId, month: sql<string>`to_char(max(${transactions.date}), 'YYYY-MM')` })
    .from(transactions)
    .where(and(eq(transactions.tenantId, tenantId), inArray(transactions.categoryId, ids)))
    .groupBy(transactions.categoryId);
  return new Map(rows.map((r) => [r.id, r.month]));
}

/** The display of each item, by item id. */
export async function describeItems(tenantId: string, items: readonly SuggestionItem[]): Promise<Map<string, ItemDisplay>> {
  if (items.length === 0) return new Map();
  const holdingIds = [...new Set(items.filter((i) => i.entity === 'holding').map((i) => i.entityId))];
  const [n, months, shown] = await Promise.all([
    names(tenantId, items), latestMonths(tenantId, items),
    holdingIds.length ? effectiveHoldingClasses(tenantId, holdingIds) : Promise.resolve(new Map<string, string>()),
  ]);
  return new Map(items.map((i) => {
    const d = one(i, n, months);
    // The value now, as Yes's own words would put it. A position with no class of the household's shows the app's.
    const old = i.entity === 'holding' && i.oldValue == null ? shown.get(i.entityId) ?? null : i.oldValue;
    const from = old == null && i.entity !== 'account' ? null : valueOf(one({ ...i, newValue: old }, n, months).change);
    return [i.id, {
      ...d,
      done: doneOf(d.change),
      from,
      to: valueOf(d.change),
      name: i.entity === 'transaction' ? n.txnName.get(i.entityId) ?? d.subject : d.subject,
      amount: i.entity === 'transaction' ? n.txnAmount.get(i.entityId) ?? null : null,
    }];
  }));
}
