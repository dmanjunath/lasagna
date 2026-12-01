import {
  and, eq, inArray, sql,
  accounts, balanceSnapshots, categories, categoryGroups, financialProfiles, goals, plaidItems, tenants, transactions, userProfiles, users,
  seedTaxonomyForTenant,
} from '@lasagna/core';
import { hashPassword } from '@lasagna/core/seed/utils';
import { balanceHistory } from '@lasagna/core/seed/generators/history';
import { db } from '../../lib/db.js';
import type { AccountSpec, Archetype } from './archetypes.js';

/**
 * The eval households in the LOCAL database: seeded from an archetype with the
 * core seed helpers (taxonomy, password hash, balance history), and deleted
 * again by `deleteEvalHouseholds`, which touches only households marked as
 * eval on both the tenant and every user.
 */

export const EVAL_TENANT_PREFIX = 'eval-';
export const EVAL_EMAIL_DOMAIN = '@eval.lasagna.local';
export const EVAL_PASSWORD = 'password123';

/** Refuses anything but a local database. */
export function assertLocalDatabase(url: string = process.env.DATABASE_URL ?? ''): void {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error('DATABASE_URL is not a URL.');
  }
  if (!['localhost', '127.0.0.1', 'db'].includes(host)) throw new Error(`The eval harness only runs on a local database, not ${host}.`);
  if (process.env.NODE_ENV === 'production' || process.env.K_SERVICE) throw new Error('The eval harness never runs in production.');
}

export interface PlannedTxn {
  account: string;
  date: Date;
  name: string;
  merchant: string;
  amount: number;
  category: string;
}

/** mulberry32: the same sequence for the same seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const OLDEST_MONTHS_AGO = 6;

/**
 * The household's transactions: every flow each month from 6 full months ago
 * to today (none dated after `now`), the one-offs, and each card's payments
 * (transfers on both sides). Pure and deterministic for an archetype and a day.
 */
export function buildTransactions(a: Archetype, now: Date): PlannedTxn[] {
  const rand = rng(a.seed);
  const out: PlannedTxn[] = [];
  const at = (monthsAgo: number, day: number) => new Date(now.getFullYear(), now.getMonth() - monthsAgo, Math.min(day, 28), 12, 0, 0);
  for (let m = OLDEST_MONTHS_AGO; m >= 0; m--) {
    for (const f of a.flows) {
      if (f.fromMonthsAgo != null && m > f.fromMonthsAgo) continue;
      const vary = f.vary ? 1 + (rand() * 2 - 1) * (f.vary / 100) : 1;
      out.push({ account: f.account, date: at(m, f.day), name: f.name, merchant: f.merchant, amount: Math.round(f.amount * vary * 100) / 100, category: f.category });
    }
  }
  for (const o of a.oneOffs ?? []) out.push({ account: o.account, date: at(o.monthsAgo, o.day), name: o.name, merchant: o.merchant, amount: o.amount, category: o.category });
  for (const p of a.cardPayments ?? []) {
    const spendIn = (m: number) =>
      out.filter((t) => t.account === p.card && t.amount > 0 && t.date.getMonth() === at(m, 1).getMonth() && t.date.getFullYear() === at(m, 1).getFullYear()).reduce((s, t) => s + t.amount, 0);
    for (let m = OLDEST_MONTHS_AGO; m >= 0; m--) {
      const amount = Math.round((p.mode === 'full' ? spendIn(Math.min(OLDEST_MONTHS_AGO, m + 1)) : p.mode.fixed) * 100) / 100;
      const date = at(m, p.day);
      out.push({ account: p.from, date, name: 'Card Payment', merchant: 'Card Payment', amount, category: 'transfer' });
      out.push({ account: p.card, date, name: 'Payment Thank You', merchant: 'Card Payment', amount: -amount, category: 'transfer' });
    }
  }
  return out.filter((t) => t.date.getTime() <= now.getTime()).sort((x, y) => x.date.getTime() - y.date.getTime());
}

function debtMetadata(x: AccountSpec): Record<string, unknown> | null {
  if (x.type === 'credit') {
    return { type: 'credit_card', source: 'manual', minimumPaymentAmount: x.minimumPayment, aprs: x.apr != null ? [{ aprType: 'purchase_apr', aprPercentage: x.apr }] : [] };
  }
  if (x.type !== 'loan') return null;
  if (x.subtype === 'mortgage') return { type: 'mortgage', source: 'manual', interestRatePercentage: x.apr, nextMonthlyPayment: x.minimumPayment, loanTermYears: 30 };
  if (x.subtype === 'student') return { type: 'student_loan', source: 'manual', interestRatePercentage: x.apr, minimumPaymentAmount: x.minimumPayment };
  return { type: 'other_loan', source: 'manual', interestRatePercentage: x.apr, minimumPaymentAmount: x.minimumPayment };
}

export interface SeededHousehold {
  archetype: string;
  tenantId: string;
  userId: string;
  email: string;
  tenantName: string;
}

/** One eval household for this archetype. `tag` makes the tenant name and email unique per run. */
export async function seedArchetype(a: Archetype, tag: string, now: Date = new Date()): Promise<SeededHousehold> {
  assertLocalDatabase();
  const tenantName = `${EVAL_TENANT_PREFIX}${a.key}-${tag}`;
  const email = `${a.key}-${tag}${EVAL_EMAIL_DOMAIN}`;
  const [tenant] = await db.insert(tenants).values({ name: tenantName }).returning({ id: tenants.id });
  const tenantId = tenant!.id;
  await seedTaxonomyForTenant(db, tenantId);
  const [user] = await db
    .insert(users)
    .values({ tenantId, email, name: 'Eval Tester', passwordHash: await hashPassword(EVAL_PASSWORD), role: 'owner', acceptedTermsAt: now })
    .returning({ id: users.id });
  const userId = user!.id;
  const [item] = await db
    .insert(plaidItems)
    .values({ tenantId, accessToken: `manual-eval-${tag}`, institutionId: 'manual', institutionName: 'Manual Entry', status: 'active', lastSyncedAt: now })
    .returning({ id: plaidItems.id });

  const p = a.profile;
  const dob = new Date(now.getFullYear() - p.age, 0, 15);
  await db.insert(financialProfiles).values({ tenantId, filingStatus: p.filingStatus, stateOfResidence: p.state, dependentCount: p.dependents });
  const matchMost = p.matchRatePct != null && p.matchLimitPct != null ? (p.matchRatePct * p.matchLimitPct) / 100 : null;
  await db.insert(userProfiles).values({
    tenantId,
    userId,
    dateOfBirth: dob,
    annualIncome: String(p.annualIncome),
    riskTolerance: p.riskTolerance,
    retirementAge: p.retirementAge,
    employmentType: p.employmentType ?? 'employed',
    hasWorkplacePlan: p.hasWorkplacePlan,
    workplaceContribution: p.workplaceContributionPct != null ? String(p.workplaceContributionPct) : null,
    employerMatchRate: p.matchRatePct != null ? String(p.matchRatePct) : null,
    employerMatchLimit: p.matchLimitPct != null ? String(p.matchLimitPct) : null,
    employerMatch: matchMost != null ? String(matchMost) : null,
    employerMatchSource: p.matchRatePct != null ? 'user' : null,
  });

  // Accounts, properties first so the debts can link to them.
  const idByKey = new Map<string, string>();
  const ordered = [...a.accounts].sort((x, y) => Number(y.type === 'real_estate') - Number(x.type === 'real_estate'));
  for (const x of ordered) {
    const meta = x.type === 'real_estate' ? { ...(x.property ?? {}) } : debtMetadata(x);
    const [row] = await db
      .insert(accounts)
      .values({
        tenantId,
        plaidItemId: item!.id,
        plaidAccountId: `eval-${tag}-${x.key}`,
        name: x.name,
        type: x.type,
        subtype: x.subtype,
        mask: null,
        apr: x.apr != null ? String(x.apr) : null,
        metadata: meta ? JSON.stringify(meta) : null,
        carryStatus: x.carryStatus ?? null,
        carryCheckedAt: x.carryStatus ? now : null,
        propertyAccountId: x.linkTo ? idByKey.get(x.linkTo) ?? null : null,
      })
      .returning({ id: accounts.id });
    idByKey.set(x.key, row!.id);
    const drift = x.type === 'loan' || x.type === 'credit' ? -0.05 : x.type === 'investment' ? 0.08 : x.type === 'real_estate' ? 0.04 : 0.02;
    await db.insert(balanceSnapshots).values(
      balanceHistory(now, x.balance, drift, 0).map((h) => ({
        accountId: row!.id,
        tenantId,
        balance: h.balance.toFixed(2),
        limit: x.type === 'credit' ? String(Math.max(5000, x.balance * 3)) : null,
        isoCurrencyCode: 'USD',
        snapshotAt: h.snapshotAt,
      })),
    );
  }

  // Categories: the taxonomy by systemKey, plus the archetype's own.
  const groupRows = await db.select({ id: categoryGroups.id, systemKey: categoryGroups.systemKey }).from(categoryGroups).where(eq(categoryGroups.tenantId, tenantId));
  const groupByKey = new Map(groupRows.map((g) => [g.systemKey, g.id]));
  const catRows = await db.select({ id: categories.id, systemKey: categories.systemKey }).from(categories).where(eq(categories.tenantId, tenantId));
  const catByKey = new Map<string, string>(catRows.filter((c) => c.systemKey).map((c) => [c.systemKey!, c.id]));
  for (const c of a.customCategories ?? []) {
    const groupId = groupByKey.get(c.groupKey);
    if (!groupId) throw new Error(`No category group ${c.groupKey}`);
    const [row] = await db.insert(categories).values({ tenantId, groupId, name: c.name, sortOrder: 99 }).returning({ id: categories.id });
    catByKey.set(c.name, row!.id);
  }

  const planned = buildTransactions(a, now);
  const rows = planned.map((t) => {
    const categoryId = catByKey.get(t.category);
    if (!categoryId) throw new Error(`${a.key}: no category ${t.category}`);
    return {
      tenantId,
      accountId: idByKey.get(t.account)!,
      date: t.date,
      name: t.name,
      merchantName: t.merchant,
      amount: t.amount.toFixed(2),
      categoryId,
      pending: 0,
      source: 'seed' as const,
    };
  });
  for (let i = 0; i < rows.length; i += 200) await db.insert(transactions).values(rows.slice(i, i + 200));

  for (const g of a.goals ?? []) {
    const deadline = g.dueInMonths != null ? new Date(now.getFullYear(), now.getMonth() + g.dueInMonths, 15) : null;
    await db.insert(goals).values({ tenantId, name: g.name, category: g.category, targetAmount: String(g.target), currentAmount: String(g.saved), deadline, status: 'active' });
  }
  return { archetype: a.key, tenantId, userId, email, tenantName };
}

/** The eval households: tenants named eval-* whose every user has an eval email. */
export async function listEvalHouseholds(): Promise<Array<{ tenantId: string; name: string; emails: string[] }>> {
  const rows = await db
    .select({ tenantId: tenants.id, name: tenants.name, email: users.email })
    .from(tenants)
    .leftJoin(users, eq(users.tenantId, tenants.id))
    .where(sql`${tenants.name} like ${EVAL_TENANT_PREFIX + '%'}`);
  const byTenant = new Map<string, { tenantId: string; name: string; emails: string[] }>();
  for (const r of rows) {
    const t = byTenant.get(r.tenantId) ?? { tenantId: r.tenantId, name: r.name, emails: [] };
    if (r.email) t.emails.push(r.email);
    byTenant.set(r.tenantId, t);
  }
  return [...byTenant.values()].filter((t) => t.emails.length > 0 && t.emails.every((e) => e.endsWith(EVAL_EMAIL_DOMAIN)));
}

/** Delete every eval household (and only those), or only those whose tenant name `only` accepts. Returns how many. */
export async function deleteEvalHouseholds(only: (tenantName: string) => boolean = () => true): Promise<number> {
  assertLocalDatabase();
  const ids = (await listEvalHouseholds()).filter((t) => only(t.name)).map((t) => t.tenantId);
  if (ids.length === 0) return 0;
  // Users first: a few tables reference users without a tenant cascade.
  await db.delete(users).where(and(inArray(users.tenantId, ids), sql`${users.email} like ${'%' + EVAL_EMAIL_DOMAIN}`));
  await db.delete(tenants).where(and(inArray(tenants.id, ids), sql`${tenants.name} like ${EVAL_TENANT_PREFIX + '%'}`));
  return ids.length;
}
