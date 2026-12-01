/**
 * GET /api/suggestions, /summary and the decisions (spec §7.1) on a synthetic
 * household. Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';
import { eq, accounts, users } from '@lasagna/core';
import { db } from '../../lib/db.js';
import type { AuthEnv } from '../../middleware/auth.js';
import { suggestionRoutes } from '../suggestions.js';
import { transactionRoutes } from '../transactions.js';
import { accountRoutes } from '../accounts.js';
import { categoryRoutes } from '../categories.js';
import { transactions } from '@lasagna/core';
import { RunState } from '../../lib/plan-agent-refs.js';
import { storeSuggestions, validateSuggestions } from '../../lib/plan-suggestions.js';
import { createPlantedHousehold, deleteTenant, type PlantedHousehold } from '../../lib/__tests__/helpers/planted-household.js';

let h: PlantedHousehold;
let other: PlantedHousehold;
let ok = false;
let cardItem = '';
let rentItem = '';
let profileItem = '';
let repairItems: string[] = [];
let repairSuggestion = '';

function app(as: { userId: string; tenantId: string }) {
  const a = new Hono<AuthEnv>();
  a.use('*', async (c, next) => {
    c.set('session', { userId: as.userId, tenantId: as.tenantId, role: 'owner', isDemo: false, isAdmin: false } as never);
    await next();
  });
  a.route('/suggestions', suggestionRoutes);
  a.route('/transactions', transactionRoutes);
  a.route('/accounts', accountRoutes);
  a.route('/categories', categoryRoutes);
  return a;
}
const post = (a: Hono<AuthEnv>, path: string, body?: unknown) =>
  a.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

beforeAll(async () => {
  try {
    h = await createPlantedHousehold('suggest-routes');
    other = await createPlantedHousehold('suggest-routes-other');
    const run = new RunState();

    const v = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'account', field: 'paidInFullMonthly', ref: run.ref('account', h.cardId), value: true, reason: 'The card was paid in full every month.' },
      { entity: 'property', field: 'monthlyRent', ref: run.ref('account', h.rentalId), value: 1950, reason: 'The rent that arrives is $1,950.' },
      { entity: 'profile', field: 'workplaceContributionPercent', value: 8, reason: 'Your pay shows about 8 percent going to your plan.' },
      { entity: 'transaction', field: 'excluded', filter: { category: run.ref('category', h.repairsCategoryId) }, count: 6, value: true, reason: 'These repairs are paid back by the tenant.' },
    ], run, new Set([1950, 8]));
    const ids = await storeSuggestions(h.tenantId, v.accepted);
    [cardItem, rentItem, profileItem] = ids;
    repairItems = ids.slice(3);
    ok = ids.length === 9;
    if (!ok) console.warn('suggestions-db setup stored', ids.length, v.dropped);
  } catch (e) {
    console.warn('suggestions-db setup failed:', e);
  }
});
afterAll(async () => {
  if (h) await deleteTenant(h.tenantId);
  if (other) await deleteTenant(other.tenantId);
});

describe('/api/suggestions', () => {
  it('lists pending items with how they read, by page, and counts them', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const a = app(h);
    const all = (await (await a.request('/suggestions')).json()) as { mode: string; items: Array<Record<string, unknown>> };
    expect(all.mode).toBe('apply-then-tell');
    expect(all.items).toHaveLength(9);
    expect(all.items.find((i) => i.id === cardItem)).toMatchObject({ surface: 'accounts', subject: 'Synthetic rewards card', label: 'Paid in full?', change: 'Paid in full each month', href: `/accounts/${h.cardId}`, siblings: 1 });
    expect(all.items.find((i) => i.id === rentItem)).toMatchObject({ label: 'Rent $1,950?', change: 'Rent: $1,950 a month', done: 'Rent set to $1,950 a month' });
    const txns = (await (await a.request('/suggestions?surface=transactions')).json()) as { items: Array<{ siblings: number; subject: string; label: string }> };
    expect(txns.items).toHaveLength(6);
    expect(txns.items[0]).toMatchObject({ siblings: 6, subject: 'Handyman services $400', label: 'Leave out?' });
    expect(await (await a.request('/suggestions/summary')).json()).toEqual({ total: 9, bySurface: { transactions: 6, accounts: 2, categories: 0, goals: 0, profile: 1, portfolio: 0 }, suggestions: 4, suggestionsBySurface: { transactions: 1, accounts: 2, categories: 0, goals: 0, profile: 1, portfolio: 0 } });
    // Another household sees none of it.
    expect(await (await app(other).request('/suggestions/summary')).json()).toMatchObject({ total: 0 });
  });

  it('approves, dismisses and undoes one item, and refuses what is not theirs', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const a = app(h);
    expect((await post(app(other), `/suggestions/items/${cardItem}/approve`)).status).toBe(404);
    const [member] = await db.insert(users).values({ tenantId: h.tenantId, email: `routes-member-${h.tenantId}@example.test`, role: 'member' } as never).returning({ id: users.id });
    expect((await post(app({ tenantId: h.tenantId, userId: member!.id }), `/suggestions/items/${profileItem}/approve`)).status).toBe(403);
    expect((await post(a, `/suggestions/items/${cardItem}/approve`)).status).toBe(200);
    expect((await db.query.accounts.findFirst({ where: eq(accounts.id, h.cardId) }))!.paidInFullMonthly).toBe(true);
    expect((await post(a, `/suggestions/items/${cardItem}/approve`)).status).toBe(404);
    expect((await post(a, `/suggestions/items/${cardItem}/undo`)).status).toBe(200);
    expect((await db.query.accounts.findFirst({ where: eq(accounts.id, h.cardId) }))!.paidInFullMonthly).toBe(false);
    expect((await post(a, `/suggestions/items/${rentItem}/dismiss`)).status).toBe(200);
    expect(((await (await a.request('/suggestions/summary')).json()) as { bySurface: { accounts: number } }).bySurface.accounts).toBe(1);
  });

  it('decides chosen rows, or every pending row of one suggestion', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const a = app(h);
    const two = (await (await post(a, '/suggestions/bulk', { action: 'dismiss', itemIds: repairItems.slice(0, 2) })).json()) as { decided: string[] };
    expect(two.decided.sort()).toEqual(repairItems.slice(0, 2).sort());
    const list = (await (await a.request('/suggestions?surface=transactions')).json()) as { items: Array<{ suggestionId: string }> };
    repairSuggestion = list.items[0]!.suggestionId;
    const rest = (await (await post(a, '/suggestions/bulk', { action: 'approve', suggestionId: repairSuggestion })).json()) as { decided: string[] };
    expect(rest.decided.sort()).toEqual(repairItems.slice(2).sort());
    expect((await post(a, '/suggestions/bulk', { action: 'approve' })).status).toBe(400);
    expect((await post(a, '/suggestions/bulk', { action: 'approve', suggestionId: repairSuggestion })).status).toBe(404);
  });

  it('tags the rows on Transactions, filters to them, and drops a tag once its row moved', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const a = app(h);
    const run = new RunState();
    const v = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'transaction', field: 'excluded', ref: run.ref('transaction', h.burstTxnId), value: true, reason: 'The roof was a one-time cost.' },
    ], run, new Set());
    const [item] = await storeSuggestions(h.tenantId, v.accepted);
    type Row = { id: string; suggestion: { itemId: string; label: string; siblings: number } | null };
    const tagged = (await (await a.request('/transactions?hasSuggestion=true')).json()) as { transactions: Row[] };
    expect(tagged.transactions.map((r) => [r.id, r.suggestion])).toEqual([[h.burstTxnId, expect.objectContaining({ itemId: item, label: 'Leave out?', siblings: 1 })]]);
    const queried = (await (await post(a, '/transactions/query', { filters: { hasSuggestion: true } })).json()) as { transactions: Row[] };
    expect(queried.transactions.map((r) => r.id)).toEqual([h.burstTxnId]);
    // They leave it out themselves: the item is stale, the tag and the filter row are gone.
    await db.update(transactions).set({ excludedAt: new Date() }).where(eq(transactions.id, h.burstTxnId));
    expect(((await (await a.request('/transactions?hasSuggestion=true')).json()) as { transactions: Row[] }).transactions).toEqual([]);
    const all = (await (await a.request('/transactions?limit=100')).json()) as { transactions: Row[] };
    expect(all.transactions.find((r) => r.id === h.burstTxnId)?.suggestion).toBeNull();
  });

  it('carries a pending suggestion on its account and its category rows only', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const a = app(h);
    const balances = (await (await a.request('/accounts/balances')).json()) as { balances: Array<{ accountId: string; suggestion: { label: string } | null }> };
    // The card's item was undone back to pending above.
    expect(balances.balances.find((b) => b.accountId === h.cardId)?.suggestion).toMatchObject({ label: 'Paid in full?' });
    expect(balances.balances.filter((b) => b.suggestion).map((b) => b.accountId)).toEqual([h.cardId]);
    const list = (await (await a.request('/accounts')).json()) as { accounts: Array<{ id: string; suggestion: unknown }> };
    expect(list.accounts.find((x) => x.id === h.cardId)?.suggestion).toMatchObject({ label: 'Paid in full?' });
    const run = new RunState();
    const v = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'category', field: 'groupId', ref: run.ref('category', h.repairsCategoryId), value: run.ref('category_group', h.rentalGroupId), reason: 'These are repairs on the rental.' },
    ], run, new Set());
    await storeSuggestions(h.tenantId, v.accepted);
    const cats = (await (await a.request('/categories')).json()) as { groups: Array<{ categories: Array<{ id: string; suggestion: { label: string } | null }> }> };
    const flat = cats.groups.flatMap((g) => g.categories);
    expect(flat.find((c) => c.id === h.repairsCategoryId)?.suggestion).toMatchObject({ label: 'Rental property group?', change: 'In the Rental property group' });
    const items = (await (await a.request('/suggestions?surface=categories')).json()) as { items: Array<{ href: string }> };
    // Its link opens Spending on the latest month the category has spending in.
    expect(items.items[0]!.href).toMatch(/^\/spending\?month=\d{4}-\d{2}$/);
    expect(flat.filter((c) => c.suggestion)).toHaveLength(1);
  });
});
