/**
 * The plan writer's read tools on a synthetic household (spec §3, §8): refs
 * and never uuids, the merchant and never the raw name, the observed rent,
 * the payoff months, and no tool writes anything.
 *
 * Requires Postgres at DATABASE_URL, e.g.
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna pnpm -F @lasagna/api test plan-writer-tools-db
 * Self-skips when the DB is unreachable.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from '@lasagna/core';
import { db } from '../db.js';
import { readFixedJourney } from '../journey-state.js';
import { RunState } from '../plan-agent-refs.js';
import { createPlanWriterTools, READ_ONLY_PLAN_TOOLS } from '../../agent/tools/plan-writer/index.js';
import { createPlantedHousehold, deleteTenant, type PlantedHousehold } from './helpers/planted-household.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
let h: PlantedHousehold;
let dbAvailable = false;

beforeAll(async () => {
  try {
    h = await createPlantedHousehold('plan-tools');
    dbAvailable = true;
  } catch (e) {
    console.warn('plan-writer-tools-db setup failed:', e);
  }
});
afterAll(async () => {
  if (h) await deleteTenant(h.tenantId);
});

async function toolsFor() {
  const { ctx, view } = await readFixedJourney(h.tenantId, h.userId);
  const run = new RunState();
  return { run, tools: createPlanWriterTools({ tenantId: h.tenantId, userId: h.userId, ctx, view, readiness: null, now: new Date() }, { scenario: true }) };
}

async function rowCounts() {
  const tables = ['transactions', 'accounts', 'categories', 'category_groups', 'goals', 'balance_snapshots', 'user_profiles', 'financial_profiles', 'category_rules', 'financial_plans', 'plan_versions'];
  const out: Record<string, number> = {};
  for (const t of tables) {
    // This household's rows only: other DB tests run alongside and write their own.
    const r = await db.execute(sql.raw(`select count(*)::int as n from ${t} where tenant_id = '${h.tenantId}'`));
    out[t] = Number((r as unknown as Array<{ n: number }>)[0]?.n ?? (r as unknown as { rows: Array<{ n: number }> }).rows?.[0]?.n);
  }
  return out;
}

describe('plan writer tools', () => {
  it('is exactly the read-only allowlist', async () => {
    if (!dbAvailable) return console.warn('SKIP: no DB at DATABASE_URL');
    const { tools } = await toolsFor();
    expect(Object.keys(tools).sort()).toEqual([...READ_ONLY_PLAN_TOOLS].sort());
  });

  it('names rows by ref, never by uuid, and transactions by merchant only', async () => {
    if (!dbAvailable) return console.warn('SKIP: no DB at DATABASE_URL');
    const { run, tools } = await toolsFor();
    const cats = (await tools.list_categories!.execute({}, run)) as { categories: Array<{ ref: string; name: string; group: string }>; groups: Array<{ ref: string; name: string; isRentalPropertyGroup?: boolean }> };
    expect(JSON.stringify(cats)).not.toMatch(UUID);
    const repairs = cats.categories.find((c) => c.name === 'Rental repairs')!;
    expect(repairs.ref).toMatch(/^c\d+$/);
    expect(run.resolve(repairs.ref)).toEqual({ entity: 'category', id: h.repairsCategoryId });
    expect(cats.groups.find((g) => g.isRentalPropertyGroup)).toBeTruthy();

    const txns = (await tools.find_transactions!.execute({ category: repairs.ref }, run)) as { transactions: Array<Record<string, unknown>> };
    expect(txns.transactions).toHaveLength(6);
    expect(JSON.stringify(txns)).not.toMatch(UUID);
    expect(JSON.stringify(txns)).not.toContain('Synthetic handyman');
    expect(txns.transactions[0]).toMatchObject({ merchant: 'Handyman services', amount: 400 });
    expect(await tools.find_transactions!.execute({ category: 'c999' }, run)).toEqual({ error: 'c999 is not a category ref from this run.' });
  });

  it('shows the rent that arrives and the unlinked rental loan', async () => {
    if (!dbAvailable) return console.warn('SKIP: no DB at DATABASE_URL');
    const { run, tools } = await toolsFor();
    const out = (await tools.get_properties!.execute({}, run)) as {
      properties: Array<{ ref: string; monthlyRentOnFile: number; moneyInNearTheRent: Array<{ amount: number }>; linkedLoans: string[] }>;
      unlinkedLoans: Array<{ ref: string }>;
    };
    const p = out.properties[0]!;
    expect(p.monthlyRentOnFile).toBe(2000);
    expect(p.moneyInNearTheRent).toHaveLength(6);
    expect(p.moneyInNearTheRent.every((d) => d.amount === 1950)).toBe(true);
    expect(p.linkedLoans).toEqual([]);
    expect(run.resolve(out.unlinkedLoans[0]!.ref)?.id).toBe(h.rentalLoanId);
  });

  it('gives the card check and the payoff months', async () => {
    if (!dbAvailable) return console.warn('SKIP: no DB at DATABASE_URL');
    const { run, tools } = await toolsFor();
    const out = (await tools.get_debts_with_payoff!.execute({ extraMonthly: 500 }, run)) as { debts: Array<{ ref: string; kind: string; cardCheck: string | null; standing: string }> };
    const card = out.debts.find((d) => run.resolve(d.ref)?.id === h.cardId)!;
    expect(card.cardCheck).toBe('not-sure');
    expect(card.standing).toBe('needs-rate');
  });

  it('lists the transactions worth a look: transfers filed as spending, Other, and one-off bursts, by merchant', async () => {
    if (!dbAvailable) return console.warn('SKIP: no DB at DATABASE_URL');
    const { run, tools } = await toolsFor();
    const out = (await tools.transactions_worth_a_look!.execute({}, run)) as { merchants: Array<{ merchant: string; why: string[]; refs: string[]; category: string; countForMerchantFilter: number; largest: number }> };
    expect(JSON.stringify(out)).not.toMatch(UUID);
    const roof = out.merchants.find((m) => m.merchant === 'Roofing contractor')!;
    expect(roof.why).toContain('one large payment');
    expect(roof.largest).toBe(9000);
    expect(roof.countForMerchantFilter).toBe(1);
    expect(run.resolve(roof.refs[0]!)).toEqual({ entity: 'transaction', id: h.burstTxnId });
    expect(roof.category).toMatch(/^c\d+$/);
  });

  it('writes nothing', async () => {
    if (!dbAvailable) return console.warn('SKIP: no DB at DATABASE_URL');
    const { run, tools } = await toolsFor();
    const before = await rowCounts();
    expect(Object.values(before).every((n) => Number.isFinite(n) && n >= 0)).toBe(true);
    const inputs: Record<string, unknown> = { find_transactions: { kind: 'all' }, spending_by_month: {}, retirement_whatif: { retirementAge: 60 }, get_financial_scenario: {}, preview_money_basis: {} };
    for (const name of READ_ONLY_PLAN_TOOLS) {
      const result = await tools[name]!.execute(inputs[name] ?? {}, run);
      expect(JSON.stringify(result), name).not.toMatch(UUID);
    }
    expect(await rowCounts()).toEqual(before);
  });
});
