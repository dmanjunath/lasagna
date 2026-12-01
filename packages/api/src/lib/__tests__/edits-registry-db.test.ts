/**
 * The field registry for suggestions (spec §5.1, §5.2): its keys are exactly
 * the whitelist, `parse` refuses what the edit routes refuse, `read` is
 * tenant-scoped, and `apply` writes through the routes' own code, so an apply
 * of a value read earlier restores it (undo).
 *
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test edits-registry-db
 * Self-skips when the DB is unreachable. Two throwaway tenants, synthetic rows only.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  eq, inArray, tenants, users, plaidItems, accounts, categories, categoryGroups, transactions, goals, securities, holdings,
} from "@lasagna/core";
import { db } from "../db.js";
import { EDIT_REGISTRY, editFor } from "../edits/registry.js";

let dbAvailable = false;
let tenantId = "";
let otherTenantId = "";
const ids = {
  user: "", otherUser: "",
  card: "", loan: "", mortgage: "", house: "", checking: "", otherHouse: "",
  shopGroup: "", rentalGroup: "", shop: "", repairs: "", disabled: "",
  t1: "", t2: "", goal: "", holding: "", brokerage: "",
};

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "edits-registry.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    const [o] = await db.insert(tenants).values({ name: "edits-registry-other.test" }).returning({ id: tenants.id });
    otherTenantId = o.id;

    ids.user = (await db.insert(users).values({ tenantId, email: `edits-${tenantId}@example.test`, role: "owner" } as never).returning({ id: users.id }))[0].id;
    ids.otherUser = (await db.insert(users).values({ tenantId: otherTenantId, email: `edits-${otherTenantId}@example.test`, role: "owner" } as never).returning({ id: users.id }))[0].id;

    const item = async (tid: string) =>
      (await db.insert(plaidItems).values({ tenantId: tid, accessToken: "test-not-a-real-token" }).returning({ id: plaidItems.id }))[0].id;
    const itemA = await item(tenantId);
    const itemB = await item(otherTenantId);
    const account = async (tid: string, plaidItemId: string, extra: Partial<typeof accounts.$inferInsert> & { name: string; type: typeof accounts.$inferInsert["type"] }) =>
      (await db.insert(accounts).values({ tenantId: tid, plaidItemId, plaidAccountId: `acct-${Math.random()}`, ...extra }).returning({ id: accounts.id }))[0].id;
    ids.card = await account(tenantId, itemA, { name: "Card", type: "credit", subtype: "credit card", apr: "19.9900" });
    ids.loan = await account(tenantId, itemA, { name: "Car loan", type: "loan", subtype: "auto" });
    ids.mortgage = await account(tenantId, itemA, { name: "Home loan", type: "loan", subtype: "mortgage" });
    ids.house = await account(tenantId, itemA, {
      name: "House", type: "real_estate", metadata: JSON.stringify({ address: "1 Test Street", monthlyRent: 1800 }),
    });
    ids.checking = await account(tenantId, itemA, { name: "Checking", type: "depository", subtype: "checking" });
    ids.otherHouse = await account(otherTenantId, itemB, { name: "Other house", type: "real_estate" });

    ids.shopGroup = (await db.insert(categoryGroups).values({ tenantId, name: "Shopping (edits.test)", type: "expense" }).returning({ id: categoryGroups.id }))[0].id;
    ids.rentalGroup = (await db.insert(categoryGroups).values({ tenantId, name: "Rental (edits.test)", type: "expense" }).returning({ id: categoryGroups.id }))[0].id;
    const cat = async (name: string, extra: Partial<typeof categories.$inferInsert> = {}) =>
      (await db.insert(categories).values({ tenantId, groupId: ids.shopGroup, name, ...extra }).returning({ id: categories.id }))[0].id;
    ids.shop = await cat("Shopping");
    ids.repairs = await cat("Repairs");
    ids.disabled = await cat("Old category", { disabledAt: new Date() });

    const txn = async (name: string) =>
      (await db.insert(transactions).values({
        tenantId, accountId: ids.card, date: new Date(), name, amount: "120.00", categoryId: ids.shop, source: "seed",
      } as typeof transactions.$inferInsert).returning({ id: transactions.id }))[0].id;
    ids.t1 = await txn("PAYMENT 0001");
    ids.t2 = await txn("PAYMENT 0002");
    await db.update(transactions).set({ linkedTransactionId: ids.t2 }).where(eq(transactions.id, ids.t1));
    await db.update(transactions).set({ linkedTransactionId: ids.t1 }).where(eq(transactions.id, ids.t2));

    ids.goal = (await db.insert(goals).values({ tenantId, name: "Rainy day", targetAmount: "10000" }).returning({ id: goals.id }))[0].id;
    ids.brokerage = await account(tenantId, itemA, { name: "Brokerage", type: "investment", subtype: "brokerage" });
    const [sec] = await db.insert(securities).values({ plaidSecurityId: `edits-test-${tenantId}`, name: "Synthetic Realty Index Fund", tickerSymbol: "ZZRLT", type: "etf" }).returning({ id: securities.id });
    ids.holding = (await db.insert(holdings).values({ tenantId, accountId: ids.brokerage, securityId: sec!.id, quantity: "10", institutionValue: "1000" }).returning({ id: holdings.id }))[0].id;
    dbAvailable = true;
  } catch (e) {
    console.warn("edits-registry-db setup failed:", e);
  }
});

afterAll(async () => {
  const both = [tenantId, otherTenantId].filter(Boolean);
  if (both.length) await db.delete(tenants).where(inArray(tenants.id, both)).catch(() => {});
  if (tenantId) await db.delete(securities).where(eq(securities.plaidSecurityId, `edits-test-${tenantId}`)).catch(() => {});
});

const edit = (key: string) => {
  const e = EDIT_REGISTRY.get(key);
  if (!e) throw new Error(`no registry entry ${key}`);
  return e;
};
const readOne = async (key: string, id: string) => (await edit(key).read(tenantId, [id])).get(id);
const parseError = async (key: string, value: unknown, id: string) => {
  const r = await edit(key).parse(tenantId, value, [id]);
  return "error" in r ? r.error : null;
};

describe("the field registry", () => {
  it("has exactly the whitelist's keys", () => {
    expect([...EDIT_REGISTRY.keys()].sort()).toEqual([
      "transaction.category", "transaction.excluded",
      "account.excludeFromNetWorth", "account.excludeTransactions", "account.paidInFullMonthly",
      "account.carriesBalance", "account.propertyAccountId", "account.subtype",
      "debt.interestRatePercentage", "debt.minimumPaymentAmount",
      "property.monthlyRent", "property.annualInsurance", "property.annualMaintenance",
      "category.groupId", "category_group.type",
      "goal.targetAmount", "goal.deadline", "goal.monthlyContribution",
      "profile.workplaceContributionPercent", "profile.employerMatchRatePct", "profile.employerMatchLimitPct",
      "holding.assetClass",
    ].sort());
    for (const [key, e] of EDIT_REGISTRY) expect(`${e.entity}.${e.field}`).toBe(key);
    expect(editFor("debt", "interestRatePercentage")?.surface).toBe("accounts");
    expect(editFor("category_group", "type")?.surface).toBe("categories");
    expect(editFor("transaction", "notes")).toBeNull();
    expect(editFor("rule", "create")).toBeNull();
  });

  it("parse refuses what the routes refuse", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect(await parseError("transaction.category", ids.disabled, ids.t1)).toBe("Category is disabled");
    expect(await parseError("transaction.category", ids.repairs, ids.t1)).toBeNull();
    expect(await parseError("account.propertyAccountId", ids.otherHouse, ids.mortgage))
      .toBe("Linked account must be an existing property (real_estate) account");
    expect(await parseError("account.propertyAccountId", ids.house, ids.checking))
      .toBe("Only debt accounts (credit/loan) can be linked to a property");
    expect(await parseError("profile.workplaceContributionPercent", 101, ids.user))
      .toBe("Your contribution must be between 0 and 100% of your pay.");
    expect(await parseError("profile.employerMatchLimitPct", 150, ids.user))
      .toBe("The match limit must be between 0 and 100% of your pay.");
    expect(await parseError("debt.interestRatePercentage", 120, ids.card)).toBe("Invalid request");
    expect(await parseError("account.carriesBalance", true, ids.loan))
      .toBe("Only a credit card can carry a balance from month to month");
    expect(await parseError("debt.minimumPaymentAmount", 900, ids.mortgage)).not.toBeNull();
    expect(await parseError("debt.minimumPaymentAmount", 150, ids.loan)).toBeNull();
    expect(await parseError("property.monthlyRent", -5, ids.house)).toBe("Invalid request");
    expect(await parseError("property.monthlyRent", 2000, ids.card))
      .toBe("Property details only apply to real_estate accounts");
    // Another tenant's row is not found.
    expect(await parseError("account.excludeFromNetWorth", true, ids.otherHouse)).toBe("Account not found");
    expect(await parseError("profile.workplaceContributionPercent", 5, ids.otherUser)).not.toBeNull();
    // The route's normalisation: a contribution of zero or less is no contribution.
    expect(await edit("goal.monthlyContribution").parse(tenantId, 0, [ids.goal])).toEqual({ ok: null });
  });

  it("read returns the current value and omits another tenant's ids", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const flags = await edit("account.excludeFromNetWorth").read(tenantId, [ids.checking, ids.otherHouse]);
    expect([...flags.entries()]).toEqual([[ids.checking, false]]);
    const rent = await edit("property.monthlyRent").read(tenantId, [ids.house, ids.otherHouse, ids.card]);
    expect([...rent.entries()]).toEqual([[ids.house, 1800]]);
    expect(await readOne("debt.interestRatePercentage", ids.card)).toBe(19.99);
    expect((await edit("debt.interestRatePercentage").read(tenantId, [ids.checking])).size).toBe(0);
    expect(await readOne("transaction.category", ids.t1)).toBe(ids.shop);
    expect((await edit("profile.employerMatchRatePct").read(tenantId, [ids.user, ids.otherUser])).has(ids.otherUser)).toBe(false);
  });

  // Each row: the subject, the new value. Apply, read it back, then apply the
  // value read before and read that back (undo). In order: later rows start
  // from what earlier ones left.
  const cases: Array<[string, () => string, unknown]> = [
    ["transaction.category", () => ids.t1, "repairs"],
    ["transaction.excluded", () => ids.t1, true],
    ["account.excludeFromNetWorth", () => ids.checking, true],
    ["account.excludeTransactions", () => ids.checking, true],
    ["account.paidInFullMonthly", () => ids.card, true],
    ["account.carriesBalance", () => ids.card, true],
    ["account.propertyAccountId", () => ids.mortgage, "house"],
    ["account.subtype", () => ids.checking, "savings"],
    ["debt.interestRatePercentage", () => ids.card, 22.5],
    ["debt.interestRatePercentage", () => ids.loan, 6.25],
    ["debt.minimumPaymentAmount", () => ids.loan, 150],
    ["debt.minimumPaymentAmount", () => ids.card, 35],
    ["property.monthlyRent", () => ids.house, 2100],
    ["property.annualInsurance", () => ids.house, 1200],
    ["property.annualMaintenance", () => ids.house, 3000],
    ["category.groupId", () => ids.repairs, "rentalGroup"],
    ["category_group.type", () => ids.rentalGroup, "income"],
    ["goal.targetAmount", () => ids.goal, 12000],
    ["goal.deadline", () => ids.goal, "2030-06-30"],
    ["goal.monthlyContribution", () => ids.goal, 250],
    ["profile.workplaceContributionPercent", () => ids.user, 6],
    ["profile.employerMatchRatePct", () => ids.user, 50],
    ["profile.employerMatchLimitPct", () => ids.user, 6],
  ];

  it.each(cases)("%s: apply then read gives the new value, and the old value restores it", async (key, subject, raw) => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const id = subject();
    const value = typeof raw === "string" && raw in ids ? ids[raw as keyof typeof ids] : raw;
    const before = await readOne(key, id);
    expect(before).not.toEqual(value);
    const parsed = await edit(key).parse(tenantId, value, [id]);
    expect(parsed).toEqual({ ok: value });
    await edit(key).apply(tenantId, [id], value);
    expect(await readOne(key, id)).toEqual(value);
    await edit(key).apply(tenantId, [id], before);
    expect(await readOne(key, id)).toEqual(before);
  });

  it("transaction.category sets the source to manual and frees the transfer partner", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const row = (id: string) => db.query.transactions.findFirst({ where: eq(transactions.id, id) });
    // The undo run above already moved t1 and back. Re-link and do it once more.
    await db.update(transactions).set({ linkedTransactionId: ids.t2, categorySource: "auto" }).where(eq(transactions.id, ids.t1));
    await db.update(transactions).set({ linkedTransactionId: ids.t1 }).where(eq(transactions.id, ids.t2));
    await edit("transaction.category").apply(tenantId, [ids.t1], ids.repairs);
    const [t1, t2] = [await row(ids.t1), await row(ids.t2)];
    expect(t1?.categorySource).toBe("manual");
    expect(t1?.linkedTransactionId).toBeNull();
    expect(t2?.linkedTransactionId).toBeNull();
    expect(t2?.categoryId).toBe(ids.shop);
  });

  it("debt APR on a card keeps the purchase APR and the apr column in step", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await edit("debt.interestRatePercentage").apply(tenantId, [ids.card], 24);
    const acct = await db.query.accounts.findFirst({ where: eq(accounts.id, ids.card) });
    expect(parseFloat(acct?.apr ?? "")).toBe(24);
    expect(JSON.parse(acct?.metadata ?? "{}").aprs).toEqual([{ aprType: "purchase_apr", aprPercentage: 24 }]);
  });

  it("holding.assetClass reads, refuses an unknown class, applies and undoes", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect(editFor("holding", "assetClass")?.surface).toBe("portfolio");
    expect(await readOne("holding.assetClass", ids.holding)).toBeNull();
    expect(await parseError("holding.assetClass", "Real estate", ids.holding)).toMatch(/assetClass must be one of/);
    expect(await parseError("holding.assetClass", "REITs", ids.goal)).toBe("Holding not found");
    await edit("holding.assetClass").apply(tenantId, [ids.holding], "REITs");
    expect(await readOne("holding.assetClass", ids.holding)).toBe("REITs");
    await edit("holding.assetClass").apply(tenantId, [ids.holding], null);
    expect(await readOne("holding.assetClass", ids.holding)).toBeNull();
  });

  it("apply refuses another tenant's ids", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await expect(edit("account.excludeFromNetWorth").apply(tenantId, [ids.otherHouse], true)).rejects.toThrow();
    const other = await db.query.accounts.findFirst({ where: eq(accounts.id, ids.otherHouse) });
    expect(other?.excludeFromNetWorth).toBe(false);
  });
});
