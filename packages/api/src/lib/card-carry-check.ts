import { z } from "zod";
import { and, eq, gte, inArray, sql, accounts, transactions } from "@lasagna/core";
import { db } from "./db.js";
import { llmGenerateObject } from "./llm.js";
import { buildAliasMap, type AliasMap } from "./pii-scrubber.js";
import { getModel } from "../agent/index.js";
import { isTransfer } from "./txn-filter.js";
import {
  CARRY_STATUSES,
  USER_CARRY_REASON,
  asCarryStatus,
  resolveDebtAccounts,
  statementPaidInFull,
  type CarryStatus,
  type DebtAccount,
} from "./debt-accounts.js";

/**
 * Does this credit card carry a balance from month to month?
 *
 * Asked only where the user's own flag and the bank's statement fields leave
 * it open (see `debtBehaviour`), answered by the fast model from six months of
 * the card's own transaction totals, and stored on the account. Runs inside the
 * daily scheduled run (lib/cron.ts), never on a page request.
 */

const LEVEL = "fast" as const;
const WINDOW_MONTHS = 6;
const RECHECK_MS = 30 * 24 * 60 * 60 * 1000;
/** A ceiling on model calls per household per run. */
const MAX_CARDS_PER_RUN = 10;
const REASON_MAX = 200;

export interface CardTxn {
  /** The day it posted (what the months are bucketed by). */
  date: Date;
  /**
   * When the row reached this app (transactions.created_at). Banks sync a
   * payment a day or more after it posts, so "new since the last check" is
   * judged on this, not on `date`.
   */
  syncedAt: Date;
  /** Positive = money out of the card's limit (a purchase), negative = money onto it. */
  amount: number;
  name: string;
  /** Filed under a transfer category: on a card, that is a payment. */
  isTransfer: boolean;
}

export interface CardMonth {
  /** "YYYY-MM", UTC. */
  month: string;
  purchases: number;
  payments: number;
  refunds: number;
  interestCharged: number;
}

/** Everything the model is shown. Totals only: no card name, no merchant. */
export interface CardEvidence {
  months: CardMonth[];
  balance: number;
  lastStatementBalance: number | null;
  lastPaymentAmount: number | null;
}

const cents = (n: number) => Math.round(n * 100) / 100;
const monthKey = (d: Date) => d.toISOString().slice(0, 7);

/** The first day (UTC) of the oldest month in the window. */
export function windowStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (WINDOW_MONTHS - 1), 1));
}

export function summarizeCardMonths(txns: CardTxn[], now: Date): CardMonth[] {
  const start = windowStart(now);
  const months: CardMonth[] = [];
  for (let i = 0; i < WINDOW_MONTHS; i++) {
    const at = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
    months.push({ month: monthKey(at), purchases: 0, payments: 0, refunds: 0, interestCharged: 0 });
  }
  const byMonth = new Map(months.map((m) => [m.month, m]));
  for (const t of txns) {
    const m = byMonth.get(monthKey(t.date));
    if (!m) continue;
    if (t.amount < 0) {
      if (t.isTransfer) m.payments += -t.amount;
      else m.refunds += -t.amount;
    } else if (/\binterest\b/i.test(t.name)) {
      // A heuristic: interest has no category of its own, and banks name the
      // charge "INTEREST CHARGE ...". A purchase whose name holds the word is
      // miscounted as interest.
      m.interestCharged += t.amount;
    } else if (!t.isTransfer) {
      m.purchases += t.amount;
    }
  }
  return months.map((m) => ({
    month: m.month,
    purchases: cents(m.purchases),
    payments: cents(m.payments),
    refunds: cents(m.refunds),
    interestCharged: cents(m.interestCharged),
  }));
}

/** When the newest payment onto the card reached this app (its syncedAt), or null. */
export function latestPaymentAt(txns: CardTxn[]): Date | null {
  let latest: Date | null = null;
  for (const t of txns) {
    if (t.amount < 0 && t.isTransfer && (latest === null || t.syncedAt > latest)) latest = t.syncedAt;
  }
  return latest;
}

/**
 * Whether the check could change anything for this card. The user's answers
 * (paid in full, or "I carry a balance") and the bank's statement fields all
 * outrank it, so a card any of them decides is never worth a model call.
 */
export function carryCheckMatters(d: DebtAccount): boolean {
  if (d.type !== "credit" || d.paidInFullMonthly || d.carryByUser) return false;
  if (statementPaidInFull(d.lastStatementBalance, d.lastPaymentAmount)) return false;
  return !(d.lastStatementBalance != null && d.lastPaymentAmount != null);
}

/**
 * Never checked, checked more than 30 days ago, or a new statement since. No
 * statement date is stored, so a payment posted after the last check stands in
 * for "a new statement was issued and paid".
 */
export function isCarryCheckDue(checkedAt: Date | null, lastPaymentAt: Date | null, now: Date): boolean {
  if (!checkedAt) return true;
  if (now.getTime() - checkedAt.getTime() > RECHECK_MS) return true;
  return lastPaymentAt != null && lastPaymentAt.getTime() > checkedAt.getTime();
}

const carrySchema = z.object({
  status: z.enum(CARRY_STATUSES),
  reason: z.string().describe("One short sentence on what decided it."),
});

const SYSTEM_PROMPT = `You decide whether a credit card is paid in full every month or carries a balance from one month to the next, from six months of totals.

Each month lists purchases (new spending on the card), payments (money paid onto the card), refunds (merchant credits) and interestCharged (interest the bank added). balance is what is owed today. lastStatementBalance and lastPaymentAmount are the bank's own figures, null when it does not report them.

Answer with exactly one status:
- "pays-in-full" when each month's payments roughly cover the previous month's purchases and no interest is charged.
- "carries-balance" when interest is charged in any month, or payments stay well below the purchases they follow so the balance builds.
- "not-sure" when fewer than two months have any activity, or the months point both ways.

reason is one short sentence on what decided it. Do not name the card or any merchant. Do not use dashes or semicolons.`;

/**
 * One card, one fast-model call. Null when the call fails or answers outside
 * the three statuses. Never throws: a null means "store nothing", and the card
 * is checked again on the next run.
 */
export async function classifyCardCarry(
  tenantId: string,
  facts: CardEvidence,
  aliasMap?: AliasMap,
): Promise<{ status: CarryStatus; reason: string } | null> {
  let result;
  try {
    result = await llmGenerateObject({ tenantId, source: "card-carry", aliasMap }, {
      model: getModel(LEVEL),
      schema: carrySchema,
      system: SYSTEM_PROMPT,
      prompt: JSON.stringify(facts),
      temperature: 0,
      // The fast model reasons (getModel sets it on every model) and reasoning
      // spends this same budget, so 200 left a live call 26 tokens from a cut-off
      // answer. A cut-off answer does not parse, throws, and stores nothing.
      maxOutputTokens: 600,
    });
  } catch (e) {
    console.error("[card-carry] model call failed:", e instanceof Error ? e.message : e);
    return null;
  }
  const status = asCarryStatus(result.object.status);
  if (!status) return null;
  const reason = String(result.object.reason ?? "").trim().slice(0, REASON_MAX);
  // "user" marks the user's own answer (isUserCarry). A model reason that reads
  // the same would be taken for theirs and never rechecked.
  return { status, reason: reason === USER_CARRY_REASON ? "" : reason };
}

async function readCardTxns(tenantId: string, accountId: string, since: Date): Promise<CardTxn[]> {
  const rows = await db
    .select({
      date: transactions.date,
      syncedAt: transactions.createdAt,
      amount: transactions.amount,
      name: transactions.name,
      isTransfer: sql<boolean>`${isTransfer}`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.tenantId, tenantId),
        eq(transactions.accountId, accountId),
        eq(transactions.pending, 0),
        gte(transactions.date, since),
        // Transactions the user excluded from spending views are read too, on
        // purpose: hiding a row from a budget does not change what was paid
        // onto the card or charged to it.
      ),
    );
  return rows.map((r) => ({
    date: new Date(r.date),
    syncedAt: new Date(r.syncedAt),
    amount: parseFloat(r.amount),
    name: r.name,
    isTransfer: r.isTransfer === true,
  }));
}

/**
 * Check every card of this household that is due, and store each answer.
 * Returns how many answers were stored. A failed call stores nothing.
 */
export async function runCardChecks(tenantId: string, now: Date = new Date()): Promise<number> {
  const cards = (await resolveDebtAccounts(tenantId)).filter(carryCheckMatters);
  if (cards.length === 0) return 0;

  const checkedRows = await db
    .select({ id: accounts.id, carryCheckedAt: accounts.carryCheckedAt })
    .from(accounts)
    .where(and(eq(accounts.tenantId, tenantId), inArray(accounts.id, cards.map((c) => c.id))));
  const checkedAt = new Map(checkedRows.map((r) => [r.id, r.carryCheckedAt]));

  const since = windowStart(now);
  let aliasMap: AliasMap | undefined;
  let calls = 0;
  let stored = 0;
  for (const card of cards) {
    if (calls >= MAX_CARDS_PER_RUN) break;
    const txns = await readCardTxns(tenantId, card.id, since);
    // Nothing to read: the card stays never checked, and costs nothing.
    if (txns.length === 0) continue;
    if (!isCarryCheckDue(checkedAt.get(card.id) ?? null, latestPaymentAt(txns), now)) continue;

    aliasMap ??= await buildAliasMap(tenantId);
    calls++;
    const result = await classifyCardCarry(
      tenantId,
      {
        months: summarizeCardMonths(txns, now),
        balance: card.balance,
        lastStatementBalance: card.lastStatementBalance,
        lastPaymentAmount: card.lastPaymentAmount,
      },
      aliasMap,
    );
    if (!result) continue;
    const written = await db
      .update(accounts)
      .set({ carryStatus: result.status, carryReason: result.reason, carryCheckedAt: now })
      .where(
        and(
          eq(accounts.id, card.id),
          eq(accounts.tenantId, tenantId),
          // An answer the user gave while this run was reading the card wins.
          sql`${accounts.carryReason} IS DISTINCT FROM ${USER_CARRY_REASON}`,
        ),
      )
      .returning({ id: accounts.id });
    stored += written.length;
  }
  return stored;
}
