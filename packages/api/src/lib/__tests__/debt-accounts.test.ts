import { describe, it, expect, vi } from "vitest";

/**
 * What a balance's minimum payment is, and what its rate is.
 *
 * Both are read straight onto the path: the minimum is money the waterfall
 * takes off the top every month before anything else is funded, and the rate
 * decides where the balance sits in the payoff order. Neither had a test.
 *
 * `resolveDebtAccounts` is a database read, so the two queries it makes stand
 * in as a fake that answers from a fixture. Everything under test is the
 * arithmetic between them.
 */

const { state } = vi.hoisted(() => ({
  state: { accounts: [] as Record<string, unknown>[], balance: "0" },
}));

vi.mock("@lasagna/core", async () => {
  const actual = await vi.importActual<typeof import("@lasagna/core")>("@lasagna/core");
  return {
    eq: (...args: unknown[]) => ["eq", ...args],
    and: (...args: unknown[]) => ["and", ...args],
    desc: (...args: unknown[]) => ["desc", ...args],
    sql: (strings: TemplateStringsArray) => ["sql", strings.join("")],
    accounts: { type: "accounts.type", tenantId: "accounts.tenant_id", excludeFromNetWorth: "accounts.exclude" },
    balanceSnapshots: { accountId: "snapshots.account_id", snapshotAt: "snapshots.at" },
    parseLoanMetadata: actual.parseLoanMetadata,
  };
});

vi.mock("../db.js", () => ({
  db: {
    query: {
      accounts: { findMany: async () => state.accounts },
      balanceSnapshots: {
        findFirst: async () => ({ balance: state.balance, snapshotAt: new Date("2026-08-01T00:00:00Z") }),
      },
    },
  },
}));

const {
  resolveDebtAccounts, resolveDebtApr, creditCardPaysInFull, debtBehaviour, payoffStanding, payoffPlanForChat,
  needsRateReason, isUserCarry, USER_CARRY_REASON,
} = await import("../debt-accounts.js");

/** A resolved card, defaulted to one we cannot classify, for the classifier tests. */
function card(
  over: Partial<Awaited<ReturnType<typeof resolveDebtAccounts>>[number]> = {},
): Awaited<ReturnType<typeof resolveDebtAccounts>>[number] {
  return {
    id: "card-1",
    name: "Visa",
    mask: "1111",
    type: "credit",
    subtype: null,
    balance: 1000,
    apr: 22,
    minimumPayment: 25,
    minimumPaymentEstimated: true,
    minimumPaymentAssumedApr: null,
    termMonths: null,
    originationDate: null,
    payoffDate: null,
    propertyAccountId: null,
    liabilitySource: "plaid",
    liabilityLastSyncedAt: null,
    lastUpdated: null,
    lastStatementBalance: null,
    lastPaymentAmount: null,
    paidInFullMonthly: false,
    ...over,
  };
}

/** How many months ago, as an origination date the resolver can read. */
function monthsAgo(months: number): string {
  const at = new Date();
  at.setMonth(at.getMonth() - months);
  return at.toISOString().slice(0, 10);
}

async function resolveOne(
  account: Record<string, unknown>,
  balance: string,
): Promise<Awaited<ReturnType<typeof resolveDebtAccounts>>[number]> {
  state.accounts = [{
    id: "acct-1",
    name: "Auto Loan",
    mask: null,
    type: "loan",
    subtype: "auto",
    metadata: null,
    excludeFromNetWorth: false,
    invertBalance: false,
    propertyAccountId: null,
    ...account,
  }];
  state.balance = balance;
  const [resolved] = await resolveDebtAccounts("tenant-1");
  return resolved;
}

describe("a loan is amortised over the schedule it still has", () => {
  it("spreads the balance over the months left on the term", () => {
    // A five year loan taken out a year ago has 48 months to run.
    return resolveOne(
      { metadata: JSON.stringify({ termMonths: 60, originationDate: monthsAgo(12) }) },
      "24000",
    ).then((loan) => {
      expect(loan.minimumPayment).toBe(500);
      expect(loan.minimumPaymentEstimated).toBe(true);
    });
  });

  it("never asks for the whole balance once the term has run out", async () => {
    // A $27,537 auto loan whose five year term ended two years ago reported a
    // minimum payment of $27,537 a month, because the months remaining were
    // clamped to 1 and the balance divided by them. Past its own term the
    // schedule tells us nothing, so it falls back to the same estimate a
    // balance carrying no schedule at all gets.
    const loan = await resolveOne(
      { metadata: JSON.stringify({ termMonths: 60, originationDate: monthsAgo(84) }) },
      "27537",
    );
    expect(loan.minimumPayment).toBe(550.74);
    expect(loan.minimumPayment).toBeLessThan(loan.balance);
  });

  it("estimates the same way for a loan that carries no schedule at all", async () => {
    const loan = await resolveOne({ metadata: null }, "27537");
    expect(loan.minimumPayment).toBe(550.74);
  });

  it("holds the floor on a balance too small for the percentage to reach it", async () => {
    const loan = await resolveOne(
      { metadata: JSON.stringify({ termMonths: 36, originationDate: monthsAgo(48) }) },
      "400",
    );
    expect(loan.minimumPayment).toBe(25);
  });

  it("takes the lender's own payment over any estimate, term or no term", async () => {
    const loan = await resolveOne(
      {
        metadata: JSON.stringify({
          type: "other_loan",
          minimumPaymentAmount: 412.19,
          interestRatePercentage: 7.25,
        }),
      },
      "27537",
    );
    expect(loan.minimumPayment).toBe(412.19);
    expect(loan.minimumPaymentEstimated).toBe(false);
    expect(loan.apr).toBe(7.25);
  });
});

describe("a card carries the last statement and last payment behind it", () => {
  it("reads the last statement balance and last payment off card metadata", async () => {
    const card = await resolveOne(
      {
        type: "credit",
        subtype: "credit card",
        metadata: JSON.stringify({
          type: "credit_card",
          lastStatementBalance: 1200,
          lastPaymentAmount: 1200,
        }),
      },
      "800",
    );
    expect(card.lastStatementBalance).toBe(1200);
    expect(card.lastPaymentAmount).toBe(1200);
  });

  it("reports null for a loan, which has no statement of its own", async () => {
    const loan = await resolveOne({ metadata: null }, "9000");
    expect(loan.lastStatementBalance).toBeNull();
    expect(loan.lastPaymentAmount).toBeNull();
  });
});

describe("a card paid in full is a transactor, not a balance to plan around", () => {
  it("calls it paid when the last payment cleared the last statement", () => {
    expect(creditCardPaysInFull(card({ lastStatementBalance: 1200, lastPaymentAmount: 1200 }))).toBe(
      true,
    );
  });

  it("calls it paid when the last payment covered more than the statement", () => {
    expect(creditCardPaysInFull(card({ lastStatementBalance: 1200, lastPaymentAmount: 1300 }))).toBe(
      true,
    );
  });

  it("calls it paid when the last statement owed nothing at all", () => {
    expect(creditCardPaysInFull(card({ lastStatementBalance: 0, lastPaymentAmount: null }))).toBe(
      true,
    );
  });

  it("calls it a carrier when the last payment fell short of the statement", () => {
    expect(creditCardPaysInFull(card({ lastStatementBalance: 5000, lastPaymentAmount: 200 }))).toBe(
      false,
    );
  });

  it("cannot tell without a statement, and does not guess", () => {
    expect(creditCardPaysInFull(card({ lastStatementBalance: null, lastPaymentAmount: 4000 }))).toBe(
      false,
    );
  });

  it("cannot tell when a statement was owed but no payment is on file", () => {
    expect(creditCardPaysInFull(card({ lastStatementBalance: 3000, lastPaymentAmount: null }))).toBe(
      false,
    );
  });

  it("never applies to a loan, which is not a revolving statement", () => {
    expect(
      creditCardPaysInFull(
        card({ type: "loan", lastStatementBalance: 0, lastPaymentAmount: 0 }),
      ),
    ).toBe(false);
  });

  it("honours a manual designation even with no statement signal on file", () => {
    // The fallback for banks that report neither: the user says it clears.
    expect(creditCardPaysInFull(card({ paidInFullMonthly: true }))).toBe(true);
  });

  it("honours a manual designation even when the last statement was carried", () => {
    expect(
      creditCardPaysInFull(
        card({ paidInFullMonthly: true, lastStatementBalance: 5000, lastPaymentAmount: 200 }),
      ),
    ).toBe(true);
  });

  it("still never applies the manual designation to a loan", () => {
    expect(creditCardPaysInFull(card({ type: "loan", paidInFullMonthly: true }))).toBe(false);
  });
});

describe("debtBehaviour separates what we watched from what we never saw", () => {
  // `creditCardPaysInFull` folds two different answers into one `false`, and the
  // journey read that false as "expensive, pay it off first". The three-way
  // answer is what both surfaces branch on now.
  it("calls a settled statement clears-monthly", () => {
    expect(debtBehaviour(card({ lastStatementBalance: 1200, lastPaymentAmount: 1200 }))).toBe(
      "clears-monthly",
    );
    expect(debtBehaviour(card({ paidInFullMonthly: true }))).toBe("clears-monthly");
  });

  it("calls a statement we watched go unpaid revolving", () => {
    expect(debtBehaviour(card({ lastStatementBalance: 5000, lastPaymentAmount: 200 }))).toBe(
      "revolving",
    );
  });

  it("calls a card the bank reports nothing about unknown, not revolving", () => {
    expect(debtBehaviour(card({ lastStatementBalance: null, lastPaymentAmount: null }))).toBe(
      "unknown-behaviour",
    );
    expect(debtBehaviour(card({ lastStatementBalance: 3000, lastPaymentAmount: null }))).toBe(
      "unknown-behaviour",
    );
    expect(debtBehaviour(card({ lastStatementBalance: null, lastPaymentAmount: 4000 }))).toBe(
      "unknown-behaviour",
    );
  });

  it("calls every loan revolving, having no statement to clear", () => {
    expect(debtBehaviour(card({ type: "loan" }))).toBe("revolving");
    expect(debtBehaviour(card({ type: "loan", paidInFullMonthly: true }))).toBe("revolving");
  });

  it("is the one definition creditCardPaysInFull answers from", () => {
    const cases = [
      card({ lastStatementBalance: 1200, lastPaymentAmount: 1200 }),
      card({ lastStatementBalance: 5000, lastPaymentAmount: 200 }),
      card({ lastStatementBalance: null, lastPaymentAmount: null }),
      card({ type: "loan", paidInFullMonthly: true }),
    ];
    for (const c of cases) {
      expect(creditCardPaysInFull(c)).toBe(debtBehaviour(c) === "clears-monthly");
    }
  });
});

describe("payoffStanding lets payment evidence beat a missing rate", () => {
  it("keeps a card that clears every month off the plan, rate or no rate", () => {
    expect(
      payoffStanding(card({ apr: null, lastStatementBalance: 1200, lastPaymentAmount: 1200 })),
    ).toBe("clears-monthly");
    expect(payoffStanding(card({ apr: null, paidInFullMonthly: true }))).toBe("clears-monthly");
  });

  it("asks for the rate on a card with no rate and no payment history", () => {
    expect(payoffStanding(card({ apr: null }))).toBe("needs-rate");
  });

  it("plans a payoff for an unknown card whose rate is on file", () => {
    expect(payoffStanding(card({ apr: 24.99 }))).toBe("payoff");
  });

  it("plans a payoff for a card we watched carry, even with no rate", () => {
    expect(
      payoffStanding(card({ apr: null, lastStatementBalance: 900, lastPaymentAmount: 25 })),
    ).toBe("payoff");
  });

  it("plans a payoff for a loan with no rate", () => {
    expect(payoffStanding(card({ type: "loan", apr: null }))).toBe("payoff");
  });
});

describe("chat is told where a debt stands in plain words", () => {
  it("never hands the model a raw standing to repeat", () => {
    for (const s of ["payoff", "clears-monthly", "needs-rate"] as const) {
      expect(payoffPlanForChat(s).payoffPlan).not.toBe(s);
    }
  });

  it("tells the model not to rank a card with no rate on file", () => {
    const plan = payoffPlanForChat("needs-rate");
    expect(plan.payoffPlan).toBe("rate not on file");
    expect(plan.guidance).toMatch(/Do not call it expensive, cheap, or a priority/);
    expect(plan.guidance).toMatch(/add the rate on the Debt page/);
    expect(plan.guidance).toMatch(/Do not compare it to typical card rates/);
  });

  it("marks a card that clears every month as never a priority", () => {
    expect(payoffPlanForChat("clears-monthly").guidance).toMatch(/Never a payoff priority/);
  });

  it("gives a planned payoff no extra guidance", () => {
    expect(payoffPlanForChat("payoff")).toEqual({ payoffPlan: "in payoff plan", guidance: null });
  });
});

describe("a rate we do not hold is never reported as a rate of zero", () => {
  it("reads null off metadata that names none", () => {
    expect(resolveDebtApr(null)).toBeNull();
    expect(resolveDebtApr("{}")).toBeNull();
    expect(resolveDebtApr("not json")).toBeNull();
  });

  it("reads a card's purchase APR ahead of whatever else it lists", () => {
    expect(
      resolveDebtApr(JSON.stringify({
        type: "credit_card",
        aprs: [
          { aprType: "cash_apr", aprPercentage: 29.99 },
          { aprType: "purchase_apr", aprPercentage: 22.49 },
        ],
      })),
    ).toBe(22.49);
  });
});

describe("a rate kept only in the accounts.apr column still counts", () => {
  // Quick import writes the rate to the column and none to metadata, so reading
  // metadata alone dropped it from /debt, the journey and chat.
  it("resolves a column-only rate", async () => {
    const loan = await resolveOne({ apr: "6.2500", metadata: null }, "10000");
    expect(loan.apr).toBe(6.25);
  });

  it("prefers the metadata rate when both are on file", async () => {
    const loan = await resolveOne(
      { apr: "6.2500", metadata: JSON.stringify({ interestRate: 7.5 }) },
      "10000",
    );
    expect(loan.apr).toBe(7.5);
  });

  it("moves an unknown card with a column rate from needs-rate to payoff", async () => {
    const base = { name: "Credit Card", type: "credit", subtype: "credit card", paidInFullMonthly: false };
    const noRate = await resolveOne({ ...base, apr: null, metadata: null }, "2000");
    expect(payoffStanding(noRate)).toBe("needs-rate");
    const withColumn = await resolveOne({ ...base, apr: "24.9900", metadata: null }, "2000");
    expect(withColumn.apr).toBe(24.99);
    expect(payoffStanding(withColumn)).toBe("payoff");
  });
});

// The raw-metadata block that reads these was guarded on `!typedMeta`, so every
// Plaid-synced loan — which always carries a type discriminant — skipped it and
// reported no origination date and no term, despite MortgageMetadata declaring
// both. A 2022 mortgage then had no schedule to date and was dated from today.
describe("a loan's schedule is read from typed metadata too", () => {
  it("reads the origination date off a Plaid-synced mortgage", () =>
    resolveOne(
      { subtype: "mortgage", metadata: JSON.stringify({
        type: "mortgage", source: "plaid",
        originationDate: "2022-06-01", interestRatePercentage: 4.875,
        nextMonthlyPayment: 4075,
      }) },
      "770000",
    ).then((loan) => {
      expect(loan.originationDate).toBe("2022-06-01");
      expect(loan.minimumPayment).toBe(4075);
    }));

  it("takes the term from loanTerm when the lender words it", () =>
    resolveOne(
      { subtype: "mortgage", metadata: JSON.stringify({
        type: "mortgage", source: "plaid", originationDate: "2022-06-01", loanTerm: "15 year",
      }) },
      "300000",
    ).then((loan) => expect(loan.termMonths).toBe(180)));

  it("takes the term from loanTermYears when the user typed it", () =>
    resolveOne(
      { subtype: "mortgage", metadata: JSON.stringify({
        type: "mortgage", source: "manual", originationDate: "2022-06-01", loanTermYears: 20,
      }) },
      "300000",
    ).then((loan) => expect(loan.termMonths).toBe(240)));
});

describe("the card balance check decides only what the bank leaves open", () => {
  it("never overrides the user's own designation", () => {
    expect(payoffStanding(card({ paidInFullMonthly: true, carryStatus: "carries-balance" }))).toBe("clears-monthly");
  });

  it("never overrides statement data the bank reported", () => {
    expect(
      debtBehaviour(card({ lastStatementBalance: 1200, lastPaymentAmount: 1200, carryStatus: "carries-balance" })),
    ).toBe("clears-monthly");
    expect(
      debtBehaviour(card({ lastStatementBalance: 5000, lastPaymentAmount: 200, carryStatus: "pays-in-full" })),
    ).toBe("revolving");
  });

  it("takes a card that pays in full off the plan, rate or no rate", () => {
    expect(payoffStanding(card({ apr: 24.99, carryStatus: "pays-in-full" }))).toBe("clears-monthly");
    expect(payoffStanding(card({ apr: null, carryStatus: "pays-in-full" }))).toBe("clears-monthly");
    expect(creditCardPaysInFull(card({ carryStatus: "pays-in-full" }))).toBe(true);
  });

  it("plans a payoff for a card that carries a balance, even with no rate", () => {
    expect(debtBehaviour(card({ apr: null, carryStatus: "carries-balance" }))).toBe("revolving");
    expect(payoffStanding(card({ apr: null, carryStatus: "carries-balance" }))).toBe("payoff");
  });

  it("keeps a card it is not sure about off the plan whatever its rate", () => {
    expect(payoffStanding(card({ apr: 24.99, carryStatus: "not-sure" }))).toBe("needs-rate");
    expect(payoffStanding(card({ apr: null, carryStatus: "not-sure" }))).toBe("needs-rate");
    expect(needsRateReason(card({ apr: 24.99, carryStatus: "not-sure" }))).toBe("unknown-carry");
    expect(needsRateReason(card({ apr: null, carryStatus: "not-sure" }))).toBe("unknown-carry");
  });

  it("treats a card never checked exactly as before", () => {
    expect(payoffStanding(card({ apr: 24.99, carryStatus: null }))).toBe("payoff");
    expect(payoffStanding(card({ apr: null, carryStatus: null }))).toBe("needs-rate");
    expect(needsRateReason(card({ apr: null }))).toBe("no-rate");
  });

  it("gives no reason for a debt that is on the plan or clears", () => {
    expect(needsRateReason(card({ apr: 22 }))).toBeNull();
    expect(needsRateReason(card({ paidInFullMonthly: true }))).toBeNull();
  });

  it("never applies to a loan", () => {
    expect(payoffStanding(card({ type: "loan", apr: null, carryStatus: "not-sure" }))).toBe("payoff");
  });

  it("reads the stored check off the account row", async () => {
    const base = { name: "Credit Card", type: "credit", subtype: "credit card", paidInFullMonthly: false, metadata: null };
    const checked = await resolveOne({ ...base, apr: "19.9900", carryStatus: "not-sure" }, "800");
    expect(checked.carryStatus).toBe("not-sure");
    expect(needsRateReason(checked)).toBe("unknown-carry");
    const garbage = await resolveOne({ ...base, apr: "19.9900", carryStatus: "maybe" }, "800");
    expect(garbage.carryStatus).toBeNull();
    expect(payoffStanding(garbage)).toBe("payoff");
  });

  it("never carries a card's check onto a loan", async () => {
    const loan = await resolveOne({ carryStatus: "not-sure" }, "5000");
    expect(loan.carryStatus).toBeNull();
  });
});

describe("chat is told why a card is off the plan", () => {
  it("never describes a card with a rate as missing one", () => {
    const plan = payoffPlanForChat("needs-rate", "unknown-carry");
    expect(plan.payoffPlan).toBe("not sure it carries a balance");
    expect(plan.guidance).toMatch(/could not tell whether this card carries a balance/);
    expect(plan.guidance).toMatch(/Add details/);
    expect(plan.guidance).not.toMatch(/rate not on file|add the rate/i);
  });

  it("keeps the no-rate wording when the rate is what is missing", () => {
    expect(payoffPlanForChat("needs-rate", "no-rate")).toEqual(payoffPlanForChat("needs-rate"));
  });
});

describe("the user's own answer that a card carries a balance", () => {
  const theirs = { carryStatus: "carries-balance" as const, carryByUser: true };

  it("puts the card on the payoff plan, even with no rate", () => {
    expect(debtBehaviour(card({ apr: null, ...theirs }))).toBe("revolving");
    expect(payoffStanding(card({ apr: null, ...theirs }))).toBe("payoff");
    expect(needsRateReason(card({ apr: null, ...theirs }))).toBeNull();
  });

  it("outranks the bank's statement, and only their paid-in-full answer outranks it", () => {
    expect(payoffStanding(card({ lastStatementBalance: 900, lastPaymentAmount: 900, ...theirs }))).toBe("payoff");
    expect(payoffStanding(card({ paidInFullMonthly: true, ...theirs }))).toBe("clears-monthly");
  });

  it("is told apart from the model's answer by its reason", () => {
    expect(isUserCarry("carries-balance", USER_CARRY_REASON)).toBe(true);
    expect(isUserCarry("carries-balance", "Interest was charged in three months.")).toBe(false);
    expect(isUserCarry("not-sure", USER_CARRY_REASON)).toBe(false);
    expect(isUserCarry(null, null)).toBe(false);
  });

  it("reads the answer off the account row, on credit cards only", async () => {
    const base = { name: "Credit Card", type: "credit", subtype: "credit card", paidInFullMonthly: false, metadata: null, apr: null };
    const answered = await resolveOne({ ...base, carryStatus: "carries-balance", carryReason: "user" }, "800");
    expect(answered.carryByUser).toBe(true);
    expect(payoffStanding(answered)).toBe("payoff");
    const modelSaid = await resolveOne({ ...base, carryStatus: "carries-balance", carryReason: "Interest every month." }, "800");
    expect(modelSaid.carryByUser).toBe(false);
    const loan = await resolveOne({ carryStatus: "carries-balance", carryReason: "user" }, "5000");
    expect(loan.carryByUser).toBe(false);
  });
});
