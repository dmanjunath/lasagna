/**
 * The plan page's live read on a synthetic rental household (review 7g #1):
 * rent is counted once whether or not the rent on file matches what arrives,
 * and a pending suggestion is counted on the page exactly as after Yes.
 * Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readPlanInputs } from '../plan-inputs.js';
import { RunState } from '../plan-agent-refs.js';
import { approveItems, storeSuggestions, validateSuggestions } from '../plan-suggestions.js';
import { createPlantedHousehold, deleteTenant, type PlantedHousehold } from './helpers/planted-household.js';

let h: PlantedHousehold;
let ok = false;
beforeAll(async () => {
  try {
    h = await createPlantedHousehold('plan-inputs-overlay');
    ok = true;
  } catch (e) {
    console.warn('plan-inputs-overlay-db setup failed:', e);
  }
});
afterAll(async () => {
  if (h) await deleteTenant(h.tenantId);
});

async function propose(raw: object) {
  const run = new RunState();
  const refs = { rental: run.ref('account', h.rentalId), repairs: run.ref('category', h.repairsCategoryId), rentalGroup: run.ref('category_group', h.rentalGroupId) };
  const fill = JSON.parse(JSON.stringify(raw).replace(/"\$(\w+)"/g, (_m, k: keyof typeof refs) => JSON.stringify(refs[k])));
  const v = await validateSuggestions(h.tenantId, h.userId, [fill], run, new Set([1950, 2000, 400]));
  return storeSuggestions(h.tenantId, v.accepted);
}

describe('the plan page reads rent once and counts pending suggestions', () => {
  it('rent of $1,950 arriving against $2,000 on file is $1,950, before and after Yes on the rent', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const before = await readPlanInputs(h.tenantId, h.userId);
    // Pay is two $2,600 paychecks a month, and the rent comes in once.
    expect([before.takeHomeMonthly, before.rentalMonthly]).toEqual([7150, 1950]);
    const ids = await propose({ entity: 'property', field: 'monthlyRent', ref: '$rental', value: 1950, reason: 'The rent that arrives is $1,950.' });
    const pending = await readPlanInputs(h.tenantId, h.userId);
    await approveItems(h.tenantId, h.userId, ids);
    const after = await readPlanInputs(h.tenantId, h.userId);
    expect([pending.takeHomeMonthly, pending.rentalMonthly]).toEqual([7150, 1950]);
    expect([after.takeHomeMonthly, after.rentalMonthly]).toEqual([7150, 1950]);
  });

  it('a pending move of rental repairs into the rental group shows on the page as it will after Yes', async () => {
    if (!ok) return console.warn('SKIP: no DB at DATABASE_URL');
    const ids = await propose({ entity: 'category', field: 'groupId', ref: '$repairs', value: '$rentalGroup', reason: 'These are repairs on the rental.' });
    const pending = await readPlanInputs(h.tenantId, h.userId);
    // $400 a month of repairs come off the rent instead of counting as household spending.
    expect(pending.rentalMonthly).toBe(1550);
    expect(pending.suggestions?.items.map((i) => i.id)).toEqual(expect.arrayContaining(ids));
    await approveItems(h.tenantId, h.userId, ids);
    const after = await readPlanInputs(h.tenantId, h.userId);
    expect([after.rentalMonthly, after.takeHomeMonthly, after.spendingMonthly]).toEqual([pending.rentalMonthly, pending.takeHomeMonthly, pending.spendingMonthly]);
  });
});
