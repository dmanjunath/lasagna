/**
 * Suggestions on a synthetic household (spec §5.3 to §5.6): validation
 * against the edit code, storage with dedupe and the dismissed memory,
 * staleness, Yes, No and Undo.
 * Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, categories, transactions, accounts, users } from '@lasagna/core';
import { db } from '../db.js';
import { RunState } from '../plan-agent-refs.js';
import {
  approveItems, dismissItems, listPending, pendingIdsOf, readItems, storeSuggestions, undoItem, validateSuggestions,
} from '../plan-suggestions.js';
import { matchTransfersForTenant } from '../transfer-match.js';
import { createPlantedHousehold, deleteTenant, type PlantedHousehold } from './helpers/planted-household.js';

let h: PlantedHousehold;
let other: PlantedHousehold;
let ok = false;
const grounding = new Set([400, 1950, 2000, 1200, 9000]);

beforeAll(async () => {
  try {
    h = await createPlantedHousehold('suggest-a');
    other = await createPlantedHousehold('suggest-b');
    ok = true;
  } catch (e) {
    console.warn('plan-suggestions-db setup failed:', e);
  }
});
afterAll(async () => {
  if (h) await deleteTenant(h.tenantId);
  if (other) await deleteTenant(other.tenantId);
});

function refs() {
  const run = new RunState();
  return {
    run,
    card: run.ref('account', h.cardId),
    rental: run.ref('account', h.rentalId),
    loan: run.ref('account', h.rentalLoanId),
    repairs: run.ref('category', h.repairsCategoryId),
    rentalGroup: run.ref('category_group', h.rentalGroupId),
    t0: run.ref('transaction', h.repairTxnIds[0]!),
    otherRental: run.ref('account', other.rentalId),
  };
}
const reason = 'The card was paid in full every month for the last 6 months.';

describe('validateSuggestions', () => {
  it('drops each kind of bad suggestion with its reason', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const r = refs();
    const { accepted, dropped } = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'account', field: 'name', ref: r.card, value: 'x', reason },
      { entity: 'account', field: 'paidInFullMonthly', ref: 'a99', value: true, reason },
      { entity: 'account', field: 'propertyAccountId', ref: r.loan, value: r.otherRental, reason },
      { entity: 'account', field: 'paidInFullMonthly', ref: r.card, value: false, reason },
      { entity: 'account', field: 'paidInFullMonthly', ref: r.card, value: true, reason: 'Paid in full. Every month.' },
      { entity: 'account', field: 'paidInFullMonthly', ref: r.card, value: true, reason: `See ${r.t0} for the payment.` },
      { entity: 'transaction', field: 'category', filter: { category: r.repairs }, count: 5, value: 'c1', reason },
      { entity: 'profile', field: 'workplaceContributionPercent', value: 140, reason },
    ], r.run, grounding);
    expect(accepted).toEqual([]);
    expect(dropped).toEqual([
      'suggestion 1 was not used: account.name is not a field a suggestion may change.',
      'suggestion 2 was not used: its ref a99 is not a account ref from this write.',
      expect.stringMatching(/^suggestion 3 was not used: the edit would be refused: /),
      'suggestion 4 was not used: it changes nothing, the field already holds that value.',
      'suggestion 5 was not used: its reason it has 2 sentences, at most 1.',
      'suggestion 6 was not used: its reason it names a ref.',
      'suggestion 7 was not used: its filter matches 6 transactions, not 5.',
      expect.stringMatching(/^suggestion 8 was not used: the edit would be refused: /),
    ]);
  });

  it('accepts the planted fixes, the bulk form with the right count', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const r = refs();
    const { accepted, dropped } = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'category', field: 'groupId', ref: r.repairs, value: r.rentalGroup, reason: 'These are repairs on the rental.', evidence: [r.t0] },
      { entity: 'account', field: 'paidInFullMonthly', ref: r.card, value: true, reason },
      { entity: 'account', field: 'propertyAccountId', ref: r.loan, value: r.rental, reason: 'This mortgage is the loan on the rental.' },
      { entity: 'property', field: 'monthlyRent', ref: r.rental, value: 1950, reason: 'The rent that arrives each month is $1,950, not $2,000.' },
    ], r.run, grounding);
    expect(dropped).toEqual([]);
    expect(accepted.map((a) => [a.entity, a.field, a.value, a.rows])).toEqual([
      ['category', 'groupId', h.rentalGroupId, [{ id: h.repairsCategoryId, oldValue: h.housingGroupId }]],
      ['account', 'paidInFullMonthly', true, [{ id: h.cardId, oldValue: false }]],
      ['account', 'propertyAccountId', h.rentalId, [{ id: h.rentalLoanId, oldValue: null }]],
      ['property', 'monthlyRent', 1950, [{ id: h.rentalId, oldValue: 2000 }]],
    ]);
    expect(accepted[0]!.evidence).toEqual([{ entity: 'transaction', id: h.repairTxnIds[0] }]);
  });
});

describe('redundant suggestions (eval 2026-11-29)', () => {
  it('drops "paid in full" on a card the card check already reads as paid in full', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const [card] = await db.select({ carryStatus: accounts.carryStatus }).from(accounts).where(eq(accounts.id, other.cardId));
    await db.update(accounts).set({ carryStatus: 'pays-in-full' }).where(eq(accounts.id, other.cardId));
    try {
      const run = new RunState();
      const { accepted, dropped } = await validateSuggestions(other.tenantId, other.userId, [
        { entity: 'account', field: 'paidInFullMonthly', ref: run.ref('account', other.cardId), value: true, reason },
      ], run, grounding);
      expect(accepted).toEqual([]);
      expect(dropped).toEqual(['suggestion 1 was not used: it changes nothing, the card check already reads this card as paid in full.']);
    } finally {
      await db.update(accounts).set({ carryStatus: card!.carryStatus }).where(eq(accounts.id, other.cardId));
    }
  });
});

describe('storage, decisions and undo', () => {
  async function propose(value: unknown, field = 'paidInFullMonthly', subject = 'card') {
    const r = refs();
    const ref = subject === 'card' ? r.card : r.loan;
    const v = await validateSuggestions(h.tenantId, h.userId, [{ entity: 'account', field, ref, value, reason }], r.run, grounding);
    return { v, ids: await storeSuggestions(h.tenantId, v.accepted) };
  }

  it('stores one pending item per row, once', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const first = await propose(true);
    const again = await propose(true);
    expect(first.ids).toHaveLength(1);
    expect(again.ids).toEqual(first.ids);
    expect((await listPending(h.tenantId)).map((i) => i.id)).toEqual(first.ids);
  });

  it('a No is remembered until the field moves underneath', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const [id] = (await propose(true)).ids;
    expect((await dismissItems(h.tenantId, h.userId, [id!])).decided).toEqual([id]);
    // Nothing changed in the data.
    expect((await db.query.accounts.findFirst({ where: eq(accounts.id, h.cardId) }))!.paidInFullMonthly).toBe(false);
    const blocked = await propose(true);
    expect(blocked.ids).toEqual([]);
    expect(blocked.v.dropped[0]).toMatch(/said no to it/);
    // The user marks the card as carrying a balance, then takes that back: the field moved, so it may come back.
    await db.update(accounts).set({ carryStatus: 'carries-balance' }).where(eq(accounts.id, h.cardId));
    const r = refs();
    const v = await validateSuggestions(h.tenantId, h.userId, [{ entity: 'account', field: 'carriesBalance', ref: r.card, value: false, reason }], r.run, grounding);
    const back = await storeSuggestions(h.tenantId, v.accepted);
    expect(back).toHaveLength(1);
    await db.update(accounts).set({ carryStatus: 'not-sure' }).where(eq(accounts.id, h.cardId));
    // Its field moved again before anyone decided: stale, and not shown.
    expect((await listPending(h.tenantId)).map((i) => i.id)).not.toContain(back[0]);
    expect((await readItems(h.tenantId, back))[0]!.status).toBe('stale');
  });

  it('Yes writes through the edit code, the transfer matcher leaves it, Undo restores it', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const r = refs();
    const v = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'transaction', field: 'category', filter: { category: r.repairs }, count: 6, value: r.repairs, reason },
    ], r.run, grounding);
    // Moving rows into the category they are in changes nothing.
    expect(v.accepted).toEqual([]);
    const otherCat = await db.query.categories.findFirst({ where: and(eq(categories.tenantId, h.tenantId), eq(categories.systemKey, 'rental_property')) });
    const r2 = refs();
    const v2 = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'transaction', field: 'category', filter: { category: r2.repairs }, count: 6, value: r2.run.ref('category', otherCat!.id), reason: 'These repairs are costs of the rental.' },
    ], r2.run, grounding);
    const stored = await storeSuggestions(h.tenantId, v2.accepted);
    expect(stored).toHaveLength(6);
    const items = await readItems(h.tenantId, stored);
    // In the order of the planted rows.
    const ids = h.repairTxnIds.map((t) => items.find((i) => i.entityId === t)!.id);
    const suggestionId = items[0]!.suggestionId;
    expect(await pendingIdsOf(h.tenantId, suggestionId)).toHaveLength(6);
    const yes = await approveItems(h.tenantId, h.userId, ids.slice(0, 2));
    expect(yes.decided).toHaveLength(2);
    const moved = await db.select().from(transactions).where(eq(transactions.id, h.repairTxnIds[0]!));
    expect(moved[0]).toMatchObject({ categoryId: otherCat!.id, categorySource: 'manual' });
    await matchTransfersForTenant(h.tenantId);
    expect((await db.select().from(transactions).where(eq(transactions.id, h.repairTxnIds[0]!)))[0]!.categoryId).toBe(otherCat!.id);
    // The rest of the suggestion is still pending.
    expect(await pendingIdsOf(h.tenantId, suggestionId)).toHaveLength(4);
    expect(await undoItem(h.tenantId, h.userId, ids[0]!)).toBe('undone');
    expect((await db.select().from(transactions).where(eq(transactions.id, h.repairTxnIds[0]!)))[0]!.categoryId).toBe(h.repairsCategoryId);
    expect((await readItems(h.tenantId, [ids[0]!]))[0]!.status).toBe('pending');
    // Undo after the user changed the row themselves is refused.
    await db.update(transactions).set({ categoryId: h.repairsCategoryId }).where(eq(transactions.id, h.repairTxnIds[1]!));
    expect(await undoItem(h.tenantId, h.userId, ids[1]!)).toBe('changed');
    // A Yes on an item whose row moved since is stale, and writes nothing.
    await db.update(transactions).set({ categoryId: otherCat!.id }).where(eq(transactions.id, h.repairTxnIds[2]!));
    expect((await approveItems(h.tenantId, h.userId, [ids[2]!])).stale).toEqual([ids[2]]);
    // Undo after 7 days is refused.
    expect(await undoItem(h.tenantId, h.userId, ids[1]!, new Date(Date.now() + 8 * 86_400_000))).toBe('expired');
  });

  it('another tenant cannot decide, and a profile item is its own user\'s', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const r = refs();
    const v = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'profile', field: 'workplaceContributionPercent', value: 8, reason: 'Your paychecks show about 8 percent going to the workplace plan.' },
    ], r.run, new Set([8]));
    const ids = await storeSuggestions(h.tenantId, v.accepted);
    expect(ids).toHaveLength(1);
    expect((await approveItems(other.tenantId, other.userId, ids)).missing).toEqual(ids);
    const [member] = await db.insert(users).values({ tenantId: h.tenantId, email: `member-${h.tenantId}@example.test`, role: 'member' } as never).returning({ id: users.id });
    expect((await approveItems(h.tenantId, member!.id, ids)).forbidden).toEqual(ids);
    expect((await approveItems(h.tenantId, h.userId, ids)).decided).toEqual(ids);
  });
});
