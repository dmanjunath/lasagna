/**
 * The agent's answer on a synthetic household: the plan is checked on the
 * basis it was given, the writer's notes are logged with the version, and a
 * suggestion it writes anyway is never stored (suggestions are the
 * suggestions job's, lib/suggestions-job.ts).
 * Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, financialPlans, planObservations, planSuggestions } from '@lasagna/core';
import { db } from '../db.js';
import { readFixedJourney } from '../journey-state.js';
import { RunState } from '../plan-agent-refs.js';
import { agentReader, recordAgentExtras, type Basis } from '../plan-agent-answer.js';
import { withOverlay, type OverlayItem } from '../plan-overlay.js';
import { listPending } from '../plan-suggestions.js';
import type { PlanReadContext } from '../financial-plan-prompt.js';
import { createPlantedHousehold, deleteTenant, type PlantedHousehold } from './helpers/planted-household.js';

let h: PlantedHousehold;
let ok = false;
beforeAll(async () => {
  try {
    h = await createPlantedHousehold('agent-answer');
    ok = true;
  } catch (e) {
    console.warn('plan-agent-answer-db setup failed:', e);
  }
});
afterAll(async () => {
  if (h) await deleteTenant(h.tenantId);
});

type B = Basis<{ monthlyFreeCash: number }>;
const basisOn = (items: readonly OverlayItem[]): Promise<B> =>
  withOverlay(h.tenantId, items, async () => {
    const { ctx } = await readFixedJourney(h.tenantId, h.userId);
    const free = Math.max(0, Math.round(ctx.netMonthlySavings ?? 0));
    return { payload: { monthlyFreeCash: free }, check: { freeCash: free, grounding: new Set([free, 1950, 2000]) } as unknown as PlanReadContext };
  });
// A plan is one figure: what it puts to work, which must fit the free cash.
const readAnswer = (text: string, check: PlanReadContext) => {
  const { puts } = JSON.parse(text) as { puts: number };
  return puts <= check.freeCash ? { answer: { puts }, phases: [] } : { error: `It puts $${puts} to work.` };
};

function answerWith(run: RunState, puts: number) {
  const college = run.ref('account', h.collegeId);
  return JSON.stringify({
    puts,
    // The writer proposes no suggestions any more: one it writes anyway is ignored, never stored.
    suggestions: [{ entity: 'transaction', field: 'excluded', filter: { merchant: 'Tenant rent' }, count: 6, value: true, reason: 'These deposits were paid back to the tenant.' }],
    observations: [{ type: 'set-aside', text: 'This college account is set aside for a child.', refs: [college] }],
  });
}

describe('agentReader', () => {
  it('checks the plan on the basis it was given, stores no suggestion, and logs its notes', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const base = await basisOn([]);
    const read = agentReader({ base, readAnswer });
    const run = new RunState();
    const out = await read(answerWith(run, base.payload.monthlyFreeCash), run);
    if ('error' in out) throw new Error(out.error);
    expect(out.answer.basis).toBe(base);
    expect(out.answer.observations).toEqual([{ type: 'set-aside', text: 'This college account is set aside for a child.', refs: [{ entity: 'account', id: h.collegeId }] }]);

    const [plan] = await db.insert(financialPlans).values({ tenantId: h.tenantId, userId: h.userId, title: 'Synthetic plan', kind: 'financial', isSystem: true, source: 'system', status: 'active' } as never).returning({ id: financialPlans.id });
    const rec = await recordAgentExtras(h.tenantId, out.answer, { aliasMap: { forward: new Map(), reverse: new Map() }, mode: 'apply-then-tell', pending: [{ id: 'item-1', entity: 'account', field: 'paidInFullMonthly', entityId: h.collegeId, newValue: true }] });
    expect(rec.plan.usedSuggestions).toEqual(['item-1']);
    expect(rec.plan.suggestionsMode).toBe('apply-then-tell');
    await rec.logForVersion(plan!.id, 4);
    const notes = await db.select().from(planObservations).where(eq(planObservations.tenantId, h.tenantId));
    expect(notes.map((n) => [n.id, n.type, n.planId, n.version])).toEqual([[rec.plan.usedObservations[0], 'set-aside', plan!.id, 4]]);
    expect(await db.select().from(planSuggestions).where(eq(planSuggestions.tenantId, h.tenantId))).toEqual([]);
    expect(await listPending(h.tenantId)).toEqual([]);
  });
});
