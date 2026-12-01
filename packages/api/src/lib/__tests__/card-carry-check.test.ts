import { describe, it, expect, vi, beforeEach } from "vitest";

// The model call is the only side effect of classifyCardCarry. Mock the model
// and telemetry, and stub db/scrubber so importing the module opens no DB.
const generateObject = vi.fn();
vi.mock("ai", () => ({ generateObject: (...args: unknown[]) => generateObject(...args) }));
vi.mock("../db.js", () => ({ db: {} }));
vi.mock("../activity.js", () => ({ logLlmUsage: vi.fn(), actualLlmCostUsd: () => undefined }));
vi.mock("../../agent/index.js", () => ({
  getModel: () => ({}) as never,
  getModelSlug: () => "google/gemini-3.1-flash-lite",
}));
vi.mock("../pii-scrubber.js", () => ({
  buildAliasMap: async () => ({ forward: new Map(), reverse: new Map() }),
  scrub: (x: unknown) => x,
  descrub: (x: unknown) => x,
  descrubObject: (x: unknown) => x,
}));

import {
  carryCheckMatters,
  classifyCardCarry,
  isCarryCheckDue,
  latestPaymentAt,
  summarizeCardMonths,
  type CardTxn,
} from "../card-carry-check.js";
import type { DebtAccount } from "../debt-accounts.js";

const NOW = new Date("2026-11-15T12:00:00Z");
const at = (iso: string) => new Date(`${iso}T12:00:00Z`);

function card(over: Partial<DebtAccount> = {}): DebtAccount {
  return {
    id: "card-1", name: "Visa", mask: "1111", type: "credit", subtype: null, balance: 900, apr: 21,
    minimumPayment: 25, minimumPaymentEstimated: true, minimumPaymentAssumedApr: null, termMonths: null,
    originationDate: null, payoffDate: null, propertyAccountId: null, liabilitySource: "plaid",
    liabilityLastSyncedAt: null, lastUpdated: null, lastStatementBalance: null, lastPaymentAmount: null,
    paidInFullMonthly: false, ...over,
  };
}

// A block body on purpose: a function returned from beforeEach runs as teardown,
// and mockReset returns the mock itself.
beforeEach(() => {
  generateObject.mockReset();
});

describe("summarizeCardMonths", () => {
  // syncedAt is when the row reached this app: a day or more after it posted.
  const txns: CardTxn[] = [
    { date: at("2026-10-03"), syncedAt: at("2026-10-04"), amount: 400, name: "GROCERY 0042", isTransfer: false },
    { date: at("2026-10-20"), syncedAt: at("2026-10-23"), amount: -380, name: "AUTOPAY PAYMENT", isTransfer: true },
    { date: at("2026-10-22"), syncedAt: at("2026-10-25"), amount: -20, name: "STORE REFUND", isTransfer: false },
    { date: at("2026-09-28"), syncedAt: at("2026-09-29"), amount: 12.34, name: "INTEREST CHARGE ON PURCHASES", isTransfer: false },
    // Outside the six-month window: ignored.
    { date: at("2026-04-30"), syncedAt: at("2026-05-01"), amount: 999, name: "OLD PURCHASE", isTransfer: false },
  ];

  it("returns six months, oldest first, including the empty ones", () => {
    expect(summarizeCardMonths(txns, NOW).map((m) => m.month)).toEqual([
      "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11",
    ]);
  });

  it("splits purchases, payments, refunds and interest", () => {
    const months = summarizeCardMonths(txns, NOW);
    expect(months.find((m) => m.month === "2026-10")).toEqual({
      month: "2026-10", purchases: 400, payments: 380, refunds: 20, interestCharged: 0,
    });
    expect(months.find((m) => m.month === "2026-09")).toEqual({
      month: "2026-09", purchases: 0, payments: 0, refunds: 0, interestCharged: 12.34,
    });
  });

  it("finds when the latest payment arrived, not the latest refund", () => {
    expect(latestPaymentAt(txns)?.toISOString().slice(0, 10)).toBe("2026-10-23");
    expect(latestPaymentAt([])).toBeNull();
  });

  it("dates a payment by when it synced, so a late-synced payment still triggers a recheck", () => {
    // Posted before the last check, synced after it.
    const late: CardTxn[] = [
      { date: at("2026-10-30"), syncedAt: at("2026-11-02"), amount: -300, name: "AUTOPAY PAYMENT", isTransfer: true },
    ];
    expect(isCarryCheckDue(at("2026-11-01"), latestPaymentAt(late), NOW)).toBe(true);
  });
});

describe("which cards are worth a model call", () => {
  it("skips a card the user or the bank already decided", () => {
    expect(carryCheckMatters(card({ paidInFullMonthly: true }))).toBe(false);
    expect(carryCheckMatters(card({ lastStatementBalance: 500, lastPaymentAmount: 500 }))).toBe(false);
    expect(carryCheckMatters(card({ lastStatementBalance: 500, lastPaymentAmount: 25 }))).toBe(false);
    expect(carryCheckMatters(card({ type: "loan" }))).toBe(false);
  });

  it("checks a card the bank reports nothing useful for", () => {
    expect(carryCheckMatters(card())).toBe(true);
    expect(carryCheckMatters(card({ lastStatementBalance: 500, lastPaymentAmount: null }))).toBe(true);
  });

  it("never asks about a card the user said carries a balance", () => {
    expect(carryCheckMatters(card({ carryStatus: "carries-balance", carryByUser: true }))).toBe(false);
    // The model's own earlier answer does not stop a recheck.
    expect(carryCheckMatters(card({ carryStatus: "carries-balance", carryByUser: false }))).toBe(true);
  });
});

describe("isCarryCheckDue", () => {
  it("is due when never checked", () => {
    expect(isCarryCheckDue(null, null, NOW)).toBe(true);
  });
  it("is due after 30 days", () => {
    expect(isCarryCheckDue(at("2026-10-15"), null, NOW)).toBe(true);
    expect(isCarryCheckDue(at("2026-10-20"), null, NOW)).toBe(false);
  });
  it("is due when a payment posted after the last check", () => {
    expect(isCarryCheckDue(at("2026-11-01"), at("2026-11-10"), NOW)).toBe(true);
    expect(isCarryCheckDue(at("2026-11-01"), at("2026-10-28"), NOW)).toBe(false);
  });
});

describe("classifyCardCarry", () => {
  const facts = {
    months: summarizeCardMonths([], NOW),
    balance: 900,
    lastStatementBalance: null,
    lastPaymentAmount: null,
  };

  it("returns the status and a trimmed reason", async () => {
    generateObject.mockResolvedValue({
      object: { status: "pays-in-full", reason: "  Payments cover each month's purchases.  " },
      usage: { inputTokens: 300, outputTokens: 20 },
    });
    expect(await classifyCardCarry("tenant-1", facts)).toEqual({
      status: "pays-in-full",
      reason: "Payments cover each month's purchases.",
    });
  });

  it("caps the reason at 200 characters", async () => {
    generateObject.mockResolvedValue({ object: { status: "not-sure", reason: "x".repeat(500) }, usage: {} });
    expect((await classifyCardCarry("tenant-1", facts))?.reason.length).toBe(200);
  });

  it("never returns the reserved user reason, so a model answer is not read as the user's own", async () => {
    generateObject.mockResolvedValue({ object: { status: "carries-balance", reason: "  user " }, usage: {} });
    expect(await classifyCardCarry("tenant-1", facts)).toEqual({ status: "carries-balance", reason: "" });
  });

  it("returns null for a status outside the three", async () => {
    generateObject.mockResolvedValue({ object: { status: "revolver", reason: "r" }, usage: {} });
    expect(await classifyCardCarry("tenant-1", facts)).toBeNull();
  });

  it("returns null, never throws, when the call fails", async () => {
    generateObject.mockRejectedValue(new Error("network down"));
    expect(await classifyCardCarry("tenant-1", facts)).toBeNull();
  });

  it("leaves the reasoning model room to finish its answer", async () => {
    // Reasoning spends the same output budget as the answer. A live call used
    // 174 of the old 200.
    generateObject.mockResolvedValue({ object: { status: "not-sure", reason: "r" }, usage: {} });
    await classifyCardCarry("tenant-1", facts);
    const call = generateObject.mock.calls[0][0] as { maxOutputTokens: number };
    expect(call.maxOutputTokens).toBeGreaterThanOrEqual(600);
  });

  it("stores nothing when the answer is cut off at the token cap", async () => {
    // generateObject throws when a truncated answer does not parse.
    generateObject.mockRejectedValue(Object.assign(new Error("No object generated"), { finishReason: "length" }));
    expect(await classifyCardCarry("tenant-1", facts)).toBeNull();
  });

  it("sends totals only, with no card or merchant name", async () => {
    generateObject.mockResolvedValue({ object: { status: "not-sure", reason: "r" }, usage: {} });
    await classifyCardCarry("tenant-1", facts);
    const call = generateObject.mock.calls[0][0] as { prompt: string };
    expect(Object.keys(JSON.parse(call.prompt)).sort()).toEqual(
      ["balance", "lastPaymentAmount", "lastStatementBalance", "months"],
    );
  });
});
