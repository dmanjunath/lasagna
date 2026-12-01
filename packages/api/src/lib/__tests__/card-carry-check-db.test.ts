/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test card-carry-check-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 *
 * All data lives in a throwaway tenant this file creates in beforeAll and
 * deletes in afterAll. The model is mocked: no call leaves the process.
 *
 * The tests run in file order and share state on purpose: each one starts from
 * the card the previous one left (never checked, then checked, then the user's
 * answer). Do not reorder them or run one alone with .only.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

const llmGenerateObject = vi.fn();
vi.mock("../llm.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm.js")>()),
  llmGenerateObject: (...args: unknown[]) => llmGenerateObject(...args),
}));
vi.mock("../../agent/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../agent/index.js")>()),
  getModel: () => ({}) as never,
}));

import { Hono } from "hono";
import { eq, tenants, plaidItems, accounts, balanceSnapshots, categories, categoryGroups, transactions } from "@lasagna/core";
import { db } from "../db.js";
import { runCardChecks } from "../card-carry-check.js";
import type { AuthEnv } from "../../middleware/auth.js";
import { accountRoutes } from "../../routes/accounts.js";

let tenantId: string | null = null;
let checkedCard = "";
let flaggedCard = "";
let loanAccount = "";
let dbAvailable = false;

const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "card-carry.test" }).returning({ id: tenants.id });
    const tid = t.id;
    tenantId = tid;
    const [item] = await db
      .insert(plaidItems)
      .values({ tenantId: tid, accessToken: "test-not-a-real-token" })
      .returning({ id: plaidItems.id });
    const account = async (plaidAccountId: string, extra: Partial<typeof accounts.$inferInsert> = {}) =>
      (
        await db
          .insert(accounts)
          .values({ tenantId: tid, plaidItemId: item.id, plaidAccountId, name: "Card", type: "credit", ...extra })
          .returning({ id: accounts.id })
      )[0].id;
    // A rate on file and no statement data: the check decides it.
    checkedCard = await account(`cc-checked-${tid}`, { apr: "19.9900" });
    // The user says it clears: never worth a model call.
    flaggedCard = await account(`cc-flagged-${tid}`, { paidInFullMonthly: true });
    // No transactions at all: nothing to read, no call.
    const quietCard = await account(`cc-quiet-${tid}`);
    // Not a card: the carry answer does not apply.
    loanAccount = await account(`loan-${tid}`, { type: "loan", name: "Loan" });
    await db.insert(balanceSnapshots).values(
      [checkedCard, flaggedCard, quietCard].map((accountId) => ({ tenantId: tid, accountId, balance: "640", snapshotAt: new Date() })),
    );

    const [xferGroup] = await db.insert(categoryGroups).values({ tenantId: tid, name: "Transfers (carry.test)", type: "transfer" }).returning({ id: categoryGroups.id });
    const [spendGroup] = await db.insert(categoryGroups).values({ tenantId: tid, name: "Shopping (carry.test)", type: "expense" }).returning({ id: categoryGroups.id });
    const [xfer] = await db.insert(categories).values({ tenantId: tid, groupId: xferGroup.id, name: "Transfer", systemKey: "transfer" }).returning({ id: categories.id });
    const [shop] = await db.insert(categories).values({ tenantId: tid, groupId: spendGroup.id, name: "Shopping", systemKey: "shopping" }).returning({ id: categories.id });

    const row = (accountId: string, days: number, name: string, amount: string, categoryId: string) =>
      ({ tenantId: tid, accountId, date: daysAgo(days), name, amount, categoryId, source: "seed" }) as typeof transactions.$inferInsert;
    await db.insert(transactions).values([
      row(checkedCard, 70, "GROCERY 0001", "300.00", shop.id),
      row(checkedCard, 50, "AUTOPAY PAYMENT", "-300.00", xfer.id),
      row(checkedCard, 40, "GROCERY 0002", "340.00", shop.id),
      row(checkedCard, 20, "AUTOPAY PAYMENT", "-340.00", xfer.id),
      row(flaggedCard, 30, "GROCERY 0003", "100.00", shop.id),
    ]);
    dbAvailable = true;
  } catch {
    dbAvailable = false;
  }
});

afterAll(async () => {
  if (tenantId) await db.delete(tenants).where(eq(tenants.id, tenantId));
});

beforeEach(() => {
  llmGenerateObject.mockReset();
});

function app() {
  const a = new Hono<AuthEnv>();
  a.use("*", async (c, next) => {
    c.set("session", { userId: "user-1", tenantId: tenantId!, role: "owner", isDemo: false, isAdmin: false });
    await next();
  });
  a.route("/accounts", accountRoutes);
  return a;
}

const stored = async (id: string) =>
  db.query.accounts.findFirst({
    where: eq(accounts.id, id),
    columns: { carryStatus: true, carryReason: true, carryCheckedAt: true },
  });

describe("runCardChecks", () => {
  it("stores nothing when the call fails, so the card is retried next run", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    llmGenerateObject.mockRejectedValue(new Error("model down"));
    expect(await runCardChecks(tenantId!)).toBe(0);
    expect((await stored(checkedCard))?.carryStatus).toBeNull();
  });

  it("checks only the card that is due and has activity, and stores the answer", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    llmGenerateObject.mockResolvedValue({ object: { status: "not-sure", reason: "Too little history to tell." } });
    expect(await runCardChecks(tenantId!)).toBe(1);
    expect(llmGenerateObject).toHaveBeenCalledTimes(1);
    const row = await stored(checkedCard);
    expect(row?.carryStatus).toBe("not-sure");
    expect(row?.carryReason).toBe("Too little history to tell.");
    expect(row?.carryCheckedAt).toBeInstanceOf(Date);
    expect((await stored(flaggedCard))?.carryStatus).toBeNull();
  });

  it("does not ask again inside 30 days with no new payment", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    expect(await runCardChecks(tenantId!)).toBe(0);
    expect(llmGenerateObject).not.toHaveBeenCalled();
  });

  it("puts the card off the plan on /debts, with the reason, despite its rate", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    // Its own starting state (the check's "not sure"), not whatever the tests before it left:
    // under the full parallel run this one failed once and never again, and an order-free
    // test cannot fail that way.
    await db
      .update(accounts)
      .set({ carryStatus: "not-sure", carryReason: "Too little history to tell.", carryCheckedAt: new Date(), paidInFullMonthly: false })
      .where(eq(accounts.id, checkedCard));
    const res = await app().request("/accounts/debts");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      debts: Array<{ id: string; planRole: string; needsRateReason: string | null; interestRate: number | null }>;
    };
    const card = body.debts.find((d) => d.id === checkedCard);
    expect(card, "the checked card is listed").toBeDefined();
    expect(card!.interestRate).toBe(19.99);
    expect(card!.planRole).toBe("needs-rate");
    expect(card!.needsRateReason).toBe("unknown-carry");
  });
});

describe("the user's own answer", () => {
  const patch = (id: string, body: unknown) =>
    app().request(`/accounts/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const debtRow = async (id: string) =>
    (
      (await (await app().request("/accounts/debts")).json()) as {
        debts: Array<{ id: string; planRole: string; needsRateReason: string | null; carriesBalanceByUser: boolean; paidInFullMonthly: boolean }>;
      }
    ).debts.find((d) => d.id === id)!;

  it("stores 'I carry a balance' and puts the card on the plan", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    expect((await patch(checkedCard, { paidInFullMonthly: false, carriesBalance: true })).status).toBe(200);
    const row = await stored(checkedCard);
    expect(row?.carryStatus).toBe("carries-balance");
    expect(row?.carryReason).toBe("user");
    expect(await debtRow(checkedCard)).toMatchObject({
      planRole: "payoff", needsRateReason: null, carriesBalanceByUser: true, paidInFullMonthly: false,
    });
  });

  it("is never asked about again, and never overwritten by the check", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    llmGenerateObject.mockResolvedValue({ object: { status: "pays-in-full", reason: "Payments cover purchases." } });
    // Past the 30 days, so only the user's answer keeps the model away.
    await db.update(accounts).set({ carryCheckedAt: daysAgo(40) }).where(eq(accounts.id, checkedCard));
    expect(await runCardChecks(tenantId!)).toBe(0);
    expect(llmGenerateObject).not.toHaveBeenCalled();
    expect((await stored(checkedCard))?.carryReason).toBe("user");
  });

  it("gives way to paid in full, even from an old client that sends only that flag", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    expect((await patch(checkedCard, { paidInFullMonthly: true })).status).toBe(200);
    const row = await stored(checkedCard);
    expect(row?.carryStatus).toBeNull();
    expect(row?.carryReason).toBeNull();
    expect(await debtRow(checkedCard)).toMatchObject({
      planRole: "clears-monthly", carriesBalanceByUser: false, paidInFullMonthly: true,
    });
  });

  it("turns paid in full off when the answer moves back to 'I carry a balance'", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    expect((await patch(checkedCard, { paidInFullMonthly: false, carriesBalance: true })).status).toBe(200);
    expect(await debtRow(checkedCard)).toMatchObject({ planRole: "payoff", carriesBalanceByUser: true, paidInFullMonthly: false });
  });

  it("rejects both answers at once", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    expect((await patch(checkedCard, { paidInFullMonthly: true, carriesBalance: true })).status).toBe(400);
    expect((await stored(checkedCard))?.carryReason).toBe("user");
  });

  it("rejects the carry answer on an account that is not a credit card", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    expect((await patch(loanAccount, { carriesBalance: true })).status).toBe(400);
    expect((await patch(loanAccount, { carriesBalance: false })).status).toBe(400);
    expect((await stored(loanAccount))?.carryStatus).toBeNull();
  });

  it("keeps a user answer given while the check was reading the card", async () => {
    if (!dbAvailable) {
      console.warn("SKIP: no DB at DATABASE_URL");
      return;
    }
    // Back to never checked, so the run reads and classifies the card.
    await db
      .update(accounts)
      .set({ carryStatus: null, carryReason: null, carryCheckedAt: null, paidInFullMonthly: false })
      .where(eq(accounts.id, checkedCard));
    // The user answers between the run's read and its write.
    llmGenerateObject.mockImplementation(async () => {
      await patch(checkedCard, { carriesBalance: true });
      return { object: { status: "pays-in-full", reason: "Payments cover purchases." } };
    });
    expect(await runCardChecks(tenantId!)).toBe(0);
    expect(llmGenerateObject).toHaveBeenCalledTimes(1);
    const row = await stored(checkedCard);
    expect(row?.carryStatus).toBe("carries-balance");
    expect(row?.carryReason).toBe("user");
  });
});
