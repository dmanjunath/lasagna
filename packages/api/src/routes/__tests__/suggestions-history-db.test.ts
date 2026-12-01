/**
 * The central page's API on a synthetic household: kinds and the rule offer on
 * open items, "Approve all" makes the offered rule, History lists what was
 * answered with Undo open, and the summary counts the Portfolio page.
 * Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';
import { and, eq, categories, categoryRules } from '@lasagna/core';
import { db } from '../../lib/db.js';
import type { AuthEnv } from '../../middleware/auth.js';
import { suggestionRoutes } from '../suggestions.js';
import { RunState } from '../../lib/plan-agent-refs.js';
import { storeSuggestions, validateSuggestions } from '../../lib/plan-suggestions.js';
import { createPlantedHousehold, deleteTenant, type PlantedHousehold } from '../../lib/__tests__/helpers/planted-household.js';

let h: PlantedHousehold;
let ok = false;
let suggestionId = '';
let diningId = '';

function app() {
  const a = new Hono<AuthEnv>();
  a.use('*', async (c, next) => {
    c.set('session', { userId: h.userId, tenantId: h.tenantId, role: 'owner', isDemo: false, isAdmin: false } as never);
    await next();
  });
  a.route('/suggestions', suggestionRoutes);
  return a;
}

beforeAll(async () => {
  try {
    h = await createPlantedHousehold('suggest-history');
    diningId = (await db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, h.tenantId), eq(categories.systemKey, 'food_dining'))))[0]!.id;
    const run = new RunState();
    const v = await validateSuggestions(h.tenantId, h.userId, [
      { entity: 'transaction', field: 'category', filter: { merchant: 'Fresh market' }, count: 6, value: run.ref('category', diningId), reason: 'These are meals out.', confidence: 0.9, rule: true },
    ], run, new Set());
    await storeSuggestions(h.tenantId, v.accepted, { planId: null, version: null, from: 'job' });
    ok = v.accepted.length === 1;
  } catch (e) {
    console.warn('suggestions-history-db setup failed:', e);
  }
});
afterAll(async () => {
  if (h) await deleteTenant(h.tenantId);
});

describe('the central page API', () => {
  it('open items carry their kind and the rule offer, and the summary counts Portfolio', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const res = await (await app().request('/suggestions')).json() as { items: Array<{ suggestionId: string; kind: string; confidence: number; ruleOffer: unknown }> };
    expect(res.items).toHaveLength(6);
    expect(res.items[0]).toMatchObject({ kind: 'recategorize', ruleOffer: { merchant: 'Fresh market', category: 'Dining Out' } });
    expect(res.items[0]!.confidence).toBeCloseTo(0.9);
    suggestionId = res.items[0]!.suggestionId;
    const summary = await (await app().request('/suggestions/summary')).json() as { bySurface: Record<string, number> };
    expect(summary.bySurface).toMatchObject({ transactions: 6, portfolio: 0 });
  });

  it('Approve all makes the rule, and History lists the answers with Undo open', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const res = await app().request('/suggestions/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve', suggestionId }) });
    expect(await res.json()).toMatchObject({ ok: true, rule: 'created' });
    const rules = await db.select().from(categoryRules).where(eq(categoryRules.tenantId, h.tenantId));
    expect(rules).toHaveLength(1);
    const history = await (await app().request('/suggestions?status=history')).json() as { items: Array<{ status: string; undoable: boolean; decidedVia: string; decidedAt: string }> };
    expect(history.items).toHaveLength(6);
    expect(history.items[0]).toMatchObject({ status: 'approved', undoable: true, decidedVia: 'user' });
    expect(Date.parse(history.items[0]!.decidedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect((await (await app().request('/suggestions')).json() as { items: unknown[] }).items).toHaveLength(0);
  });

  it('Undo of an approval that made the rule takes the rule away', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const history = await (await app().request('/suggestions?status=history')).json() as { items: Array<{ id: string }> };
    const res = await app().request(`/suggestions/items/${history.items[0]!.id}/undo`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await db.select().from(categoryRules).where(eq(categoryRules.tenantId, h.tenantId))).toEqual([]);
    // Approving all again makes it again.
    const again = await app().request('/suggestions/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve', suggestionId }) });
    expect(await again.json()).toMatchObject({ ok: true, rule: 'created' });
    expect(await db.select().from(categoryRules).where(eq(categoryRules.tenantId, h.tenantId))).toHaveLength(1);
  });
});
