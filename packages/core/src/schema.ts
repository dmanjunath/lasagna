import {
  pgTable,
  uuid,
  varchar,
  text,
  timestamp,
  numeric,
  pgEnum,
  integer,
  jsonb,
  boolean,
  unique,
  uniqueIndex,
  index,
  primaryKey,
  real,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { GoalDetails } from "./goal-target.js";

// ── Enums ──────────────────────────────────────────────────────────────────

export const planEnum = pgEnum("plan", ["free", "pro"]);
export const roleEnum = pgEnum("role", ["owner", "member", "viewer"]);
export const accountTypeEnum = pgEnum("account_type", [
  "depository",
  "investment",
  "credit",
  "loan",
  "real_estate",
  "alternative",
]);
export const syncStatusEnum = pgEnum("sync_status", [
  "running",
  "success",
  "error",
]);

export const planTypeEnum = pgEnum("plan_type", [
  "net_worth",
  "retirement",
  "debt_payoff",
  "custom",
]);

export const planStatusEnum = pgEnum("plan_status", [
  "draft",
  "active",
  "archived",
]);

// What a financial_plans row is. 'retirement' is the retirement plan report
// (routes/financial-plans.ts), and every row written before this enum existed.
// 'financial' is a plan that splits the money left each month (api
// lib/financial-plan.ts). Every retirement reader filters on 'retirement', so a
// financial plan never appears among the retirement plans.
export const financialPlanKindEnum = pgEnum("financial_plan_kind", ["retirement", "financial"]);

// Who writes a financial scenario (spec §12). 'system' is the household's
// Default scenario, written by the daily run (api lib/financial-plan-writer.ts).
// 'user' is every scenario a person describes, and every retirement report
// written before scenarios existed (they became user scenarios, version 1).
export const scenarioSourceEnum = pgEnum("scenario_source", ["system", "user"]);

// A scenario version's state. A write inserts its row as 'writing' before any
// model runs, so the page can show it, a second write to the same scenario is
// refused, and a write that dies is converged to 'failed' (api
// lib/scenario-store.ts SCENARIO_WRITE_STALE_MS).
export const planVersionStatusEnum = pgEnum("plan_version_status", ["writing", "ready", "failed"]);

export const messageRoleEnum = pgEnum("message_role", ["user", "assistant"]);

export const editedByEnum = pgEnum("edited_by", ["user", "agent"]);

export const simulationTypeEnum = pgEnum("simulation_type", [
  "monte_carlo",
  "backtest",
  "scenario",
]);

export const onboardingStageEnum = pgEnum("onboarding_stage", [
  "profile",
  "income",
  "lifestyle",
  "accounts",
  "complete",
]);

// ── Tenants ────────────────────────────────────────────────────────────────

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull(),
  plan: planEnum("plan").notNull().default("free"),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  subscriptionStatus: varchar("subscription_status", { length: 50 }),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  // True when the subscription is set to cancel at period end — still active
  // (Pro) until currentPeriodEnd, then Stripe fires subscription.deleted.
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  // Complimentary Pro (no payment) until this instant. Null or past = no comp.
  // Overlays plan resolution only — `plan` stays Stripe-authoritative.
  compedUntil: timestamp("comped_until", { withTimezone: true }),
  // Admin pause: while set, account sync and insights generation are skipped.
  // Login and read access still work. Null = active.
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  // Last time this tenant's post-sync AI classification of unknown securities
  // ran. Throttles the batch to at most once per 24h. Null = never run.
  lastSecurityClassifyAt: timestamp("last_security_classify_at", {
    withTimezone: true,
  }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// ── Users ──────────────────────────────────────────────────────────────────

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  email: varchar("email", { length: 255 }).notNull().unique(),
  name: varchar("name", { length: 255 }),
  // Nullable: WorkOS/Google users have no local hash. Local-mode users still set it.
  passwordHash: text("password_hash"),
  // Set when this row is linked to a WorkOS user (workos mode). Null for local-mode users.
  workosUserId: text("workos_user_id").unique(),
  // When the user accepted ToS/Privacy/RIA. Null ⇒ client routes them to /welcome/consent.
  acceptedTermsAt: timestamp("accepted_terms_at", { withTimezone: true }),
  role: roleEnum("role").notNull().default("owner"),
  isDemo: boolean("is_demo").default(false).notNull(),
  isAdmin: boolean("is_admin").notNull().default(false),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  // True once a password credential exists (WorkOS or local). Drives the two-step
  // login Step-1 branch (password vs emailed code). Migration backfills existing
  // rows to true so current password users keep the password screen.
  hasPassword: boolean("has_password").notNull().default(false),
  // "Sign out everywhere": requireAuth rejects tokens issued before this.
  sessionsRevokedAt: timestamp("sessions_revoked_at", { withTimezone: true }),
  onboardingStage: onboardingStageEnum("onboarding_stage"),
  // "Finish later": the user left onboarding unfinished and is using the app.
  // onboardingStage still says where they stopped. Cleared on resume or finish.
  onboardingDeferred: boolean("onboarding_deferred").notNull().default(false),
  notifyDaily: boolean("notify_daily").notNull().default(true),
  notifyBills: boolean("notify_bills").notNull().default(true),
  notifyWeeklyEmail: boolean("notify_weekly_email").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// ── Financial Profiles ────────────────────────────────────────────────────

export const filingStatusEnum = pgEnum("filing_status", [
  "single",
  "married_joint",
  "married_separate",
  "head_of_household",
]);

// Who set the employer match's rate and limit: the fast model reading the
// user's own words, or the user. The model never overwrites the user's numbers.
export const employerMatchSourceEnum = pgEnum("employer_match_source", ["model", "user"]);

export const riskToleranceEnum = pgEnum("risk_tolerance", [
  "conservative",
  "moderate_conservative",
  "moderate",
  "moderate_aggressive",
  "aggressive",
]);

// WebAuthn/passkey credentials (Face ID / Touch ID sign-in). One row per
// registered authenticator; id is the base64url credential ID.
export const webauthnCredentials = pgTable("webauthn_credentials", {
  id: text("id").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  publicKey: text("public_key").notNull(),
  counter: integer("counter").notNull().default(0),
  transports: text("transports"),
  deviceName: varchar("device_name", { length: 255 }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

export const financialProfiles = pgTable("financial_profiles", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" })
    .unique(),
  dateOfBirth: timestamp("date_of_birth", { withTimezone: true }),
  annualIncome: numeric("annual_income", { precision: 19, scale: 2 }),
  filingStatus: filingStatusEnum("filing_status"),
  stateOfResidence: varchar("state_of_residence", { length: 2 }),
  employmentType: varchar("employment_type", { length: 50 }),
  riskTolerance: riskToleranceEnum("risk_tolerance"),
  retirementAge: integer("retirement_age"),
  employerMatch: numeric("employer_match_percent", { precision: 5, scale: 2 }),
  skippedPrioritySteps: text("skipped_priority_steps").array().default([]),
  completedPrioritySteps: jsonb("completed_priority_steps").$type<Array<{id: string; note: string; completedAt: string}>>().default([]),
  hasHDHP: boolean("has_hdhp"),
  dependentCount: integer("dependent_count"),   // null = unknown; 0 = none; 1+ = has dependents
  isPSLFEligible: boolean("is_pslf_eligible"),
  lastActionsGeneratedAt: timestamp("last_actions_generated_at", { withTimezone: true }),
  // When the deterministic "ways to spend less" findings were last worked out,
  // by any path. A SEPARATE marker from the one above and never shared with it:
  // that one gates a paid daily model run at 48h, this one gates a free monthly
  // recomputation, and one marker answering both questions meant a free
  // regeneration silently closed the paid refresh throttle.
  lastSpendCutsGeneratedAt: timestamp("last_spend_cuts_generated_at", { withTimezone: true }),
  // Set when a read finds either marker above stale, cleared when the scheduled
  // run claims the refresh. Non-null means "a refresh is waiting to run".
  actionsRefreshRequestedAt: timestamp("actions_refresh_requested_at", { withTimezone: true }),
  // Stamped when a run takes this household's system financial plan to write
  // (api lib/financial-plan-writer.ts), before the model call, whatever the
  // outcome. Two overlapping runs cannot both pay for one plan, and a failed
  // write waits for the next daily run instead of retrying within this one.
  financialPlanAttemptedAt: timestamp("financial_plan_attempted_at", { withTimezone: true }),
  // Claimed plan writes that failed in a row, reset to 0 by one that lands.
  // From 2, the next claim waits 3 days instead of a day (owner decision
  // 2026-11-26), and the Plans page stops promising a plan within a day.
  financialPlanFailures: integer("financial_plan_failures").notNull().default(0),
  // Plain-language description of what this household's tax documents show.
  // Regenerated only when the fingerprint (the documents plus the profile
  // fields the summary reads) changes, so a page view costs nothing.
  taxSummary: text("tax_summary"),
  taxSummaryFingerprint: varchar("tax_summary_fingerprint", { length: 64 }),
  taxSummaryGeneratedAt: timestamp("tax_summary_generated_at", { withTimezone: true }),
  // Which suggestion kinds this household lets the app apply on its own
  // ({ kind: 'auto' }). Hidden: no route or page writes it yet, and the code
  // policy (lib/suggestion-kinds.ts) keeps every kind manual for now.
  suggestionAutoApply: jsonb("suggestion_auto_apply").notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// Personal (per-user) profile fields — the "you vs your partner" split.
// Household-level fields (filingStatus, stateOfResidence, dependentCount,
// and the priorities bookkeeping) stay on financialProfiles (tenant-scoped).
export const userProfiles = pgTable("user_profiles", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" })
    .unique(),
  dateOfBirth: timestamp("date_of_birth", { withTimezone: true }),
  annualIncome: numeric("annual_income", { precision: 19, scale: 2 }),
  employmentType: varchar("employment_type", { length: 50 }),
  riskTolerance: riskToleranceEnum("risk_tolerance"),
  retirementAge: integer("retirement_age"),
  employerMatch: numeric("employer_match_percent", { precision: 5, scale: 2 }),
  // What they put into their workplace retirement plan, as a percent of gross
  // pay. Null when they have not said. Stage 2 of the journey finishes on it
  // and stage 5 adds it to net savings (api lib/journey-stages.ts).
  workplaceContribution: numeric("workplace_contribution_percent", { precision: 5, scale: 2 }),
  // The employer match in the user's own words, and what it means (spec §11).
  // Null plan = not answered. The rate is how much of each dollar they put in
  // the employer matches, the limit is up to what percent of pay. The most the
  // employer adds is rate x limit / 100 of pay, which `employerMatch` above is
  // kept equal to for older clients (api lib/employer-match-write.ts).
  hasWorkplacePlan: boolean("has_workplace_plan"),
  employerMatchText: text("employer_match_text"),
  employerMatchRate: numeric("employer_match_rate_pct", { precision: 5, scale: 2 }),
  employerMatchLimit: numeric("employer_match_limit_pct", { precision: 5, scale: 2 }),
  employerMatchSource: employerMatchSourceEnum("employer_match_source"),
  // When the model last read the text. Null with text on file: not read yet, or the read failed.
  employerMatchReadAt: timestamp("employer_match_read_at", { withTimezone: true }),
  hasHDHP: boolean("has_hdhp"),
  isPSLFEligible: boolean("is_pslf_eligible"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull().defaultNow().$onUpdate(() => new Date()),
});

export const invites = pgTable("invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  email: varchar("email", { length: 255 }).notNull(),
  role: roleEnum("role").notNull().default("member"),
  token: text("token").notNull().unique(),
  invitedByUserId: uuid("invited_by_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  acceptedByUserId: uuid("accepted_by_user_id").references(() => users.id, { onDelete: "set null" }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  // At most one PENDING invite per (tenant, email). Expiry is enforced in app
  // logic — a partial-unique index predicate cannot reference now().
  uniqueIndex("invites_pending_tenant_email_idx")
    .on(t.tenantId, t.email)
    .where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
]);

// ── Plaid Items ────────────────────────────────────────────────────────────

export const plaidItems = pgTable("plaid_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  accessToken: text("access_token").notNull(), // encrypted at rest
  // Plaid's own item_id. Webhooks are keyed by it, so it's the only way to map
  // an inbound webhook back to a row. Null for manual items and for links made
  // before this column existed (backfilled via /item/get).
  plaidItemId: varchar("plaid_item_id", { length: 255 }).unique(),
  institutionId: varchar("institution_id", { length: 255 }),
  institutionName: varchar("institution_name", { length: 255 }),
  status: varchar("status", { length: 50 }).notNull().default("active"),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  transactionCursor: text("transaction_cursor"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// ── Accounts ───────────────────────────────────────────────────────────────

export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  plaidItemId: uuid("plaid_item_id")
    .notNull()
    .references(() => plaidItems.id, { onDelete: "cascade" }),
  plaidAccountId: varchar("plaid_account_id", { length: 255 }).notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  type: accountTypeEnum("type").notNull(),
  subtype: varchar("subtype", { length: 100 }),
  mask: varchar("mask", { length: 10 }),
  apr: numeric("apr", { precision: 6, scale: 4 }), // annual % rate on debts (credit/loan)
  apy: numeric("apy", { precision: 6, scale: 4 }), // annual % yield on deposits (savings)
  metadata: text("metadata"), // JSON string for loan details, property info, etc.
  // User overrides — when an account's contribution to totals should differ
  // from its raw synced balance. Honored everywhere balances are aggregated
  // (net worth, debts, chat tools, insights, priorities, portfolio).
  excludeFromNetWorth: boolean("exclude_from_net_worth").notNull().default(false),
  excludeTransactions: boolean("exclude_transactions").notNull().default(false),
  invertBalance: boolean("invert_balance").notNull().default(false), // flip the sign of the balance at point of use
  // At an institution beyond the tenant's plan limit → read-only: not synced, shown locked.
  frozen: boolean("frozen").notNull().default(false),
  // Last sync where Plaid's holdings response covered this account. Set means
  // an empty holdings list is real (everything sold, balance is cash); null
  // means nobody has seen inside the account (manual, or Plaid can't).
  holdingsSyncedAt: timestamp("holdings_synced_at", { withTimezone: true }),
  // Credit cards only: the user designates the card as paid in full every month.
  // A fallback for banks that do not report statement/payment data — it makes the
  // card a transactor (off the payoff plan) regardless of what sync knows.
  paidInFullMonthly: boolean("paid_in_full_monthly").notNull().default(false),
  // Credit cards only: the daily run's answer to "does this card carry a
  // balance from month to month", from its last six months of transactions
  // (lib/card-carry-check.ts). 'pays-in-full' | 'carries-balance' | 'not-sure'.
  // Null until a check has succeeded. Read only where the user flag and the
  // bank's statement fields leave the question open (debtBehaviour).
  carryStatus: varchar("carry_status", { length: 20 }),
  carryReason: text("carry_reason"),
  carryCheckedAt: timestamp("carry_checked_at", { withTimezone: true }),
  // Debt accounts only: the real_estate account this debt is secured by
  // (e.g. mortgage → home). N debts may point at one property. Enforced
  // debt→property at the API layer; DB clears the link if the property goes.
  propertyAccountId: uuid("property_account_id").references((): AnyPgColumn => accounts.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}, (t) => [index("accounts_property_account_idx").on(t.propertyAccountId)]);

// ── Balance Snapshots ──────────────────────────────────────────────────────

export const balanceSnapshots = pgTable("balance_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  balance: numeric("balance", { precision: 19, scale: 4 }),
  available: numeric("available", { precision: 19, scale: 4 }),
  limit: numeric("limit", { precision: 19, scale: 4 }),
  isoCurrencyCode: varchar("iso_currency_code", { length: 3 }),
  // Where this snapshot came from — e.g. "plaid" (provider sync) or a valuation
  // source for manual/real-estate accounts. Nullable so legacy rows stay valid.
  source: varchar("source", { length: 40 }),
  snapshotAt: timestamp("snapshot_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ── Securities ─────────────────────────────────────────────────────────────

export const securities = pgTable("securities", {
  id: uuid("id").primaryKey().defaultRandom(),
  plaidSecurityId: varchar("plaid_security_id", { length: 255 })
    .notNull()
    .unique(),
  name: varchar("name", { length: 255 }),
  tickerSymbol: varchar("ticker_symbol", { length: 20 }),
  type: varchar("type", { length: 100 }),
  closePrice: numeric("close_price", { precision: 19, scale: 4 }),
  closePriceAsOf: timestamp("close_price_as_of", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// ── Security Classifications ─────────────────────────────────────────────────
//
// Global (not tenant-scoped) cache of AI-derived asset-class classifications for
// securities that the hardcoded ticker map can't place. Securities are shared
// across all users, so we look each unknown symbol up ONCE and every account
// holding it reuses the result. `failed` rows are negative caches — the model
// couldn't confidently classify the symbol — so we don't hammer it every sync.
export const securityClassifications = pgTable("security_classifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Uppercased ticker/symbol — the shared key. Unique so one row per symbol.
  symbol: varchar("symbol", { length: 40 }).notNull().unique(),
  // Resolved asset class from the app's taxonomy (US Stocks, International
  // Stocks, Bonds, REITs, Cash, Other). Null on a failed/negative cache.
  assetClass: varchar("asset_class", { length: 40 }),
  // Free-form sub-category label (e.g. "Individual Stocks"). Null when failed.
  category: varchar("category", { length: 80 }),
  // True when classification failed or was too low-confidence to trust — stored
  // so we skip re-querying until the throttle window lets us refresh.
  failed: boolean("failed").notNull().default(false),
  classifiedAt: timestamp("classified_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ── Holdings ───────────────────────────────────────────────────────────────

// Current state, not history: exactly one row per position. Sync upserts on
// (account_id, security_id) and the unique constraint enforces it. Value over
// time comes from `balanceSnapshots`, so per-holding history is not needed.
export const holdings = pgTable(
  "holdings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    securityId: uuid("security_id")
      .notNull()
      .references(() => securities.id, { onDelete: "cascade" }),
    quantity: numeric("quantity", { precision: 19, scale: 6 }),
    institutionPrice: numeric("institution_price", { precision: 19, scale: 4 }),
    institutionValue: numeric("institution_value", { precision: 19, scale: 4 }),
    costBasis: numeric("cost_basis", { precision: 19, scale: 4 }),
    // The asset class the household set for this position (one of the
    // portfolio's classes). Null: the app's own (ticker list, looked-up class,
    // security type). Sync never writes it.
    assetClass: varchar("asset_class", { length: 40 }),
    // Last time sync refreshed this position.
    snapshotAt: timestamp("snapshot_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [unique().on(t.accountId, t.securityId)],
);

// ── Sync Log ───────────────────────────────────────────────────────────────

export const syncLog = pgTable("sync_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  plaidItemId: uuid("plaid_item_id")
    .notNull()
    .references(() => plaidItems.id, { onDelete: "cascade" }),
  status: syncStatusEnum("status").notNull(),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
});

// ── Plans ─────────────────────────────────────────────────────────────────

export const plans = pgTable("plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  type: planTypeEnum("type").notNull(),
  title: text("title").notNull(),
  inputs: text("inputs"), // JSON string
  content: text("content"), // JSON string (UIPayload)
  status: planStatusEnum("status").notNull().default("draft"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// ── Plan Edits ────────────────────────────────────────────────────────────

export const planEdits = pgTable("plan_edits", {
  id: uuid("id").primaryKey().defaultRandom(),
  planId: uuid("plan_id")
    .notNull()
    .references(() => plans.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  editedBy: editedByEnum("edited_by").notNull(),
  previousContent: text("previous_content").notNull(), // JSON string
  changeDescription: text("change_description"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ── Chat Threads ──────────────────────────────────────────────────────────

export const chatThreads = pgTable("chat_threads", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  planId: uuid("plan_id").references(() => plans.id, { onDelete: "cascade" }),
  // Links a thread to a Financial Plan document (the new financial_plans table).
  // Kept distinct from planId, which FKs the legacy `plans` table.
  financialPlanId: uuid("financial_plan_id").references(() => financialPlans.id, {
    onDelete: "cascade",
  }),
  title: text("title"),
  tags: text("tags").array().default([]),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// ── Messages ──────────────────────────────────────────────────────────────

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  threadId: uuid("thread_id")
    .notNull()
    .references(() => chatThreads.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  role: messageRoleEnum("role").notNull(),
  content: text("content").notNull(),
  toolCalls: text("tool_calls"), // JSON string
  uiPayload: text("ui_payload"), // JSON string
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ── Simulation Results ───────────────────────────────────────────────────

export const simulationResults = pgTable("simulation_results", {
  id: uuid("id").primaryKey().defaultRandom(),
  planId: uuid("plan_id")
    .notNull()
    .references(() => plans.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  type: simulationTypeEnum("type").notNull(),
  paramsHash: varchar("params_hash", { length: 64 }).notNull(),
  params: text("params").notNull(),
  results: text("results").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

// ── Insights ──────────────────────────────────────────────────────────────

export const insightCategoryEnum = pgEnum("insight_category", [
  "portfolio",
  "debt",
  "tax",
  "savings",
  "general",
]);

export const insightUrgencyEnum = pgEnum("insight_urgency", [
  "low",
  "medium",
  "high",
  "critical",
]);

// How much work the action is, which is a different question from how pressing
// it is. Two actions can both be urgent while one is a ten-minute form and the
// other runs for a year, and the category does not separate them: raising an
// HSA election and converting a backdoor Roth are both `tax`.
export const insightEffortEnum = pgEnum("insight_effort", [
  // One sitting: change an election, file a form, move money once.
  "quick",
  // A few sittings, or a real decision to make first.
  "moderate",
  // Runs for months: conversions, behaviour change, multi-account moves.
  "involved",
]);

export const insights = pgTable(
  "insights",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    // Which WORKFLOW owns this row, as opposed to generatedBy, which says who
    // wrote its words. Two producers write here: `insights-engine` (daily, model
    // authored) and `spend-cuts` (monthly, deterministic). Every producer-wide
    // delete is scoped by this column, because a regeneration that replaces "all
    // non-dismissed rows for the tenant" would otherwise erase the other
    // producer's set on its next scheduled run.
    producer: varchar("producer", { length: 32 }).notNull().default("insights-engine"),
    // The stable identity of the FINDING behind a row, for producers that
    // recompute the same set on a schedule and must upsert rather than duplicate.
    // Null on rows whose producer has no such identity (the insights engine
    // replaces its set wholesale), which is why the unique index below is partial.
    dedupeKey: text("dedupe_key"),
    category: insightCategoryEnum("category").notNull(),
    urgency: insightUrgencyEnum("urgency").notNull().default("medium"),
    // Nullable, and null is a real answer: every action written before this
    // existed has no reading, and none can be inferred for them. Home sorts an
    // unknown effort as if it were `moderate`, so the old rows interleave with
    // the new instead of all sinking to the bottom or floating to the top.
    effort: insightEffortEnum("effort"),
    title: text("title").notNull(),
    description: text("description").notNull(),
    impact: text("impact"), // e.g. "Saves $340/yr" or "+$2,080 free money"
    impactColor: varchar("impact_color", { length: 10 }), // green, amber, red
    chatPrompt: text("chat_prompt"), // message to send to AI for deeper discussion
    dismissed: timestamp("dismissed_at", { withTimezone: true }),
    actedOn: timestamp("acted_on_at", { withTimezone: true }),
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    generatedBy: varchar("generated_by", { length: 50 }).notNull().default("system"), // system, ai, manual
    insightType: text("type"), // page routing: spending|behavioral|debt|tax|portfolio|savings|retirement|general
    // The step of this person's path that this action serves, named by the path's
    // own candidate key (`debt:<id>`, `goal:<id>`, `emergency-fund`, ...). Null
    // when the action serves no step, which is a real answer and not a failure:
    // a fraud alert or a tax-document nudge belongs on the list whether or not
    // the path has a rung for it.
    //
    // A KEY, not a `financial_path_steps.id`, and that is the load-bearing part.
    // Regenerating a path supersedes its step rows and inserts a fresh set, so a
    // row id would point at a step that is no longer on the path the moment the
    // order is chosen again, and every action would fall out of its group on
    // every rebuild. The key is what the path itself is stable on: it is what
    // carries a person's tick and note onto the next path, what `applyStoredOrder`
    // re-anchors on, and what `markPathStep` addresses. An action attached by key
    // survives a regeneration for exactly the reason a tick does.
    //
    // Nothing enforces it as a foreign key, and nothing needs to. Resolution
    // happens on read against the ACTIVE path: a key with no step behind it (the
    // account closed, the goal deleted, the step taken off the path) resolves to
    // no step, which is what an `on delete set null` would have produced, and the
    // action is still shown, after every action that has one.
    pathStepKey: varchar("path_step_key", { length: 100 }),
    sourceData: text("source_data"), // JSON snapshot of data that triggered this insight
    // The row's own figure, split in two rather than one column plus a "kind"
    // flag. With monthly_value NULL on a one-off, `sum(monthly_value)` CANNOT
    // include it, so adding a refund that arrives once into a total labelled "a
    // month" is structurally impossible instead of conditionally avoided.
    monthlyValue: numeric("monthly_value", { precision: 19, scale: 2 }),
    oneTimeValue: numeric("one_time_value", { precision: 19, scale: 2 }),
    // The facts the figure was computed from, shown to the reader under the copy.
    evidence: text("evidence"),
    // Structured detail a producer needs back on read (kind, merchant, category,
    // the transactions behind the figure). Deliberately a NEW column rather than
    // converting source_data: that column holds the full scrubbed prompt snapshot
    // (budgeted to 600k chars), and `ALTER COLUMN ... TYPE jsonb` rewrites every
    // row under ACCESS EXCLUSIVE and aborts the whole migration on the first
    // historical row that is not valid JSON. source_data stays text, permanently.
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // One row per finding per household, enforced by the database rather than
    // by a read-then-write, so a concurrent regeneration upserts instead of
    // duplicating. Partial: the insights engine writes no dedupe key.
    uniqueIndex("insights_tenant_dedupe_key_idx")
      .on(t.tenantId, t.dedupeKey)
      .where(sql`${t.dedupeKey} IS NOT NULL`),
    // The table had no tenant index at all. This also serves the
    // producer-scoped delete each generation runs.
    index("insights_tenant_producer_idx").on(t.tenantId, t.producer),
  ],
);

// ── Category taxonomy (groups → categories) ────────────────────────────────
// Tenant-owned. System rows carry a systemKey (fixed, unique per tenant);
// custom rows have systemKey NULL. The old transaction_category enum column
// stays dual-written as a safety net until the phase-4 cleanup drop.

export const categoryGroupTypeEnum = pgEnum("category_group_type", [
  "income",
  "expense",
  "transfer",
]);

export const categoryGroups = pgTable(
  "category_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    type: categoryGroupTypeEnum("type").notNull(),
    systemKey: varchar("system_key", { length: 40 }),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.tenantId, t.systemKey)],
);

export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    groupId: uuid("group_id")
      .notNull()
      .references(() => categoryGroups.id, { onDelete: "restrict" }),
    name: varchar("name", { length: 80 }).notNull(),
    systemKey: varchar("system_key", { length: 40 }),
    emoji: varchar("emoji", { length: 8 }),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.tenantId, t.systemKey)],
);

// ── Transactions ─────────────────────────────────────────────────────────

export const transactionSourceEnum = pgEnum("transaction_source", ["seed", "plaid"]);

export const categorySourceEnum = pgEnum("category_source", ["auto", "rule", "transfer", "manual"]);

export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    plaidTransactionId: varchar("plaid_transaction_id", { length: 255 }),
    date: timestamp("date", { withTimezone: true }).notNull(),
    name: varchar("name", { length: 500 }).notNull(),
    merchantName: varchar("merchant_name", { length: 255 }),
    amount: numeric("amount", { precision: 19, scale: 2 }).notNull(), // positive = expense, negative = income
    categoryId: uuid("category_id").notNull().references(() => categories.id),
    plaidCategoryPrimary: varchar("plaid_category_primary", { length: 64 }),
    plaidCategoryDetailed: varchar("plaid_category_detailed", { length: 96 }),
    pending: integer("pending").notNull().default(0), // 0 = false, 1 = true
    source: transactionSourceEnum("source").notNull().default("seed"),
    categorySource: categorySourceEnum("category_source").notNull().default("auto"),
    linkedTransactionId: uuid("linked_transaction_id"),
    notes: text("notes"),
    merchantEditedAt: timestamp("merchant_edited_at", { withTimezone: true }),
    excludedAt: timestamp("excluded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("transactions_tenant_category_idx").on(t.tenantId, t.categoryId),
    index("transactions_tenant_date_idx").on(t.tenantId, t.date),
    // One row per Plaid transaction, enforced by the database rather than by a
    // read-then-write. Nothing serializes a sync for one item — a webhook, the
    // cron, a manual sync and the post-link sync each call it independently —
    // so two overlapping runs both saw "not stored yet" and both inserted, and
    // the user got every transaction on the page twice.
    // Partial: seeded and manually-added rows carry no Plaid id.
    uniqueIndex("transactions_tenant_plaid_txn_idx")
      .on(t.tenantId, t.plaidTransactionId)
      .where(sql`${t.plaidTransactionId} IS NOT NULL`),
  ],
);

// ── Category Rules ────────────────────────────────────────────────────────
// User-defined re-categorization rules. First match (by priority asc) wins.
// All non-null criteria are AND-ed; amounts compare against abs(amount).

export const categoryRules = pgTable("category_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  priority: integer("priority").notNull(),
  merchantContains: varchar("merchant_contains", { length: 255 }),
  amountEquals: numeric("amount_equals", { precision: 19, scale: 2 }),
  amountMin: numeric("amount_min", { precision: 19, scale: 2 }),
  amountMax: numeric("amount_max", { precision: 19, scale: 2 }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
  matchCategoryId: uuid("match_category_id").references(() => categories.id),
  setCategoryId: uuid("set_category_id").notNull().references(() => categories.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── Recurring Transactions ───────────────────────────────────────────────
// LLM-detected: a periodic job reads transaction history and writes rows here.
// We never compute recurrence with rules; the LLM is the source of truth and
// downstream UI (bill reminders, "rent due in 3 days") reads from this table.

export const recurringFrequencyEnum = pgEnum("recurring_frequency", [
  "weekly",
  "biweekly",
  "monthly",
  "quarterly",
  "annually",
]);

export const recurringTransactions = pgTable("recurring_transactions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  name: varchar("name", { length: 255 }).notNull(),
  merchantName: varchar("merchant_name", { length: 255 }),
  amount: numeric("amount", { precision: 19, scale: 2 }).notNull(),
  frequency: recurringFrequencyEnum("frequency").notNull(),
  categoryId: uuid("category_id").notNull().references(() => categories.id),
  nextDueDate: timestamp("next_due_date", { withTimezone: true }),
  lastSeenDate: timestamp("last_seen_date", { withTimezone: true }),
  confidence: numeric("confidence", { precision: 3, scale: 2 }), // 0.00-1.00 LLM confidence
  reasoning: text("reasoning"), // why the LLM thinks this is recurring
  isActive: boolean("is_active").notNull().default(true),
  dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
  detectedAt: timestamp("detected_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// ── Goals ─────────────────────────────────────────────────────────────────

export const goalStatusEnum = pgEnum("goal_status", ["active", "completed", "paused"]);

export const goals = pgTable("goals", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  targetAmount: numeric("target_amount", { precision: 19, scale: 2 }).notNull(),
  currentAmount: numeric("current_amount", { precision: 19, scale: 2 }).notNull().default("0"),
  // Optional plan: how much the user intends to put toward this goal monthly.
  monthlyContribution: numeric("monthly_contribution", { precision: 19, scale: 2 }),
  deadline: timestamp("deadline", { withTimezone: true }),
  category: varchar("category", { length: 50 }).notNull().default("savings"),
  // What the user is actually saving for, for the categories that can be
  // described (a house at a price, N months of expenses). `target_amount` is
  // always written from this via resolveGoalTarget, so every reader of
  // target_amount keeps working without knowing details exist. Null for goals
  // that carry a plain hand-entered target.
  details: jsonb("details").$type<GoalDetails>(),
  status: goalStatusEnum("goal_status").notNull().default("active"),
  icon: varchar("icon", { length: 32 }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const goalAccounts = pgTable(
  "goal_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    goalId: uuid("goal_id")
      .notNull()
      .references(() => goals.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniqGoalAccount: unique().on(t.goalId, t.accountId),
  }),
);

// Progress history for manually-tracked goals — one row per manual amount
// change. Auto-tracked goals don't need rows here: their history is derived
// from the linked accounts' balance_snapshots.
export const goalSnapshots = pgTable("goal_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  goalId: uuid("goal_id")
    .notNull()
    .references(() => goals.id, { onDelete: "cascade" }),
  value: numeric("value", { precision: 19, scale: 2 }).notNull(),
  snapshotAt: timestamp("snapshot_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── Tax Documents ─────────────────────────────────────────────────────────
export const taxDocuments = pgTable("tax_documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  fileName: text("file_name").notNull(),
  fileType: text("file_type").notNull(),
  gcsPath: text("gcs_path").notNull(),
  rawExtraction: jsonb("raw_extraction").notNull(),
  llmFields: jsonb("llm_fields").notNull(),
  llmSummary: text("llm_summary").notNull(),
  taxYear: integer("tax_year"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// ── Activity events (operator metering) ─────────────────────────────────────
// One row per billable activity: an LLM call (tokens + estimated $) or a Plaid
// API event (per-event estimated $). Written fire-and-forget by the API;
// aggregated over time by the admin spend dashboard. tenant_id is SET NULL on
// tenant deletion so spend history survives account removal.

export const activityEventKindEnum = pgEnum("activity_event_kind", ["llm", "plaid"]);

export const activityEvents = pgTable(
  "activity_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    kind: activityEventKindEnum("kind").notNull(),
    // What produced the event: chat | chat-title | insights | recurring |
    // tax-vision (llm) · sync | link (plaid).
    source: varchar("source", { length: 40 }).notNull(),
    model: text("model"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("activity_events_kind_created_idx").on(t.kind, t.createdAt),
    index("activity_events_tenant_created_idx").on(t.tenantId, t.createdAt),
  ],
);

// ── Financial Plans ─────────────────────────────────────────────────────────
// Advisor-grade "Financial Plans" documents — a distinct, personal (per-user)
// entity from the lightweight `plans` chat-plan concept above. `document` holds
// the structured multi-section payload as a JSON string (Financial Snapshot
// only for now). Reuses planStatusEnum (draft/active/archived).
export const financialPlans = pgTable("financial_plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  document: text("document"), // JSON string (structured multi-section payload)
  assumptions: text("assumptions"), // JSON string (PlanAssumptions: scalar overrides applied to the plan)
  // Set while a STRUCTURED regeneration is running, cleared when it finishes.
  // The in-flight marker for the structured half of the plan, mirroring what
  // `document.freeform.startedAt` already does for the freeform half. It lives
  // in its own column rather than inside `document` because both the
  // assumptions route and the chat tool rewrite `document` wholesale from a
  // read taken BEFORE the regeneration, so a marker stored in there would be
  // clobbered by the very run it is guarding.
  //
  // Null means no run is in flight. A value older than the staleness window is
  // treated as a dead run (the process died mid-regeneration), exactly as the
  // freeform side converges a dead `startedAt`.
  regenStartedAt: timestamp("regen_started_at", { withTimezone: true }),
  status: planStatusEnum("status").notNull().default("draft"),
  kind: financialPlanKindEnum("kind").notNull().default("retirement"),
  // The household's one system financial plan, written by the daily run
  // (api lib/financial-plan-writer.ts). At most one per tenant: the partial
  // unique index below, which the writer's upsert targets.
  isSystem: boolean("is_system").notNull().default(false),
  // A user scenario's description, as the person wrote it. Null on the Default and on migrated reports.
  scenario: text("scenario"),
  // The scenario's source (spec §12). Backfilled from is_system by migration
  // 0046. is_system and kind stay for the legacy retirement routes until they
  // are removed.
  source: scenarioSourceEnum("source").notNull().default("user"),
  // What a user scenario was written from: the scenario and version it forked
  // (New scenario forks the Default's latest). Null on the Default and on
  // migrated reports. Set null if that scenario is ever hard-deleted (deletes
  // are soft, so in practice it stays).
  forkedFromPlanId: uuid("forked_from_plan_id").references((): AnyPgColumn => financialPlans.id, { onDelete: "set null" }),
  forkedFromVersion: integer("forked_from_version"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("financial_plans_one_system_per_tenant")
    .on(t.tenantId)
    .where(sql`"is_system" AND "kind" = 'financial'`),
]);

// ── Scenario versions ───────────────────────────────────────────────────────
// Every write of a financial scenario, kept (spec §12). The latest 'ready'
// version is what the page shows and, for the Default, what the actions are
// written from. `document` is api lib/scenario.ts ScenarioDocument: the
// monthly part ("Each month") and the retirement part ("In retirement"), or a
// migrated report under `legacy`. `changes` is computed by code against the
// version it was written from (lib/scenario.ts scenarioChanges), never by a
// model.
export const planVersions = pgTable(
  "plan_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => financialPlans.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    status: planVersionStatusEnum("status").notNull().default("ready"),
    // Null only while writing, or when a migrated row's document did not parse.
    document: jsonb("document").$type<Record<string, unknown>>(),
    // first | feedback | fork | monthly | changed | migrated
    reason: varchar("reason", { length: 20 }).notNull(),
    // The person's feedback that asked for this version. Null otherwise.
    feedback: text("feedback"),
    changes: jsonb("changes").$type<string[]>().notNull().default([]),
    // The scenario and version this one was written from (the previous
    // version, or the forked one). A retry reads them again.
    basePlanId: uuid("base_plan_id"),
    baseVersion: integer("base_version"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    writtenAt: timestamp("written_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("plan_versions_plan_version").on(t.planId, t.version),
    // One write at a time per scenario. The store checks first, this backs it.
    uniqueIndex("plan_versions_one_writing").on(t.planId).where(sql`"status" = 'writing'`),
    index("plan_versions_tenant_idx").on(t.tenantId),
  ],
);

// ── Plan suggestions and observations (slice 7g) ───────────────────────────
// What the plan writer agent proposes. A suggestion is one field-level edit
// over a field the user can already edit (lib/edits/registry.ts), with one
// item per row it touches, so each row is decided alone. An observation is
// something no field holds, logged by type so frequent types can become
// fields. A dismissed item is remembered: the same edit is not proposed again
// while the field still holds the value it held then.
export const planSuggestions = pgTable("plan_suggestions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entity: varchar("entity", { length: 20 }).notNull(),
  field: varchar("field", { length: 40 }).notNull(),
  // Ids resolved, never the model's refs.
  newValue: jsonb("new_value").notNull(),
  // The bulk form's filter (ids), null for one row.
  bulkFilter: jsonb("bulk_filter"),
  // As the user reads it (descrubbed).
  reason: text("reason").notNull(),
  // [{entity, id}]: the rows the model cited.
  evidence: jsonb("evidence").notNull().default(sql`'[]'::jsonb`),
  sourcePlanId: uuid("source_plan_id").references(() => financialPlans.id, { onDelete: "set null" }),
  sourceVersion: integer("source_version"),
  // 'plan' (the plan writer, before 2026-11-30) or 'job' (the suggestions job).
  source: varchar("source", { length: 10 }).notNull().default("plan"),
  // What kind of fix (lib/suggestion-kinds.ts), the key auto-apply is decided by.
  kind: varchar("kind", { length: 40 }),
  // The model's confidence, 0 to 1. Null for the plan writer's.
  confidence: real("confidence"),
  // A rule offered with a bulk category change: { merchantContains, setCategoryId }.
  rule: jsonb("rule"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const planSuggestionItems = pgTable(
  "plan_suggestion_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    suggestionId: uuid("suggestion_id")
      .notNull()
      .references(() => planSuggestions.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id").notNull(),
    entityId: uuid("entity_id").notNull(),
    // The field's value when proposed: what undo restores, and what staleness compares.
    oldValue: jsonb("old_value"),
    // pending | approved | dismissed | stale
    status: varchar("status", { length: 10 }).notNull(),
    // sha256(entity, entity_id, field, new_value)
    dedupeKey: varchar("dedupe_key", { length: 64 }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    // 'user', or 'auto' once auto-apply is on (decided_by is then null).
    decidedVia: varchar("decided_via", { length: 10 }),
  },
  (t) => [
    uniqueIndex("plan_suggestion_items_tenant_dedupe").on(t.tenantId, t.dedupeKey),
    index("plan_suggestion_items_tenant_status").on(t.tenantId, t.status),
  ],
);

export const planObservations = pgTable(
  "plan_observations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    type: varchar("type", { length: 32 }).notNull(),
    text: text("text").notNull(),
    // [{entity, id}]
    refs: jsonb("refs").notNull().default(sql`'[]'::jsonb`),
    planId: uuid("plan_id").references(() => financialPlans.id, { onDelete: "set null" }),
    version: integer("version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("plan_observations_type_created").on(t.type, t.createdAt)],
);

// One row per household for the suggestions job (lib/suggestions-job.ts): the
// claim that keeps two runs off one household, when it last ran and landed,
// failures in a row (backoff), what it cost, and the data key it ran on (a run
// on unchanged data is skipped without a model call).
export const suggestionRuns = pgTable("suggestion_runs", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  failures: integer("failures").notNull().default(0),
  lastCostUsd: real("last_cost_usd"),
  dataKey: varchar("data_key", { length: 64 }),
});

// ── Financial path ──────────────────────────────────────────────────────────
// One generated path per tenant, with its steps in the order they were placed.
//
// The path is stored rather than recomputed because its ORDER is a judgement,
// not a formula: a model picks it from the validated candidate set. Asking the
// model twice would otherwise reshuffle a plan the user is standing in the
// middle of. Only the newest row is `active`; earlier ones are kept as
// `superseded` so a reshuffle is a visible event rather than a silent edit.

/** Which of the two orderings produced the stored path. */
export const financialPathSourceEnum = pgEnum("financial_path_source", [
  "model",
  "deterministic",
]);

export const financialPathStatusEnum = pgEnum("financial_path_status", [
  "active",
  "superseded",
]);

/**
 * Where a step of the path stands.
 *
 * The first three are the person's own word on it. `pending` is every step
 * nobody has touched. `done` is a manual tick, which only decides the status of
 * a step no figure measures. `not_applicable` takes the step off the path: it
 * is not counted, not numbered and not shown among the steps, because a step
 * struck through forever is still a step you read.
 *
 * `left_out` is the ONE that is not theirs. It is a step that applies to this
 * household but that the model judged does not belong in their sequence, and it
 * is stored rather than dropped so the page can name it, say why it was left
 * out, and offer it back. Putting it back writes `pending` over it, which is
 * how a person overrules the model and why that overrule survives the next
 * generation: the row then carries a mark of their own.
 */
export const financialPathStepStatusEnum = pgEnum("financial_path_step_status", [
  "pending",
  "done",
  "not_applicable",
  "left_out",
]);

export const financialPaths = pgTable(
  "financial_paths",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
    // What caused this generation, e.g. "no_active_path".
    reason: varchar("reason", { length: 40 }).notNull(),
    // Digest of the figures the sizing pass ran on, so a later slice can tell a
    // stale path from a current one without re-reading the whole household.
    inputsFingerprint: varchar("inputs_fingerprint", { length: 64 }).notNull(),
    // The model that chose the order. Null when the deterministic order did.
    model: text("model"),
    orderSource: financialPathSourceEnum("order_source").notNull(),
    status: financialPathStatusEnum("status").notNull().default("active"),
    // Why this path is due to be replaced, parked here by whatever knew: a goal
    // route that changed the set, or a step being ticked. The read that next
    // regenerates spends it, so the page can say what changed rather than only
    // that something did. Null whenever nothing is owed.
    pendingReason: varchar("pending_reason", { length: 40 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("financial_paths_tenant_status_idx").on(t.tenantId, t.status),
    // At most one active path per tenant, enforced by the database rather than
    // by a read-then-write. Two requests landing together (the path page and
    // the dashboard both read this) would otherwise each generate one, and the
    // tenant would have two active orders and have paid for two model calls.
    uniqueIndex("financial_paths_one_active_per_tenant")
      .on(t.tenantId)
      .where(sql`"status" = 'active'`),
  ],
);

// The steps of one path, in order.
//
// The order is the whole of what is COMPUTED that gets stored. Titles, targets,
// balances, monthly figures and dates are all recomputed on every read against
// the household as it stands that day, because a balance moves and a finished
// step can reopen, so storing them would only freeze the page against the
// accounts behind it. What a step stores is therefore the candidate it names,
// the one line the model wrote about where it sits, and what the PERSON said
// about it, which nothing in the household can be read back from.
export const financialPathSteps = pgTable(
  "financial_path_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pathId: uuid("path_id")
      .notNull()
      .references(() => financialPaths.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    // Names the account or goal it acts on when it acts on one: `debt:<id>`,
    // `goal:<id>`. A key whose row is gone is skipped on read.
    candidateKey: varchar("candidate_key", { length: 100 }).notNull(),
    // One sentence on why the step sits here, and on a `left_out` row, why it is
    // not on the path at all. The model's, when it decided.
    reason: text("reason").notNull().default(""),
    // Where the person stands on this step, and what they wrote about it.
    // Carried onto the next path for every key that survives a regeneration,
    // so a step you ticked stays ticked when the order is chosen again.
    status: financialPathStepStatusEnum("status").notNull().default("pending"),
    note: text("note").notNull().default(""),
    statusAt: timestamp("status_at", { withTimezone: true }),
  },
  (t) => [unique("financial_path_steps_path_position_uniq").on(t.pathId, t.position)],
);

// ── Journey v2 (trial) ────────────────────────────────────────────────────────
//
// A second, deliberately simpler path engine, run beside the one above rather
// than in place of it. It has its own table for one reason: the trial must not
// be able to break the engine every household is already on. Nothing here
// writes to `financial_paths`, so toggling between the two costs a generation
// and never a path.
//
// The whole answer is ONE json document, where v1 stores a list of keys. That
// is not laziness about the shape: v1 can store keys alone because every step
// it has is rebuilt from a candidate on the next read, and v2 has steps that
// were written for this household and exist nowhere else. A step the model
// invented has no candidate to rebuild it from, so its words are the record.
//
// Figures are NOT in here, with one exception. Balances, progress and dates are
// recomputed on every read exactly as v1 recomputes them, because a stored
// balance is a page frozen against the accounts behind it. The exception is
// `target`, which the model chose and which nothing else can derive.
/**
 * Operator switches that apply to the whole deployment.
 *
 * One row per flag, keyed by name, with nothing tenant scoped about it: a flag
 * here is on for everybody or off for everybody. That is the point of the
 * table. The journey engine started as a per household column and became this,
 * because "let me try the new engine on my own account" and "turn the new
 * engine on" are different questions, and only the second one ships.
 *
 * A flag that has never been set has no row, which reads as off. So a new flag
 * costs a name and nothing else, and removing one is a delete.
 */
export const featureFlags = pgTable("feature_flags", {
  key: varchar("key", { length: 64 }).primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  // Who flipped it last, for a switch that changes the app for every user.
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull().defaultNow().$onUpdate(() => new Date()),
});

export const financialJourneys = pgTable("financial_journeys", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" })
    .unique(),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
  // Digest of the figures this was generated against, compared on every read to
  // decide whether to regenerate. Same job as `financial_paths.inputs_fingerprint`.
  inputsFingerprint: varchar("inputs_fingerprint", { length: 64 }).notNull(),
  model: text("model"),
  // The ordered steps and what was left out, as the model returned them and the
  // server validated them.
  payload: jsonb("payload").notNull(),
  // Where the person stands on each step, keyed by step key, carried across
  // regenerations so a step they ticked stays ticked. Separate from `payload`
  // because a regeneration replaces the answer and must never replace this.
  marks: jsonb("marks").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull().defaultNow().$onUpdate(() => new Date()),
});

// ── Journey state ───────────────────────────────────────────────────────────
// The fixed 8-stage journey (api lib/journey-stages.ts) has no stored order and
// no model output. What is stored per household is only what data cannot give:
// the user's ticks per stage key, and stage 5's solved invest rate with the
// digest of the simulation inputs it was solved for, recomputed only when that
// digest changes. Old marks in financial_paths / financial_journeys are not read.
export const journeyState = pgTable("journey_state", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  // { [stageKey]: { markedAt: ISO string } }
  marks: jsonb("marks").notNull().default({}),
  investRatePct: integer("invest_rate_pct"),
  investRateFingerprint: varchar("invest_rate_fingerprint", { length: 64 }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull().defaultNow().$onUpdate(() => new Date()),
});

// ── Protection checklist ────────────────────────────────────────────────────
// The journey page's Protection checklist (api lib/protection.ts). One row per
// item a household has ticked, keyed by the item name ('will', 'term-life',
// ...). No row means not ticked, so an untick deletes the row. Which items are
// shown is computed from data on every read and is not stored.
export const protectionItems = pgTable(
  "protection_items",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    itemKey: varchar("item_key", { length: 64 }).notNull(),
    doneAt: timestamp("done_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.itemKey] })],
);

// ── Plan regeneration budget ────────────────────────────────────────────────
// One row per ATTEMPT to run the expensive plan generation path, which is the
// most costly thing the product does (a full strategy section, including two
// frontier-tier verification calls). Two attempts per tenant per rolling 24
// hours are allowed, and this table is the counter.
//
// Written BEFORE the work starts, which is what makes a failed attempt count.
// Counting only successes would let a loop that fails every time run forever,
// and the money is spent either way.
//
// It is a table of its own rather than a query over activity_events because
// that table records one row per MODEL CALL, not per attempt: a single strategy
// section makes between one and four (draft, corrective retry, verifier,
// adjudicator), its writes are fire-and-forget, and an attempt that fails
// before it reaches a model writes no row at all. None of those can be turned
// into an attempt count.
export const planRegenerationAttempts = pgTable(
  "plan_regeneration_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    // Which caller spent the attempt (plan-create, plan-assumptions,
    // chat-assumptions, freeform-create, freeform-feedback,
    // freeform-regenerate). Recorded so an operator can see what burned a
    // tenant's budget, which is the first question asked when someone is
    // locked out.
    source: varchar("source", { length: 40 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The only read this table serves: this tenant's attempts inside the
    // window, newest first.
    index("plan_regen_attempts_tenant_created_idx").on(t.tenantId, t.createdAt),
  ],
);

// ── Page views ─────────────────────────────────────────────────────────────
// One row per route the web app shows. Read by /api/page-views/last-visit so
// home can say what changed since the person was last here. Kept as raw rows
// so visit habits can be read later. No retention policy yet.
export const pageViews = pgTable(
  "page_views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    // Route path only, never the query string (it can carry search text).
    path: varchar("path", { length: 255 }).notNull(),
    visitedAt: timestamp("visited_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("page_views_user_visited_idx").on(t.userId, t.visitedAt)],
);

// FCM registration tokens, one row per app install. A token moves to whoever
// signs in on that device last, so it is unique on its own, not per user.
export const pushTokens = pgTable(
  "push_tokens",
  {
    token: text("token").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    platform: varchar("platform", { length: 16 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("push_tokens_user_idx").on(t.userId)],
);
