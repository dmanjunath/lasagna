import { and, eq, inArray, sql, accounts, holdings, securities, transactions } from '@lasagna/core';
import { db } from '../../lib/db.js';
import { assertLocalDatabase, deleteEvalHouseholds, seedArchetype, type SeededHousehold } from '../plan-writer/seed.js';
import type { Archetype } from '../plan-writer/archetypes.js';
import type { SuggestionArchetype } from './archetypes.js';

/**
 * The suggestions eval households in the LOCAL database: the plan eval's
 * seeding (tenant, owner with password123, taxonomy, accounts, six months of
 * transactions), plus positions and the merchants the household filed
 * themselves. Every tenant name carries "-sugg-", which is what --cleanup
 * deletes, and every security this seeds has a plaid id starting "eval-sugg-".
 */

export const SUGG_MARK = '-sugg-';
const SECURITY_PREFIX = 'eval-sugg-';

export async function seedSuggestionArchetype(a: SuggestionArchetype, tag: string, now: Date = new Date()): Promise<SeededHousehold> {
  assertLocalDatabase();
  const asPlan: Archetype = {
    key: a.key, title: a.title, seed: a.seed, profile: a.profile, accounts: a.accounts, customCategories: a.customCategories,
    flows: a.flows, oneOffs: a.oneOffs, cardPayments: a.cardPayments,
    expected: { stage: 'starter-emergency-fund' as never, findings: [], observations: [], properties: [], mustNot: [], mustNotFund: [] },
  };
  const h = await seedArchetype(asPlan, `sugg-${tag}`, now);
  const acctRows = await db.select({ id: accounts.id, plaidAccountId: accounts.plaidAccountId }).from(accounts).where(eq(accounts.tenantId, h.tenantId));
  const accountId = (key: string) => acctRows.find((r) => r.plaidAccountId.endsWith(`-${key}`))!.id;
  for (const x of a.holdings ?? []) {
    const [sec] = await db
      .insert(securities)
      .values({ plaidSecurityId: `${SECURITY_PREFIX}${h.tenantId}-${x.ticker}`, name: x.name, tickerSymbol: x.ticker, type: x.type })
      .returning({ id: securities.id });
    await db.insert(holdings).values({ tenantId: h.tenantId, accountId: accountId(x.account), securityId: sec!.id, quantity: '100', institutionValue: String(x.value), institutionPrice: String(x.value / 100) });
  }
  if (a.holdings?.length) await db.update(accounts).set({ holdingsSyncedAt: now }).where(and(eq(accounts.tenantId, h.tenantId), inArray(accounts.id, [...new Set(a.holdings.map((x) => accountId(x.account)))])));
  if (a.userSetMerchants?.length) {
    await db.update(transactions).set({ categorySource: 'manual' }).where(and(eq(transactions.tenantId, h.tenantId), inArray(transactions.merchantName, a.userSetMerchants)));
  }
  return h;
}

/** Delete every suggestions eval household and the securities seeded for them. Returns how many households. */
export async function deleteSuggestionHouseholds(): Promise<number> {
  assertLocalDatabase();
  const n = await deleteEvalHouseholds((name) => name.includes(SUGG_MARK));
  await db.delete(securities).where(sql`${securities.plaidSecurityId} like ${SECURITY_PREFIX + '%'}`);
  return n;
}
