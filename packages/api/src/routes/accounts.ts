import { Hono } from "hono";
import { eq, desc, and, accounts, balanceSnapshots, plaidItems, parsePropertyMetadata } from "@lasagna/core";
import { db } from "../lib/db.js";
import { type AuthEnv } from "../middleware/auth.js";
import { fetchAccountsWithBalances } from "../lib/account-balances.js";
import { resolveDebtAccounts, payoffStanding, needsRateReason, type DebtAccount } from "../lib/debt-accounts.js";
import { computeAccountFacts, debtFactsFrom } from "../lib/facts.js";
import { readSystemPlan } from "../lib/financial-plan-store.js";
import { highInterestExtra } from "../lib/financial-plan.js";
import { netWorthHistory, validTimeZone } from "../lib/net-worth-history.js";
import { kickOffValueEstimate, advanceValueEstimate } from "../lib/value-estimate.js";
import { pollRealEstateValue } from "../services/fetchRealEstateValues.js";
import {
  applyAccountPatch, applyLoanDetails, applyPropertyDetails, parseAccountPatch, parseLoanDetails, parsePropertyDetails,
  refusalBody, NOT_A_PROPERTY_ERROR,
} from "../lib/edits/accounts.js";

import { rowSuggestions } from "./suggestions.js";

export const accountRoutes = new Hono<AuthEnv>();

// List all accounts for the tenant
accountRoutes.get("/", async (c) => {
  const session = c.get("session");

  const [result, suggestions] = await Promise.all([
    db.query.accounts.findMany({ where: eq(accounts.tenantId, session.tenantId) }),
    rowSuggestions(session.tenantId, "accounts"),
  ]);

  return c.json({ accounts: result.map((a) => ({ ...a, suggestion: suggestions.get(a.id) ?? null })) });
});

// Get latest balances for all accounts
accountRoutes.get("/balances", async (c) => {
  const session = c.get("session");

  const accts = await db.query.accounts.findMany({
    where: eq(accounts.tenantId, session.tenantId),
  });

  // Institution per account (for brand icons client-side). One query for the
  // tenant's items, mapped by id — avoids an N+1 join.
  const items = await db.query.plaidItems.findMany({
    where: eq(plaidItems.tenantId, session.tenantId),
    columns: { id: true, institutionId: true, institutionName: true },
  });
  const itemById = new Map(items.map((i) => [i.id, i]));
  const suggestions = await rowSuggestions(session.tenantId, "accounts");

  const balances = await Promise.all(
    accts.map(async (acct) => {
      const latest = await db.query.balanceSnapshots.findFirst({
        where: eq(balanceSnapshots.accountId, acct.id),
        orderBy: [desc(balanceSnapshots.snapshotAt)],
      });
      const rawBalance = latest?.balance ? parseFloat(latest.balance) : null;
      const item = acct.plaidItemId ? itemById.get(acct.plaidItemId) : undefined;
      return {
        accountId: acct.id,
        name: acct.name,
        type: acct.type,
        subtype: acct.subtype,
        mask: acct.mask,
        institutionId: item?.institutionId ?? null,
        institutionName: item?.institutionName ?? null,
        balance: latest?.balance ?? null,
        effectiveBalance:
          rawBalance == null ? null : acct.invertBalance ? -rawBalance : rawBalance,
        available: latest?.available ?? null,
        currency: latest?.isoCurrencyCode ?? "USD",
        asOf: latest?.snapshotAt ?? null,
        excludeFromNetWorth: acct.excludeFromNetWorth,
        excludeTransactions: acct.excludeTransactions,
        invertBalance: acct.invertBalance,
        propertyAccountId: acct.propertyAccountId ?? null,
        suggestion: suggestions.get(acct.id) ?? null,
      };
    }),
  );

  return c.json({ balances });
});

// Get net worth history (aggregated across all accounts by date)
// Must be before /:id/history to avoid matching "net-worth" as an :id
accountRoutes.get("/net-worth/history", async (c) => {
  const session = c.get("session");
  // The caller's zone decides which calendar day a snapshot belongs to.
  // Missing or unknown: UTC days, as before.
  const history = await netWorthHistory(session.tenantId, validTimeZone(c.req.query("tz")));
  return c.json({ history });
});

// Get debt details for all credit/loan accounts
/**
 * Monthly interest across debts in the payoff plan. A card paid in full each
 * month accrues none: its balance is this month's spending, cleared by the due
 * date, so counting interest on it overstates what the person actually pays. A
 * card off the plan (no rate, or the check could not tell it carries a
 * balance) is left out too: its interest would be a guess.
 */
export function debtsMonthlyInterest(debts: DebtAccount[]): number {
  return debts.reduce((sum, d) => {
    if (d.apr == null || payoffStanding(d) !== "payoff") return sum;
    return sum + d.balance * (d.apr / 100 / 12);
  }, 0);
}

accountRoutes.get("/debts", async (c) => {
  const session = c.get("session");

  const [debtAccounts, accountFacts, plan] = await Promise.all([
    resolveDebtAccounts(session.tenantId),
    computeAccountFacts(session.tenantId),
    // A plan that cannot be read costs the page only the plan's suggestion.
    readSystemPlan(session.tenantId).catch((e: unknown) => {
      console.error(`[Debts] Could not read the plan for ${session.tenantId}:`, e instanceof Error ? e.message : e);
      return null;
    }),
  ]);

  const propertyRows = await db.query.accounts.findMany({
    where: and(eq(accounts.tenantId, session.tenantId), eq(accounts.type, "real_estate")),
    columns: { id: true, name: true },
  });
  const propertyById = new Map(propertyRows.map((p) => [p.id, p]));

  const debts = debtAccounts.map((d) => {
    const planRole = payoffStanding(d);
    return {
      id: d.id,
      name: d.name,
      mask: d.mask,
      type: d.type,
      subtype: d.subtype,
      property: d.propertyAccountId ? (propertyById.get(d.propertyAccountId) ?? null) : null,
      balance: d.balance,
      interestRate: d.apr,
      termMonths: d.termMonths,
      originationDate: d.originationDate,
      minimumPayment: d.minimumPayment,
      payoffDate: d.payoffDate,
      // Where this debt sits in a payoff plan, from the same classifier the
      // journey reads. "needs-rate" is a card with no rate and no payment
      // history: off the payoff plan until the user adds the rate.
      planRole,
      // Why a needs-rate debt is off the plan: no rate on file, or the card
      // check could not tell whether it carries a balance. Null on every other
      // debt. Additive: older clients ignore it and read planRole as before.
      needsRateReason: needsRateReason(d),
      // A card cleared in full each month. The balance is real and still owed, so
      // it stays on the page, but it is this month's spending rather than a debt
      // to pay down: no interest counted, no payoff framing.
      paidInFull: planRole === "clears-monthly",
      // The user's own designation (distinct from paidInFull, which is also true
      // when the bank's statement data says so). Drives the toggle's state.
      paidInFullMonthly: d.paidInFullMonthly,
      // The user's own "I carry a balance on this card". With paidInFullMonthly,
      // the card details form's two-way answer, so the form opens on it.
      // Additive: older clients ignore it.
      carriesBalanceByUser: d.carryByUser ?? false,
      liabilitySource: d.liabilitySource,
      liabilityLastSyncedAt: d.liabilityLastSyncedAt,
      lastUpdated: d.lastUpdated,
    };
  });

  const monthlyInterest = debtsMonthlyInterest(debtAccounts);

  return c.json({
    debts,
    // The same totalDebt Home states, and the narrower figure the page's
    // hero shows. Both from facts, so no page re-adds the balances.
    ...debtFactsFrom(accountFacts.netWorth.debt, debtAccounts),
    monthlyInterest: Math.round(monthlyInterest * 100) / 100,
    // What the system plan puts on high-interest debt above the minimums.
    // Null with no plan, or a plan that puts nothing there: the page then
    // seeds its own suggestion, as before.
    suggestedExtra: plan ? highInterestExtra(plan) : null,
  });
});

// Get balance history for a single account
accountRoutes.get("/:id/history", async (c) => {
  const session = c.get("session");
  const accountId = c.req.param("id");

  const acct = await db.query.accounts.findFirst({
    where: eq(accounts.id, accountId),
  });
  if (!acct || acct.tenantId !== session.tenantId) {
    return c.json({ error: "Account not found" }, 404);
  }

  const snapshots = await db.query.balanceSnapshots.findMany({
    where: eq(balanceSnapshots.accountId, accountId),
    orderBy: [desc(balanceSnapshots.snapshotAt)],
  });

  return c.json({ account: acct, snapshots });
});

// Poll the async value estimate for a property account. Tenant-scoped to the
// caller's own account. Reads the stored snapshot id and does one provider
// poll; when a value has landed it records a balance snapshot (source
// "estimate") and updates the displayed value, once. Returns { status, value? }.
accountRoutes.get("/:id/value-estimate", async (c) => {
  const session = c.get("session");
  const accountId = c.req.param("id");

  const acct = await db.query.accounts.findFirst({
    where: eq(accounts.id, accountId),
  });
  if (!acct || acct.tenantId !== session.tenantId) {
    return c.json({ error: "Account not found" }, 404);
  }

  const meta = parsePropertyMetadata(acct.metadata ?? null);
  if (!meta?.valueEstimate) {
    // No job was ever kicked off (no address, or provider unconfigured).
    return c.json({ status: "none" });
  }

  const result = await advanceValueEstimate(
    { id: acct.id, tenantId: acct.tenantId, metadata: acct.metadata ?? null },
    pollRealEstateValue,
  );
  return c.json(result);
});

// Manual loan details override
accountRoutes.patch("/:id/loan-details", async (c) => {
  const session = c.get("session");
  const accountId = c.req.param("id");

  // Tenant isolation — 404 (not 403) to avoid account enumeration
  const acct = await db.query.accounts.findFirst({
    where: eq(accounts.id, accountId),
  });
  if (!acct || acct.tenantId !== session.tenantId) {
    return c.json({ error: "Account not found" }, 404);
  }

  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = parseLoanDetails(raw);
  if ("error" in parsed) return c.json(refusalBody(parsed), 400);

  const metadata = await applyLoanDetails(acct, parsed.data);

  return c.json({ metadata });
});

// Manual property details (real_estate accounts). Merge-only — never
// replaces the whole metadata blob, so unknown keys survive. null clears.
accountRoutes.patch("/:id/property-details", async (c) => {
  const session = c.get("session");
  const accountId = c.req.param("id");

  const acct = await db.query.accounts.findFirst({
    where: eq(accounts.id, accountId),
  });
  if (!acct || acct.tenantId !== session.tenantId) {
    return c.json({ error: "Account not found" }, 404);
  }
  if (acct.type !== "real_estate") {
    return c.json({ error: NOT_A_PROPERTY_ERROR }, 400);
  }

  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = parsePropertyDetails(raw);
  if ("error" in parsed) return c.json(refusalBody(parsed), 400);

  const { existing, metadata, metaStr, fields, ownValue, switchingToOwn, switchingToMarket } =
    await applyPropertyDetails(acct, parsed.data);

  // "own" with a value → record it as the displayed balance (a manual snapshot),
  // same as a manual value update. The override flag above keeps the estimate
  // from clobbering it.
  if (switchingToOwn && ownValue !== undefined) {
    await db.insert(balanceSnapshots).values({
      accountId,
      tenantId: session.tenantId,
      balance: String(ownValue),
      isoCurrencyCode: "USD",
      snapshotAt: new Date(),
    });
  }

  // (Re)kick an async value estimate when the address changed, or when switching
  // back to the market estimate. Compares against the prior stored address so
  // re-saving the same address doesn't needlessly restart the job.
  // Best-effort — never blocks the PATCH. Skip entirely while an override is set.
  const newAddress = typeof metadata.address === "string" ? metadata.address : "";
  const prevAddress = typeof existing.address === "string" ? existing.address : "";
  const addressChanged = "address" in fields && newAddress.trim() !== prevAddress.trim();
  if (!switchingToOwn && newAddress.trim() && (addressChanged || switchingToMarket)) {
    await kickOffValueEstimate(accountId, metaStr, newAddress);
  }
  return c.json({ metadata });
});

// Update account settings — classification and per-account overrides.
// Works for both Plaid and manual accounts; type/subtype reclassification
// sticks across syncs (sync only sets type/subtype on first insert).
accountRoutes.patch("/:id", async (c) => {
  const session = c.get("session");
  const accountId = c.req.param("id");

  const acct = await db.query.accounts.findFirst({
    where: eq(accounts.id, accountId),
  });
  if (!acct || acct.tenantId !== session.tenantId) {
    return c.json({ error: "Account not found" }, 404);
  }

  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = await parseAccountPatch(session.tenantId, acct, raw);
  if ("error" in parsed) return c.json(refusalBody(parsed), 400);
  const { changes } = parsed;
  // `carriesBalance: false` on a card with no answer of theirs changes nothing.
  if (Object.keys(changes).length === 0) return c.json({ ok: true, account: acct });

  const updated = await applyAccountPatch(accountId, changes);

  return c.json({ ok: true, account: updated });
});
