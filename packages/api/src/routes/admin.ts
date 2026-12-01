import { Hono } from "hono";
import { eq, and, ne, sql, desc, inArray, users, tenants, accounts, activityEvents, plaidItems, balanceSnapshots, userProfiles, chatThreads, messages, financialProfiles, planObservations } from "@lasagna/core";
import { db } from "../lib/db.js";
import { resolveTenantPlan, classifyPlanSource, isTenantDisabled, type PlanSource } from "../lib/billing.js";
import { recomputeFrozenAccounts } from "../lib/account-limits.js";
import { type AuthEnv } from "../middleware/auth.js";
import { removeUserRow } from "../lib/auth/remove-user.js";
import { isValidEmail, normalizeEmail } from "../lib/normalize-email.js";
import * as workos from "../lib/auth/workos.js";
import { authMode } from "../lib/auth/mode.js";
import { env } from "../lib/env.js";
import { monthlyPlaidCostForAccountTypes } from "../lib/plaid-pricing.js";
import { FEATURE_FLAGS, readAllFlags, setFeatureFlag, type FeatureFlagKey } from "../lib/feature-flags.js";
import { sendPushToUser } from "../lib/push.js";

export const adminRoutes = new Hono<AuthEnv>();

// Admin gate: the session must carry isAdmin AND must not be a demo session.
// (The global demo guard passes GETs through, so admin routes enforce the
// demo exclusion themselves rather than assuming it.)
adminRoutes.use("*", async (c, next) => {
  const session = c.get("session");
  if (!session || session.isDemo) {
    return c.json({ error: "Forbidden" }, 403);
  }
  // isAdmin lives in the DB, not the stateless token, so grants and
  // revocations take effect immediately instead of at the next login.
  const me = await db.query.users.findFirst({
    where: eq(users.id, session.userId),
    columns: { isAdmin: true, isDemo: true },
  });
  if (!me?.isAdmin || me.isDemo) {
    return c.json({ error: "Forbidden" }, 403);
  }
  return next();
});

// ── Push test ────────────────────────────────────────────────────────────────
//
// Sends a test notification to every device the caller is signed in on. There
// is no automated sender yet, so this is how delivery is checked end to end.

adminRoutes.post("/push-test", async (c) => {
  const session = c.get("session");
  const result = await sendPushToUser(session.userId, {
    title: "Test notification",
    body: "Push notifications are working.",
  });
  return c.json(result);
});

// ── Feature flags ────────────────────────────────────────────────────────────
//
// Deployment-wide switches, so they live behind the operator gate above rather
// than in a user's own settings. Flipping one changes the app for every user,
// which is exactly why only an operator can reach it.

// What the plan writer agent noticed that no field holds, by type over the
// last 30 days (spec §5.4): the types seen often are the case for a new field.
adminRoutes.get("/observations", async (c) => {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const rows = await db
    .select({ type: planObservations.type, count: sql<number>`count(*)::int`, households: sql<number>`count(distinct ${planObservations.tenantId})::int` })
    .from(planObservations)
    .where(sql`${planObservations.createdAt} >= ${since.toISOString()}::timestamptz`)
    .groupBy(planObservations.type)
    .orderBy(desc(sql`count(*)`), planObservations.type);
  return c.json({ since: since.toISOString(), types: rows });
});

adminRoutes.get("/feature-flags", async (c) => {
  return c.json({ flags: await readAllFlags() });
});

adminRoutes.put("/feature-flags/:key", async (c) => {
  const session = c.get("session");
  const key = c.req.param("key");
  // Only a flag this build knows about. An unknown key would write a row
  // nothing ever reads and read back as a switch that does nothing.
  if (!Object.hasOwn(FEATURE_FLAGS, key)) return c.json({ error: "Unknown flag" }, 404);

  const body = await c.req.json<{ enabled?: unknown }>().catch(() => null);
  if (typeof body?.enabled !== "boolean") return c.json({ error: "Invalid request" }, 400);

  await setFeatureFlag(key as FeatureFlagKey, body.enabled, session.userId);
  return c.json({ flags: await readAllFlags() });
});

// Malformed ids would otherwise 500 on the postgres uuid cast.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Cost strings the frontend parses with Number(...); keep the same 6-decimal
// shape logLlmUsage writes so admin-spend.tsx / admin.tsx need no changes.
const usd = (n: number): string => n.toFixed(6);

/**
 * Monthly Plaid cost per tenant, computed from the real per-item/month product
 * model (see lib/plaid-pricing.ts) rather than from fabricated per-event costs.
 * Bills each active, non-manual Item once by its accounts' types (frozen
 * accounts still count — the Item still bills). Optionally scoped to one tenant.
 */
async function plaidCostByTenant(tenantId?: string): Promise<Map<string, number>> {
  const rows = await db
    .select({
      tenantId: plaidItems.tenantId,
      itemId: plaidItems.id,
      type: accounts.type,
    })
    .from(accounts)
    .innerJoin(plaidItems, eq(accounts.plaidItemId, plaidItems.id))
    .where(
      sql`${plaidItems.status} = 'active' and ${plaidItems.institutionId} is distinct from 'manual'
        ${tenantId ? sql`and ${plaidItems.tenantId} = ${tenantId}` : sql``}`,
    );

  // Group account types per Item, then price each Item once and sum per tenant.
  const itemTypes = new Map<string, { tenantId: string; types: Set<string> }>();
  for (const r of rows) {
    let entry = itemTypes.get(r.itemId);
    if (!entry) {
      entry = { tenantId: r.tenantId, types: new Set() };
      itemTypes.set(r.itemId, entry);
    }
    entry.types.add(r.type);
  }

  const byTenant = new Map<string, number>();
  for (const { tenantId: tid, types } of itemTypes.values()) {
    byTenant.set(tid, (byTenant.get(tid) ?? 0) + monthlyPlaidCostForAccountTypes(types));
  }
  return byTenant;
}

// Operator metrics: every user with signup/last-login, effective plan +
// source, and connected-account count. Small dataset — computed on demand.
// Deliberately NO Stripe details (billing is managed in Stripe directly).
adminRoutes.get("/users", async (c) => {
  const rows = await db
    .select({
      userId: users.id,
      tenantId: users.tenantId,
      email: users.email,
      name: users.name,
      createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt,
      isDemo: users.isDemo,
      isAdmin: users.isAdmin,
      plan: tenants.plan,
      compedUntil: tenants.compedUntil,
      disabledAt: tenants.disabledAt,
      accountCount: sql<number>`(select count(*)::int from ${accounts} a where a.tenant_id = ${users.tenantId})`,
      lastSyncAt: sql<string | null>`(select max(pi.last_synced_at) from ${plaidItems} pi where pi.tenant_id = ${users.tenantId})`,
      lastActionsGeneratedAt: sql<string | null>`(select fp.last_actions_generated_at from ${financialProfiles} fp where fp.tenant_id = ${users.tenantId} limit 1)`,
      tenantHasDemoUser: sql<boolean>`exists(select 1 from ${users} u2 where u2.tenant_id = ${users.tenantId} and u2.is_demo)`,
    })
    .from(users)
    .innerJoin(tenants, eq(users.tenantId, tenants.id))
    .orderBy(desc(users.createdAt));

  // 30d spend per tenant = actual LLM cost over the window + the tenant's
  // computed monthly Plaid subscription (per item/product, not per event).
  const llmSpendRows = await db
    .select({
      tenantId: activityEvents.tenantId,
      cost: sql<string>`coalesce(sum(${activityEvents.costUsd}) filter (where ${activityEvents.kind} = 'llm'), 0)`,
    })
    .from(activityEvents)
    .where(sql`${activityEvents.createdAt} >= now() - interval '30 days' and ${activityEvents.tenantId} is not null`)
    .groupBy(activityEvents.tenantId);
  const llmSpendByTenant = new Map(
    llmSpendRows.flatMap((r) => (r.tenantId ? [[r.tenantId, Number(r.cost)] as const] : [])),
  );
  const plaidCostMap = await plaidCostByTenant();
  const spendByTenant = new Map<string, string>();
  for (const tid of new Set([...llmSpendByTenant.keys(), ...plaidCostMap.keys()])) {
    spendByTenant.set(tid, usd((llmSpendByTenant.get(tid) ?? 0) + (plaidCostMap.get(tid) ?? 0)));
  }

  const userRows = rows.map((r) => {
    const planSource: PlanSource = classifyPlanSource({
      plan: r.plan,
      compedUntil: r.compedUntil,
      hasDemoUser: r.tenantHasDemoUser,
    });
    return {
      userId: r.userId,
      tenantId: r.tenantId,
      email: r.email,
      name: r.name,
      createdAt: r.createdAt,
      lastLoginAt: r.lastLoginAt,
      isDemo: r.isDemo,
      isAdmin: r.isAdmin,
      effectivePlan: planSource === "free" ? "free" : "pro",
      planSource,
      compedUntil: r.compedUntil,
      disabledAt: r.disabledAt,
      accountCount: r.accountCount,
      lastSyncAt: r.lastSyncAt,
      lastActionsGeneratedAt: r.lastActionsGeneratedAt,
      spend30d: spendByTenant.get(r.tenantId) ?? "0",
    };
  });

  // Syncable accounts (real Plaid item, active, not manual, not frozen) whose
  // item hasn't synced in the last day — the ones a broken sync would strand.
  const [{ count: syncableAccountsStaleCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(accounts)
    .innerJoin(plaidItems, eq(accounts.plaidItemId, plaidItems.id))
    .where(
      sql`${plaidItems.status} = 'active' and ${plaidItems.institutionId} != 'manual' and ${accounts.frozen} = false
        and (${plaidItems.lastSyncedAt} < now() - interval '1 day' or ${plaidItems.lastSyncedAt} is null)`,
    );

  // Tenants with ≥1 account whose actions weren't generated in the last day.
  // Empty tenants (0 accounts) are excluded — they legitimately generate none.
  const [{ count: staleActionsTenantCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tenants)
    .leftJoin(financialProfiles, eq(financialProfiles.tenantId, tenants.id))
    .where(
      sql`exists(select 1 from ${accounts} a where a.tenant_id = ${tenants.id})
        and (${financialProfiles.lastActionsGeneratedAt} < now() - interval '1 day' or ${financialProfiles.lastActionsGeneratedAt} is null)`,
    );

  // Totals classify each TENANT once (a multi-user tenant shouldn't double
  // its plan or its account count), by the same precedence as the resolver.
  const byTenant = new Map<string, (typeof userRows)[number]>();
  for (const r of userRows) if (!byTenant.has(r.tenantId)) byTenant.set(r.tenantId, r);
  const tenantRows = [...byTenant.values()];
  const totals = {
    users: userRows.length,
    paid: tenantRows.filter((r) => r.planSource === "paid").length,
    comped: tenantRows.filter((r) => r.planSource === "comped").length,
    demo: tenantRows.filter((r) => r.planSource === "demo").length,
    free: tenantRows.filter((r) => r.planSource === "free").length,
    connectedAccounts: tenantRows.reduce((s, r) => s + r.accountCount, 0),
    syncableAccountsStaleCount,
    staleActionsTenantCount,
  };

  return c.json({ totals, users: userRows });
});

// Comp a tenant to Pro for `days` (365 = 1 year). days=0 revokes. The stored
// tenants.plan is never touched — comps only set comped_until, which
// resolveTenantPlan reads and which lapses on its own.
adminRoutes.post("/tenants/:tenantId/comp", async (c) => {
  const tenantId = c.req.param("tenantId");
  if (!UUID_RE.test(tenantId)) return c.json({ error: "Tenant not found" }, 404);
  const body = await c.req.json<{ days?: number }>().catch(() => ({}) as { days?: number });
  const days = body.days;

  if (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > 3650) {
    return c.json({ error: "days must be an integer between 0 and 3650" }, 400);
  }

  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant) return c.json({ error: "Tenant not found" }, 404);

  const compedUntil = days === 0 ? null : new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  await db.update(tenants).set({ compedUntil }).where(eq(tenants.id, tenantId));

  // Unfreeze immediately on grant / refreeze on revoke. (Natural expiry
  // refreezes lazily at the tenant's next sync, which also recomputes.)
  const effectivePlan = await resolveTenantPlan(tenantId);
  await recomputeFrozenAccounts(tenantId, effectivePlan);

  return c.json({ ok: true, tenantId, compedUntil, effectivePlan });
});

// Pause / resume a tenant. While disabled, account sync and insights
// generation are skipped (gated in syncItem + generateInsights). Login and
// read access still work.
adminRoutes.post("/tenants/:tenantId/disable", async (c) => {
  const session = c.get("session");
  const tenantId = c.req.param("tenantId");
  if (!UUID_RE.test(tenantId)) return c.json({ error: "Tenant not found" }, 404);
  const body = await c.req.json<{ disabled?: boolean }>().catch(() => ({}) as { disabled?: boolean });

  if (typeof body.disabled !== "boolean") {
    return c.json({ error: "disabled must be a boolean" }, 400);
  }
  if (tenantId === session.tenantId && body.disabled) {
    return c.json({ error: "You cannot disable your own tenant" }, 400);
  }
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant) return c.json({ error: "Tenant not found" }, 404);

  const disabledAt = body.disabled ? new Date() : null;
  await db.update(tenants).set({ disabledAt }).where(eq(tenants.id, tenantId));
  return c.json({ ok: true, tenantId, disabledAt });
});

// ── Force a full transaction replay for one tenant ──────────────────────────
// Clears the Plaid cursors so the next sync re-delivers the tenant's whole
// history. That is what repairs a ledger showing a pending row beside the
// posted one that replaced it: on the replay, the posted transaction arrives
// carrying `pending_transaction_id`, and sync drops the pending row it names.
// Re-delivered rows that are already stored collide on the unique index and
// are skipped, so the replay adds nothing and is safe to run repeatedly.
//
// `/sync/resync` does the same thing but only ever for the caller's OWN
// session, so support had no way to repair someone else's ledger.
adminRoutes.post("/tenants/:tenantId/resync", async (c) => {
  const tenantId = c.req.param("tenantId");
  if (!UUID_RE.test(tenantId)) return c.json({ error: "Tenant not found" }, 404);
  const tenant = await db.query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { id: true },
  });
  if (!tenant) return c.json({ error: "Tenant not found" }, 404);

  // A paused tenant syncs nothing: syncItem returns before it reaches Plaid.
  // Without this the cursor would be cleared, nothing would replay, and the
  // caller would be told the replay started. Refuse instead of lying, and
  // refuse BEFORE the write so a paused tenant is left exactly as it was.
  if (await isTenantDisabled(tenantId)) {
    return c.json({ error: "This account is paused, so it will not sync. Resume it first.", code: "account_paused" }, 403);
  }

  const reset = await db
    .update(plaidItems)
    .set({ transactionCursor: null })
    .where(eq(plaidItems.tenantId, tenantId))
    .returning({ id: plaidItems.id });

  // Imported here, not at the top: `lib/sync.js` pulls in the Plaid client,
  // which builds itself from env at module load. Admin deliberately stays off
  // that graph (see the plaid-pricing.ts split), and this one route should not
  // drag it back on for every other admin request.
  const { syncAllForTenant } = await import("../lib/sync.js");
  // Background, like every other sync trigger — a full replay outlives the
  // request. A disabled tenant is skipped inside syncItem, which logs it.
  syncAllForTenant(tenantId).catch(console.error);

  return c.json({ ok: true, tenantId, itemsReset: reset.length });
});

// ── Replay ONE connection ───────────────────────────────────────────────────
// The same repair as above, scoped to a single Plaid item. The item is the
// floor and not an arbitrary choice: the cursor belongs to the access token,
// not to an account, so no route can replay one card and leave its siblings
// alone. Narrowing this far still matters, because repairing one bank should
// not refetch every other institution the household has connected.
adminRoutes.post("/items/:itemId/resync", async (c) => {
  const itemId = c.req.param("itemId");
  if (!UUID_RE.test(itemId)) return c.json({ error: "Connection not found" }, 404);
  const item = await db.query.plaidItems.findFirst({
    where: eq(plaidItems.id, itemId),
    columns: { id: true, tenantId: true },
  });
  if (!item) return c.json({ error: "Connection not found" }, 404);

  // Same reason as the tenant route above.
  if (await isTenantDisabled(item.tenantId)) {
    return c.json({ error: "This account is paused, so it will not sync. Resume it first.", code: "account_paused" }, 403);
  }

  await db
    .update(plaidItems)
    .set({ transactionCursor: null })
    .where(eq(plaidItems.id, itemId));

  // Imported here for the same reason as the tenant route above: admin stays
  // off the Plaid client's import graph.
  const { syncItem } = await import("../lib/sync.js");
  syncItem(itemId).catch(console.error);

  return c.json({ ok: true, itemId, tenantId: item.tenantId });
});

// ── Edit a user (name / email / admin status) ───────────────────────────────
adminRoutes.patch("/users/:userId", async (c) => {
  const session = c.get("session");
  const userId = c.req.param("userId");
  if (!UUID_RE.test(userId)) return c.json({ error: "User not found" }, 404);
  const body = await c.req
    .json<{ name?: string | null; email?: string; isAdmin?: boolean }>()
    .catch(() => ({}) as { name?: string | null; email?: string; isAdmin?: boolean });

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return c.json({ error: "User not found" }, 404);

  const patch: { name?: string | null; email?: string; isAdmin?: boolean } = {};

  if (body.name !== undefined) {
    const trimmed = typeof body.name === "string" ? body.name.trim() : "";
    patch.name = trimmed || null;
  }

  if (body.email !== undefined) {
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) {
      return c.json({ error: "Invalid email address" }, 400);
    }
    // WorkOS-linked identities are matched by email as a fallback — changing
    // the local email would fork a duplicate user on their next login.
    if (user.workosUserId && email !== user.email) {
      return c.json({ error: "This user signs in via WorkOS/Google. Change their email there, not here." }, 400);
    }
    if (email !== user.email) {
      const taken = await db.query.users.findFirst({ where: eq(users.email, email), columns: { id: true } });
      if (taken) return c.json({ error: "That email is already in use" }, 409);
    }
    patch.email = email;
  }

  if (body.isAdmin !== undefined) {
    if (userId === session.userId) {
      return c.json({ error: "You cannot change your own admin status" }, 400);
    }
    if (body.isAdmin && user.isDemo) {
      return c.json({ error: "Demo users cannot be admins" }, 400);
    }
    patch.isAdmin = body.isAdmin;
  }

  if (Object.keys(patch).length === 0) {
    return c.json({ error: "Nothing to update" }, 400);
  }

  const [updated] = await db.update(users).set(patch).where(eq(users.id, userId)).returning();
  return c.json({
    ok: true,
    user: { id: updated.id, email: updated.email, name: updated.name, isAdmin: updated.isAdmin },
  });
});

// ── Tenant membership tooling ────────────────────────────────────────────────
// Operator tools to resolve merge/mistake cases: move a user to another tenant,
// change their role, or remove them. The self-serve "email already has an
// account" merge is intentionally NOT self-serve — admins fix it here.

// Move a user into a different tenant (household). Used to merge a mistakenly
// separate signup into an existing household.
adminRoutes.post("/users/:userId/move-tenant", async (c) => {
  const userId = c.req.param("userId");
  if (!UUID_RE.test(userId)) return c.json({ error: "User not found" }, 404);
  const body = await c.req.json<{ tenantId?: string }>().catch(() => ({}) as { tenantId?: string });
  const tenantId = body.tenantId;
  if (typeof tenantId !== "string" || !UUID_RE.test(tenantId)) {
    return c.json({ error: "tenantId must be a valid tenant id" }, 400);
  }

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return c.json({ error: "User not found" }, 404);
  if (user.tenantId === tenantId) {
    return c.json({ error: "User is already in that tenant" }, 400);
  }
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant) return c.json({ error: "Tenant not found" }, 404);

  // Don't strand the source household: moving its only owner while other
  // members remain would leave it ownerless (owner-only actions become
  // impossible). Require ownership to be reassigned first.
  if (user.role === "owner") {
    const others = await db
      .select({ role: users.role })
      .from(users)
      .where(and(eq(users.tenantId, user.tenantId), ne(users.id, userId)));
    if (others.length > 0 && !others.some((u) => u.role === "owner")) {
      return c.json(
        { error: "This user is the only owner of a household with other members. Reassign ownership before moving them." },
        400,
      );
    }
  }

  const oldTenantId = user.tenantId;
  await db.transaction(async (tx) => {
    // Joining an existing household is a member action; normalize the role to
    // "member" so the destination can't end up with two owners, and revoke
    // sessions so the stale (old-tenant) token can't keep acting on old data.
    await tx
      .update(users)
      .set({ tenantId, role: "member", sessionsRevokedAt: new Date() })
      .where(eq(users.id, userId));
    // Re-point the user's per-user data so it follows them — otherwise it stays
    // orphaned at the old tenant and is invisible under their new session.
    await tx
      .update(userProfiles)
      .set({ tenantId })
      .where(and(eq(userProfiles.userId, userId), eq(userProfiles.tenantId, oldTenantId)));
    const threadRows = await tx
      .select({ id: chatThreads.id })
      .from(chatThreads)
      .where(and(eq(chatThreads.userId, userId), eq(chatThreads.tenantId, oldTenantId)));
    // Detach from any old-tenant plan (plans are tenant-scoped and don't move) so
    // the thread doesn't hold a dangling cross-tenant planId / get cascade-deleted
    // when that plan is later removed.
    await tx
      .update(chatThreads)
      .set({ tenantId, planId: null })
      .where(and(eq(chatThreads.userId, userId), eq(chatThreads.tenantId, oldTenantId)));
    const threadIds = threadRows.map((r) => r.id);
    if (threadIds.length > 0) {
      await tx.update(messages).set({ tenantId }).where(inArray(messages.threadId, threadIds));
    }
  });
  return c.json({ ok: true, user: { id: userId, tenantId } });
});

// Change a user's household role. v1 assignable roles are owner | member;
// `viewer` is reserved (read-only enforcement isn't built yet) so it can't be
// assigned. A tenant must have exactly one owner, so promoting a second owner
// or demoting the last owner is refused.
adminRoutes.post("/users/:userId/role", async (c) => {
  const userId = c.req.param("userId");
  if (!UUID_RE.test(userId)) return c.json({ error: "User not found" }, 404);
  const body = await c.req.json<{ role?: string }>().catch(() => ({}) as { role?: string });
  const role = body.role;
  if (role !== "owner" && role !== "member") {
    return c.json({ error: "role must be one of: owner, member" }, 400);
  }

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return c.json({ error: "User not found" }, 404);
  if (user.role === role) {
    return c.json({ ok: true, user: { id: user.id, role: user.role } });
  }

  // Preserve the single-owner invariant that readOwnerPersonalProfile (and the
  // migration backfill) rely on.
  const owners = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.tenantId, user.tenantId), eq(users.role, "owner")));
  if (role === "owner" && owners.some((o) => o.id !== userId)) {
    return c.json(
      { error: "This household already has an owner. Demote them first, or move this user instead." },
      409,
    );
  }
  if (role !== "owner" && user.role === "owner" && owners.length <= 1) {
    return c.json(
      { error: "This is the household's only owner. Promote another member to owner first." },
      409,
    );
  }

  const [updated] = await db
    .update(users)
    .set({ role })
    .where(eq(users.id, userId))
    .returning();
  return c.json({ ok: true, user: { id: updated.id, role: updated.role } });
});

// Remove a user (their login + per-user data cascade). Pooled household data is
// untouched. Refuses to delete an admin or a tenant's last remaining user.
adminRoutes.delete("/users/:userId", async (c) => {
  const userId = c.req.param("userId");
  if (!UUID_RE.test(userId)) return c.json({ error: "User not found" }, 404);
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return c.json({ error: "User not found" }, 404);

  // Mirror the tenant-delete guard: never remove an operator by accident.
  if (user.isAdmin) {
    return c.json({ error: "Cannot remove an admin user. Clear the admin flag first." }, 400);
  }

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users)
    .where(eq(users.tenantId, user.tenantId));
  if (count <= 1) {
    return c.json({ error: "Tenant would have no users. Delete the tenant instead." }, 400);
  }

  // Same login + WorkOS-identity teardown the household leave/remove flow uses.
  await removeUserRow(user.tenantId, { id: user.id, workosUserId: user.workosUserId });
  return c.json({ ok: true, deleted: userId });
});

// ── Auth actions ─────────────────────────────────────────────────────────────
// Send a WorkOS password-reset email. Only meaningful for WorkOS-linked users.
adminRoutes.post("/users/:userId/password-reset", async (c) => {
  const userId = c.req.param("userId");
  if (!UUID_RE.test(userId)) return c.json({ error: "User not found" }, 404);
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return c.json({ error: "User not found" }, 404);
  if (authMode() !== "workos") {
    return c.json({ error: "Password reset requires WorkOS auth mode, which is not configured on this server" }, 400);
  }
  if (!user.workosUserId) {
    return c.json({ error: "This user is not WorkOS-linked, so no reset email can be sent." }, 400);
  }
  try {
    await workos.sendPasswordReset({ email: user.email });
  } catch (err) {
    return c.json({ error: workos.friendlyError(err, "Could not send the reset email") }, 400);
  }
  return c.json({ ok: true });
});

// "Sign out everywhere": tokens issued before this moment die at the next
// request (checked in requireAuth). Self-targeting is allowed — the UI warns.
adminRoutes.post("/users/:userId/revoke-sessions", async (c) => {
  const userId = c.req.param("userId");
  if (!UUID_RE.test(userId)) return c.json({ error: "User not found" }, 404);
  const user = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { id: true } });
  if (!user) return c.json({ error: "User not found" }, 404);
  const sessionsRevokedAt = new Date();
  await db.update(users).set({ sessionsRevokedAt }).where(eq(users.id, userId));
  return c.json({ ok: true, sessionsRevokedAt });
});

// ── Spend reporting ──────────────────────────────────────────────────────────
// Aggregates activity_events over a window: totals, a daily series, and
// breakdowns by source, model, and tenant. LLM $ is OpenRouter's actual
// per-call cost (see lib/activity.ts); Plaid $ is the computed monthly
// per-item/product subscription (see lib/plaid-pricing.ts), not per event.
adminRoutes.get("/spend", async (c) => {
  const days = Math.min(365, Math.max(1, parseInt(c.req.query("days") ?? "30", 10) || 30));
  // ISO string, not a Date: raw sql`` params must be driver-serializable.
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  // Plaid cost is a monthly per-item/product subscription (see lib/plaid-pricing.ts),
  // not per event — computed here per tenant and merged into the LLM aggregates.
  const plaidCostMap = await plaidCostByTenant();
  const totalPlaidCost = [...plaidCostMap.values()].reduce((s, n) => s + n, 0);

  const [totalsAgg] = await db
    .select({
      llmCost: sql<string>`coalesce(sum(${activityEvents.costUsd}) filter (where ${activityEvents.kind} = 'llm'), 0)`,
      llmCalls: sql<number>`count(*) filter (where ${activityEvents.kind} = 'llm')::int`,
      plaidEvents: sql<number>`count(*) filter (where ${activityEvents.kind} = 'plaid')::int`,
      inputTokens: sql<number>`coalesce(sum(${activityEvents.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${activityEvents.outputTokens}), 0)::int`,
    })
    .from(activityEvents)
    .where(sql`${activityEvents.createdAt} >= ${since}`);
  const totalsRow = { ...totalsAgg, plaidCost: usd(totalPlaidCost) };

  const series = await db
    .select({
      day: sql<string>`to_char(date_trunc('day', ${activityEvents.createdAt} at time zone 'utc'), 'YYYY-MM-DD')`,
      llmCost: sql<string>`coalesce(sum(${activityEvents.costUsd}) filter (where ${activityEvents.kind} = 'llm'), 0)`,
      plaidCost: sql<string>`coalesce(sum(${activityEvents.costUsd}) filter (where ${activityEvents.kind} = 'plaid'), 0)`,
      events: sql<number>`count(*)::int`,
    })
    .from(activityEvents)
    .where(sql`${activityEvents.createdAt} >= ${since}`)
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  const bySource = await db
    .select({
      kind: activityEvents.kind,
      source: activityEvents.source,
      cost: sql<string>`sum(${activityEvents.costUsd})`,
      events: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${activityEvents.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${activityEvents.outputTokens}), 0)::int`,
    })
    .from(activityEvents)
    .where(sql`${activityEvents.createdAt} >= ${since}`)
    .groupBy(activityEvents.kind, activityEvents.source)
    .orderBy(sql`3 desc`);

  const byModel = await db
    .select({
      model: activityEvents.model,
      cost: sql<string>`sum(${activityEvents.costUsd})`,
      calls: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${activityEvents.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${activityEvents.outputTokens}), 0)::int`,
    })
    .from(activityEvents)
    .where(sql`${activityEvents.createdAt} >= ${since} and ${activityEvents.kind} = 'llm'`)
    .groupBy(activityEvents.model)
    .orderBy(sql`2 desc`);

  // Cost per tenant — the "cost per account" view. Deleted tenants show as null.
  // LLM cost + event count come from activity_events; Plaid cost is the computed
  // monthly subscription. Ranking is by llm + plaid, so it's sorted in TS (the
  // Plaid figure isn't in SQL) after merging in tenants that only have Plaid cost.
  const byTenantAgg = await db
    .select({
      tenantId: activityEvents.tenantId,
      tenantName: sql<string | null>`min(${tenants.name})`,
      email: sql<string | null>`(select min(u.email) from ${users} u where u.tenant_id = ${activityEvents.tenantId})`,
      llmCost: sql<string>`coalesce(sum(${activityEvents.costUsd}) filter (where ${activityEvents.kind} = 'llm'), 0)`,
      events: sql<number>`count(*)::int`,
    })
    .from(activityEvents)
    .leftJoin(tenants, eq(activityEvents.tenantId, tenants.id))
    .where(sql`${activityEvents.createdAt} >= ${since}`)
    .groupBy(activityEvents.tenantId);

  const byTenantMap = new Map(
    byTenantAgg.map((r) => [
      r.tenantId,
      { ...r, plaidCost: usd(r.tenantId ? (plaidCostMap.get(r.tenantId) ?? 0) : 0) },
    ]),
  );
  // Tenants billed by Plaid but with no LLM activity in the window still owe cost.
  const missingPlaidTenantIds = [...plaidCostMap.keys()].filter((tid) => !byTenantMap.has(tid));
  if (missingPlaidTenantIds.length > 0) {
    const extra = await db
      .select({
        tenantId: tenants.id,
        tenantName: tenants.name,
        email: sql<string | null>`(select min(u.email) from ${users} u where u.tenant_id = ${tenants.id})`,
      })
      .from(tenants)
      .where(inArray(tenants.id, missingPlaidTenantIds));
    for (const t of extra) {
      byTenantMap.set(t.tenantId, {
        tenantId: t.tenantId,
        tenantName: t.tenantName,
        email: t.email,
        llmCost: "0",
        events: 0,
        plaidCost: usd(plaidCostMap.get(t.tenantId) ?? 0),
      });
    }
  }
  const byTenant = [...byTenantMap.values()]
    .sort((a, b) => Number(b.llmCost) + Number(b.plaidCost) - (Number(a.llmCost) + Number(a.plaidCost)))
    .slice(0, 50);

  return c.json({ days, totals: totalsRow, series, bySource, byModel, byTenant });
});

// ── Tenant detail (drawer) ───────────────────────────────────────────────────
adminRoutes.get("/tenants/:tenantId/detail", async (c) => {
  const session = c.get("session");
  const tenantId = c.req.param("tenantId");
  if (!UUID_RE.test(tenantId)) return c.json({ error: "Tenant not found" }, 404);
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant) return c.json({ error: "Tenant not found" }, 404);

  const tenantUsers = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      isAdmin: users.isAdmin,
      isDemo: users.isDemo,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
      // Email edits are blocked for WorkOS-linked identities (matched by email
      // fallback at login — a local change would fork a duplicate user).
      hasWorkosIdentity: sql<boolean>`${users.workosUserId} is not null`,
    })
    .from(users)
    .where(eq(users.tenantId, tenantId));

  const items = await db
    // isManual mirrors the exact test syncItem uses to skip an item. A manual
    // entry has no Plaid connection behind it, so offering to replay one would
    // be a button that silently does nothing.
    .select({
      id: plaidItems.id,
      institutionName: plaidItems.institutionName,
      status: plaidItems.status,
      lastSyncedAt: plaidItems.lastSyncedAt,
      isManual: sql<boolean>`${plaidItems.accessToken} like 'manual-%'`,
    })
    .from(plaidItems)
    .where(eq(plaidItems.tenantId, tenantId));

  const accts = await db
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      subtype: accounts.subtype,
      frozen: accounts.frozen,
      balance: sql<string | null>`(select bs.balance from ${balanceSnapshots} bs where bs.account_id = ${accounts.id} order by bs.snapshot_at desc limit 1)`,
    })
    .from(accounts)
    .where(eq(accounts.tenantId, tenantId));

  const recentActivity = await db
    .select({ kind: activityEvents.kind, source: activityEvents.source, model: activityEvents.model, costUsd: activityEvents.costUsd, createdAt: activityEvents.createdAt })
    .from(activityEvents)
    .where(eq(activityEvents.tenantId, tenantId))
    .orderBy(desc(activityEvents.createdAt))
    .limit(20);

  const [llmSpend30d] = await db
    .select({
      llmCost: sql<string>`coalesce(sum(${activityEvents.costUsd}) filter (where ${activityEvents.kind} = 'llm'), 0)`,
    })
    .from(activityEvents)
    .where(sql`${activityEvents.tenantId} = ${tenantId} and ${activityEvents.createdAt} >= now() - interval '30 days'`);
  // Plaid cost is the tenant's computed monthly per-item/product subscription
  // (see lib/plaid-pricing.ts), not the fabricated per-event cost.
  const spend30d = {
    llmCost: llmSpend30d.llmCost,
    plaidCost: usd((await plaidCostByTenant(tenantId)).get(tenantId) ?? 0),
  };

  // Same plan classification as the list page, so the chips can't disagree.
  const planSource = classifyPlanSource({
    plan: tenant.plan,
    compedUntil: tenant.compedUntil,
    hasDemoUser: tenantUsers.some((u) => u.isDemo),
  });

  // Deep-link into the Stripe dashboard; null when Stripe isn't configured or
  // the tenant never started checkout.
  const stripe =
    tenant.stripeCustomerId && env.STRIPE_SECRET_KEY
      ? {
          customerId: tenant.stripeCustomerId,
          subscriptionId: tenant.stripeSubscriptionId,
          dashboardUrl: env.STRIPE_SECRET_KEY.startsWith("sk_test_")
            ? "https://dashboard.stripe.com/test"
            : "https://dashboard.stripe.com",
        }
      : null;

  return c.json({
    tenant: { id: tenant.id, name: tenant.name, plan: tenant.plan, planSource, compedUntil: tenant.compedUntil, disabledAt: tenant.disabledAt, createdAt: tenant.createdAt },
    isSelf: tenantId === session.tenantId,
    stripe,
    authMode: authMode(),
    users: tenantUsers,
    plaidItems: items,
    accounts: accts,
    recentActivity,
    spend30d,
  });
});

// ── Delete tenant (destructive; cascades all data) ──────────────────────────
adminRoutes.delete("/tenants/:tenantId", async (c) => {
  const session = c.get("session");
  const tenantId = c.req.param("tenantId");
  if (!UUID_RE.test(tenantId)) return c.json({ error: "Tenant not found" }, 404);

  if (tenantId === session.tenantId) {
    return c.json({ error: "You cannot delete your own tenant" }, 400);
  }
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant) return c.json({ error: "Tenant not found" }, 404);

  // Refuse to delete operators — clear the admin flag first if truly intended.
  const adminUser = await db.query.users.findFirst({
    where: sql`${users.tenantId} = ${tenantId} and ${users.isAdmin} = true`,
    columns: { id: true },
  });
  if (adminUser) {
    return c.json({ error: "Tenant has an admin user and cannot be deleted." }, 400);
  }

  // Cascades users/accounts/etc. activity_events keep their rows (tenant_id
  // SET NULL) so spend history survives.
  await db.delete(tenants).where(eq(tenants.id, tenantId));
  return c.json({ ok: true, deleted: tenantId });
});
