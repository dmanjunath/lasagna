import { eq, desc, and, sql, accounts, balanceSnapshots, parseLoanMetadata } from "@lasagna/core";
import { db } from "./db.js";

/**
 * The daily card check's answer (lib/card-carry-check.ts), stored on the
 * account. Null on a card never checked, on a check that failed, and on every
 * loan.
 */
export const CARRY_STATUSES = ["pays-in-full", "carries-balance", "not-sure"] as const;
export type CarryStatus = (typeof CARRY_STATUSES)[number];

/** A stored value, narrowed. Anything this code did not write reads as never checked. */
export function asCarryStatus(value: string | null | undefined): CarryStatus | null {
  return (CARRY_STATUSES as readonly string[]).includes(value ?? "") ? (value as CarryStatus) : null;
}

/**
 * `carry_reason` on a row the user answered themselves ("I carry a balance on
 * this card", in the card details form). The card check never writes it and
 * never overwrites a row that carries it (lib/card-carry-check.ts).
 */
export const USER_CARRY_REASON = "user";

/** Whether a stored carry answer is the user's own "I carry a balance". */
export function isUserCarry(status: string | null | undefined, reason: string | null | undefined): boolean {
  return asCarryStatus(status) === "carries-balance" && reason === USER_CARRY_REASON;
}

/**
 * One credit/loan account with its rate and payment resolved. `apr` is the
 * single source of truth for a per-account rate: both the debt page and the
 * priority ladder read it, so they can never disagree about the same account.
 */
export interface DebtAccount {
  id: string;
  name: string;
  mask: string | null;
  type: string;
  subtype: string | null;
  balance: number;
  /** Annual rate in percent (6.5 = 6.5%), or null when the account has none on file. */
  apr: number | null;
  minimumPayment: number;
  /**
   * True when `minimumPayment` was derived here rather than reported by the
   * lender. A step that funds this account must say so rather than presenting
   * an estimate as the lender's own number.
   */
  minimumPaymentEstimated: boolean;
  /**
   * The rate the minimum was AMORTISED AT when we had to invent one, or null.
   *
   * Only the mortgage branch below invents a rate, and until now it did so
   * silently: every other estimate on the path says it is one, and this one
   * quoted a payment worked out from a number nobody supplied. Whatever shows
   * the payment shows this beside it.
   */
  minimumPaymentAssumedApr: number | null;
  termMonths: number | null;
  originationDate: string | null;
  payoffDate: string | null;
  propertyAccountId: string | null;
  liabilitySource: "plaid" | "manual" | null;
  liabilityLastSyncedAt: string | null;
  lastUpdated: Date | null;
  /**
   * A credit card's last statement balance and last payment, or null. Together
   * they say whether the card is paid in full each month (a transactor) or
   * carries a balance (a revolver) — see `creditCardPaysInFull`. Null on a loan,
   * which has no revolving statement, and on a card that reports neither.
   */
  lastStatementBalance: number | null;
  lastPaymentAmount: number | null;
  /**
   * The user's own designation that this card is paid in full every month. A
   * fallback for banks that report no statement/payment data: it makes the card
   * a transactor regardless of what sync knows. Credit cards only.
   */
  paidInFullMonthly: boolean;
  /**
   * The card check's answer, read only where the user flag and the statement
   * fields leave the question open. Optional so a hand-built fixture without it
   * reads as never checked.
   */
  carryStatus?: CarryStatus | null;
  /**
   * The user said "I carry a balance on this card". Ranks below their own
   * paid-in-full answer and above everything else. Optional for the same
   * reason as carryStatus.
   */
  carryByUser?: boolean;
}

/**
 * The rule behind `creditCardPaysInFull`, over the two raw numbers, so a caller
 * with its own account shape (the insights engine) applies the same test.
 *
 * The signal Plaid reports on the first sync, no transaction history needed:
 * did the last payment cover the last statement. A statement of nothing owed is
 * paid by definition. When the statement is missing, or a balance was owed and
 * no payment is on file, we cannot tell — and an unknown card is treated as a
 * carrier rather than dropped on a guess. A dollar of slack absorbs rounding.
 */
export function statementPaidInFull(
  lastStatementBalance: number | null,
  lastPaymentAmount: number | null,
): boolean {
  if (lastStatementBalance == null) return false;
  if (lastStatementBalance <= 0) return true;
  if (lastPaymentAmount == null) return false;
  return lastPaymentAmount >= lastStatementBalance - 1;
}

/**
 * How a balance behaves from one statement to the next, which is what decides
 * whether paying it off is worth anything.
 *
 *  - `clears-monthly` — the statement is settled in full each period, so the
 *    balance costs no interest whatever rate is on the account.
 *  - `revolving` — a balance is carried into the next period, so it accrues.
 *    Every loan is here: a loan has no statement to clear.
 *  - `unknown-behaviour` — a card whose bank reports no statement, or reports
 *    one owing with no payment against it. We cannot tell.
 *
 * Behaviour and RATE are separate questions, and this is the one that settles a
 * payoff step. A card with no APR on file reads as expensive to anything
 * ordering debts by rate, so /financial-level made "pay off this card" the
 * user's top priority while /debt filed the same card as costing nothing. The
 * behaviour is evidence and the missing rate is an assumption, so the evidence
 * wins: a card that clears every month gets no payoff step on any surface.
 *
 * An unknown card with a rate on file is planned like a revolving one: the rate
 * is evidence of what it costs, so it keeps its payoff step. An unknown card
 * with NO rate has neither signal, and ranking it as expensive is exactly the
 * guess that made the journey and /debt disagree. It gets no payoff step on any
 * surface and is flagged once, on /debt, as a rate to add (`payoffStanding`).
 * It is named apart from `revolving` because "we have not seen it clear" and
 * "we watched it carry" are not the same claim, and nothing may state the
 * second when it only has the first.
 */
export type DebtBehaviour = "clears-monthly" | "revolving" | "unknown-behaviour";

/** What `debtBehaviour` reads. A narrower shape than DebtAccount so the insights engine can pass its own rows. */
export type CardFacts = Pick<
  DebtAccount,
  "type" | "paidInFullMonthly" | "lastStatementBalance" | "lastPaymentAmount" | "carryStatus" | "carryByUser"
>;

export function debtBehaviour(account: CardFacts): DebtBehaviour {
  // A loan has no statement cycle to clear. It carries, by construction.
  if (account.type !== "credit") return "revolving";
  // A manual designation is the fallback when the bank reports no statement data.
  if (account.paidInFullMonthly) return "clears-monthly";
  // The user's own "I carry a balance" (the card details form). Their word
  // outranks the bank's statement fields and the card check, and only their
  // paid-in-full answer outranks it. A card with no rate is then planned at
  // the assumed rate, as any payoff card with no rate is.
  if (account.carryByUser) return "revolving";
  if (statementPaidInFull(account.lastStatementBalance, account.lastPaymentAmount))
    return "clears-monthly";
  // A statement owing with a payment against it that did not cover it is the
  // one case we have actually WATCHED carry. Everything else is a gap in what
  // the bank reports.
  if (account.lastStatementBalance != null && account.lastPaymentAmount != null)
    return "revolving";
  // The gap the card check fills, read from the card's own transactions. Below
  // the user and the bank on purpose: it is a model's reading of the evidence,
  // and both of those are the evidence.
  if (account.carryStatus === "pays-in-full") return "clears-monthly";
  if (account.carryStatus === "carries-balance") return "revolving";
  return "unknown-behaviour";
}

/**
 * Whether a credit card is paid in full each month rather than carrying a
 * balance. A transactor's current balance is this month's spending, cleared by
 * the due date, so it is not a debt to plan a payoff for.
 */
export function creditCardPaysInFull(account: DebtAccount): boolean {
  return debtBehaviour(account) === "clears-monthly";
}

/**
 * Where a debt sits in a payoff plan. The one rule every surface reads (the
 * journey, v1 candidates, the debt-free milestone, /debt and chat), so no two
 * of them can give one card opposite advice.
 *
 *  - `payoff` — gets a payoff step: a loan, a card we watched carry, or an
 *    unknown card whose rate is on file.
 *  - `clears-monthly` — costs no interest, so it never gets a payoff step.
 *  - `needs-rate` — unknown behaviour and no rate. Off every plan until the
 *    user adds the rate.
 */
export type PayoffStanding = "payoff" | "clears-monthly" | "needs-rate";

export function payoffStanding(account: CardFacts & Pick<DebtAccount, "apr">): PayoffStanding {
  const behaviour = debtBehaviour(account);
  if (behaviour === "clears-monthly") return "clears-monthly";
  // A card the check looked at and could not call is off the plan whatever its
  // rate: ranking it would be the same guess a missing rate is.
  if (behaviour === "unknown-behaviour" && (account.apr == null || account.carryStatus === "not-sure"))
    return "needs-rate";
  return "payoff";
}

/**
 * Why a `needs-rate` debt is off the plan, so no surface describes a card with a
 * rate on file as missing one.
 *
 *  - `no-rate` — never checked (or not decided by the check) and no rate on file.
 *  - `unknown-carry` — the card check could not tell whether it carries a
 *    balance. Adding a rate does not move it, so this wins even with no rate.
 *
 * Null for every debt that is not `needs-rate`.
 */
export type NeedsRateReason = "no-rate" | "unknown-carry";

export function needsRateReason(account: CardFacts & Pick<DebtAccount, "apr">): NeedsRateReason | null {
  if (payoffStanding(account) !== "needs-rate") return null;
  return account.carryStatus === "not-sure" ? "unknown-carry" : "no-rate";
}

/**
 * How chat is told where a debt stands, in words it can repeat to the user.
 *
 * The raw standing ("needs-rate") leaked into replies verbatim, and a hint in
 * the tool description did not stop the model calling an unrated card
 * expensive. So each debt carries a plain label and, when the plan leaves it
 * out, the instruction itself.
 */
export function payoffPlanForChat(
  standing: PayoffStanding,
  reason: NeedsRateReason | null = null,
): {
  payoffPlan: string;
  guidance: string | null;
} {
  if (standing === "clears-monthly") {
    return {
      payoffPlan: "clears every month, costs no interest",
      guidance: "Costs no interest because it clears every month. Never a payoff priority.",
    };
  }
  if (standing === "needs-rate" && reason === "unknown-carry") {
    return {
      payoffPlan: "not sure it carries a balance",
      guidance:
        "We could not tell whether this card carries a balance from month to month, so it is not in the payoff plan. Do not call it expensive, cheap, or a priority, and do not guess whether it carries a balance. If it has a rate, do not say the rate is missing. Tell the user to use Add details for this card on the Debt page.",
    };
  }
  if (standing === "needs-rate") {
    return {
      payoffPlan: "rate not on file",
      guidance:
        "We do not know this card's rate or whether it carries a balance month to month. Do not call it expensive, cheap, or a priority, and do not guess its rate. Do not compare it to typical card rates. Tell the user to add the rate on the Debt page.",
    };
  }
  return { payoffPlan: "in payoff plan", guidance: null };
}

/**
 * The rate a mortgage payment is amortised at when the account reports none.
 *
 * A stand-in for ordering and for a payment estimate, never a claim about this
 * loan. Anything that shows a payment worked out from it says so.
 */
const DEFAULT_MORTGAGE_APR = 6.5;

/**
 * Resolve an account's APR from its stored metadata.
 *
 * Chain: typed card `aprs[].purchase_apr` (then the first APR listed) →
 * typed loan `interestRatePercentage` → legacy raw `interestRate`. Returns
 * null when no rate is on file — a missing rate is not a zero rate.
 */
export function resolveDebtApr(metadata: string | null): number | null {
  const typedMeta = parseLoanMetadata(metadata);

  if (typedMeta) {
    if (typedMeta.type === "credit_card") {
      const purchaseApr = typedMeta.aprs?.find((a) => a.aprType === "purchase_apr");
      return purchaseApr?.aprPercentage ?? typedMeta.aprs?.[0]?.aprPercentage ?? null;
    }
    return typedMeta.interestRatePercentage ?? null;
  }

  // Legacy raw fallback (seed/legacy data without a type discriminant).
  if (!metadata) return null;
  try {
    const raw = JSON.parse(metadata);
    return typeof raw.interestRate === "number" ? raw.interestRate : null;
  } catch {
    return null;
  }
}

/** A mortgage by its subtype, or by its name when the subtype is missing. */
export function isMortgageAccount(account: { subtype: string | null; name: string | null }): boolean {
  return account.subtype === "mortgage" || !!account.name?.toLowerCase().includes("mortgage");
}

/** All of a tenant's credit/loan accounts that count toward net worth. */
export async function resolveDebtAccounts(tenantId: string): Promise<DebtAccount[]> {
  const accts = await db.query.accounts.findMany({
    where: and(
      eq(accounts.tenantId, tenantId),
      sql`${accounts.type} IN ('credit', 'loan')`,
      eq(accounts.excludeFromNetWorth, false),
    ),
  });

  return Promise.all(
    accts.map(async (acct) => {
      const latest = await db.query.balanceSnapshots.findFirst({
        where: eq(balanceSnapshots.accountId, acct.id),
        orderBy: [desc(balanceSnapshots.snapshotAt)],
      });

      const balance = Math.abs(parseFloat(latest?.balance ?? "0"));

      // Parse typed liability metadata
      const typedMeta = parseLoanMetadata(acct.metadata ?? null);

      // Legacy raw fallback (for seed/legacy data without a type discriminant)
      let termMonths: number | null = null;
      let originationDate: string | null = null;
      // Typed metadata FIRST. The raw block below was written as a legacy
      // fallback and guarded on `!typedMeta`, so every Plaid-synced loan, which
      // always carries a type discriminant, skipped it and reported no
      // origination date and no term at all. `MortgageMetadata` has declared
      // both fields the whole time. The effect was that a mortgage taken out in
      // 2022 had no schedule to date, and was dated thirty years from today.
      if (typedMeta) {
        if ("originationDate" in typedMeta && typeof typedMeta.originationDate === "string") {
          originationDate = typedMeta.originationDate;
        }
        if ("loanTermYears" in typedMeta && typeof typedMeta.loanTermYears === "number") {
          termMonths = Math.round(typedMeta.loanTermYears * 12);
        } else if (
          typedMeta.type === "mortgage" &&
          typeof typedMeta.loanTerm === "string" &&
          /^\s*(\d+)\s*year/i.test(typedMeta.loanTerm)
        ) {
          termMonths = Number(/^\s*(\d+)\s*year/i.exec(typedMeta.loanTerm)![1]) * 12;
        }
      } else if (acct.metadata) {
        try {
          const raw = JSON.parse(acct.metadata);
          // The metadata never carries `termMonths`: Plaid reports a mortgage's
          // term as `loanTerm` ("30 year") and the manual form writes
          // `loanTermYears`, so reading only the first key left every loan with
          // no term and no schedule to date it from.
          termMonths =
            typeof raw.termMonths === "number"
              ? raw.termMonths
              : typeof raw.loanTermYears === "number"
                ? Math.round(raw.loanTermYears * 12)
                : typeof raw.loanTerm === "string" && /^\s*(\d+)\s*year/i.test(raw.loanTerm)
                  ? Number(/^\s*(\d+)\s*year/i.exec(raw.loanTerm)![1]) * 12
                  : null;
          originationDate = typeof raw.originationDate === "string" ? raw.originationDate : null;
        } catch {
          // malformed — leave null
        }
      }

      // Metadata first, then the accounts.apr column. Quick import writes the
      // rate to the column only, so reading metadata alone left those debts
      // with no rate on /debt, the journey and chat.
      const columnApr = acct.apr != null ? parseFloat(acct.apr) : NaN;
      const interestRate =
        resolveDebtApr(acct.metadata ?? null) ?? (Number.isFinite(columnApr) ? columnApr : null);

      // Resolve payoffDate
      let payoffDate: string | null = null;
      if (typedMeta) {
        if (typedMeta.type === "mortgage") {
          payoffDate = typedMeta.maturityDate ?? null;
        } else if (typedMeta.type === "student_loan") {
          payoffDate = typedMeta.expectedPayoffDate ?? null;
        } else if (typedMeta.type === "other_loan") {
          payoffDate = typedMeta.maturityDate ?? null;
        }
        // credit_card: payoffDate stays null — calculated client-side
      }

      // Resolve minimumPayment (3-step fallback)
      let minimumPayment: number;
      let minimumPaymentAssumedApr: number | null = null;
      const isMortgage = isMortgageAccount(acct);

      let typedMinPayment: number | undefined;
      if (typedMeta) {
        if (typedMeta.type === "mortgage" && typedMeta.nextMonthlyPayment != null) {
          typedMinPayment = typedMeta.nextMonthlyPayment;
        } else if ("minimumPaymentAmount" in typedMeta && typedMeta.minimumPaymentAmount != null) {
          typedMinPayment = typedMeta.minimumPaymentAmount;
        }
      }

      if (typedMinPayment != null) {
        minimumPayment = typedMinPayment;
      } else if (acct.type === "credit") {
        const monthlyInterest = interestRate ? balance * (interestRate / 100 / 12) : 0;
        minimumPayment = Math.max(balance * 0.02, monthlyInterest + balance * 0.01, 25);
      } else if (isMortgage && !termMonths) {
        const rate = interestRate ?? DEFAULT_MORTGAGE_APR;
        if (interestRate == null) minimumPaymentAssumedApr = DEFAULT_MORTGAGE_APR;
        const r = rate / 100 / 12;
        const n = 360;
        minimumPayment =
          r > 0 ? (balance * (r * Math.pow(1 + r, n))) / (Math.pow(1 + r, n) - 1) : balance / n;
      } else if (termMonths && originationDate) {
        const originated = new Date(originationDate);
        // Counted in calendar months, not in average-length ones. Dividing by
        // 30.44 days makes the answer depend on which day of the month it is
        // run: a loan originated exactly twelve months ago measured 11.99 and
        // floored to 11, so its payment moved as the calendar rolled past the
        // day of the month it started on.
        // UTC on BOTH sides. An origination date is a bare "YYYY-MM-DD", which
        // parses as midnight UTC, so comparing it against local calendar parts
        // makes the answer depend on the machine's timezone as well as the day.
        const now = new Date();
        const monthsElapsed =
          (now.getUTCFullYear() - originated.getUTCFullYear()) * 12 +
          (now.getUTCMonth() - originated.getUTCMonth()) -
          (now.getUTCDate() < originated.getUTCDate() ? 1 : 0);
        const remaining = termMonths - monthsElapsed;
        // A loan past its own term has no schedule left to spread the balance
        // over. Clamping the months remaining to 1 asked for the entire balance
        // as a monthly payment, so a $27,537 auto loan whose term ran out
        // reported a minimum of $27,537 a month. Past the term the schedule
        // tells us nothing, so it falls back to the same estimate a balance
        // with no schedule at all gets.
        minimumPayment = remaining >= 1 ? balance / remaining : Math.max(balance * 0.02, 25);
      } else {
        minimumPayment = Math.max(balance * 0.02, 25);
      }

      minimumPayment = Math.round(minimumPayment * 100) / 100;
      const minimumPaymentEstimated = typedMinPayment == null;

      // Statement/payment behaviour is a credit card concept; a loan has neither.
      const lastStatementBalance =
        typedMeta?.type === "credit_card" ? typedMeta.lastStatementBalance ?? null : null;
      const lastPaymentAmount =
        typedMeta?.type === "credit_card" ? typedMeta.lastPaymentAmount ?? null : null;

      return {
        id: acct.id,
        name: acct.name,
        mask: acct.mask ?? null,
        type: acct.type,
        subtype: acct.subtype,
        balance,
        apr: interestRate,
        minimumPayment,
        minimumPaymentEstimated,
        minimumPaymentAssumedApr,
        termMonths,
        originationDate,
        payoffDate,
        propertyAccountId: acct.propertyAccountId ?? null,
        liabilitySource: typedMeta?.source ?? null,
        liabilityLastSyncedAt: typedMeta?.lastSyncedAt ?? null,
        lastUpdated: latest?.snapshotAt ?? null,
        lastStatementBalance,
        lastPaymentAmount,
        paidInFullMonthly: acct.paidInFullMonthly,
        // Credit cards only: a loan never carries a card check's answer.
        carryStatus: acct.type === "credit" ? asCarryStatus(acct.carryStatus) : null,
        carryByUser: acct.type === "credit" && isUserCarry(acct.carryStatus, acct.carryReason),
      };
    }),
  );
}
