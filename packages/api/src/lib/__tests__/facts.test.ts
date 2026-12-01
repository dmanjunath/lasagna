import { describe, it, expect } from "vitest";
import { debtFactsFrom } from "../facts.js";
import type { DebtAccount } from "../debt-accounts.js";

function card(over: Partial<DebtAccount> & { id: string }): DebtAccount {
  return {
    name: "Card", mask: null, type: "credit", subtype: null, balance: 1000, apr: 20,
    minimumPayment: 25, minimumPaymentEstimated: true, minimumPaymentAssumedApr: null, termMonths: null,
    originationDate: null, payoffDate: null, propertyAccountId: null, liabilitySource: null,
    liabilityLastSyncedAt: null, lastUpdated: null, lastStatementBalance: null, lastPaymentAmount: null,
    paidInFullMonthly: false, ...over,
  };
}

describe("debtFactsFrom splits needsRate by why the card is off the plan", () => {
  const debts = [
    card({ id: "plan", balance: 5000, apr: 22 }),
    card({ id: "clears", balance: 800, paidInFullMonthly: true }),
    card({ id: "norate", balance: 300, apr: null }),
    card({ id: "unsure", balance: 450.5, apr: 24, carryStatus: "not-sure" }),
    card({ id: "unsure-norate", balance: 100, apr: null, carryStatus: "not-sure" }),
  ];
  const { debtOnPayoffPlan } = debtFactsFrom(6650.5, debts);

  it("keeps the combined needsRate for older clients", () => {
    expect(debtOnPayoffPlan.amount).toBe(5000);
    expect(debtOnPayoffPlan.notInPlan.amount).toBe(1650.5);
    expect(debtOnPayoffPlan.notInPlan.count).toBe(4);
    expect(debtOnPayoffPlan.notInPlan.clearsMonthly).toEqual({ amount: 800, count: 1 });
    expect(debtOnPayoffPlan.notInPlan.needsRate).toEqual({ amount: 850.5, count: 3 });
  });

  it("adds the split: no rate on file vs could not tell it carries a balance", () => {
    expect(debtOnPayoffPlan.notInPlan.noRate).toEqual({ amount: 300, count: 1 });
    expect(debtOnPayoffPlan.notInPlan.unknownCarry).toEqual({ amount: 550.5, count: 2 });
  });
});
