/**
 * The suggestions job on a synthetic household, with the model replaced: the
 * base reads go out with refs and no uuid, every tool only reads, the answer
 * is checked and stored as the job's, a second run is not due, a forced run
 * on unchanged data makes no model call when not forced, and a failure is
 * counted. Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, sql, categories, planSuggestions, suggestionRuns, securities, holdings, accounts, plaidItems } from '@lasagna/core';
import { db } from '../db.js';
import { RunState } from '../plan-agent-refs.js';
import { baseReads } from '../suggestions-agent.js';
import { claimSuggestionRun, runSuggestionsForHousehold, type RunOptions } from '../suggestions-job.js';
import { createSuggestionTools, READ_ONLY_SUGGESTION_TOOLS, SUGGESTION_BASE_READS } from '../suggestions-tools.js';
import { readFixedJourney } from '../journey-state.js';
import { listPending } from '../plan-suggestions.js';
import { describeItems } from '../suggestion-display.js';
import { createPlantedHousehold, deleteTenant, type PlantedHousehold } from './helpers/planted-household.js';

let h: PlantedHousehold;
let ok = false;
let diningId = '';
let holdingId = '';
const ticker = `ZQ${Math.floor(Math.random() * 1e6)}`;
beforeAll(async () => {
  try {
    h = await createPlantedHousehold('suggestions-job');
    diningId = (await db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, h.tenantId), eq(categories.systemKey, 'food_dining'))))[0]!.id;
    const [item] = await db.select({ id: plaidItems.id }).from(plaidItems).where(eq(plaidItems.tenantId, h.tenantId));
    const [brk] = await db.insert(accounts).values({ tenantId: h.tenantId, plaidItemId: item!.id, plaidAccountId: `sugg-${ticker}`, name: 'Synthetic brokerage', type: 'investment', subtype: 'brokerage' }).returning({ id: accounts.id });
    const [sec] = await db.insert(securities).values({ plaidSecurityId: `sugg-test-${ticker}`, name: 'Synthetic Global Realty Index Fund', tickerSymbol: ticker, type: 'etf' }).returning({ id: securities.id });
    holdingId = (await db.insert(holdings).values({ tenantId: h.tenantId, accountId: brk!.id, securityId: sec!.id, quantity: '10', institutionValue: '4200' }).returning({ id: holdings.id }))[0]!.id;
    ok = true;
  } catch (e) {
    console.warn('suggestions-job-db setup failed:', e);
  }
});
afterAll(async () => {
  if (h) await deleteTenant(h.tenantId);
  await db.delete(securities).where(eq(securities.plaidSecurityId, `sugg-test-${ticker}`)).catch(() => {});
});

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

async function rowCounts(tenantId: string) {
  const r = await db.execute(sql`select (select count(*) from transactions where tenant_id = ${tenantId}) t, (select count(*) from accounts where tenant_id = ${tenantId}) a, (select count(*) from categories where tenant_id = ${tenantId}) c, (select count(*) from holdings where tenant_id = ${tenantId}) h, (select coalesce(string_agg(category_id::text, ','), '') from transactions where tenant_id = ${tenantId}) cats`);
  return JSON.stringify(r);
}

describe('the suggestions tools', () => {
  it('only read, name rows by refs, and show the holding\'s class source', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const { ctx, view } = await readFixedJourney(h.tenantId, h.userId);
    const tools = createSuggestionTools({ tenantId: h.tenantId, userId: h.userId, ctx, view, readiness: null, now: new Date() });
    expect(Object.keys(tools).sort()).toEqual([...READ_ONLY_SUGGESTION_TOOLS].sort());
    const before = await rowCounts(h.tenantId);
    const run = new RunState();
    const reads = await baseReads(tools, SUGGESTION_BASE_READS, run, { forward: new Map(), reverse: new Map() }, 50_000);
    for (const name of Object.keys(tools)) await tools[name]!.execute(name === 'find_transactions' ? { kind: 'all' } : {}, run);
    expect(await rowCounts(h.tenantId)).toBe(before);
    expect(reads).not.toMatch(UUID);
    const parsed = JSON.parse(reads!.slice(reads!.indexOf('{'))) as { merchant_categories: { merchants: Array<{ merchant: string; countForMerchantFilter: number }> }; list_holdings: { holdings: Array<{ ref: string; showsIn: string; classFrom: string }> } };
    expect(parsed.merchant_categories.merchants.find((m) => m.merchant === 'Fresh market')?.countForMerchantFilter).toBe(6);
    expect(parsed.list_holdings.holdings[0]).toMatchObject({ ref: 'h1', showsIn: 'US Stocks', classFrom: 'guessed from type' });
  });
});

describe('runSuggestionsForHousehold', () => {
  const answer = (run: RunState) => JSON.stringify({
    suggestions: [
      { entity: 'holding', ref: run.ref('holding', holdingId), field: 'assetClass', value: 'REITs', reason: 'This fund holds real estate, so it belongs with REITs.', confidence: 0.95 },
      { entity: 'transaction', filter: { merchant: 'Fresh market' }, count: 6, field: 'category', value: run.ref('category', diningId), reason: 'These look like meals out.', confidence: 0.8, rule: true },
      { entity: 'account', ref: run.ref('account', h.rentalLoanId), field: 'propertyAccountId', value: run.ref('account', h.rentalId), reason: 'A guess.', confidence: 0.3 },
      { entity: 'transaction', field: 'category', ref: 't999', value: 'c1', reason: 'A guess.' },
    ],
  });
  const stub = (calls: { n: number }): RunOptions['agent'] => async (i) => {
    calls.n++;
    const run = new RunState();
    // The bad ref is sent back once (the fix pass), then the same answer stands.
    let res = await i.read(answer(run), run);
    if ('error' in res) res = await i.read(answer(run), run);
    run.costUsd = 0.03;
    return { answer: 'answer' in res ? res.answer : null, model: 'stub', run };
  };

  it('stores what passes as the job\'s, then is not due, and a forced run on unchanged data still asks', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const calls = { n: 0 };
    const now = new Date();
    const first = await runSuggestionsForHousehold(h.tenantId, { now, agent: stub(calls) });
    expect(first.result).toBe('stored');
    expect(first.stored).toBe(7);
    expect(first.dropped).toEqual(['suggestion 3 was not used: its ref t999 is not a transaction ref from this write.', '1 suggestion was not used: below 0.6 confidence.']);
    const rows = await db.select().from(planSuggestions).where(eq(planSuggestions.tenantId, h.tenantId));
    expect(rows.map((r) => [r.source, r.kind]).sort()).toEqual([['job', 'holding-class'], ['job', 'recategorize']]);
    // A class name as the new value reads as a change, never looked up as an id (eval baseline crash).
    const pending = await listPending(h.tenantId);
    const shown = await describeItems(h.tenantId, pending);
    const holdingItem = pending.find((p) => p.entity === 'holding')!;
    expect(shown.get(holdingItem.id)).toMatchObject({ subject: `Synthetic Global Realty Index Fund (${ticker})`, change: 'In REITs', href: '/portfolio', from: 'US Stocks', to: 'REITs', amount: null });
    const txnItem = pending.find((p) => p.entity === 'transaction')!;
    expect(shown.get(txnItem.id)).toMatchObject({ name: 'Fresh market', from: 'Groceries', to: 'Dining Out', amount: 700 });
    const [state] = await db.select().from(suggestionRuns).where(eq(suggestionRuns.tenantId, h.tenantId));
    expect(state).toMatchObject({ failures: 0, claimedAt: null });
    expect(state!.lastCostUsd).toBeCloseTo(0.03);

    expect((await runSuggestionsForHousehold(h.tenantId, { now: new Date(now.getTime() + 3600_000), agent: stub(calls) })).result).toBe('not-due');
    expect(calls.n).toBe(1);
    // Two days on, nothing moved: no model call.
    const later = new Date(now.getTime() + 45 * 3600_000);
    expect((await runSuggestionsForHousehold(h.tenantId, { now: later, agent: stub(calls) })).result).toBe('unchanged');
    expect(calls.n).toBe(1);
  });

  it('sends a fixable drop back once with why, and keeps the fixed answer', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const errors: string[] = [];
    const out = await runSuggestionsForHousehold(h.tenantId, {
      now: new Date(Date.now() + 100 * 3600_000), force: true,
      agent: async (i) => {
        const run = new RunState();
        const link = (reason: string) => JSON.stringify({ suggestions: [{ entity: 'account', ref: run.ref('account', h.rentalLoanId), field: 'propertyAccountId', value: run.ref('account', h.rentalId), reason, confidence: 0.9 }] });
        const first = await i.read(link('The loan pays for the rental. It should be linked.'), run);
        if ('error' in first) errors.push(first.error);
        const second = await i.read(link('This mortgage is paid from the rental, so it belongs with that property.'), run);
        return { answer: 'answer' in second ? second.answer : null, model: 'stub', run };
      },
    });
    expect(errors[0]).toMatch(/its reason it has 2 sentences, at most 1\. Send the whole list again/);
    expect(out.result).toBe('stored');
  });

  it('a held claim keeps a second run off, and a failed run counts', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const now = new Date(Date.now() + 200 * 3600_000);
    expect(await claimSuggestionRun(h.tenantId, now)).toBe(true);
    expect(await claimSuggestionRun(h.tenantId, now, true)).toBe(false);
    await db.update(suggestionRuns).set({ claimedAt: null }).where(eq(suggestionRuns.tenantId, h.tenantId));
    const failed = await runSuggestionsForHousehold(h.tenantId, { now, force: true, agent: async () => ({ answer: null, model: 'stub', run: new RunState() }) });
    expect(failed.result).toBe('failed');
    const [state] = await db.select().from(suggestionRuns).where(eq(suggestionRuns.tenantId, h.tenantId));
    expect(state!.failures).toBe(1);
  });
});
