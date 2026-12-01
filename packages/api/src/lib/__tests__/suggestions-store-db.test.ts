/**
 * The suggestions job's checks and storage on a synthetic household: a
 * category the household set (by hand or by rule) is never suggested over, a
 * bulk count is over the rows it would change, a repeat adds no empty
 * suggestion, the kind, confidence and rule are stored, "Approve all" makes
 * the offered rule, and the app's own Yes (auto-apply, unused) is recorded as
 * decided via 'auto'. Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, categories, categoryRules, planSuggestions, planSuggestionItems, transactions } from '@lasagna/core';
import { db } from '../db.js';
import { RunState } from '../plan-agent-refs.js';
import { approveItems, autoApplyItems, pendingIdsOf, storeSuggestions, validateSuggestions } from '../plan-suggestions.js';
import { ruleAfterApproveAll } from '../suggestion-rules.js';
import { createPlantedHousehold, deleteTenant, type PlantedHousehold } from './helpers/planted-household.js';

let h: PlantedHousehold;
let ok = false;
let market: string[] = [];
let diningId = '';
beforeAll(async () => {
  try {
    h = await createPlantedHousehold('suggestions-store');
    market = (await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.tenantId, h.tenantId), eq(transactions.merchantName, 'Fresh market')))).map((r) => r.id).sort();
    diningId = (await db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, h.tenantId), eq(categories.systemKey, 'food_dining'))))[0]!.id;
    // The household set one of them themselves.
    await db.update(transactions).set({ categorySource: 'manual' }).where(eq(transactions.id, market[0]!));
    ok = market.length === 6;
  } catch (e) {
    console.warn('suggestions-store-db setup failed:', e);
  }
});
afterAll(async () => {
  if (h) await deleteTenant(h.tenantId);
});

const grounding = new Set<number>();
const bulk = (run: RunState, count: number, extra: Record<string, unknown> = {}) => ({
  entity: 'transaction', field: 'category', filter: { merchant: 'Fresh market' }, count, value: run.ref('category', diningId), reason: 'These are meals out.', ...extra,
});

describe('validateSuggestions for the job', () => {
  it('counts a bulk change over the rows it may change and never touches a user-set one', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const run = new RunState();
    const six = await validateSuggestions(h.tenantId, h.userId, [bulk(run, 6)], run, grounding);
    expect(six.accepted).toHaveLength(0);
    expect(six.dropped[0]).toMatch(/matches 5 transactions, not 6/);
    const five = await validateSuggestions(h.tenantId, h.userId, [bulk(run, 5, { confidence: 0.9, rule: true })], run, grounding);
    expect(five.dropped).toEqual([]);
    expect(five.accepted[0]!.rows.map((r) => r.id).sort()).toEqual(market.slice(1));
    expect(five.accepted[0]!.confidence).toBe(0.9);
    expect(five.accepted[0]!.rule).toEqual({ merchantContains: 'Fresh market', setCategoryId: diningId });

    const one = await validateSuggestions(h.tenantId, h.userId, [{ entity: 'transaction', field: 'category', ref: run.ref('transaction', market[0]!), value: run.ref('category', diningId), reason: 'A meal out.' }], run, grounding);
    expect(one.dropped).toEqual(['suggestion 1 was not used: the household set this category themselves.']);
  });

  it('stores kind, confidence and rule, adds no empty suggestion on a repeat, and Approve all makes the rule', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const run = new RunState();
    const { accepted } = await validateSuggestions(h.tenantId, h.userId, [bulk(run, 5, { confidence: 0.8, rule: true })], run, grounding);
    const first = await storeSuggestions(h.tenantId, accepted, { planId: null, version: null, from: 'job' });
    expect(first).toHaveLength(5);
    const again = await storeSuggestions(h.tenantId, accepted, { planId: null, version: null, from: 'job' });
    expect(again.sort()).toEqual([...first].sort());
    const rows = await db.select().from(planSuggestions).where(eq(planSuggestions.tenantId, h.tenantId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'job', kind: 'recategorize', rule: { merchantContains: 'Fresh market', setCategoryId: diningId } });
    expect(rows[0]!.confidence).toBeCloseTo(0.8);

    const ids = await pendingIdsOf(h.tenantId, rows[0]!.id);
    const r = await approveItems(h.tenantId, h.userId, ids);
    expect(r.decided).toHaveLength(5);
    expect(await ruleAfterApproveAll(h.tenantId, rows[0]!.id, r.decided)).toBe('created');
    expect(await ruleAfterApproveAll(h.tenantId, rows[0]!.id, r.decided)).toBe('exists');
    const rules = await db.select().from(categoryRules).where(eq(categoryRules.tenantId, h.tenantId));
    expect(rules.map((x) => [x.merchantContains, x.setCategoryId])).toEqual([['Fresh market', diningId]]);
    const items = await db.select().from(planSuggestionItems).where(eq(planSuggestionItems.suggestionId, rows[0]!.id));
    expect(new Set(items.map((i) => i.decidedVia))).toEqual(new Set(['user']));
    // The user-set one kept its category.
    const [kept] = await db.select().from(transactions).where(eq(transactions.id, market[0]!));
    expect(kept!.categoryId).not.toBe(diningId);
  });

  it('the app\'s own Yes writes the same and is recorded as auto, by no one', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const run = new RunState();
    const { accepted } = await validateSuggestions(h.tenantId, h.userId, [{ entity: 'account', field: 'propertyAccountId', ref: run.ref('account', h.rentalLoanId), value: run.ref('account', h.rentalId), reason: 'This loan is on the rental.' }], run, grounding);
    if (accepted.length === 0) return; // the helper may link it already
    const [id] = await storeSuggestions(h.tenantId, accepted, { planId: null, version: null, from: 'job' });
    const r = await autoApplyItems(h.tenantId, [id!]);
    expect(r.decided).toEqual([id]);
    const [item] = await db.select().from(planSuggestionItems).where(eq(planSuggestionItems.id, id!));
    expect([item!.status, item!.decidedVia, item!.decidedBy]).toEqual(['approved', 'auto', null]);
  });
});

describe('validateSuggestions forgives the form, never the substance', () => {
  it('reads "entity.field" as the field and keeps a suggestion whose evidence is a name, not a ref', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const run = new RunState();
    const v = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'account', field: 'account.excludeFromNetWorth', ref: run.ref('account', h.collegeId), value: true, reason: 'This account is kept for a child.', evidence: ['Synthetic college fund', run.ref('account', h.rentalId)] },
    ], run, grounding);
    expect(v.dropped).toEqual([]);
    expect(v.accepted[0]).toMatchObject({ field: 'excludeFromNetWorth', evidence: [{ entity: 'account', id: h.rentalId }] });
  });
});

describe('the job\'s first message', () => {
  it('lists what was denied and what was approved within the undo window, so the model does not propose them again', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const { payloadFor } = await import('../suggestions-job.js');
    const out = await payloadFor(h.tenantId, new Date());
    // The Fresh market bulk and the auto-applied loan link were approved above (today), and nothing was denied yet.
    expect(out.theyApprovedTheseRecently).toEqual(expect.arrayContaining([{ subject: expect.stringMatching(/^5 rows like Fresh market/), change: 'Category: Dining Out' }, { subject: 'Synthetic rental mortgage', change: 'Linked to Synthetic rental house' }]));
    expect(out.theyDeniedThese).toEqual([]);
    const later = await payloadFor(h.tenantId, new Date(Date.now() + 8 * 24 * 3600_000));
    expect(later.theyApprovedTheseRecently).toEqual([]);
    const run = new RunState();
    const v = await validateSuggestions(h.tenantId, h.userId, [{ entity: 'account', field: 'excludeTransactions', ref: run.ref('account', h.savingsId), value: true, reason: 'Hide it.' }], run, grounding);
    const [id] = await storeSuggestions(h.tenantId, v.accepted, { planId: null, version: null, from: 'job' });
    const { dismissItems } = await import('../plan-suggestions.js');
    await dismissItems(h.tenantId, h.userId, [id!]);
    expect((await payloadFor(h.tenantId, new Date())).theyDeniedThese).toEqual([{ subject: 'Synthetic savings', change: 'Its spending left out' }]);
  });
});
