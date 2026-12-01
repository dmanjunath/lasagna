import { and, eq, protectionItems } from '@lasagna/core';
import { db } from './db.js';
import type { PathContext } from './path-context.js';
import { fetchAccountsWithBalances } from './account-balances.js';
import { computeAccountFacts } from './facts.js';
import {
  hasInvestmentAccount,
  isProtectionItem,
  protectionChecklist,
  type ProtectionEntry,
  type ProtectionItem,
} from './protection.js';

/** The items this household has ticked. A stored name that is no longer an item is ignored. */
export async function readProtectionDone(tenantId: string): Promise<Set<ProtectionItem>> {
  const rows = await db
    .select({ itemKey: protectionItems.itemKey })
    .from(protectionItems)
    .where(eq(protectionItems.tenantId, tenantId));
  return new Set(rows.map((r) => r.itemKey).filter(isProtectionItem));
}

/** Tick an item, or take the tick away. Ticking a ticked item keeps its first date. */
export async function setProtectionDone(tenantId: string, item: ProtectionItem, done: boolean): Promise<void> {
  if (done) {
    await db.insert(protectionItems).values({ tenantId, itemKey: item }).onConflictDoNothing();
    return;
  }
  await db
    .delete(protectionItems)
    .where(and(eq(protectionItems.tenantId, tenantId), eq(protectionItems.itemKey, item)));
}

/**
 * The Protection checklist for this household, as the journey page shows it and
 * the plan writer is given it. Net worth is Home's figure, so the two never
 * disagree. Dependents are the journey's own.
 */
export async function protectionFor(tenantId: string, ctx: Pick<PathContext, 'dependentCount'>): Promise<ProtectionEntry[]> {
  const [accts, ticked] = await Promise.all([fetchAccountsWithBalances(tenantId), readProtectionDone(tenantId)]);
  const facts = await computeAccountFacts(tenantId, accts);
  return protectionChecklist(
    {
      dependentCount: ctx.dependentCount,
      netWorth: facts.netWorth.netWorth,
      hasInvestmentAccount: hasInvestmentAccount(accts),
    },
    ticked,
  );
}
