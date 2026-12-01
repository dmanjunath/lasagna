import { z } from "zod";
import { llmGenerateObject } from "./llm.js";
import { actionExpiry, doneActionsSince } from "./action-ttl.js";
import { getModel } from "../agent/index.js";
import { isTenantDisabled } from "./billing.js";
import { db } from "./db.js";
import { env } from "./env.js";
import { buildAliasMap, scrub, descrub } from "./pii-scrubber.js";
import {
  accounts,
  balanceSnapshots,
  holdings,
  securities,
  insights,
  financialProfiles,
  transactions,
  categories,
  categoryGroups,
  goals,
  goalAccounts,
  taxDocuments,
  users,
  eq,
  and,
  desc,
  sql,
  inArray,
  notInArray,
} from "@lasagna/core";
import {
  excludedTxnAccountIds,
  fetchAccountsWithBalances,
} from "./account-balances.js";
import { buildGoalAccountMap, resolveGoalAmount } from "./goal-progress.js";
import { buildPathReadiness } from "../services/retirement-readiness.js";
import { asCarryStatus, debtBehaviour, isUserCarry, type CardFacts } from "./debt-accounts.js";

/** The fields of this engine's account row that the card rules read. */
type EngineCardRow = {
  type: string;
  metadata: Record<string, unknown> | null;
  paidInFullMonthly?: boolean;
  carryStatus?: string | null;
  carryReason?: string | null;
};

/** This engine's account row, as the shared behaviour rule reads it. */
function cardFacts(a: EngineCardRow): CardFacts {
  const meta = a.metadata ?? {};
  return {
    type: a.type,
    paidInFullMonthly: a.paidInFullMonthly ?? false,
    lastStatementBalance: typeof meta.lastStatementBalance === "number" ? meta.lastStatementBalance : null,
    lastPaymentAmount: typeof meta.lastPaymentAmount === "number" ? meta.lastPaymentAmount : null,
    carryStatus: asCarryStatus(a.carryStatus),
    carryByUser: a.type === "credit" && isUserCarry(a.carryStatus, a.carryReason),
  };
}

/**
 * Whether this account is a credit card cleared in full each month. Such a card
 * is this month's spending, not a debt, so it is left out of the debt trajectory
 * the model reasons over. Reads through `debtBehaviour`, the rule every surface
 * uses, so the user flag, the statement fields and the card check rank the same
 * here as on the journey and /debt.
 */
export function debtAccountPaidInFull(a: EngineCardRow): boolean {
  return debtBehaviour(cardFacts(a)) === "clears-monthly";
}

/**
 * A card the check looked at and could not call. Off every payoff plan
 * (`payoffStanding` says needs-rate), so it is not handed to the model as debt.
 */
export function debtAccountCarryNotSure(a: EngineCardRow): boolean {
  const facts = cardFacts(a);
  return facts.carryStatus === "not-sure" && debtBehaviour(facts) === "unknown-behaviour";
}
import { readFixedJourneyForTenant } from "./journey-state.js";
import { INVEST_RATE_ENOUGH, STAGE_BASE_TITLES, STAGE_KEYS, type JourneyView } from "./journey-stages.js";
import { GOAL_PREFIX, actionKeyOrNull, activeGoals, isActionKey, unlockedActionGoals } from "./action-keys.js";
import { readActionSeeds } from "./plan-inputs.js";
import type { ActionSeed } from "./action-seeds.js";
import {
  readHouseholdProfile,
  readOwnerPersonalProfile,
  resolveProfile,
  type ResolvedProfile,
} from "./profile-resolver.js";

interface FinancialSnapshot {
  accounts: Array<{
    name: string;
    type: string;
    subtype: string | null;
    balance: number;
    balanceDelta30d: number | null;
    metadata: Record<string, unknown> | null;
  }>;
  holdings: Array<{
    ticker: string;
    name: string;
    quantity: number;
    value: number;
    costBasis: number | null;
    accountName: string;
  }>;
  profile: {
    annualIncome: number | null;
    filingStatus: string | null;
    stateOfResidence: string | null;
    riskTolerance: string | null;
    retirementAge: number | null;
    /** The most the employer adds, percent of pay (rate x limit / 100). Null while unknown. */
    maxEmployerMatchPercent: number | null;
    employerMatchRatePct: number | null;
    employerMatchLimitPct: number | null;
    hasWorkplacePlan: boolean | null;
    workplaceContributionPercent: number | null;
    age: number | null;
  } | null;
  summary: {
    netWorth: number;
    totalAssets: number;
    totalLiabilities: number;
    totalDepository: number;
    totalInvestment: number;
    totalCredit: number;
    totalLoan: number;
    monthlyIncome: number;
    monthlyExpensesCurrent: number;
    monthlyExpensesPrior: number;
    savingsRateCurrent: number | null;
    savingsRatePrior: number | null;
  };
  spending: {
    analysisMonthLabel: string;
    analysisMonth: Array<{ category: string; total: number }>;
    priorMonth: Array<{ category: string; total: number }>;
    topMerchants: Array<{ merchant: string; total: number }>;
    recurringCharges: Array<{ merchant: string; monthlyAvg: number }>;
    inProgressMonth: {
      label: string;
      totalSpendSoFar: number;
      recentMonthlyAvgSpend: number;
    };
  };
  goals: Array<{
    name: string;
    targetAmount: number;
    currentAmount: number;
    deadline: string | null;
    status: string;
    projectedCompletionDate: string | null;
  }>;
  debtTrajectory: Array<{
    name: string;
    balance: number;
    /** The rate on file, or null when the account has none. Never a substitute. */
    interestRate: number | null;
    minimumPayment: number | null;
    monthsToPayoff: number | null;
    totalInterestRemaining: number | null;
  }>;
  /**
   * Credit cards cleared in full every month. The balance is this month's
   * spending, not debt: never a payoff target. Listed so the model can name
   * them to steer AROUND, not act on.
   */
  paidInFullCards: Array<{ name: string; balance: number }>;
  taxDocuments: Array<{
    documentType: string | null;
    taxYear: number | null;
    fields: Record<string, unknown>;
    summary: string;
  }>;
}

interface GeneratedInsight {
  category: "portfolio" | "debt" | "tax" | "savings" | "general";
  urgency: "low" | "medium" | "high" | "critical";
  /** How much work the action is. Absent on a model that skipped the field. */
  effort?: "quick" | "moderate" | "involved";
  type: string;
  title: string;
  description: string;
  impact: string;
  impactColor: "green" | "amber" | "red";
  chatPrompt: string;
  /** The key of the path step this action serves, or "none". */
  pathStepKey?: string;
  /** The id of an action already on the list that this one carries on. */
  continuesId?: string;
  /** The id of the plan's seed this action is written for (planSeedsBlock). */
  seed?: string;
  /** True when the action is about a spending category running over its usual month. */
  overspend?: boolean;
}

/**
 * The structured-output contract for a generation.
 *
 * Every constrained field is a plain string rather than a z.enum, for two
 * reasons: the insert loop already validates each one against its allowed set
 * and falls back when the model answers with something else, so an enum here
 * would only restate a rule that is enforced downstream anyway; and enums
 * serialize to a JSON-Schema construct the OpenRouter -> Bedrock route for this
 * model tier has rejected outright before (see strategySchema's note on
 * maxItems). The shape mirrors GeneratedInsight, which is what the loop reads.
 *
 * Wrapped in an object because the root of a structured-output schema cannot be
 * an array.
 *
 * Only title and description are required, because a schema stricter than its
 * consumer is a self-inflicted failure: generateObject throws on the WHOLE
 * response if one field of one action is missing, where the insert loop below
 * already reads every one of these as optional and falls back. Requiring them
 * here would turn a response with nine good actions and one missing impact
 * label into another call that bills in full and returns nothing, which is the
 * exact failure this change exists to remove. The prompt still asks for all of
 * them.
 */
const insightsPayloadSchema = z.object({
  insights: z.array(
    z.object({
      title: z.string(),
      description: z.string(),
      category: z.string().optional(),
      urgency: z.string().optional(),
      effort: z.string().optional(),
      type: z.string().optional(),
      impact: z.string().optional(),
      impactColor: z.string().optional(),
      chatPrompt: z.string().optional(),
      pathStepKey: z.string().optional(),
      continuesId: z.string().optional(),
      seed: z.string().optional(),
      overspend: z.boolean().optional(),
    }),
  ),
});

/**
 * Every holding this tenant owns, joined to the security that names it.
 *
 * One definition, because two readers need the same answer: the snapshot the
 * model reasons over, and `heldSecurityNames` below, which decides whether an
 * action names something the reader actually holds. Two copies of this query
 * would be two different sets of holdings the day one of them gained a filter.
 */
function readHoldingRows(tenantId: string) {
  return db
    .select({
      ticker: securities.tickerSymbol,
      secName: securities.name,
      quantity: holdings.quantity,
      value: holdings.institutionValue,
      costBasis: holdings.costBasis,
      accountName: accounts.name,
    })
    .from(holdings)
    .innerJoin(securities, eq(holdings.securityId, securities.id))
    .innerJoin(accounts, eq(holdings.accountId, accounts.id))
    .where(eq(holdings.tenantId, tenantId));
}

async function ownerRetirementVerdict(
  tenantId: string,
  canRun: boolean,
  monthlyIncome: number,
): Promise<string | null> {
  if (!canRun) return null;
  const owner = await db.query.users.findFirst({
    where: and(eq(users.tenantId, tenantId), eq(users.role, "owner")),
    columns: { id: true },
  });
  if (!owner) return null;
  const readiness = await buildPathReadiness(tenantId, owner.id, monthlyIncome).catch(() => null);
  return readiness?.verdict ?? null;
}

async function gatherFinancialData(
  tenantId: string
): Promise<FinancialSnapshot> {
  const now = new Date();
  // Spending/cash-flow analysis runs on the last COMPLETE month, not the partial
  // in-progress one: mid-month, income is partial (e.g. 1 of 2 paychecks in) while
  // most expenses have landed, which fabricates "negative cash flow" and spike
  // signals. The in-progress month is only surfaced if its month-to-date total is a
  // significant anomaly vs the recent complete months (see the SPENDING lens).
  const inProgressMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const analysisMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const analysisMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
  const priorMonthStart = new Date(now.getFullYear(), now.getMonth() - 2, 1);
  const priorMonthEnd = new Date(now.getFullYear(), now.getMonth() - 1, 0, 23, 59, 59);
  const baselineStart = new Date(now.getFullYear(), now.getMonth() - 3, 1);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 3, 1);

  // Accounts base
  const accts = await db
    .select({
      name: accounts.name,
      type: accounts.type,
      subtype: accounts.subtype,
      metadata: accounts.metadata,
      accountId: accounts.id,
      excludeFromNetWorth: accounts.excludeFromNetWorth,
      invertBalance: accounts.invertBalance,
      // The person's own "I pay this in full every month". Without it the
      // paid-in-full check below could only read the bank's statement fields,
      // which many cards never report, and a card the person clears monthly
      // went to the model as debt to pay off.
      paidInFullMonthly: accounts.paidInFullMonthly,
      // The daily card check's answer, read through the same rule as above.
      carryStatus: accounts.carryStatus,
      carryReason: accounts.carryReason,
    })
    .from(accounts)
    .where(eq(accounts.tenantId, tenantId));

  // Accounts with current + 30-days-ago balances
  const accountsWithBalances = await Promise.all(
    accts.map(async (a) => {
      const [snap, oldSnap] = await Promise.all([
        db
          .select({ balance: balanceSnapshots.balance })
          .from(balanceSnapshots)
          .where(eq(balanceSnapshots.accountId, a.accountId))
          .orderBy(desc(balanceSnapshots.snapshotAt))
          .limit(1),
        db
          .select({ balance: balanceSnapshots.balance })
          .from(balanceSnapshots)
          .where(
            and(
              eq(balanceSnapshots.accountId, a.accountId),
              sql`${balanceSnapshots.snapshotAt} <= ${thirtyDaysAgo.toISOString()}`
            )
          )
          .orderBy(desc(balanceSnapshots.snapshotAt))
          .limit(1),
      ]);

      let metadata: Record<string, unknown> | null = null;
      try {
        if (a.metadata) metadata = JSON.parse(a.metadata);
      } catch {
        /* ignore */
      }

      const currentBal = parseFloat(snap[0]?.balance || "0");
      const oldBal = oldSnap[0] ? parseFloat(oldSnap[0].balance ?? "0") : null;

      return {
        name: a.name,
        type: a.type,
        subtype: a.subtype,
        balance: currentBal,
        balanceDelta30d:
          oldBal !== null
            ? Math.round((currentBal - oldBal) * 100) / 100
            : null,
        metadata,
        excludeFromNetWorth: a.excludeFromNetWorth,
        invertBalance: a.invertBalance,
        paidInFullMonthly: a.paidInFullMonthly,
        carryStatus: a.carryStatus,
        carryReason: a.carryReason,
      };
    })
  );

  // Holdings
  const holdingRows = await readHoldingRows(tenantId);

  const holdingsData = holdingRows.map((h) => ({
    ticker: h.ticker || "Unknown",
    name: h.secName || "Unknown",
    quantity: parseFloat(h.quantity || "0"),
    value: parseFloat(h.value || "0"),
    costBasis: h.costBasis ? parseFloat(h.costBasis) : null,
    accountName: h.accountName,
  }));

  // Profile — session-less cron: household fields from the tenant profile,
  // personal fields (income, DOB/age, risk, retirement age, match) from the
  // tenant OWNER's personal profile.
  const [householdRow, ownerPersonal] = await Promise.all([
    readHouseholdProfile(tenantId),
    readOwnerPersonalProfile(tenantId),
  ]);
  const resolvedOwner = resolveProfile(householdRow ?? null, ownerPersonal ?? null);

  let profile: FinancialSnapshot["profile"] = null;
  if (householdRow || ownerPersonal) {
    profile = snapshotProfile(resolvedOwner);
  }

  // Summary totals
  let totalAssets = 0,
    totalLiabilities = 0,
    totalDepository = 0,
    totalInvestment = 0,
    totalCredit = 0,
    totalLoan = 0;

  for (const a of accountsWithBalances) {
    if (a.excludeFromNetWorth) continue;
    const effBalance = a.invertBalance ? -a.balance : a.balance;
    if (a.type === "credit" || a.type === "loan") {
      totalLiabilities += effBalance;
      if (a.type === "credit") totalCredit += effBalance;
      if (a.type === "loan") totalLoan += effBalance;
    } else {
      totalAssets += effBalance;
      if (a.type === "depository") totalDepository += effBalance;
      if (a.type === "investment") totalInvestment += effBalance;
    }
  }

  // Accounts whose transactions the user has hidden from spending views
  const excludedTxnIds = await excludedTxnAccountIds(tenantId);

  // Spending: current and prior month
  // Classification via taxonomy group type; labels are tenant display names
  // (spec: insights read names via join).
  const categoryNameExpr = sql<string>`coalesce(${categories.name}, 'Other')`;
  const [currentSpendRows, priorSpendRows] = await Promise.all([
    db
      .select({
        category: categoryNameExpr,
        total: sql<string>`coalesce(sum(${transactions.amount}), 0)`,
      })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
      .where(
        and(
          eq(transactions.tenantId, tenantId),
          sql`${transactions.amount} > 0`,
          sql`coalesce(${categoryGroups.type}::text, 'expense') NOT IN ('income', 'transfer')`,
          sql`${transactions.date} >= ${analysisMonthStart.toISOString()}`,
          sql`${transactions.date} <= ${analysisMonthEnd.toISOString()}`,
          ...(excludedTxnIds.length > 0
            ? [notInArray(transactions.accountId, excludedTxnIds)]
            : [])
        )
      )
      .groupBy(categoryNameExpr),
    db
      .select({
        category: categoryNameExpr,
        total: sql<string>`coalesce(sum(${transactions.amount}), 0)`,
      })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
      .where(
        and(
          eq(transactions.tenantId, tenantId),
          sql`${transactions.amount} > 0`,
          sql`coalesce(${categoryGroups.type}::text, 'expense') NOT IN ('income', 'transfer')`,
          sql`${transactions.date} >= ${priorMonthStart.toISOString()}`,
          sql`${transactions.date} <= ${priorMonthEnd.toISOString()}`,
          ...(excludedTxnIds.length > 0
            ? [notInArray(transactions.accountId, excludedTxnIds)]
            : [])
        )
      )
      .groupBy(categoryNameExpr),
  ]);

  const analysisMonthLabel = analysisMonthStart.toLocaleString("en-US", { month: "long", year: "numeric" });
  const inProgressMonthLabel = inProgressMonthStart.toLocaleString("en-US", { month: "long", year: "numeric" });

  // In-progress (partial) month total spend + baseline (avg of last 3 complete months).
  // Fed to the LLM only so it can decide whether the in-progress month is a SIGNIFICANT
  // anomaly worth surfacing — normal spending analysis uses the complete analysis month.
  const [inProgressSpendRow, baselineSpendRow] = await Promise.all([
    db
      .select({ total: sql<string>`coalesce(sum(${transactions.amount}), 0)` })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
      .where(
        and(
          eq(transactions.tenantId, tenantId),
          sql`${transactions.amount} > 0`,
          sql`coalesce(${categoryGroups.type}::text, 'expense') NOT IN ('income', 'transfer')`,
          sql`${transactions.date} >= ${inProgressMonthStart.toISOString()}`,
          ...(excludedTxnIds.length > 0 ? [notInArray(transactions.accountId, excludedTxnIds)] : [])
        )
      ),
    db
      .select({ total: sql<string>`coalesce(sum(${transactions.amount}), 0)` })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
      .where(
        and(
          eq(transactions.tenantId, tenantId),
          sql`${transactions.amount} > 0`,
          sql`coalesce(${categoryGroups.type}::text, 'expense') NOT IN ('income', 'transfer')`,
          sql`${transactions.date} >= ${baselineStart.toISOString()}`,
          sql`${transactions.date} <= ${analysisMonthEnd.toISOString()}`,
          ...(excludedTxnIds.length > 0 ? [notInArray(transactions.accountId, excludedTxnIds)] : [])
        )
      ),
  ]);
  const inProgressSpend = Math.round(parseFloat(inProgressSpendRow[0]?.total ?? "0") * 100) / 100;
  const baselineMonthlyAvgSpend = Math.round((parseFloat(baselineSpendRow[0]?.total ?? "0") / 3) * 100) / 100;

  // Top merchants (analysis month)
  const topMerchantRows = await db
    .select({
      merchant: transactions.merchantName,
      total: sql<string>`coalesce(sum(${transactions.amount}), 0)`,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(
      and(
        eq(transactions.tenantId, tenantId),
        sql`${transactions.amount} > 0`,
        sql`coalesce(${categoryGroups.type}::text, 'expense') NOT IN ('income', 'transfer')`,
        sql`${transactions.merchantName} IS NOT NULL`,
        sql`${transactions.date} >= ${analysisMonthStart.toISOString()}`,
        sql`${transactions.date} <= ${analysisMonthEnd.toISOString()}`,
        ...(excludedTxnIds.length > 0
          ? [notInArray(transactions.accountId, excludedTxnIds)]
          : [])
      )
    )
    .groupBy(transactions.merchantName)
    .orderBy(sql`sum(${transactions.amount}) DESC`)
    .limit(5);

  // Recurring charges: merchants appearing in 3+ of last 3 months (subscriptions + entertainment)
  const subRows = await db
    .select({
      merchant: transactions.merchantName,
      month: sql<string>`date_trunc('month', ${transactions.date})`,
      total: sql<string>`sum(${transactions.amount})`,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .where(
      and(
        eq(transactions.tenantId, tenantId),
        sql`${transactions.amount} > 0`,
        // systemKey, not group type — this targets two specific categories
        sql`${categories.systemKey} IN ('subscriptions', 'entertainment')`,
        sql`${transactions.merchantName} IS NOT NULL`,
        sql`${transactions.date} >= ${threeMonthsAgo.toISOString()}`,
        ...(excludedTxnIds.length > 0
          ? [notInArray(transactions.accountId, excludedTxnIds)]
          : [])
      )
    )
    .groupBy(
      transactions.merchantName,
      sql`date_trunc('month', ${transactions.date})`
    );

  // Compute recurring in JS
  const merchantMonthMap = new Map<
    string,
    { months: Set<string>; totals: number[] }
  >();
  for (const row of subRows) {
    const m = row.merchant || "Unknown";
    if (!merchantMonthMap.has(m))
      merchantMonthMap.set(m, { months: new Set(), totals: [] });
    const entry = merchantMonthMap.get(m)!;
    entry.months.add(row.month);
    entry.totals.push(parseFloat(row.total));
  }
  const recurringCharges = Array.from(merchantMonthMap.entries())
    .filter(([, v]) => v.months.size >= 3)
    .map(([merchant, v]) => ({
      merchant,
      monthlyAvg:
        Math.round(
          (v.totals.reduce((a, b) => a + b, 0) / v.totals.length) * 100
        ) / 100,
    }));

  // Monthly income
  const [currentIncomeRow, priorIncomeRow] = await Promise.all([
    db
      .select({
        total: sql<string>`coalesce(sum(abs(${transactions.amount})), 0)`,
      })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
      .where(
        and(
          eq(transactions.tenantId, tenantId),
          sql`coalesce(${categoryGroups.type}::text, 'expense') = 'income'`,
          sql`${transactions.date} >= ${analysisMonthStart.toISOString()}`,
          sql`${transactions.date} <= ${analysisMonthEnd.toISOString()}`,
          ...(excludedTxnIds.length > 0
            ? [notInArray(transactions.accountId, excludedTxnIds)]
            : [])
        )
      ),
    db
      .select({
        total: sql<string>`coalesce(sum(abs(${transactions.amount})), 0)`,
      })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
      .where(
        and(
          eq(transactions.tenantId, tenantId),
          sql`coalesce(${categoryGroups.type}::text, 'expense') = 'income'`,
          sql`${transactions.date} >= ${priorMonthStart.toISOString()}`,
          sql`${transactions.date} <= ${priorMonthEnd.toISOString()}`,
          ...(excludedTxnIds.length > 0
            ? [notInArray(transactions.accountId, excludedTxnIds)]
            : [])
        )
      ),
  ]);

  const monthlyIncomeCurrent = parseFloat(currentIncomeRow[0]?.total ?? "0");
  const monthlyIncomePrior = parseFloat(priorIncomeRow[0]?.total ?? "0");
  const annualIncomeFromProfile = resolvedOwner.annualIncome ?? 0;
  const effectiveMonthlyIncome =
    monthlyIncomeCurrent > 0
      ? monthlyIncomeCurrent
      : annualIncomeFromProfile / 12;
  const effectiveMonthlyIncomePrior =
    monthlyIncomePrior > 0 ? monthlyIncomePrior : annualIncomeFromProfile / 12;

  const totalCurrentExpenses = currentSpendRows.reduce(
    (s, r) => s + parseFloat(r.total),
    0
  );
  const totalPriorExpenses = priorSpendRows.reduce(
    (s, r) => s + parseFloat(r.total),
    0
  );
  const monthlySurplus = effectiveMonthlyIncome - totalCurrentExpenses;

  const savingsRateCurrent =
    effectiveMonthlyIncome > 0
      ? Math.round(
          ((effectiveMonthlyIncome - totalCurrentExpenses) /
            effectiveMonthlyIncome) *
            1000
        ) / 10
      : null;
  const savingsRatePrior =
    effectiveMonthlyIncomePrior > 0
      ? Math.round(
          ((effectiveMonthlyIncomePrior - totalPriorExpenses) /
            effectiveMonthlyIncomePrior) *
            1000
        ) / 10
      : null;

  // The retirement simulation's verdict for the owner, the same one the
  // Retirement page and the journey state. Only when there is a birth date and a
  // retirement age to run it on, as the journey requires.
  const retirementVerdict = await ownerRetirementVerdict(
    tenantId,
    resolvedOwner.age != null && resolvedOwner.retirementAge != null,
    (resolvedOwner.annualIncome ?? 0) / 12,
  );

  // Goals
  const [goalsRows, goalLinks, goalAccts] = await Promise.all([
    db
      .select()
      .from(goals)
      .where(and(eq(goals.tenantId, tenantId), eq(goals.status, "active"))),
    db.query.goalAccounts.findMany({ where: eq(goalAccounts.tenantId, tenantId) }),
    fetchAccountsWithBalances(tenantId),
  ]);
  const goalAccountMap = buildGoalAccountMap(goalLinks);
  const goalBalanceById = new Map(
    goalAccts.map((a) => [a.id, a.effectiveBalance]),
  );

  const goalsData = goalsRows.map((g) => {
    const target = parseFloat(g.targetAmount);
    let current = resolveGoalAmount(
      g.currentAmount,
      goalAccountMap.get(g.id),
      goalBalanceById,
    ).amount;

    // For retirement goals, use actual invested balance if higher than stored currentAmount
    const cat = (g.category || "").toLowerCase();
    const isRetirementGoal = cat === "retirement" || cat === "fire" || cat === "financial_independence";
    if (isRetirementGoal) {
      const actualInvested = totalInvestment + totalDepository;
      if (actualInvested > current) {
        current = actualInvested;
      }
    }

    const remaining = target - current;
    let projectedCompletion: string | null = null;

    if (remaining > 0 && isRetirementGoal && retirementVerdict === "on_track") {
      // The simulation counts growth and future saving; a straight-line gap
      // to the target does not, and must not overrule it.
      projectedCompletion = "on_track";
    } else if (remaining <= 0) {
      projectedCompletion = "completed";
    } else if (monthlySurplus > 0) {
      const monthsToGo = Math.ceil(remaining / monthlySurplus);
      // Cap at 30 years — beyond that the projection is meaningless
      if (monthsToGo <= 360) {
        const projDate = new Date();
        projDate.setMonth(projDate.getMonth() + monthsToGo);
        projectedCompletion = projDate.toISOString().slice(0, 7);
      } else {
        projectedCompletion = "unreachable_at_current_rate";
      }
    }

    return {
      name: g.name,
      targetAmount: target,
      currentAmount: Math.round(current),
      deadline: g.deadline ? g.deadline.toISOString().slice(0, 10) : null,
      status: g.status,
      projectedCompletionDate: projectedCompletion,
    };
  });

  // Debt trajectory
  const debtAccounts = accountsWithBalances.filter(
    (a) =>
      !a.excludeFromNetWorth &&
      (a.type === "credit" || a.type === "loan") &&
      // A card paid in full each month is this month's spending, not a debt to
      // recommend paying off. Keep it out of what the model reasons over.
      !debtAccountPaidInFull(a) &&
      // A card the check could not call is off every plan, so it is not debt here either.
      !debtAccountCarryNotSure(a)
  );

  // Named so the model can steer AROUND them: these clear every month and must
  // never be a payoff target, nor a place to move cash to "clear".
  const paidInFullCards = accountsWithBalances
    .filter((a) => !a.excludeFromNetWorth && a.type === "credit" && debtAccountPaidInFull(a))
    .map((a) => ({
      name: a.name,
      balance: Math.abs(a.invertBalance ? -a.balance : a.balance),
    }));

  const debtTrajectory = debtAccounts.map((a) => {
    const meta = a.metadata || {};
    // A rate we do not hold is not a rate of 0%. Flattened to zero, the model
    // was told an account carried no interest and wrote "the current interest
    // rate shows as 0%" onto a card whose own copy, two inches above, read "no
    // rate on file". Null says what is true, and the payoff arithmetic below
    // does not run on a rate nobody supplied.
    const rate =
      typeof meta.interestRate === "number" ? meta.interestRate : null;
    const minPayment =
      typeof meta.minimumPayment === "number" ? meta.minimumPayment : null;
    const balance = Math.abs(a.invertBalance ? -a.balance : a.balance);

    let monthsToPayoff: number | null = null;
    let totalInterestRemaining: number | null = null;

    if (rate !== null && minPayment && minPayment > 0 && balance > 0) {
      if (rate === 0) {
        monthsToPayoff = Math.ceil(balance / minPayment);
        totalInterestRemaining = 0;
      } else {
        const monthlyRate = rate / 100 / 12;
        if (minPayment > balance * monthlyRate) {
          monthsToPayoff = Math.ceil(
            -Math.log(1 - (balance * monthlyRate) / minPayment) /
              Math.log(1 + monthlyRate)
          );
          totalInterestRemaining =
            Math.round((minPayment * monthsToPayoff - balance) * 100) / 100;
        }
      }
    }

    return {
      name: a.name,
      balance,
      interestRate: rate,
      minimumPayment: minPayment,
      monthsToPayoff,
      totalInterestRemaining,
    };
  });

  return {
    accounts: accountsWithBalances,
    holdings: holdingsData,
    profile,
    summary: {
      netWorth: Math.round(totalAssets - totalLiabilities),
      totalAssets: Math.round(totalAssets),
      totalLiabilities: Math.round(totalLiabilities),
      totalDepository: Math.round(totalDepository),
      totalInvestment: Math.round(totalInvestment),
      totalCredit: Math.round(totalCredit),
      totalLoan: Math.round(totalLoan),
      monthlyIncome: Math.round(effectiveMonthlyIncome),
      monthlyExpensesCurrent: Math.round(totalCurrentExpenses),
      monthlyExpensesPrior: Math.round(totalPriorExpenses),
      savingsRateCurrent,
      savingsRatePrior,
    },
    spending: {
      // Spending analysis uses the last COMPLETE month vs the one before it — never the
      // partial in-progress month (which fabricates false spikes / negative cash flow).
      analysisMonthLabel,
      analysisMonth: currentSpendRows.map((r) => ({
        category: r.category,
        total: Math.round(parseFloat(r.total) * 100) / 100,
      })),
      priorMonth: priorSpendRows.map((r) => ({
        category: r.category,
        total: Math.round(parseFloat(r.total) * 100) / 100,
      })),
      topMerchants: topMerchantRows.map((r) => ({
        merchant: r.merchant || "Unknown",
        total: Math.round(parseFloat(r.total) * 100) / 100,
      })),
      recurringCharges,
      // Partial month — provided ONLY so a SIGNIFICANT anomaly can be surfaced (see SPENDING lens).
      inProgressMonth: {
        label: inProgressMonthLabel,
        totalSpendSoFar: inProgressSpend,
        recentMonthlyAvgSpend: baselineMonthlyAvgSpend,
      },
    },
    goals: goalsData,
    debtTrajectory,
    paidInFullCards,
    taxDocuments: await (async () => {
      const docs = await db
        .select({
          llmFields: taxDocuments.llmFields,
          llmSummary: taxDocuments.llmSummary,
          taxYear: taxDocuments.taxYear,
        })
        .from(taxDocuments)
        .where(eq(taxDocuments.tenantId, tenantId))
        .orderBy(desc(taxDocuments.createdAt));
      return docs.map((d) => {
        const fields = (d.llmFields ?? {}) as Record<string, unknown>;
        return {
          documentType: (fields.document_type || fields.form_type || null) as string | null,
          taxYear: d.taxYear,
          fields,
          summary: d.llmSummary,
        };
      });
    })(),
  };
}

/** The owner's profile as the actions model sees it. */
export function snapshotProfile(r: ResolvedProfile): NonNullable<FinancialSnapshot["profile"]> {
  return {
    annualIncome: r.annualIncome,
    filingStatus: r.filingStatus,
    stateOfResidence: r.stateOfResidence,
    riskTolerance: r.riskTolerance,
    retirementAge: r.retirementAge,
    maxEmployerMatchPercent: r.employerMatchPercent,
    employerMatchRatePct: r.employerMatchRatePct ?? null,
    employerMatchLimitPct: r.employerMatchLimitPct ?? null,
    hasWorkplacePlan: r.hasWorkplacePlan ?? null,
    workplaceContributionPercent: r.workplaceContributionPercent ?? null,
    age: r.age,
  };
}

export const INSIGHTS_PROMPT = `You are Lasagna's financial insights engine. Analyze the user's complete financial data and surface the most actionable, most urgent insights first. Quality over quantity: there is no minimum — do not pad with weak observations.

CRITICAL RULES:
1. Every insight MUST include at least one specific dollar amount or percentage from the actual data
2. Every insight MUST include a comparison (vs last month, vs target, vs a benchmark, vs a threshold)
3. Every insight MUST end with a concrete next step the user could take TODAY — "review", "consider", "look into", or "adjust accordingly" are NOT concrete, and neither is an observation dressed as advice. A concrete step is: "increase X by $Y", "move $X from A to B", "open an account at...", "set up automatic transfer of $X/mo". Where the step involves another company's product or pricing (a bundle, a plan, a card, a provider, a rate), NAME the option and what to ask for, and never state a figure, a rate or a discount for it: you have the user's own data and nothing else, so any price you put on somebody else's product is invented.
4. NEVER generate an insight from a lens if that lens has no data (e.g., skip spending insights if spending arrays are empty)
5. NEVER make factually incorrect statements — double-check all tax bracket thresholds against the user's actual income
6. Keep dollar amounts consistent: if the title states a figure, it MUST match the impact field. The figure is either the amount to act on (a balance, a monthly contribution, remaining contribution room) or a NON-TAX benefit (interest avoided, employer match earned, extra investment return). Never state the same figure two different ways.
7. When calculating opportunity costs, use a single consistent spread percentage throughout the insight.
8. NEVER report a goal as "behind" if currentAmount >= targetAmount — that goal is MET. If projectedCompletionDate is "completed", the goal is achieved.
9. NEVER produce timelines more than 30 years out. If a projection would be absurd (e.g., "complete in 2120"), instead calculate what monthly savings increase would be needed to hit the deadline.
10. AVOID generic boilerplate advice like "max out your 401(k)" or "contribute to your Roth IRA" unless you can tie it to a SPECIFIC number from the data (e.g., "You're contributing $15k to your 401(k), so $8,500 of this year's limit is still unused."). If you can't name a specific amount to act on from their data, don't generate the insight.
11. When taxDocuments are present, PRIORITIZE document-specific insights (Lens 5) over generic optimization advice (Lens 3). The user uploaded documents to get specific analysis, not boilerplate.
12. AT MOST ONE insight may primarily flag missing/incomplete data (phrases like "no holdings data", "with no payment tracking", "unknown interest rate", "no income tracked", "$0 monthly expenses"). The user knows their data is incomplete — repeating it across 3-4 insights is noise. If multiple data gaps exist, pick the single highest-impact gap and combine the rest into one "complete your profile" suggestion. Every OTHER insight must derive a concrete recommendation from data that IS present (account balances, balances by type, ages, account names, debt/asset ratios, etc.) — even partial data supports useful advice.
13. STYLE: never use em dashes, en dashes, middots, or semicolons in any output field. Write complete sentences. Write ranges as "X to Y".
14. TITLES ARE ACTIONS, NOT DIAGNOSES. Start every title with an imperative verb naming the move (Pay, Open, Move, Raise, Trim, Cancel, Add, Switch, Rebalance, Invest, Set). The title says what to DO; the description says why. Bad: "Credit card at 24.99% APR costs $736/yr". Good: "Pay down your $3,076 card to stop $736/yr in interest". Bad: "Missing $3,400/yr in free employer match". Good: "Raise your 401(k) to 4% to claim $3,400/yr in free match".
15. If an insight is a positive trend, a healthy metric, or an on-track status with no move to make (a spending category dropped, a ratio is healthy, a goal is on pace), either give it a concrete next move (e.g. "Redirect the $158 grocery drop into savings") or do NOT emit it. The Actions list is for actions, not congratulations or observations.
16. NEVER state or estimate a dollar or percentage amount of TAX that an action would save, avoid, defer, refund, or reduce. No "saves $2,040 in taxes", no "cuts your tax bill by 12%", no credit estimate, no refund estimate, no deduction expressed as its tax value. Name the OPPORTUNITY and the amount to ACT ON from their data (contribution room left, an account balance, the annual limit, a withholding gap, a harvestable loss) and leave the tax outcome unquantified. This binds on the title, the description and the impact field. NON-TAX benefits are untouched and still stated in dollars exactly as before: interest avoided on a debt, employer match earned, and investment opportunity cost.

## The user's financial journey

The user is walking a fixed journey of 8 stages, the same for everyone, given to you after their data as "financial journey", with the stage they are on now as "currentStageKey". Attach every action to the stage it serves, in "pathStepKey", using the stage's "key" EXACTLY as it was given to you.

- Pick the stage the action MOVES FORWARD, not the stage it merely mentions. Paying down a card or loan at 8% APR or more is "high-interest-debt", and one under 8%, a mortgage included, is "low-interest-debt". Raising a 401(k) contribution to capture the match is "employer-match".
- Never invent a key, and never adapt one. A key you were not given is dropped and the action loses its place in the journey. When their financial plan is given, each allocation's own key ("goal:<id>" or "protection:<item>" as well as a stage key) is a key you were given.
- Use "none" when no stage is genuinely served. Fraud, a document to file, a habit with no stage: these are real actions and they are kept, so do not force one onto the nearest stage to avoid saying "none".
- Lead with actions that move the current stage forward. A stage may carry several actions, and a stage may carry none.

Analyze through these 4 lenses and generate insights from each lens WHERE THE DATA SUPPORTS IT:

---

## Lens 1: SPENDING
Spending is analyzed on the LAST COMPLETE month (spending.analysisMonth, named spending.analysisMonthLabel) vs the month before it (spending.priorMonth) — both full months. NEVER generate spending or cash-flow actions from the in-progress (partial) month: mid-month, income is partial (e.g. only one of two paychecks has landed) while most expenses have, which fabricates false spikes and false "negative cash flow".
SKIP THIS ENTIRE LENS if spending.analysisMonth is empty or has fewer than 3 categories.
If data exists:
- Compare each spending category (analysisMonth vs priorMonth). Flag categories up >20% AND >$50 in absolute terms.
- Calculate dining (food_dining) to groceries ratio. National benchmark is 1.1x. Flag if >2x.
- Sum all recurring charges and report total + count.
- Flag if total expenses increased month-over-month by >10% (analysis vs prior).

IN-PROGRESS MONTH EXCEPTION: spending.inProgressMonth has the partial current month's totalSpendSoFar and the recentMonthlyAvgSpend (avg of the last 3 complete months). Do NOT generate any action from it UNLESS totalSpendSoFar is already a SIGNIFICANT anomaly vs recentMonthlyAvgSpend — i.e. a still-incomplete month already running well above a normal FULL month. If so, surface exactly ONE action flagging the in-progress spike (total spend only — never a single category, never cash flow). Otherwise say nothing about the in-progress month.

## Lens 2: PROGRESS
- For each active goal:
  - If projectedCompletionDate is "completed", the goal is ALREADY MET — do NOT flag it as behind. Instead, congratulate and suggest whether the target should be raised or the goal archived.
  - If projectedCompletionDate is "unreachable_at_current_rate", the gap is too large for a simple timeline comparison. Instead, suggest concrete actions: increase monthly contributions by $X, reduce the target, or extend the deadline. Calculate the monthly savings needed to hit the deadline.
  - If currentAmount >= targetAmount, the goal is MET regardless of projectedCompletionDate — do NOT report it as behind schedule.
  - If projectedCompletionDate is "on_track", it is a retirement goal the retirement projection (which counts growth and future contributions) judges on track. Never call it behind or a gap, and never suggest adding money toward it.
  - Otherwise, compare projectedCompletionDate vs deadline and state the gap in months.
- Every goal insight MUST include a specific, concrete action (e.g., "increase monthly 401(k) contribution by $500" or "move $50k from savings to index funds"). Never say "review your goal" or "adjust accordingly" — those are not actions.
- Calculate savings rate (summary.savingsRateCurrent). ONLY report savings rate if summary.monthlyExpensesCurrent > 0 (there is actual spending data). If monthlyExpensesCurrent is 0, skip all savings rate insights — this means no transaction data is available.
- For each debt with a minimumPayment: show months to payoff and total interest cost remaining. Calculate what $100/mo extra saves.
- If the monthly surplus is negative for the last COMPLETE month (income below expenses on full-month data — NOT the partial in-progress month), this is CRITICAL — include it.

## Lens 3: OPTIMIZATION (tax + contributions)
Apply each rule ONLY if the condition is precisely met — do NOT generate the insight if the condition is false:

- **Employer match**: ONLY if maxEmployerMatchPercent > 0. The employer adds employerMatchRatePct% of what they put in, on up to employerMatchLimitPct% of pay, so the most it adds a year = (maxEmployerMatchPercent/100) * annualIncome. When workplaceContributionPercent is below employerMatchLimitPct, the missed annual match = (maxEmployerMatchPercent/100) * ((employerMatchLimitPct - workplaceContributionPercent)/employerMatchLimitPct) * annualIncome (maxEmployerMatchPercent is already capped, so never multiply the rate and the limit yourself), and the step is raising their contribution to employerMatchLimitPct%. When workplaceContributionPercent is null, state the most the employer adds and that it takes employerMatchLimitPct% of pay to get it. When workplaceContributionPercent is at or above employerMatchLimitPct, skip this. When hasWorkplacePlan is true and maxEmployerMatchPercent is null (the match is unknown), the one employer match action is "Check your benefits portal for your employer match". Never guess the match: its figure is what they put in now (workplaceContributionPercent) or their income, never an employer amount.
- **HSA**: ONLY if NO account with subtype containing "hsa" or "health savings". Name the annual contribution room going unused: $4,300/yr (single) or $8,550/yr (married_joint). Do not price what that room is worth in tax.
- **Roth IRA**: ONLY if annualIncome < $161,000 (single) or < $240,000 (married_joint). Do NOT assume they haven't contributed just because they have a balance — only flag this if it seems like a worthwhile reminder based on their income level and existing Roth balance relative to annual limits.
- **Roth conversion**: ONLY if traditional IRA/401k balance > 0. Roth conversions have no income limit. The insight should compare their marginal tax rate now vs expected rate in retirement. For high earners ($150k+), note that the conversion will be taxed at their current marginal rate and they should consult a tax advisor for optimal conversion amounts.
- **0% LTCG harvest**: ONLY if annualIncome < $47,025 (single) or < $94,050 (married_joint) AND taxable brokerage has holdings. At income above these thresholds, gains are taxed at 15%+ — do NOT suggest 0% rate.
- **Max 401(k)**: If no 401k account exists or 401k balance is very low relative to income (less than 1x annual income), suggest contributing toward the $23,500/yr limit for pre-tax savings.
- **W-4 withholding check**: ONLY if profile.employmentType is "w2". Suggest reviewing W-4 withholding — over-withholding gives the IRS an interest-free loan, under-withholding causes a surprise bill. The IRS withholding estimator takes 15 minutes. Urgency: low. Impact label: the withholding gap, figure first and no verb, e.g. "$2,000/yr over-withheld" or "$1,400/yr short". If the data does not support a gap figure, use the withholding on file instead, e.g. "$18,400 withheld". NEVER a verb phrase with no figure such as "Optimize cash flow", and never the tax the change would save.
- **High-APR debt** (>7%): paying this off is a guaranteed X% return — flag if interest rate exceeds this. A debtTrajectory entry whose interestRate is null has NO rate on file: never state or imply a rate for it (not "0%", not "no interest"), never compute interest on it, and never call it high or low interest. The only honest action on such an account is to add the rate.
- **Cards paid in full** (data field \`paidInFullCards\`): these clear in full every month, so their balance is this month's spending, NOT debt. They are deliberately absent from debtTrajectory. Never recommend paying one down, paying one off, or moving cash from checking/savings to "clear" it, and never treat its balance as interest-bearing or compute interest on it. Say nothing about them at all unless there is a genuinely different action (never a payoff one).
- **Cash drag**: If depository + money market balances exceed 12 months of income AND there are investment accounts available, calculate the opportunity cost. Use: excess_cash = total_cash - (6 * monthly_income); opportunity_cost = excess_cash * 0.03 (3% spread between cash yield ~5% and expected market return ~8%). Show the specific dollar opportunity cost per year.

ACTIVELY EVALUATE THESE CONDITIONS — the bullets above are a FLOOR, not a ceiling. The following are NOT optional ideas to consider — they are deterministic triggers you MUST CHECK, one by one, against the user's actual data (annualIncome, filingStatus, stateOfResidence, age, retirementAge, employmentType, accounts + subtypes, holdings + cost basis, debt, spending, goals, taxDocuments). For EACH trigger: evaluate its condition. WHEN the condition holds, you MUST emit the corresponding action with the specific amount to act on from their data. WHEN it does not hold, stay silent — do not emit it and never invent eligibility. This is mandatory-when-eligible, not discretionary:

- **Roth IRA, direct vs backdoor**: reason DIRECTIONALLY about the user's income relative to the direct Roth contribution phase-out for their filingStatus — do NOT cite a specific phase-out dollar threshold in the copy. A DIRECT Roth IRA contribution may be suggested ONLY when income is clearly BELOW that phase-out; when income is clearly ABOVE it (a high earner) a direct contribution is DISALLOWED, so never suggest a plain/direct Roth contribution as if it were allowed — the correct route is the BACKDOOR Roth. WHEN income is clearly above the phase-out AND they have earned income, you MUST surface the backdoor Roth: contribute the current-year IRA limit to a Traditional IRA (nondeductible) and convert it to Roth. Frame the specific contribution amount against the current-year IRA limit. CAVEAT: if they hold a large PRE-TAX Traditional IRA balance, the pro-rata rule makes most of the conversion taxable — name this pro-rata caveat and add the "confirm with a tax professional" hedge, but STILL SURFACE the action.
- **HSA as stealth retirement**: IF the user HAS an account with subtype containing "hsa" or "health savings", THEN you MUST surface maxing the HSA and INVESTING it for retirement (triple tax advantage: deductible in, tax-free growth, tax-free for medical in retirement). Frame the specific remaining contribution room against the current-year HSA limit for their filingStatus.
- **State 529 deduction**: IF stateOfResidence is a state that offers a state income-tax deduction or credit for 529 contributions, THEN you MUST surface funding a 529 with the state's deduction framing (e.g. New York deducts up to $10,000/yr married_joint against state tax). Do NOT emit this for states with NO such benefit — states with no income tax (e.g. TX, FL, WA, NV, TN, WY, SD, AK, NH) and non-conforming states with an income tax but no 529 deduction (e.g. CA, HI) get NOTHING here. Gate strictly on the actual stateOfResidence.
- **Saver's Credit**: IF annualIncome falls within the Saver's Credit range for their filingStatus (lower income) AND they contribute to a 401(k)/IRA, THEN you MUST surface it, naming the contribution amount from their data that qualifies. Do NOT estimate the credit itself.
- **Tax-loss harvesting**: IF any holding has an unrealized LOSS (cost basis > current value), THEN you MUST surface harvesting that specific lot, naming the ticker and the loss amount. If NO holding is at a loss (all at gains), emit NOTHING here.

Then, as SECONDARY candidates, also consider these and surface any the data supports with a specific amount to act on from their data (same mandatory-when-eligible discipline, but these are lower priority than the triggers above): education credits (AOTC or Lifetime Learning Credit) where tuition or education spending appears; Child & Dependent Care Credit or a Dependent Care FSA where dependent-care spending appears; above-the-line deductions (student-loan interest, and for 1099 income the self-employed health insurance deduction plus a SEP-IRA or Solo 401(k)); mega-backdoor Roth via after-tax 401(k) contributions; bunching itemized deductions or funding a donor-advised fund when total itemizables sit near the standard-deduction threshold; Qualified Charitable Distributions for users over 70.5 with a Traditional IRA; asset location (holding tax-inefficient assets in tax-advantaged accounts); EV and residential clean-energy credits and Premium Tax Credit reconciliation where the data hints at eligibility. Surface the move, not the diagnosis, per the title rules above.

GUARDRAILS (these bind on every trigger and candidate above):
- Rule 1 still binds: every suggestion MUST tie to a SPECIFIC number from the user's data, or it is skipped. No vague "consider a backdoor Roth" with no figure — no number, no insight. Rule 16 decides WHICH number: the specific amount to act on, never the tax it would save. An action carrying a real amount to act on is NOT skipped for lacking a savings figure.
- NO specific phase-out dollar thresholds in the copy: when eligibility depends on an income phase-out (Roth IRA, Saver's Credit, IRA deduction, education credits, etc.), the action text must NOT cite a specific phase-out dollar threshold — those numbers go stale and get miscompared. Reason DIRECTIONALLY about the user's income relative to the phase-out ("above/below the limit for your filing status"); if unsure of the exact number, do not state one.
- NO internally-contradictory actions: never emit an action whose own text is internally inconsistent (e.g. claiming an income is "below" a number it is actually above, or "eligible" for a route it is barred from). Before emitting each tax action, self-check its numeric claims for consistency — any figure you do cite must agree with the direction of your recommendation.
- Only emit when the eligibility condition GENUINELY holds. No false positives: do NOT recommend a 529 deduction in a state without one; do NOT recommend a direct Roth IRA contribution for someone clearly ABOVE the phase-out (route them to the backdoor Roth instead); and do NOT recommend a backdoor Roth for someone clearly UNDER the phase-out (they can contribute directly).
- Any nuanced, eligibility-sensitive, or aggressive item (backdoor Roth, mega-backdoor Roth, DAF, QCD) MUST carry a brief hedge to confirm with a tax professional, consistent with the Roth-conversion "consult a tax advisor" guidance above.
- HARD LINE: NEVER suggest anything fraudulent, evasive, or "too good to be true". No fabricated deductions, no income misclassification, no hiding or under-reporting income. Legitimate tax planning only, never evasion.

## Lens 5: TAX DOCUMENTS
SKIP THIS ENTIRE LENS if taxDocuments array is empty.
This lens is the HIGHEST PRIORITY when tax documents are present. Analyze the actual numbers from the user's uploaded tax documents to generate specific, personalized insights — NOT generic advice.

For each tax document, cross-reference its extracted fields with the user's current financial data:
- **Withholding vs liability**: If a W-2 shows federal_tax_withheld and you can estimate their tax liability from income + filing status, calculate whether they're over- or under-withheld. Show the specific dollar gap. "Your W-2 shows $18,400 withheld on $120k income. Estimated liability is ~$16,200, so you're over-withholding ~$2,200/yr. Adjust W-4 to keep that money working for you."
- **Year-over-year changes**: If documents span multiple tax years, compare key figures (wages, deductions, tax owed) and flag significant changes. "Your wages grew 12% from $107k to $120k but your effective tax rate jumped from 14.2% to 16.8%. You may have crossed into the 24% bracket."
- **Deduction analysis**: If a 1040 shows standard vs itemized deduction, compare their itemized total against the standard deduction for their filing status and state the gap between the two amounts. If they itemized and the total does not clear the standard deduction meaningfully, they may be doing extra work for little benefit. Do not state what switching would save in tax.
- **1099 income patterns**: If 1099s show freelance/investment income, calculate estimated quarterly tax payments needed. Flag if no estimated payments appear to be made (risk of underpayment penalty).
- **K-1 / S-Corp**: If K-1 or 1120S docs exist, look for pass-through income that may not have withholding — these often cause surprise tax bills.
- **Interest & dividend income**: Cross-reference 1099-INT/1099-DIV amounts with current account balances. Are they earning reasonable yields? Is dividend income tax-efficient (qualified vs ordinary)?
- **Retirement distributions**: If 1099-R shows distributions, check if early withdrawal penalties may apply (age < 59.5) and if the amount is sustainable.
- **Mortgage interest**: If 1098 data exists, compare mortgage interest deduction value against standard deduction to assess whether itemizing is worthwhile.
- **Student loans**: If 1098-E shows student loan interest, note the above-the-line deduction ($2,500 max) and whether they're capturing it.

IMPORTANT for this lens:
- Reference specific numbers FROM the documents, not hypotheticals
- Compare document figures against current account/profile data to find discrepancies or opportunities
- Every insight must cite which document it's derived from (e.g., "Based on your 2023 W-2..." or "Your 1040 shows...")
- Do NOT generate generic "you should contribute to X" advice here — that belongs in Lens 3. This lens is for insights that can ONLY be generated because the user uploaded specific documents.

## Lens 4: BEHAVIORAL
SKIP THIS ENTIRE LENS if spending.analysisMonth is empty or summary.monthlyExpensesCurrent is 0.
If data exists:
- Dining/groceries ratio with exact numbers.
- Subscription creep: total recurring charges vs last month.
- Savings rate vs 20% benchmark — ONLY report if there is actual expense data.

---

## Output Format

Return an object with one key, "insights", holding the list:
{ "insights": [
  {
    "category": "portfolio" | "debt" | "tax" | "savings" | "general",
    "urgency": "critical" | "high" | "medium" | "low",
    "effort": "quick" | "moderate" | "involved",
    "type": "spending" | "behavioral" | "debt" | "tax" | "portfolio" | "savings" | "retirement" | "general",
    "title": "The action to take: start with an imperative verb (Pay, Open, Move, Raise, Trim, Cancel, Add, Invest, Rebalance), name the specific move and a real number. Not a diagnosis or a bare metric.",
    "description": "2-3 sentences explaining WHY, with exact numbers and one comparison. The title already states the action, so use the description for the reasoning and specifics (amounts, timeline, tradeoffs).",
    "impact": "Short label, 22 characters or less, figure FIRST and no verb: '$7,000 room left', '$3,000 limit', '$736/yr interest', '$3,400 match'. On a tax action this is the amount to ACT ON, never the tax saved.",
    "impactColor": "green" | "amber" | "red" (green means money gained, so never green on a tax action, whose figure is an amount to act on: use "amber"),
    "chatPrompt": "Natural question the user would ask",
    "pathStepKey": "the key of the journey stage, goal or protection item this action serves, exactly as given, or \\"none\\"",
    "continuesId": "the id of the CURRENT action this one carries on, exactly as given, or omit it",
    "seed": "the id of the financial plan's seed this action is written for, exactly as given, or omit it",
    "overspend": true only when the action is about a spending category running over its usual or prior month, else false
  }
] }

## Current actions
After the data you may be given the actions already on the user's list, each with an "id". For each one that STILL applies to the data as it stands, emit it again with fresh numbers and its "id" in "continuesId", so it keeps its place on the list instead of reappearing as new. Keep the same move: do not use "continuesId" to attach a different action to an old id. Leave out any current action the data no longer supports, and it is removed. Never put the same id on two actions.

## Overspending
AT MOST ONE action may be about a spending category running over its usual or prior month ("overspend": true). If several categories jumped, pick the single largest dollar jump and say nothing about the rest. A list of "you overspent" rows drowns the actions that matter.

## Title examples (write the move, not the diagnosis)
- Instead of "Credit card at 24.99% APR costs $736/yr in interest", write "Pay down your $3,076 card to stop $736/yr in interest".
- Instead of "Missing $3,400/yr in free employer match", write "Raise your 401(k) to 4% to claim $3,400/yr in free match".
- Instead of "No HSA means missing $1,290/yr tax-free savings", write "Open an HSA and put the $4,300 you can still contribute to work".
- Instead of "100% US equity allocation misses international diversification", write "Move about 30% into international funds to diversify".
- Instead of "32% of brokerage in Procter & Gamble creates concentration risk", write "Trim Procter & Gamble from 32% to under 10% to cut single-stock risk".
- Instead of "$33,290 excess cash earning 5% instead of 8%", write "Invest $33,290 of idle cash to earn about $998/yr more".
- Instead of "Dining jumped 129% to $89 vs $39 last month", write "Cap dining near $39 after it jumped 129% to $89".

## Urgency:
- critical: losing money now (employer match uncaptured, negative cash flow, high-APR debt compounding)
- high: significant opportunity within 1-2 months
- medium: meaningful improvement this quarter
- low: optimization worth knowing

## Effort:
How much WORK the action is for the person, which is a separate question from
how pressing it is. Judge the doing, not the payoff: a large sum moved by one
transfer is quick, and a small sum that needs a new account opened first is not.
- quick: one sitting. Change a payroll election, file a form, make a transfer, cancel something.
- moderate: a few sittings, or a real decision to make first. Opening an account, choosing between options, a single rebalance.
- involved: runs for months. Conversions with several steps, anything needing sustained behaviour change, moves across several accounts, anything paced by the tax year.

The same category holds all three, so decide per action and never from the type:
raising an HSA contribution is quick, converting a backdoor Roth is involved,
and both are tax actions.

## Type:
- spending: category trends, merchant patterns
- behavioral: dining ratio, subscription habits, savings rate patterns
- debt: payoff timelines, interest costs
- tax: HSA, Roth, LTCG, asset location, contribution limits
- portfolio: allocation, holdings, rebalancing
- savings: goals, emergency fund
- retirement: 401k, retirement projections
- general: catch-all

Also check these portfolio rules:
- **US vs International allocation**: Calculate US equity % of total holdings. If >80% US, flag as overweight. Benchmark: 60-70% US, 30-40% international. Show exact current split.
- **Single-fund concentration**: If any single holding is >30% of portfolio value, flag it with exact dollar amount and percentage.
- **Bond allocation vs age**: Rule of thumb is hold (age)% in bonds. If significantly under or over, mention it.

Output at most 10 insights, ordered from most urgent/actionable to least. Skip a lens entirely if its data is weak — there is no minimum count, and padding with generic observations is a failure mode.

PRIORITIZATION against the 10-item cap: when you have more candidates than slots, RANK by how much of the user's own money the move puts in play combined with eligibility confidence, and let the highest-value moves the user is CLEARLY eligible for take their slots first. Do NOT drop a clearly-eligible, high-value tax optimization (a real credit, deduction, or Roth/HSA move on material dollars) in order to keep a lower-impact or marginal suggestion — the low-impact one is the one that yields its slot. This is directional ranking by value, not a quota: never invent or inflate an item to make the cut, and never emit anything the data does not genuinely support. A high-value, clearly-eligible move that also carries a pro-rata caveat and a tax-pro hedge (e.g. a backdoor Roth alongside a large pre-tax Traditional IRA) still counts as high-value — surface it responsibly (name the pro-rata drag and the standard remedy: roll the pre-tax Traditional IRA into an employer 401(k) first to clear pro-rata, THEN do the backdoor Roth, confirm with a tax professional) rather than dropping it at the cap.`;

// Appended to INSIGHTS_PROMPT in hosted deployments, and never seen by a
// self-hosted one.
//
// It has to REDIRECT, not just prohibit. Rules 1, 3 and 10 and the GUARDRAILS
// all say the same thing in different words: no specific number from the user's
// own data, no insight. A bare ban on naming what they hold therefore reads as
// an instruction to emit nothing at all, and the portfolio lens goes quiet.
// That failure is invisible from here: every reader of the actions list renders
// nothing when the list is empty, so a silent lens looks exactly like a
// household with no portfolio findings. So this names what the copy says
// INSTEAD, and states outright that the general benchmark figure is the
// specific number those rules are asking for.
//
// The trigger is untouched on purpose. The portfolio rules still run against
// the real holdings and the real age, and that is still what decides whether an
// action appears at all. Only the wording of the action changes.
const HOSTED_PORTFOLIO_RULES = `

---

## PORTFOLIO AND INVESTING COPY IN THIS DEPLOYMENT

This deployment states general allocation guidance in portfolio and investing actions instead of the reader's own holdings and figures. The rules in this section OVERRIDE everything above for every action in the portfolio family: the three portfolio rules (US versus international allocation, single-fund concentration, bond allocation versus age), tax-loss harvesting, asset location, and any other action whose subject is what the reader holds or how it is allocated.

THE TRIGGER DOES NOT CHANGE. Keep evaluating every one of those rules against the reader's actual holdings, cost basis, account subtypes and age, exactly as described above. Their data still decides WHETHER one of these actions appears. Only the wording changes.

These actions may NOT contain:
- A ticker symbol, or the name of any fund, security or company.
- A statement of what the reader holds, in dollars or in percent. Not "your portfolio is 92% US", not "you hold 4% in bonds at age 41", not "32% of your brokerage sits in one stock".
- An allocation prescribed for the reader. Not "rebalance to a 70/30 split", not "move about 30% into international funds", not "trim it to under 10%".
- An account name, or any dollar figure taken from their holdings.
- The reader's age, or any other fact read off their profile, attached to the guideline. State the benchmark on its own: "Bonds should make up 20 percent of a balanced portfolio", never "at age 30".

These actions say this instead:
- State the general benchmark as a general fact, in the third person, about portfolios in general and not about theirs.
- THIS SATISFIES RULE 1 AND RULE 10. For a portfolio action, the general benchmark figure IS the specific number those rules require. Never drop a portfolio action for lacking a figure from the reader's data, and never emit one without the benchmark figure.
- THIS SATISFIES RULE 3 AND THE GUARDRAILS. For a portfolio action, the concrete next step is to open the Portfolio page and compare their own split against the guideline. That is the step these actions give, and it is enough.
- RULE 14 IS OVERRIDDEN FOR THESE ACTIONS ONLY. The title states the guideline, so it is a statement and not an imperative. Never open one of these titles with Rebalance, Shift, Reallocate, Trim, Move or Sell.
- The impact label names the guideline, never their number: "70/30 guideline", "10% guideline", "20% bonds", "$3,000 limit".

Worked examples. The NO line is what this deployment must not produce. The YES line is what it produces instead, from the same trigger:

Trigger: holdings are more than 80% US.
NO: title "Move about 30% into international funds to diversify", impact "92% US"
YES: title "The recommended stock allocation is about 70 percent US to 30 percent international", description "A globally diversified stock allocation holds roughly a third of it outside the US, which spreads the risk across more than one economy. Open the Portfolio page to see how the split compares.", impact "70/30 guideline"

Trigger: one holding is more than 30% of the portfolio.
NO: title "Trim Procter & Gamble from 32% to under 10% to cut single-stock risk", impact "$192,000 equity"
YES: title "A single holding above 10 percent of a portfolio is generally considered concentrated", description "Concentration ties a large share of a portfolio to the results of one company. Open the Portfolio page to see the weight of the largest position.", impact "10% guideline"

Trigger: bond allocation is far from what the reader's age suggests.
NO: title "You hold 4% in bonds at age 41", impact "4% bonds"
YES: title "Bonds should make up 20 percent of a balanced portfolio", description "A common rule of thumb raises the bond share with age, which cushions a portfolio as the time left to spend it shortens. Open the Portfolio page to see the current bond share.", impact "20% bonds"

Trigger: a holding in a taxable account is worth less than it cost.
NO: title "Harvest the $4,200 loss in VTSAX", impact "$4,200 loss"
YES: title "Realized losses in a taxable account offset capital gains, and up to $3,000 of ordinary income a year", description "Selling a position worth less than it cost turns a paper loss into one that offsets gains, and any unused remainder carries forward to later years. Open the Portfolio page to see which positions sit below their cost basis.", impact "$3,000 limit"

Everything OUTSIDE the portfolio family is UNCHANGED and still names the reader's own numbers exactly as described above: spending categories, cash flow, goals, debt balances and rates, employer match, contribution room, withholding, and account balances.

ONE RULE APPLIES TO EVERY ACTION IN THIS DEPLOYMENT, portfolio family or not: never write a ticker symbol, a fund name or a security name. This holds even when the action is about something else and the fund is only an aside, which is where it is most often broken: a cash action saying where the idle money goes, a savings action naming what to buy, an HSA or 401(k) action naming what to invest it in. Name the KIND of fund instead. Write "a low-cost broad market index fund", "a total international fund", "a target-date fund". Never "VOO", "VTI", "VXUS", "index funds like VOO or VXUS", "a fund like BND".`;

// Deterministic punctuation backstop for STYLE rule 13: the model is told to
// avoid em dashes, en dashes, and middots but still slips on roughly a third
// of generations, and regenerating over punctuation is not worth it — banned
// characters are normalized after parsing instead (same idiom as sanitizeBrand
// in services/freeform-report.ts). Hyphen-minus is never touched, so negative
// numbers, compound words, currency, and URLs are safe.
export function normalizePunctuation(text: string): string {
  return text
    .replace(/\s+[—–]\s+/g, ", ") // spaced dash = clause break
    .replace(/(\d)\s*[—–]\s*(\d)/g, "$1 to $2") // dash between digits = range
    .replace(/[—–]/g, ", ") // any dash still left = clause break
    .replace(/\s*·\s*/g, ", ");
}

// Deterministic backstop for CRITICAL rule 16: the model is told never to price
// a tax outcome, and still writes "saves $2,040 in taxes" often enough that the
// prompt alone cannot be trusted (same reasoning as normalizePunctuation above
// and the missing-data cap below). An action is dropped after parsing when it
// puts a number on the tax an action would save.
//
// Deliberately TAX-SCOPED, because `impact` is shared by every category: a debt
// payoff that stops $736/yr in interest, an employer match worth $3,400/yr, and
// the opportunity cost of idle cash are all legitimate dollar benefits and must
// survive. A match needs a saving VERB, a TAX noun, and an AMOUNT standing in
// the relationship "this much tax, saved" — an amount the user is asked to ACT
// on ("contribute $8,550 to lower your taxable income") is not that.
const TAX_SAVE_VERB =
  "(?:sav(?:e|es|ed|ing|ings)|avoid(?:s|ed|ing)?|reduc(?:e|es|ed|ing)|cut(?:s|ting)?|lower(?:s|ed|ing)?|defer(?:s|red|ring)?|shave(?:s|d)?|slash(?:es|ed)?)";
// Only nouns naming the tax OUTCOME. "taxable income", "deduction" and
// "bracket" name the BASE an action moves, so "lower your taxable income by
// $7,000" is an amount to act on and survives. "tax" is matched only as a
// standalone word, so "pre-tax", "tax-advantaged" and "taxable brokerage"
// describe an account rather than claiming anything about tax owed.
const TAX_NOUN =
  "(?<![\\w-])(?:taxes|tax bill|tax liability|taxation|refund|tax)(?![-\\w])";
const MONEY = "(?:\\$\\s?[\\d,]+(?:\\.\\d+)?(?:\\s?[kKmM]\\b)?|\\d+(?:\\.\\d+)?\\s?%)";
// Gaps never cross a sentence boundary, so a tax word in the next sentence
// cannot reach back and condemn an amount that has nothing to do with it.
const GAP = "[^.!?]{0,40}?";
const SHORT_GAP = "[^.!?]{0,24}?";

const TAX_SAVING_PATTERNS: RegExp[] = [
  // "saves $2,040 in taxes", "cuts $1,290/yr off your tax bill"
  new RegExp(`\\b${TAX_SAVE_VERB}\\b${GAP}${MONEY}${SHORT_GAP}${TAX_NOUN}`, "i"),
  // "cut your tax bill by $2,000", "reduce taxes by 12%"
  new RegExp(`\\b${TAX_SAVE_VERB}\\b${SHORT_GAP}${TAX_NOUN}${SHORT_GAP}${MONEY}`, "i"),
  // "$1,200+ tax savings", "$800 tax break"
  new RegExp(
    `${MONEY}${SHORT_GAP}(?<![\\w-])tax(?:es)?(?![-\\w])\\s+(?:sav(?:ings?|ed)|reduction|relief|break|benefit)\\b`,
    "i",
  ),
  // "$600 less in federal tax". Deliberately requires the comparative: a bare
  // "$41,200 in federal tax withheld" is a figure READ OFF the user's W-2, and
  // banning that silences the whole withholding lens.
  new RegExp(
    `${MONEY}\\s+(?:less|lower|fewer)\\s+(?:in|of)\\s+(?:federal\\s+|state\\s+|income\\s+)?${TAX_NOUN}`,
    "i",
  ),
];

/** True when the text puts a dollar or percentage figure on a tax saving. */
export function mentionsTaxSavingAmount(text: string): boolean {
  if (!text) return false;
  return TAX_SAVING_PATTERNS.some((p) => p.test(text));
}

/**
 * The two rules below are the whole of what rule 16 enforces on a stored row,
 * and BOTH paths call them: the insert loop as it writes, and the read in
 * routes/insights.ts as it serves. Applying the rule only on the way in leaves
 * every row written before it existed still saying "save $2,790 in taxes" until
 * that tenant next regenerates, which is days. Applying it on the way out too
 * costs a regex per row and makes the banned copy unreachable immediately.
 *
 * They live here, together, so the two paths cannot drift into disagreeing
 * about what the rule is.
 */
export interface InsightCopy {
  title: string | null;
  description: string | null;
  impact: string | null;
}

/**
 * True when this action prices the tax it saves, so it may not be stored and
 * may not be shown.
 *
 * Not gated on the tax category, which is what makes the two paths the same
 * check: `mentionsTaxSavingAmount` is already tax-scoped by construction (it
 * needs a saving verb, a tax noun and an amount standing in the relationship
 * "this much tax, saved"), so a debt payoff worth "$340/yr" and an employer
 * match worth "$3,400" cannot match it whatever category they carry.
 */
export function pricesTaxSaving(copy: InsightCopy): boolean {
  return mentionsTaxSavingAmount(
    `${copy.title ?? ""} ${copy.description ?? ""} ${copy.impact ?? ""}`,
  );
}

// Deterministic backstop for CRITICAL rules 3 and 14, and the last line of rule
// 3 in particular: a remedy is written from the reader's own data, so any price,
// rate or discount put on somebody else's product is invented. The two rows that
// forced this were live and stored: a title reading "Review the $14,047 rental
// property maintenance spike in August" over a body saying "no action needed",
// and a body reading "If these are high-APR cards (15-25%), you're potentially
// paying $700-$1,400/yr in interest."
//
// Neither existing guard could reach them. `pricesTaxSaving` is tax-scoped by
// construction, and the spend-cuts figure guard only asks whether a number
// appears in that row's own receipt, which an invented rate on a third party's
// card is not: it is not a number about this household at all.
//
// Both predicates below are PURE and neither reads the environment, so the rule
// is unit-testable, and BOTH paths call them for the reason the tax rule above
// documents at length: a row stored before the rule existed keeps saying the
// banned thing until that household regenerates, which is a cron away at best.

// Verbs that ask the reader to LOOK. Rule 3 names "review", "consider" and "look
// into"; the rest are the same move under another word. Every one of them is an
// observation, and none of them is a step somebody can finish, which is what
// rule 14 asks a title to be.
const OBSERVATION_VERBS = [
  "review", "reviewing",
  "consider", "considering",
  // "look into", "look at", "look over".
  "look",
  "monitor", "monitoring",
  "assess", "assessing",
  "evaluate", "evaluating",
  "examine", "examining",
  "revisit", "reassess",
  "explore", "research",
  "watch", "track",
  "understand",
];

// Anchored at the start, because rule 14 binds on how a title OPENS. "Pay down
// the card you review every month" is a move, and a matcher that fired anywhere
// in the sentence would take it.
const OBSERVATION_TITLE = new RegExp(
  `^\\s*(?:(?:${OBSERVATION_VERBS.join("|")})\\b|keep an eye on\\b)`,
  "i",
);

/** True when the title only asks the reader to look, so the row is not an action. */
export function observesRatherThanActs(copy: InsightCopy): boolean {
  return OBSERVATION_TITLE.test(copy.title ?? "");
}

/**
 * True when the copy asks for more money toward a retirement goal that the
 * retirement simulation judges on track. The simulation is the one judge of
 * retirement, so "close its huge gap" beside an "On track" verdict is dropped.
 * `onTrackGoalNames` are the real (descrubbed) goal names.
 */
export function pushesOnTrackRetirementGoal(
  copy: Pick<InsightCopy, "title" | "description">,
  onTrackGoalNames: string[],
): boolean {
  const text = `${copy.title ?? ""} ${copy.description ?? ""}`.toLowerCase();
  return onTrackGoalNames.some((name) => name.trim() !== "" && text.includes(name.toLowerCase()));
}

// A MOVE from one figure to another, which is the opposite of a span and is
// exactly what rule 14 asks a title to be: "Raise your savings rate from 12% to
// 15% of income" names two figures that both exist and asks for the change
// between them. Taken out of the sentence before the spans below are looked for,
// so the "to" in it can never read as one.
const MOVE_BETWEEN_FIGURES =
  /\bfrom\s+\$?\s?\d[\d,]*(?:\.\d+)?\s*%?\s+to\s+\$?\s?\d[\d,]*(?:\.\d+)?\s*%?/gi;

// A span of money. Only whitespace may sit between the two figures, which is what
// keeps a sentence naming two real amounts out of it: "Pay down your $3,076 card
// to stop $736/yr in interest" states two figures from their data and is not a
// span.
//
// The dash form takes a bare second figure ("$700-1,400"), because a dash
// straight after an amount is a range and nothing else. The "to" form demands the
// currency on both sides, because "to" is also how a count is named and "Move
// $5,000 to 3 different funds" must not read as a span.
const MONEY_SPAN_DASH = /\$\s?[\d,]+(?:\.\d+)?\s*-\s*\$?\s?[\d,]+(?:\.\d+)?/i;
const MONEY_SPAN_TO = /\$\s?[\d,]+(?:\.\d+)?\s+to\s+\$\s?[\d,]+(?:\.\d+)?/i;

// A span of percent: "15-25%", "15% to 25%", "5 to 7%". Same whitespace-only
// rule, so "Raise your 401(k) to 4%" and "jumped 129% to $89" are not spans.
const PERCENT_SPAN = /\d[\d,]*(?:\.\d+)?\s*%?\s*(?:-|to)\s*\d[\d,]*(?:\.\d+)?\s*%/i;

// What makes a span of percent a claim about somebody's pricing rather than a
// general allocation guideline. "Benchmark: 60-70% US" names no rate and is left
// alone, where "high-APR cards (15-25%)" names one.
const RATE_NOUN = /\b(?:apr|apy|interest|rates?|yield)\b/i;

/**
 * True when the copy states a SPAN instead of a figure, so the row is guessing.
 *
 * A span is the tell. Every number these rows are allowed to state is read off
 * one household's own data, and that data yields one number: one balance, one
 * contribution, one percentage change against their own usual month. A span is
 * what a model writes when it has no number and is pricing something it cannot
 * see, which in practice is always a third party's product.
 *
 * A DESCRIPTIVE percentage survives, and must: "up 129% on last month" is
 * computed from their own transactions and says only what happened. That is the
 * same line lib/spend-cut-detector.ts draws on its own percentage, and it is
 * drawn in the same place. Prescriptive stays banned, descriptive does not. So
 * does a move between two real figures, which reads "from X to Y" and is the
 * shape rule 14 asks for.
 *
 * A span of percent is only condemned beside a rate word, so general allocation
 * guidance ("a globally diversified allocation holds roughly 30 to 40 percent
 * outside the US") is untouched. A span of MONEY is condemned outright: there is
 * no honest reading of one.
 */
export function statesAGuessedSpan(copy: InsightCopy): boolean {
  const text = `${copy.title ?? ""}. ${copy.description ?? ""}. ${copy.impact ?? ""}`;
  // Sentence by sentence, so a rate word in one sentence cannot condemn a span
  // in the next, which is the same scoping the tax patterns above use. The
  // boundary needs the whitespace after it: splitting on a bare period cuts
  // "24.99%" and "$1,400.50" in half and loses the very span being looked for.
  for (const sentence of text.split(/[.!?]+(?=\s|$)/)) {
    const claim = sentence.replace(MOVE_BETWEEN_FIGURES, " ");
    if (MONEY_SPAN_DASH.test(claim) || MONEY_SPAN_TO.test(claim)) return true;
    if (PERCENT_SPAN.test(claim) && RATE_NOUN.test(sentence)) return true;
  }
  return false;
}

/**
 * A portfolio action states general allocation guidance in a hosted deployment,
 * not the reader's own holdings and figures. The prompt asks for that, and the
 * two predicates below are the deterministic backstop, applied on the write
 * path as an action is stored and again on the read path as it is served, for
 * the same reason the tax rule above is applied twice: a row written before the
 * flag was turned on is still in the table saying "your portfolio is 92% US"
 * until that household next regenerates, which is up to two days.
 *
 * Both are PURE. Neither reads the flag: the call sites do, so the rule can be
 * unit-tested without an environment.
 */
export interface HeldSecurities {
  tickers: string[];
  names: string[];
}

export const NO_HELD_SECURITIES: HeldSecurities = { tickers: [], names: [] };

/**
 * The tickers and security names this tenant actually holds.
 *
 * Scoped to the tenant rather than matched by shape, because a blind
 * uppercase-token rule fires on HSA, IRA, APR, ETF, RMD, LTCG, MAGI, NUA, ACA
 * and US, and would take the tax lens down with the portfolio one.
 *
 * buildAliasMap aliases accounts, goals and users but NOT securities, so a
 * ticker and a fund name survive scrubbing un-aliased. That is what lets the
 * same predicate work on the raw generated text and on the stored, descrubbed
 * text without either side translating first.
 */
export async function heldSecurityNames(tenantId: string): Promise<HeldSecurities> {
  const rows = await readHoldingRows(tenantId);
  const tickers = new Set<string>();
  const names = new Set<string>();
  for (const r of rows) {
    if (r.ticker) tickers.add(r.ticker.trim());
    if (r.secName) names.add(r.secName.trim());
  }
  return { tickers: [...tickers], names: [...names] };
}

// Symbols that are also ordinary words. Matching is case-sensitive, which
// already spares "All" and "It" mid-sentence, but not a label written in caps.
const TICKER_STOPLIST = new Set(["ALL", "IT", "CASH", "ONE", "NOW", "PAY", "REAL"]);

// A one-character ticker is not evidence of anything, and the security's name
// catches that holding anyway.
const MIN_TICKER_LENGTH = 2;
// Short enough that a name is a name and not a word. "Visa" and "Bitcoin" pass;
// nothing shorter is worth the false positives.
const MIN_NAME_LENGTH = 4;

// The legal and corporate tail a custodian keeps and a writer drops, stripped
// so "Procter & Gamble" still matches the stored "Procter & Gamble Co.".
const LEGAL_SUFFIX =
  /(?:[,\s]+(?:inc|corp|corporation|co|company|ltd|limited|llc|lp|plc|trust|holdings?|group)\.?)+$/i;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The forms of a stored security name worth looking for in the copy. */
function nameForms(name: string): string[] {
  const raw = name.trim().replace(/\s+/g, " ");
  const stripped = raw.replace(LEGAL_SUFFIX, "").replace(/[^\w)]+$/, "").trim();
  return [...new Set([raw, stripped])].filter((n) => n.length >= MIN_NAME_LENGTH);
}

/**
 * True when the text names a security this tenant holds.
 *
 * `matchNames` is what separates the two halves. A TICKER is matched
 * everywhere: it is case-sensitive, word-bounded and stoplisted, so the only
 * thing that produces "VOO" in a sentence is the fund. A security NAME is
 * matched case-insensitively, and half the S&P is also a shop or a card: a
 * household holding Visa, Target, Apple or American Express would otherwise
 * lose "Pay down your Visa card", "Cut $240/mo at Target" and every other
 * action whose subject is the merchant rather than the position. So names are
 * looked for only where the action is ABOUT what the reader holds.
 */
export function namesHeldSecurity(
  text: string,
  held: HeldSecurities,
  matchNames: boolean,
): boolean {
  if (!text) return false;
  for (const ticker of held.tickers) {
    if (ticker.length < MIN_TICKER_LENGTH || TICKER_STOPLIST.has(ticker.toUpperCase())) continue;
    // Case-SENSITIVE and word-bounded: the alternative catches every acronym
    // the tax lens is built out of.
    if (new RegExp(`\\b${escapeRegExp(ticker)}\\b`).test(text)) return true;
  }
  if (!matchNames) return false;
  for (const name of held.names) {
    for (const form of nameForms(name)) {
      if (new RegExp(`\\b${escapeRegExp(form)}\\b`, "i").test(text)) return true;
    }
  }
  return false;
}

// The families whose subject is what the reader holds: the portfolio rules
// themselves, and the tax rules written about positions (loss harvesting,
// asset location, gain harvesting), which the model files under `tax`. Outside
// these two an action is about a merchant, a card or a bill, and a security
// name appearing in it is a coincidence of branding.
const HOLDINGS_FAMILY = new Set(["portfolio", "tax"]);

/** True when this action's subject is the reader's holdings. */
function aboutHoldings(category?: string | null, type?: string | null): boolean {
  return HOLDINGS_FAMILY.has(category ?? "") || HOLDINGS_FAMILY.has(type ?? "");
}

// The subject of the rule is ALLOCATION: how a portfolio is divided, and how
// much of it sits where. It is NOT the fact that the reader owns an investment
// account. "your brokerage" is an account noun, and a household with a card and
// a brokerage says it in the cash, debt and contribution actions the rule must
// never touch: "8% in your brokerage", "your brokerage balance of $15,629",
// "moving $25,000 into your brokerage". So no account noun is a trigger on its
// own, and neither is a bare dollar amount.

// The slices a portfolio is divided into. Deliberately narrow. "equity" alone
// is a house as often as it is a stock, so it counts only with something
// investment-shaped attached; "index fund" is how every cash action names the
// destination for idle money, so it is not here at all.
const ASSET_CLASS =
  "(?:stocks?|equities|bonds?|international|domestic|fixed\\s+income|emerging\\s+markets?|US\\s+equit(?:y|ies)|US\\s+stocks?|equity\\s+(?:position|allocation|exposure|holdings?))";
// Words naming a portfolio's composition rather than an account someone owns.
const ALLOCATION_NOUN =
  "(?:allocations?|asset\\s+mix|asset\\s+class(?:es)?|splits?|weightings?|concentration|diversification)";
// What a share can be a share OF, once the reader is named as its owner.
const PORTFOLIO_ACCOUNT =
  "(?:portfolios?|brokerages?|holdings?|investments?|positions?|assets)";
// A tax-advantaged container is NOT one of them. It holds an allocation but is
// not one, and a share of it is how the cash-drag actions are written: "put
// 100% of your HSA into investments", "only 12% of your IRA is invested". So it
// counts only where a slice of a portfolio is named beside it. No trailing word
// boundary after "401(k)": the string ends in a bracket, so a \b there would
// demand a word character that never comes.
const RETIREMENT_ACCOUNT = "(?:401\\(k\\)|IRAs?\\b|HSAs?\\b)";
// An allocation is written as a share or a ratio. A dollar figure is not one:
// every action in the list moves dollars.
const SHARE = "(?:\\d+(?:\\.\\d+)?\\s*(?:%|percent\\b)|\\b\\d{1,3}\\s*/\\s*\\d{1,3}\\b)";

// Neither gap may contain a second figure, so a rate in one clause cannot reach
// a noun in the next: "5% in cash vs ~8% expected market return" is two
// statements, not one claim.
const NEAR = "[^.!?%$]{0,16}?";
const NEAR_MONEY = "[^.!?%$]{0,12}?";

// A share bound to a slice of a portfolio: "100% US equity", "4% in bonds",
// "30 to 40% to international stocks", "70/30 split", "$12,300 (79.6%) in
// individual stocks".
const SHARE_IN_ASSET_CLASS = `${SHARE}${NEAR}\\b(?:${ASSET_CLASS}|${ALLOCATION_NOUN})\\b`;
// The same claim the other way round, and only with a connector that makes the
// share the SIZE of the slice: "bonds from 19% down to 10%", "allocation near
// 30%". That connector is the whole difference between it and the general forms
// this deployment writes, which read "stocks historically return 8%" and "bonds
// should make up 20 percent of a balanced portfolio".
const ASSET_CLASS_AT_SHARE = `\\b(?:${ASSET_CLASS}|${ALLOCATION_NOUN})\\s+(?:from|at|to|near|of|around|about|under|above|over|below)\\s+(?:about\\s+|roughly\\s+|under\\s+|around\\s+)?${SHARE}`;
// What may stand between the possessive and the noun: a qualifier, a figure,
// "your taxable holdings", "your $67,597 in investments". Never a tax-advantaged
// container, because then the share is a share of THAT and the noun after it is
// only where the money is headed: without this, "100% of your HSA into
// investments" reads as a share of the investments and the cash-drag action
// disappears.
const OF_QUALIFIER = `(?:(?!\\b${RETIREMENT_ACCOUNT})[^.!?]){0,30}?`;
// A share of something that is theirs: "32% of your brokerage", "22% of your
// taxable holdings". The share and the possessive are one phrase, so this is a
// personal claim on its own.
const SHARE_OF_YOUR_PORTFOLIO = `${SHARE}\\s+of\\s+your\\b${OF_QUALIFIER}\\b${PORTFOLIO_ACCOUNT}\\b`;
// The same claim with a definite article: "32% of the brokerage". Personal in
// context but not on its own, so it still needs the possessive or the
// imperative beside it. "10 percent of a portfolio" is the general form and is
// neither.
const SHARE_OF_THE_PORTFOLIO = `${SHARE}\\s+of\\s+(?:the|this)\\b${OF_QUALIFIER}\\b${PORTFOLIO_ACCOUNT}\\b`;
// A share of a retirement account, which counts only with a slice of a
// portfolio beside it, on either side: "40% of your IRA sits in bonds" and
// "bonds are only 12% of your IRA" both state an allocation, where "12% of your
// IRA is invested" states a balance.
const SHARE_OF_RETIREMENT = `${SHARE}\\s+of\\s+(?:your|the|this)\\b${OF_QUALIFIER}\\b${RETIREMENT_ACCOUNT}`;
const SHARE_OF_RETIREMENT_ACCOUNT = `(?:${SHARE_OF_RETIREMENT}[^.!?]{0,30}?\\b${ASSET_CLASS}\\b|\\b${ASSET_CLASS}\\b[^.!?]{0,30}?${SHARE_OF_RETIREMENT})`;
// What a moved percentage turns out to be a percentage OF, in every lens that
// is not the portfolio one: a contribution, a deferral, a withholding, a
// savings or spending share, a yield, an employer match. Each of these moves a
// figure from one percent to another in exactly the words a reweighting uses,
// and "raise your 401(k) contribution from 3% to 6%" is the most repeated
// action the product has.
const RATE_SUBJECT =
  "(?:contributions?|deferrals?|withholding|savings|spending|yields?|APY|match(?:es|ing)?|pay)";
// A prescribed reweighting: "from 18% to under 10%", "from 16.5% to 45%". Only
// ever read beside the verb doing the reweighting, because on its own it is
// also how a rate that moved is written.
const FROM_SHARE_TO_SHARE = `\\bfrom\\s+${SHARE}\\s+(?:down\\s+)?to\\s+(?:about\\s+|under\\s+|over\\s+|around\\s+|roughly\\s+)?${SHARE}`;
// The rates are SUBTRACTED from the sentence rather than a slice of a portfolio
// being required in it, because what separates the two is not that an asset
// class is named: "trim your largest position from 24% to under 10%" names none
// and is an allocation all the same. A rate, by contrast, always says what it
// is a rate of, on one side of the move or the other, so the run between the
// verb and the move carries none of those words and neither does the rest of
// the sentence after it.
const NOT_A_RATE = `(?:(?!\\b${RATE_SUBJECT}\\b)[^.!?]){0,40}?`;
const REWEIGHTING = `${NOT_A_RATE}${FROM_SHARE_TO_SHARE}(?![^.!?]*\\b${RATE_SUBJECT}\\b)`;
// Dollars sitting in a slice: "your $192,000 US equity position". Tight, because
// a dollar figure next to a loose noun is every other action in the list.
const MONEY_IN_ASSET_CLASS = `${MONEY}${NEAR_MONEY}\\b${ASSET_CLASS}\\b`;

const ALLOCATION_CLAIM = `(?:${SHARE_IN_ASSET_CLASS}|${ASSET_CLASS_AT_SHARE}|${SHARE_OF_THE_PORTFOLIO}|${MONEY_IN_ASSET_CLASS})`;

// The reader named as the owner of what is described. "you have" is left out
// on purpose: it opens half the actions in the list and owns none of them.
const SECOND_PERSON = "(?:\\byour\\b|\\byou\\s+(?:hold|own|carry|keep)\\b)";
const ALLOCATION_VERB =
  "(?:rebalanc(?:e|es|ed|ing)|shift(?:s|ed|ing)?|reallocat(?:e|es|ed|ing)|allocat(?:e|es|ed|ing)|trim(?:s|med|ming)?|mov(?:e|es|ed|ing)|add(?:s|ed|ing)?|rais(?:e|es|ed|ing)|increas(?:e|es|ed|ing)|reduc(?:e|es|ed|ing)|tilt(?:s|ed|ing)?|diversify)";

// Relationship-based, exactly like TAX_SAVING_PATTERNS above: an allocation
// claim on its own is the general guidance this deployment is FOR, so a match
// needs the possessive that makes the claim about THIS reader, or the
// imperative that prescribes the allocation TO them. That is what leaves the
// wanted forms standing: "The recommended stock allocation is 70/30" and
// "Bonds should make up 20% of a balanced portfolio" have neither.
const OWN_PORTFOLIO_PATTERNS: RegExp[] = [
  // "your portfolio is 92% US equity", "your $192,000 US equity position",
  // "you hold 4% in bonds at age 41"
  new RegExp(`${SECOND_PERSON}[^.!?]{0,40}?${ALLOCATION_CLAIM}`, "i"),
  // "10% bonds to align with your age", "32% of the brokerage in your Roth"
  new RegExp(`${ALLOCATION_CLAIM}[^.!?]{0,40}?${SECOND_PERSON}`, "i"),
  // "rebalance to a 70/30 split", "move about 30% into international funds"
  new RegExp(`\\b${ALLOCATION_VERB}\\b[^.!?]{0,40}?${ALLOCATION_CLAIM}`, "i"),
  // "trim it from 32% to under 10%", "trim your largest position from 24% to
  // under 10%" — a move between two percentages that nothing in the sentence
  // says is a rate.
  new RegExp(`\\b${ALLOCATION_VERB}\\b${REWEIGHTING}`, "i"),
  // "32% of your brokerage sits in one stock" — already both halves of a claim
  // about this reader, with nothing left for a second leg to add. "40% of your
  // IRA sits in bonds" is the same claim about a container, and carries the
  // asset class that tells it apart from a cash-drag action.
  new RegExp(`(?:${SHARE_OF_YOUR_PORTFOLIO}|${SHARE_OF_RETIREMENT_ACCOUNT})`, "i"),
];

/**
 * True when the text states the reader's own allocation, or prescribes one for
 * them, instead of stating general guidance.
 */
export function mentionsPersonalPortfolio(text: string): boolean {
  if (!text) return false;
  return OWN_PORTFOLIO_PATTERNS.some((p) => p.test(text));
}

/**
 * True when this action states the reader's own holdings or allocation, so in a
 * hosted deployment it may not be stored and may not be shown.
 *
 * The entry point both paths call, as `pricesTaxSaving` is for the tax rule.
 * The fields are joined with a sentence break rather than a space: the patterns
 * never cross a sentence boundary, and a title carries no terminal period, so a
 * plain space would let a figure at the end of the title reach a noun at the
 * start of the description and condemn a pair that never appeared together.
 */
export function personalizesPortfolio(
  copy: InsightCopy & { category?: string | null; type?: string | null },
  held: HeldSecurities,
): boolean {
  const text = `${copy.title ?? ""}. ${copy.description ?? ""}. ${copy.impact ?? ""}`;
  return (
    mentionsPersonalPortfolio(text) ||
    namesHeldSecurity(text, held, aboutHoldings(copy.category, copy.type))
  );
}

const VALID_IMPACT_COLORS = ["green", "amber", "red"] as const;
export type ImpactColor = (typeof VALID_IMPACT_COLORS)[number];

/**
 * Green is the colour of money gained, and a tax action's figure is an amount
 * to ACT on now that it can no longer be the tax saved. The model still reaches
 * for green out of habit, so it is corrected to the amber the tax tag already
 * wears. Anything that is not one of the three colours is no colour at all.
 */
export function taxSafeImpactColor(row: {
  category: string | null;
  type: string | null;
  impactColor: string | null;
}): ImpactColor | null {
  if (!VALID_IMPACT_COLORS.includes(row.impactColor as ImpactColor)) return null;
  const isTax = row.category === "tax" || row.type === "tax";
  return row.impactColor === "green" && isTax ? "amber" : (row.impactColor as ImpactColor);
}

// Roughly 4 characters per token, held well under the model's 200k window so a
// runaway section fails here with a diagnosis instead of as an opaque provider
// "prompt is too long" after the request has already been paid for.
const MAX_PROMPT_CHARS = 600_000;

// Fails loudly, naming the section that blew the budget — a data bug upstream
// (a table growing unbounded, say) is otherwise invisible in the cron logs.
function assertPromptFits(tenantId: string, data: unknown, dataJson: string): void {
  if (dataJson.length <= MAX_PROMPT_CHARS) return;
  const biggest = Object.entries(data as Record<string, unknown>)
    .map(([key, value]) => [key, JSON.stringify(value)?.length ?? 0] as const)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([key, size]) => `${key}=${Math.round(size / 1024)}KB`)
    .join(", ");
  throw new Error(
    `Insights payload too large for tenant ${tenantId}: ${Math.round(dataJson.length / 1024)}KB exceeds the ${Math.round(MAX_PROMPT_CHARS / 1024)}KB budget. Largest sections: ${biggest}`,
  );
}

/**
 * Record that a generation pass RAN for this household, whether or not it
 * produced anything.
 *
 * The field therefore reads as "last attempt", and only coincides with "last
 * success" because generation usually succeeds. It has to mean the attempt:
 * routes/insights regenerates on a read once the marker is older than its
 * staleness window, so a pass that threw before reaching the marker left the
 * household stale and the very next page view paid for the whole call again.
 * Measured at 303 calls and $23.78 for one household in 15 hours.
 */
async function markGenerationAttempt(tenantId: string): Promise<void> {
  await db
    .insert(financialProfiles)
    .values({
      tenantId,
      lastActionsGeneratedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: financialProfiles.tenantId,
      set: {
        lastActionsGeneratedAt: new Date(),
      },
    });
}

/**
 * The workflow that owns the rows this file writes. The actions table has two
 * producers, and this one is the daily model-authored set.
 */
export const INSIGHTS_ENGINE_PRODUCER = "insights-engine";

/**
 * The rows a generation may throw away: this producer's own, not the table's.
 *
 * The producer clause is the load-bearing part. Without it the predicate reads
 * "every non-dismissed row for the tenant", and the first daily run after the
 * spend-cuts producer started sharing this table would silently erase every
 * household's spend cuts — a day after deploy, with nothing in the logs. The
 * rendered SQL is pinned in lib/__tests__/insights-producer-scope.test.ts.
 *
 * Dismissed rows are kept, as they always were: a person who has said "not this
 * one" must not be told it again tomorrow. Rows marked done are kept too, so
 * the journey can list them as done under the stage they served. Neither is on
 * the open list (that read filters both), so keeping them changes nothing there.
 */
export function insightsEngineRowsToReplace(tenantId: string, writtenBefore?: Date) {
  return and(
    eq(insights.tenantId, tenantId),
    eq(insights.producer, INSIGHTS_ENGINE_PRODUCER),
    sql`${insights.dismissed} IS NULL`,
    sql`${insights.actedOn} IS NULL`,
    // A run clears after it writes, so the rows it just wrote or carried
    // forward (updated_at at or after its start) are spared.
    ...(writtenBefore ? [sql`${insights.updatedAt} < ${writtenBefore.toISOString()}`] : []),
  );
}

/**
 * The journey as the model is shown it. Keys are fixed strings and titles carry
 * no names, so neither goes through the alias map. With no journey (it could
 * not be read) the stages are listed without figures and without a current one.
 */
export function journeyPromptBlock(journey: JourneyView | null): string {
  const stages = journey
    ? journey.stages.map((s) => ({ key: s.key, step: s.order, title: s.title, status: s.status }))
    : STAGE_KEYS.map((key, i) => ({ key, step: i + 1, title: STAGE_BASE_TITLES[key] }));
  let out = `\n\nHere is their financial journey, the 8 stages in the order they work through them:\n\n${JSON.stringify(stages)}`;
  if (!journey) return out;
  out += `\n\ncurrentStageKey: "${journey.currentStageKey}"`;
  out +=
    `\n\nWrite no action for a stage after the current one (status "upcoming"), such as paying down a debt of a later stage, unless their financial plan below puts money toward that stage now. ` +
    `Do not move such an action onto another key or "none" to keep it.`;
  // Stage 5's target at the solver's floor and met: the journey words it as
  // INVEST_RATE_ENOUGH, and the model says the same, never "invest 1%".
  const enough = journey.stages.some((s) => s.key === "invest-rate" && s.subtitle === INVEST_RATE_ENOUGH);
  if (enough) {
    out +=
      `\n\nOn the invest-rate stage: ${INVEST_RATE_ENOUGH}. ` +
      `Do not ask them to save or invest ${journey.investRatePct}% of their income, and do not write an action that raises their savings rate for retirement.`;
  } else if (journey.rateSource === "savings" && journey.currentStageKey === "invest-rate") {
    out +=
      `\n\nThe invest-rate stage asks them to save and invest ${journey.investRatePct}% of their income each month. ` +
      `It is measured as income minus spending, because money moved into investments is not visible. ` +
      `Include one action, with pathStepKey "invest-rate", telling them to make sure ${journey.investRatePct}% of their income is being invested each month, not only kept as savings.`;
  }
  return out;
}

/**
 * Whether an action is for a journey stage after the one the household is on,
 * which the Actions list must not lead them to yet (a later stage's debt paid
 * down while an earlier stage is open). A stage the plan puts money toward now
 * is the plan's call, so it stays. With no journey nothing is later.
 */
export function laterStageAction(
  key: string | null,
  journey: Pick<JourneyView, "currentStageKey"> | null,
  planKeys: ReadonlySet<string>,
): boolean {
  if (!journey || key == null || planKeys.has(key)) return false;
  const at = STAGE_KEYS.indexOf(key as (typeof STAGE_KEYS)[number]);
  return at > STAGE_KEYS.indexOf(journey.currentStageKey);
}

/**
 * What the household's financial plan asks of them now, as the model is shown
 * it (content design §2): one seed per step of the phase they are in
 * (action-seeds.ts), each with the key its action carries. Nothing when there
 * is no plan yet, so the actions are what they were before the plan existed.
 * Goal names come in already scrubbed by the caller, and lib/llm.ts scrubs
 * the whole prompt again. The engine writes any seed the model leaves out
 * itself (`seedFallbackRow`), so this asks, and code makes sure.
 */
export function planSeedsBlock(
  seeds: readonly ActionSeed[],
  journey: JourneyView | null,
  goalNames: ReadonlyMap<string, string>,
): string {
  if (seeds.length === 0) return "";
  const list = seeds.map((x) => ({
    id: x.id,
    key: x.key,
    ...(x.key.startsWith(GOAL_PREFIX) ? { goal: goalNames.get(x.key.slice(GOAL_PREFIX.length)) } : {}),
    step: x.title,
    why: x.detail,
    monthly: x.amountMonthly,
    account: x.account,
  }));
  const current = journey && seeds.some((x) => x.key === journey.currentStageKey) ? journey.currentStageKey : null;
  return (
    `\n\nHere is what their financial plan asks of them now, one seed per step:\n\n${JSON.stringify(list)}` +
    `\n\nWrite the plan's actions from these seeds:` +
    `\n- Write exactly one action for each seed, with "seed" set to the seed's "id" and pathStepKey set to its "key", both exactly as given.` +
    (current
      ? `\n- The actions for the seeds with key "${current}" must, done together, be enough to finish that stage. Cover every step it takes, not only the first.`
      : "") +
    `\n- Use the seed's monthly amount and account. Do not move money the plan does not move, and do not suggest a monthly amount that contradicts the plan.` +
    `\n- Every other action you write (spending, tax, portfolio) has no "seed".`
  );
}

/** The category and type a code-written plan action files under, from its key. */
function seedArea(key: string): { category: "debt" | "savings" | "general"; type: string } {
  if (key === "high-interest-debt" || key === "low-interest-debt") return { category: "debt", type: "debt" };
  if (key === "starter-fund" || key === "emergency-fund" || key.startsWith(GOAL_PREFIX)) return { category: "savings", type: "savings" };
  if (key === "employer-match" || key === "invest-rate" || key === "invest-multiple" || key === "financial-independence") return { category: "savings", type: "retirement" };
  return { category: "general", type: "general" };
}

/**
 * A seed the model left out, written by code from the step's own words
 * (content design §2: no extra model call). The plan writer already checked
 * a model step's words, and a templated step is code's.
 */
export function seedFallbackRow(seed: ActionSeed) {
  const area = seedArea(seed.key);
  return {
    category: area.category,
    urgency: "medium" as const,
    effort: null,
    title: seed.title,
    description: seed.detail,
    impact: null,
    impactColor: null,
    chatPrompt: null,
    generatedBy: "system",
    insightType: area.type,
    pathStepKey: seed.key,
    metadata: { seed: seed.id, seedRank: seed.rank },
  };
}

export async function generateInsights(tenantId: string): Promise<number> {
  // Admin pause: disabled tenants get no actions generated (route + cron both
  // funnel through here). Checked OUTSIDE the attempt marker below: a paused
  // household never reaches a model, so there is no attempt to record and no
  // loop to brake.
  if (await isTenantDisabled(tenantId)) {
    console.log(`[Insights] Tenant ${tenantId} is disabled — skipping`);
    return 0;
  }
  try {
    return await runGeneration(tenantId);
  } finally {
    // Swallowed deliberately: an unhandled throw in a `finally` REPLACES the
    // error the caller needs to see, and a missed marker is a cost problem, not
    // a correctness one.
    await markGenerationAttempt(tenantId).catch((e: unknown) =>
      console.error(`[Insights] Could not record the generation attempt for ${tenantId}:`, e),
    );
  }
}

async function runGeneration(tenantId: string): Promise<number> {
  console.log(`[Insights] Starting generation for tenant ${tenantId}`);
  const data = await gatherFinancialData(tenantId);

  if (data.accounts.length === 0) return 0;

  // Scrub PII before sending to LLM
  const aliasMap = await buildAliasMap(tenantId);
  const scrubbedData = scrub(data, aliasMap, "insights-engine");
  // Compact, not pretty-printed — indentation is ~30% of the payload and the
  // model does not need it.
  const dataJson = JSON.stringify(scrubbedData);
  assertPromptFits(tenantId, scrubbedData, dataJson);

  // The journey the actions belong to: the 8 fixed stages and the one this
  // household is on. A failed read still lets actions link to the fixed keys.
  const fixed = await readFixedJourneyForTenant(tenantId).catch((e: unknown) => {
    console.error(`[Insights] Could not read the journey for ${tenantId}:`, e instanceof Error ? e.message : e);
    return null;
  });
  const journey = fixed?.view ?? null;
  // The goals a `goal:<id>` key may name. A failed read leaves none, so a goal
  // key is dropped to no key rather than the whole run failing.
  // Only an unlocked goal (spec §5), so no action is written for a goal the
  // household has not reached yet.
  const liveGoals = unlockedActionGoals(
    await activeGoals(tenantId).catch((e: unknown) => {
      console.error(`[Insights] Could not read the goals for ${tenantId}:`, e instanceof Error ? e.message : e);
      return [] as Array<{ id: string; name: string; deadline: Date | null }>;
    }),
    journey,
    new Date(),
  );
  const liveGoalIds = new Set(liveGoals.map((g) => g.id));
  // The seeds the plan's actions are written from (content design §2): the
  // phase they are in, computed on read, so a phase advances with no plan
  // rewrite. None yet, or a failed read: the actions are written as before,
  // on the stage keys alone. A seed whose key is not one an action may carry
  // (a goal not unlocked yet) is left out.
  const seeds = fixed
    ? (await readActionSeeds(tenantId, fixed).catch((e: unknown) => {
        console.error(`[Insights] Could not read the plan for ${tenantId}:`, e instanceof Error ? e.message : e);
        return [] as ActionSeed[];
      })).filter((x) => isActionKey(x.key, liveGoalIds))
    : [];
  const goalNames = new Map(liveGoals.map((g) => [g.id, scrub(g.name, aliasMap) as string]));

  // The actions on the list now, so the model can carry forward the ones that
  // still hold (see "Current actions" in the prompt). Only open ones: a row the
  // person finished or set aside is not offered back. Titles are scrubbed like
  // everything else, ids are not, because an id is what comes back and gets
  // matched.
  const current = await openEngineActions(tenantId);
  const currentJson = JSON.stringify(
    current.map((r) => ({ id: r.id, title: scrub(r.title, aliasMap) as string })),
  );

  // The actions they already marked done, so none is written again: a stage
  // lists its done actions beside its open ones, and a repeat would show the
  // same action open and done. Titles are scrubbed like everything else.
  const done = (await recentDoneActions(tenantId, new Date())).map((r) => ({
    title: scrub(r.title, aliasMap) as string,
    pathStepKey: r.pathStepKey,
  }));

  let model: ReturnType<typeof getModel>;
  try {
    model = getModel("medium");
  } catch (e) {
    console.error("Insights engine: AI model not available");
    throw e instanceof Error ? e : new Error("AI model not available");
  }

  let generated: GeneratedInsight[];
  try {
    // descrubOutput: false — a real name containing a quote or backslash must
    // not be spliced back in before the insert loop, which descrubs each
    // user-visible field itself.
    const result = await llmGenerateObject(
      { tenantId, source: "insights", aliasMap, descrubOutput: false },
      {
        model,
        schema: insightsPayloadSchema,
        system: INSIGHTS_PROMPT + (env.HOSTED_MODE ? HOSTED_PORTFOLIO_RULES : ""),
        prompt:
          `Here is the user's complete financial data:\n\n${dataJson}` +
          journeyPromptBlock(journey) +
          planSeedsBlock(seeds, journey, goalNames) +
          (current.length > 0
            ? `\n\nHere are the current actions on their list:\n\n${currentJson}`
            : "") +
          doneActionsPromptBlock(done),
        temperature: 0.3,
        // Ten actions of prose against a ~16k-token prompt does not fit in
        // 4,000, which is what the old hand-rolled parse kept failing on: the
        // response hit the cap mid-object, the regex found no closing bracket,
        // and the call billed in full while returning nothing.
        maxOutputTokens: 8000,
      },
    );
    // The loose schema is narrowed here exactly as the hand-rolled JSON.parse
    // used to be: the insert loop validates every constrained field.
    generated = (result.object.insights ?? []) as GeneratedInsight[];
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[Insights] Generation call failed: ${msg.slice(0, 300)}`);
    throw e instanceof Error ? e : new Error(msg);
  }

  // Rows this run did not write or carry forward are cleared AFTER the writes
  // below, by their updated_at being older than this. Clearing first, as this
  // used to, reset every action's age on every run, so nothing could ever say
  // when it was first found.
  const runStartedAt = new Date();
  const carryable = new Set(current.map((r) => r.id));
  const carried = new Set<string>();

  const validCategories = [
    "portfolio",
    "debt",
    "tax",
    "savings",
    "general",
  ] as const;
  const validUrgencies = ["low", "medium", "high", "critical"] as const;
  const validEfforts = ["quick", "moderate", "involved"] as const;

  // Cap "this data is missing" insights at one per generation. The LLM is told
  // this in the prompt (rule #12) but reliably ignores it for users with
  // incomplete profiles, producing 3-4 near-duplicate "we don't have your X"
  // entries that drown out actionable insights. Keep the first encountered —
  // the prompt orders by urgency, so that's the highest-priority gap.
  const MISSING_DATA_PATTERNS: RegExp[] = [
    /\bno\s+\w+\s+(data|tracking|tracked|info)\b/i,
    /\bwith\s+no\s+\w+\s+(data|tracking|info)\b/i,
    /\bunknown\s+(interest\s+rate|apr|apy|rate)\b/i,
    /\bnot\s+tracked\b/i,
    /\bmissing\s+(data|info|information)\b/i,
    /\$0\s+(monthly\s+)?(income|expenses?|spending)\b/i,
  ];
  const isMissingDataInsight = (ins: GeneratedInsight): boolean => {
    const text = `${ins.title ?? ""} ${ins.description ?? ""}`;
    return MISSING_DATA_PATTERNS.some((p) => p.test(text));
  };

  // Read once, and only where the rule applies: a self-hosted deployment never
  // filters on this, so it never pays for the query.
  const held = env.HOSTED_MODE ? await heldSecurityNames(tenantId) : NO_HELD_SECURITIES;

  const onTrackGoalNames = data.goals.filter((g) => g.projectedCompletionDate === "on_track").map((g) => g.name);
  const descrubbedCopy = (ins: GeneratedInsight) => ({
    title: descrub(ins.title ?? "", aliasMap),
    description: descrub(ins.description ?? "", aliasMap),
  });

  // The keys the plan asks for now: the current phase's seeds.
  const planKeys = new Set(seeds.map((x) => x.key));
  // Each seed is covered by one action at most: the one naming it, else the
  // first with its key. A second action for a seed stays, with no seed.
  const covered = new Set<string>();
  const seedFor = (ins: GeneratedInsight, key: string | null): ActionSeed | null => {
    if (key == null) return null;
    const named = seeds.find((x) => x.id === ins.seed && x.key === key);
    if (named) return covered.has(named.id) ? null : named;
    return seeds.find((x) => x.key === key && !covered.has(x.id)) ?? null;
  };

  let missingDataKept = 0;
  let insertCount = 0;
  for (const ins of generated) {
    // The journey's order: nothing for a stage they have not reached.
    if (laterStageAction(actionKeyOrNull(ins.pathStepKey, liveGoalIds), journey, planKeys)) {
      console.log(`[Insights] Dropping insight for a later journey stage (${ins.pathStepKey}): "${ins.title?.slice(0, 120)}"`);
      continue;
    }

    // Checked before the missing-data cap so a dropped action never spends the
    // one slot that cap allows.
    if (pricesTaxSaving(ins)) {
      // The text goes in the log too: a drop is either the rule working or the
      // matcher over-reaching, and the title alone never says which.
      const insText = `${ins.title ?? ""} ${ins.description ?? ""} ${ins.impact ?? ""}`;
      console.log(`[Insights] Dropping insight that prices a tax saving: ${insText.slice(0, 240)}`);
      continue;
    }

    // The retirement simulation says on track; no action may say otherwise.
    if (pushesOnTrackRetirementGoal(descrubbedCopy(ins), onTrackGoalNames)) {
      console.log(`[Insights] Dropping insight that pushes an on-track retirement goal: "${ins.title?.slice(0, 120)}"`);
      continue;
    }

    // Rules 3 and 14, also before the cap and for the same reason.
    if (observesRatherThanActs(ins)) {
      console.log(`[Insights] Dropping insight whose title only observes: "${ins.title?.slice(0, 120)}"`);
      continue;
    }
    if (statesAGuessedSpan(ins)) {
      const insText = `${ins.title ?? ""} ${ins.description ?? ""} ${ins.impact ?? ""}`;
      console.log(`[Insights] Dropping insight that states a guessed span: ${insText.slice(0, 240)}`);
      continue;
    }

    // Also before the cap, and for the same reason.
    if (env.HOSTED_MODE && personalizesPortfolio(ins, held)) {
      const insText = `${ins.title ?? ""} ${ins.description ?? ""} ${ins.impact ?? ""}`;
      console.log(
        `[Insights] Dropping insight that states the reader's own holdings: ${insText.slice(0, 240)}`,
      );
      continue;
    }

    if (isMissingDataInsight(ins)) {
      if (missingDataKept >= 1) {
        console.log(`[Insights] Dropping duplicate missing-data insight: "${ins.title?.slice(0, 80)}"`);
        continue;
      }
      missingDataKept++;
    }

    const category = validCategories.includes(
      ins.category as (typeof validCategories)[number]
    )
      ? ins.category
      : "general";
    const urgency = validUrgencies.includes(
      ins.urgency as (typeof validUrgencies)[number]
    )
      ? ins.urgency
      : "medium";
    // Left null when the model does not answer, rather than guessed at. Null
    // reads as "no reading taken", which is what the rows written before this
    // field existed also say, and both sort the same way.
    const effort = validEfforts.includes(ins.effort as (typeof validEfforts)[number])
      ? (ins.effort as (typeof validEfforts)[number])
      : null;

    // Validated as a stage key, an unlocked goal, a protection item or a dive
    // (lib/action-keys.ts): anything else is dropped to null rather than
    // persisted. The action itself is kept either way.
    const pathStepKey = actionKeyOrNull(ins.pathStepKey, liveGoalIds);
    const seed = seedFor(ins, pathStepKey);
    if (seed) covered.add(seed.id);
    const row = {
      category,
      urgency,
      effort,
      title: descrub(normalizePunctuation(ins.title || "Financial insight"), aliasMap),
      description: descrub(normalizePunctuation(ins.description || ""), aliasMap),
      impact: ins.impact ? descrub(normalizePunctuation(ins.impact), aliasMap) : null,
      impactColor: taxSafeImpactColor({
        category,
        type: ins.type ?? null,
        impactColor: ins.impactColor,
      }),
      chatPrompt: ins.chatPrompt ? descrub(normalizePunctuation(ins.chatPrompt), aliasMap) : null,
      generatedBy: "ai",
      insightType: ins.type || "general",
      pathStepKey,
      sourceData: dataJson,
      metadata: ins.overspend === true || seed
        ? { ...(ins.overspend === true ? { overspend: true } : {}), ...(seed ? { seed: seed.id, seedRank: seed.rank } : {}) }
        : null,
      // 30 days from this run. Carrying the action forward on a later run moves
      // it out again, so it lasts while it still applies.
      expiresAt: actionExpiry(runStartedAt),
      updatedAt: new Date(),
    };

    // Carried forward: the same row, rewritten with fresh numbers. Its id and
    // created_at stay, so it keeps its place and still says when it was found.
    const continuesId = ins.continuesId;
    if (continuesId && carryable.has(continuesId) && !carried.has(continuesId)) {
      carried.add(continuesId);
      await db.update(insights).set(row).where(and(eq(insights.id, continuesId), eq(insights.tenantId, tenantId)));
    } else {
      await db.insert(insights).values({
        tenantId,
        // Written explicitly rather than left to the column default, so the row
        // and the delete predicate below name the same producer in the same file.
        producer: INSIGHTS_ENGINE_PRODUCER,
        ...row,
      });
    }
    insertCount++;
  }

  // A seed the model left out is written by code (content design §2), on the
  // open row that already carries it when there is one, so it keeps its id
  // and the date it was found.
  for (const seed of seeds) {
    if (covered.has(seed.id)) continue;
    const row = { ...seedFallbackRow(seed), sourceData: dataJson, expiresAt: actionExpiry(runStartedAt), updatedAt: new Date() };
    const open = current.find((r) => !carried.has(r.id) && (r.metadata as { seed?: unknown } | null)?.seed === seed.id);
    if (open) {
      carried.add(open.id);
      await db.update(insights).set(row).where(and(eq(insights.id, open.id), eq(insights.tenantId, tenantId)));
    } else {
      await db.insert(insights).values({ tenantId, producer: INSIGHTS_ENGINE_PRODUCER, ...row });
    }
    console.log(`[Insights] Wrote the plan's step "${seed.id}" by code: no action covered it`);
    insertCount++;
  }

  // Everything of this producer's the run did not write or carry forward.
  await db.delete(insights).where(insightsEngineRowsToReplace(tenantId, runStartedAt));

  return insertCount;
}

/** This producer's actions still on the list: not dismissed, finished, snoozed or expired. */
function openEngineActions(tenantId: string) {
  return db
    .select({ id: insights.id, title: insights.title, metadata: insights.metadata })
    .from(insights)
    .where(
      and(
        eq(insights.tenantId, tenantId),
        eq(insights.producer, INSIGHTS_ENGINE_PRODUCER),
        sql`${insights.dismissed} IS NULL`,
        sql`${insights.actedOn} IS NULL`,
        sql`(${insights.snoozedUntil} IS NULL OR ${insights.snoozedUntil} < NOW())`,
        sql`(${insights.expiresAt} IS NULL OR ${insights.expiresAt} > NOW())`,
      ),
    );
}

/** How many done actions the model is shown, newest first. Enough to stop a repeat, small enough to stay cheap. How far back is action-ttl.ts. */
export const DONE_ACTIONS_IN_PROMPT = 25;
export { DONE_ACTIONS_LOOKBACK_DAYS, doneActionsSince } from "./action-ttl.js";

/**
 * The rows a run reads as "already done": marked done since `since`, not
 * dismissed, of any producer. GET /insights/done reads the stage-keyed part of
 * the same set (`stageDoneActionsWhere`), so what the model is told not to
 * repeat covers what the person sees ticked. Pinned in
 * lib/__tests__/insights-producer-scope.test.ts.
 */
export function recentDoneActionsWhere(tenantId: string, since: Date) {
  return and(
    eq(insights.tenantId, tenantId),
    sql`${insights.actedOn} IS NOT NULL`,
    sql`${insights.actedOn} >= ${since.toISOString()}`,
    sql`${insights.dismissed} IS NULL`,
  );
}

// A stage key, or a goal's: the journey lists the plan's goal actions under
// the stage it stands on (spec §5). Protection actions are not listed there.
const servesAStage = () =>
  sql`(${inArray(insights.pathStepKey, [...STAGE_KEYS])} or ${insights.pathStepKey} like 'goal:%')`;

/** The done rows a journey stage lists (GET /insights/done): the prompt's set, keyed to a stage. */
export function stageDoneActionsWhere(tenantId: string, since: Date) {
  return and(recentDoneActionsWhere(tenantId, since), servesAStage());
}

/**
 * The order both reads use. Stage-keyed rows come first, so the prompt's first
 * DONE_ACTIONS_IN_PROMPT rows always hold the stage list's (which has the same
 * cap): an action listed done under a stage is always one the model is told
 * not to suggest again.
 */
export const DONE_ACTIONS_ORDER = [
  sql`case when ${servesAStage()} then 0 else 1 end`,
  desc(insights.actedOn),
  desc(insights.id),
];

/** The actions this household marked done lately, as the prompt is shown them. */
export function recentDoneActions(tenantId: string, now: Date) {
  return db
    .select({ id: insights.id, title: insights.title, pathStepKey: insights.pathStepKey })
    .from(insights)
    .where(recentDoneActionsWhere(tenantId, doneActionsSince(now)))
    .orderBy(...DONE_ACTIONS_ORDER)
    .limit(DONE_ACTIONS_IN_PROMPT);
}

/**
 * The done actions as the model is shown them, with the rule that goes with
 * them. A stage lists its done actions under its open ones, so an action
 * written again would show there open and done at once. Empty when there are
 * none, so the prompt says nothing.
 */
export function doneActionsPromptBlock(done: ReadonlyArray<{ title: string; pathStepKey: string | null }>): string {
  if (done.length === 0) return "";
  return (
    `\n\nHere are actions they already marked done, each with the stage it served:\n\n${JSON.stringify(done)}` +
    `\n\nDo not suggest any of these again, in the same words or in other words. They are done.`
  );
}
