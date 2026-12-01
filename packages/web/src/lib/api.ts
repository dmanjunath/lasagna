import type { Plan, PlanType, PlanStatus, PlanEdit, ChatThread, Message, TaxDocument, TaxDocumentSummary, UploadResult, TaxInputResult, ExtractionResult, RetirementReadinessSection, ScheduleSection } from "./types.js";
import { isNativeApp, getNativeToken } from "./native.js";
import type { GoalDetails } from "@lasagna/core/goal-target";
import type { ApiActionRow } from "./action-rows";
import type { StoredMatch, matchUpdates } from "./employer-match";
import { viewerTimeZone } from "./utils";
import type { PlanGuess, SuggestionsList } from "./suggestions";

export const API_BASE = import.meta.env.VITE_API_URL || "";

/**
 * Credential headers every API call needs.
 *
 * Native shell (capacitor://localhost): cookies don't survive cross-origin, so
 * identify as native and authenticate with the stored Bearer token. On the web
 * this is empty and the session cookie carries the request as before.
 *
 * Exported because the calls that bypass `request()` — chat, the simulations,
 * the FormData uploads — still need it, and on native they 401 without it.
 */
export function authHeaders(): Record<string, string> {
  const token = getNativeToken();
  return {
    ...(isNativeApp() ? { "x-lasagna-client": "native" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api${path}`, {
      credentials: "include",
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
        ...((options?.headers as Record<string, string> | undefined) ?? {}),
      },
    });
  } catch {
    throw new Error("Cannot reach the server. Please check your connection.");
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const message = (body as { error?: string }).error || res.statusText;
    // A refusal the caller acts on by kind (e.g. "missing-version") carries a code.
    const code = (body as { code?: string }).code;
    if (res.status === 502 || res.status === 503) {
      throw new Error("Server is temporarily unavailable. Please try again.");
    }
    // Carry the status so a caller can tell a rejected credential (401) from a
    // failure that belongs to the whole form.
    throw Object.assign(new Error(message), { status: res.status, ...(code ? { code } : {}) });
  }
  return res.json() as Promise<T>;
}

/**
 * One person's financial path, as the server serves it.
 *
 * Named because two calls return it: reading the path, and marking a step. They
 * have to be the same shape, since marking a step returns the path the mark
 * produced and every surface renders that one answer.
 */
export interface FinancialPath {
  steps: Array<{
    id: string;
    order: number;
    kind: string;
    title: string;
    subtitle: string;
    description: string;
    /** Why this step is on this person's path. */
    why: string;
    /** Why it sits at this point of the path. Empty when nothing chose an order. */
    reason: string;
    icon: string;
    status: string;
    progress: number;
    current: number | null;
    target: number | null;
    monthlyFunding: number;
    /** First of the month this step is projected to finish, or null. */
    projectedDate: string | null;
    action: string;
    /** A step whose target is a monthly rate. It never takes the current-step
     *  pointer, so it states its own instruction rather than waiting for one. */
    rateShaped: boolean;
    /** What is true of this step in any state. Never an instruction. */
    fact: string;
    /** Anything the figures would otherwise imply but not state. */
    notes: string[];
    /** What they wrote when they marked this step. Empty when nothing. */
    note: string;
    /** The one account a debt step acts on. */
    accounts?: Array<{
      id: string;
      name: string;
      mask: string | null;
      balance: number;
      apr: number | null;
    }>;
    goal?: {
      id: string;
      name: string;
      targetAmount: number;
      currentAmount: number;
      deadline: string | null;
    };
  }>;
  /**
   * Steps that are not on the path. Not counted, not numbered, offered back.
   *
   * One list, two causes. `byYou` is a step the person took off themselves.
   * The rest are steps their plan judged do not belong, and those carry the
   * `reason` it gave. Nothing that applies to this household is ever missing
   * from the page: it is in `steps` or it is here.
   */
  offPath: Array<{ id: string; title: string; reason: string; byYou: boolean }>;
  currentStepId: string;
  /** When this order was chosen, and what caused it to be chosen again. */
  updatedAt: string;
  updatedReason: string;
  /**
   * Who chose this sequence. `deterministic` is the default rail, taken when
   * no model call decided the order, and the page explains the two differently
   * because only one of them weighed this household.
   */
  orderSource: 'model' | 'deterministic';
  summary: {
    monthlyIncome: number;
    monthlyExpenses: number | null;
    monthlySurplus: number | null;
    totalCash: number;
    totalInvested: number;
    totalDebt: number;
    stepCount: number;
    age: number | null;
    retirementAge: number;
    /** False when the age above is our default rather than their own figure. */
    retirementAgeSet: boolean;
    filingStatus: string | null;
    /** The retirement verdict, or null when it could not be computed. */
    retirement: {
      successRate: number;
      targetSuccess: number;
      verdict: 'on_track' | 'needs_attention' | 'at_risk';
      retirementAge: number;
    } | null;
  };
  /** The 8 fixed stages, in order. The fields above are the old shape, mapped from these. */
  stages: Array<{
    key: string;
    /** 1 based. */
    order: number;
    title: string;
    subtitle: string | null;
    /** What `target` and `current` are in. Null on a stage with no figure. */
    unit: 'usd' | 'pct' | null;
    target: number | null;
    current: number | null;
    /** 0 to 100, or null with no target. 100 on a done stage. */
    progress: number | null;
    status: 'done' | 'current' | 'upcoming' | 'ongoing';
    markedByUser: boolean;
  }>;
  currentStageKey: string;
  rateSource: 'investments' | 'savings';
  /** Stage 2 asks for the employer match's numbers while one is unknown. Absent on an older API. */
  matchDetailsMissing?: boolean;
  /** The Protection checklist: the items that apply, each ticked or not. Absent on an older API. */
  protection?: Array<{ key: string; item: string; title: string; detail: string; done: boolean }>;
  /** Goals the current stage holds. Absent on an older API. */
  unlockedGoals?: Array<{ id: string; name: string; monthlyContribution: number | null }>;
  /** When the Default plan starts each stage it has not started yet ("2027-06"), and with how much a month. Absent on an older API. */
  planStarts?: Partial<Record<string, { month: string; monthly: number }>>;
}

/** An action the household marked done that serves a journey stage. */
export interface DoneAction {
  id: string;
  title: string;
  pathStepKey: string;
  actedOnAt: string;
}

/** The household's system financial plan, as GET /plans/financial serves it. Mirrors api lib/financial-plan.ts FinancialPlanView. */
export interface FinancialPlanView {
  summary: string;
  monthlyFreeCash: number;
  allocatedMonthly: number;
  writtenAt: string;
  groups: Array<{
    purpose: string;
    kind: 'stage' | 'goal' | 'protection' | 'new-goal';
    title: string;
    step: number | null;
    totalMonthly: number;
    allocations: Array<{ amountMonthly: number; account: string; why: string }>;
    /** A new goal's category, target and date (kind 'new-goal'). Null on every other kind. */
    newGoal: { category: string; targetAmount: number | null; wantedBy: string | null } | null;
  }>;
  timeline: Array<{ when: string; milestone: string }>;
}

// 'pending': no plan write has failed yet. 'delayed': one has, and retries may be 3 days apart.
export type FinancialPlanWaiting = 'needs-accounts' | 'needs-spending' | 'pending' | 'delayed';
export type FinancialPlanResponse =
  | { status: 'ready'; plan: FinancialPlanView }
  | { status: FinancialPlanWaiting; plan: null };

// Financial scenarios, as /api/scenarios serves them. Mirrors api lib/scenario-read.ts and lib/scenario-view.ts.
export type DefaultWaiting = FinancialPlanWaiting;
export type VersionReason = 'first' | 'feedback' | 'fork' | 'monthly' | 'changed' | 'migrated';
export type VersionStatus = 'writing' | 'ready' | 'failed';
export type ScenarioGroup = FinancialPlanView['groups'][number];

export interface ScenarioHeadline {
  putToWorkMonthly: number | null;
  monthlyFreeCash: number | null;
  successRate: number | null;
  moneyLastsToAge: number | null;
  planThroughAge: number | null;
  balanceAtRetirement: number | null;
  /** The first age the 25th percentile path runs out (weak markets). Null when it lasts or was not computed. */
  cautiousLastsToAge: number | null;
  /** Weak markets alone (the fan chart's marker). Absent from an API before it. */
  weakMarketsLastsToAge?: number | null;
}
export interface ScenarioSource { planId: string; title: string; version: number | null; isDefault: boolean }
export interface ScenarioRow {
  id: string;
  title: string;
  scenario: string | null;
  source: ScenarioSource | null;
  updatedAt: string;
  versionCount: number;
  /** The ready versions, newest first (a failed one can sit between two). */
  readyVersions: number[];
  latest: { version: number; status: VersionStatus } | null;
}
export type DefaultCard =
  | {
      status: 'ready'; id: string; version: number; writtenAt: string; summary: string; allocatedMonthly: number | null; monthlyFreeCash: number | null; successRate: number | null;
      /** The plan's phases when it has two or more, and the one they are in now. Absent on an older API. */
      phases?: Array<Pick<PlanPhaseView, 'key' | 'title' | 'startsMonth' | 'endsMonth' | 'endsWhen'>>;
      currentPhase?: number;
    }
  | { status: DefaultWaiting };
export interface ScenarioListResponse { default: DefaultCard; scenarios: ScenarioRow[]; nextWriteAt: string | null }
export interface ScenarioVersionSummary {
  version: number; status: VersionStatus; writtenAt: string; reason: VersionReason; feedback: string | null; firstChange: string | null; baseVersion: number | null;
}
export interface ScenarioRetirementView {
  notComputable: boolean;
  readiness: RetirementReadinessSection;
  schedule: ScheduleSection | null;
  assumes: { retirementAge: number; monthlySpend: number } | null;
  thingsToWatch: Array<{ title: string; detail: string }>;
  /** A caption under the projection, or null (a scenario with a one-time purchase the simulation is not told about). */
  note: string | null;
  /** "What moves your odds" (slice 7e). Absent from an API before it. */
  levers?: ScenarioLever[];
}
/** One rerun of the plan with one change (api services/what-if-section.ts). `successRate` null: measured as tax, not odds. */
export interface ScenarioLever {
  key: 'retire-later' | 'retire-earlier' | 'spend-less' | 'mortgage-extra' | 'roth-first';
  label: string;
  successRate: number | null;
  delta: number | null;
  detail: string | null;
}
export type ScenarioCompareKey = 'off' | 'default' | 'latest' | `v${number}`;
export interface ScenarioCompare { options: Array<{ key: ScenarioCompareKey; label: string }>; selected: ScenarioCompareKey }
export interface ScenarioVersionView {
  version: number; writtenAt: string; reason: VersionReason; feedback: string | null; changes: string[];
  headline: ScenarioHeadline; monthly: FinancialPlanView | null; retirement: ScenarioRetirementView | null; legacyHtml: string | null;
  /** The plan document (slice 7a). Null for a freeform report, or from an API before it. */
  plan: ScenarioPlanView | null;
}
// The plan document (slice 7a). Mirrors api lib/plan-view.ts PlanDocumentView.
export type PlanSectionKey = 'summary' | 'now' | 'stand' | 'goals' | 'phases' | 'readiness' | 'dives' | 'risks' | 'assumptions';
export type PlanEndsWhen = { kind: 'stage-done'; stage: string } | { kind: 'goal-reached'; goal: string } | { kind: 'debt-paid'; debt: string; label?: string } | { kind: 'ongoing' };
export interface PlanPhaseView {
  key: string; title: string; focus: string; endsWhen: PlanEndsWhen; startsMonth: string; endsMonth: string | null;
  freeCash: number; allocatedMonthly: number; groups: ScenarioGroup[];
  /** When it ends, in words from the stage's done condition ("your full 4% match is set up"). Null when it runs on. */
  endsLine: string | null;
}
export interface PlanNowStep { key: string; purpose: string; title: string; detail: string; amountMonthly: number | null; source: 'allocation' | 'protection' | 'dive' | 'data-gap' | 'spending' }
export interface PlanGoalLine {
  key: string; kind: 'goal' | 'new-goal' | 'retirement'; name: string; priority: number; why: string | null; target: number; saved: number;
  wantedBy: string | null; unlockPhase: number | null; requiredMonthly: number | null; fundedMonthly: number; reachMonth: string | null; onTrack: boolean | null;
}
export interface PlanRisk { key: string; severity: 'caution' | 'negative'; title: string; detail: string; /** Null for a plain note (no badge, not counted). */ covered: boolean | null; link: { label: string; href?: string; section?: PlanSectionKey } | null }
export interface PlanAssumption {
  key: string; label: string; value: string; href: string | null; info: string | null;
  /** A plan writer suggestion the plan used (label is its subject, value its change, info its reason). */
  guess?: PlanGuess;
  /** An observation: label is its type, value its text. */
  note?: true;
}
export interface PlanDive {
  kind: string; severity: number; facts: Record<string, number>; analysis: string;
  recommendations: Array<{ title: string; detail: string; quantifiedImpact?: string; purpose: string | null; when: string | null }>;
  ideas: Array<{ title: string; detail: string }>; factsHash: string;
}
export interface PlanStand {
  /** Paychecks plus rent. `rentalMonthly` is the rent in it, absent on an older API. */
  takeHomeMonthly: number; rentalMonthly?: number; spendingMonthly: number | null; freeCashMonthly: number; netWorth: number;
  /** What they own and owe, Home's figures rounded once. Absent on an older API. */
  assetsTotal?: number; debtsTotal?: number;
  assets: Array<{ key: string; label: string; value: number }>; debts: Array<{ key: string; label: string; value: number }>;
}
/** The journey stage they are on now, live. Every stage before it is done. */
export interface PlanJourneyPosition { order: number; title: string }
/** One journey step in Where you are: the journey's status, the step's own measure, and the plan phase (1 based) that funds it. */
export interface PlanProgressRow {
  key: string; order: number; title: string; status: 'done' | 'now' | 'upcoming';
  evidence: string; bar: number | null; met: boolean; phase: number | null;
}
export interface ScenarioPlanView {
  healedFrom: 2 | null; summary: string | null; phases: PlanPhaseView[]; currentPhase: number; nowSteps: PlanNowStep[];
  /** Where they are on the journey now (the same view as the journey page). Absent on an older API. */
  position?: PlanJourneyPosition | null;
  /** The Summary's first line in plain words with the figures, built by code. Absent on an older API. */
  positionLine?: string | null;
  /** Every journey step with its own measure. Absent on an older API. */
  progress?: PlanProgressRow[];
  stand: PlanStand | null; goals: PlanGoalLine[]; risks: PlanRisk[]; assumptions: PlanAssumption[]; dives: PlanDive[];
  legacyTimeline: Array<{ when: string; milestone: string }>;
}
export interface ScenarioDetailResponse {
  id: string; isDefault: boolean; title: string; scenario: string | null; source: ScenarioSource | null;
  versions: ScenarioVersionSummary[]; shown: ScenarioVersionView | null;
  writing: { version: number } | null; failed: { version: number } | null;
  defaultHeadline: ScenarioHeadline | null; nextWriteAt: string | null; canCreate: boolean;
  /** Compare with (slice 7e). Absent from an API before it. */
  compare?: ScenarioCompare;
  /** The version this one is compared with, or null with Compare off. */
  baseline?: { key: ScenarioCompareKey; label: string; view: ScenarioVersionView } | null;
}

/** A total and how many accounts make it up. Mirrors api lib/facts.ts. */
export interface TypeTotal {
  total: number;
  count: number;
}

/** The canonical account count and net worth. Mirrors api lib/facts.ts. */
export interface AccountFacts {
  accountsConnected: number;
  accountsCounted: number;
  netWorth: {
    assets: number;
    debt: number;
    netWorth: number;
    byType: {
      cash: TypeTotal;
      investments: TypeTotal;
      realEstate: TypeTotal;
      alternative: TypeTotal;
      creditCards: TypeTotal;
      loans: TypeTotal;
    };
  };
}

/** An amount owed and how many accounts make it up. Mirrors api lib/facts.ts. */
export interface DebtAmount {
  amount: number;
  count: number;
}

/**
 * Total debt and the payoff plan's share of it. Mirrors api lib/facts.ts.
 * `totalDebt` equals `netWorth.debt`. `debtOnPayoffPlan` is narrower: it
 * leaves out cards that clear every month and cards with no rate on file.
 */
export interface DebtFacts {
  totalDebt: number;
  debtOnPayoffPlan: {
    amount: number;
    notInPlan: DebtAmount & { clearsMonthly: DebtAmount; needsRate: DebtAmount };
  };
}

/**
 * Income, spending and net for the last full month, the month /spending opens
 * on. Mirrors api lib/facts.ts. `net` is negative for a shortfall.
 */
export interface MonthlyNetFlowFacts {
  monthlyNetFlow: {
    window: { start: string; end: string; label: string };
    income: number;
    spending: number;
    net: number;
  };
}

export interface FeatureFlag {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  /** ISO timestamp of the last flip, or null if it has never been set. */
  updatedAt: string | null;
}

export const api = {
  // Auth
  signup: (data: { email: string; password?: string; name?: string; acceptedTos: boolean; acceptedPrivacy: boolean; acceptedNotRia: boolean }): Promise<{ needsVerification: true; email: string }> =>
    request("/auth/signup", { method: "POST", body: JSON.stringify(data) }),

  login: (data: { email: string; password: string }): Promise<
    | { user: { id: string; email: string; name: string | null; role: string; onboardingStage: string | null; isAdmin: boolean; hasAcceptedTerms: boolean }; tenant: { id: string; name: string; plan: string } | null }
    | { needsVerification: true; email: string }
  > =>
    request("/auth/login", { method: "POST", body: JSON.stringify(data) }),

  // Two-step (email-first) login
  signupOptions: () =>
    request<{ passwordRequired: boolean }>("/auth/signup/options"),
  loginStart: (email: string) =>
    request<{ step: "password" | "code" | "signup" }>("/auth/login/start", { method: "POST", body: JSON.stringify({ email }) }),
  loginSendCode: (email: string) =>
    request("/auth/login/send-code", { method: "POST", body: JSON.stringify({ email }) }),
  loginCode: (email: string, code: string): Promise<{ user: { id: string; email: string; name: string | null; role: string; onboardingStage: string | null; isAdmin: boolean; hasAcceptedTerms: boolean }; tenant: { id: string; name: string; plan: string } | null; token?: string }> =>
    request("/auth/login/code", { method: "POST", body: JSON.stringify({ email, code }) }),

  setPassword: (password: string) =>
    request("/auth/set-password", { method: "POST", body: JSON.stringify({ password }) }),

  verifyEmail: (data: { email: string; code: string; setPassword: boolean; acceptedTos: boolean; acceptedPrivacy: boolean; acceptedNotRia: boolean }): Promise<{ token?: string }> =>
    request("/auth/verify-email", { method: "POST", body: JSON.stringify(data) }),

  forgotPassword: (email: string) =>
    request("/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) }),

  resetPassword: (token: string, newPassword: string) =>
    request("/auth/reset-password", { method: "POST", body: JSON.stringify({ token, newPassword }) }),

  acceptTerms: () => request("/auth/accept-terms", { method: "POST" }),

  logout: () => request("/auth/logout", { method: "POST" }),

  savePushToken: (data: { token: string; platform: string }) =>
    request<{ ok: boolean }>("/push/token", { method: "POST", body: JSON.stringify(data) }),

  deletePushToken: (data: { token: string }) =>
    request<{ ok: boolean }>("/push/token", { method: "DELETE", body: JSON.stringify(data) }),

  // WebAuthn / passkeys (Face ID / Touch ID sign-in)
  webauthnRegisterOptions: () =>
    request<Record<string, unknown>>("/auth/webauthn/register/options", { method: "POST" }),
  webauthnRegisterVerify: (data: { response: unknown; deviceName?: string }) =>
    request<{ ok: boolean }>("/auth/webauthn/register/verify", { method: "POST", body: JSON.stringify(data) }),
  webauthnLoginOptions: () =>
    request<Record<string, unknown>>("/auth/webauthn/login/options", { method: "POST" }),
  webauthnLoginVerify: (data: { response: unknown }): Promise<{
    user: { id: string; email: string; name: string | null; role: string; onboardingStage: string | null; isAdmin: boolean; hasAcceptedTerms: boolean };
    tenant: { id: string; name: string; plan: string } | null;
  }> => request("/auth/webauthn/login/verify", { method: "POST", body: JSON.stringify(data) }),
  listPasskeys: () =>
    request<{ credentials: { id: string; deviceName: string | null; createdAt: string; lastUsedAt: string | null }[] }>(
      "/auth/webauthn/credentials",
    ),
  deletePasskey: (id: string) =>
    request<{ ok: boolean }>(`/auth/webauthn/credentials/${encodeURIComponent(id)}`, { method: "DELETE" }),

  me: () =>
    request<{
      user: {
        id: string;
        email: string;
        name: string | null;
        role: string;
        onboardingStage: string | null;
        onboardingDeferred: boolean;
        isAdmin: boolean;
        isDemo: boolean;
        hasAcceptedTerms: boolean;
        hasPassword: boolean;
        lastLoginAt: string | null;
        notifyDaily: boolean;
        notifyBills: boolean;
        notifyWeeklyEmail: boolean;
      };
      tenant: { id: string; name: string; plan: string } | null;
    }>("/auth/me"),

  updateMe: (updates: { name?: string | null; notifyDaily?: boolean; notifyBills?: boolean; notifyWeeklyEmail?: boolean }) =>
    request<{
      user: {
        id: string;
        email: string;
        name: string | null;
        role: string;
        onboardingStage: string | null;
        onboardingDeferred: boolean;
        isAdmin: boolean;
        isDemo: boolean;
        hasAcceptedTerms: boolean;
        hasPassword: boolean;
        lastLoginAt: string | null;
        notifyDaily: boolean;
        notifyBills: boolean;
        notifyWeeklyEmail: boolean;
      };
    }>("/auth/me", {
      method: "PATCH",
      body: JSON.stringify(updates),
    }),

  updateOnboardingDeferred: (deferred: boolean) =>
    request<{ onboardingDeferred: boolean }>("/auth/onboarding-deferred", {
      method: "PATCH",
      body: JSON.stringify({ deferred }),
    }),

  updateOnboardingStage: (stage: string | null) =>
    request<{ onboardingStage: string | null }>("/auth/onboarding-stage", {
      method: "PATCH",
      body: JSON.stringify({ stage }),
    }),

  // Plaid
  createLinkToken: () =>
    request<{ linkToken: string }>("/plaid/link-token", { method: "POST" }),

  exchangeToken: (data: {
    publicToken: string;
    institutionId?: string;
    institutionName?: string;
  }) =>
    request<{ itemId: string }>("/plaid/exchange-token", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  getItems: () =>
    request<{
      items: Array<{
        id: string;
        institutionId: string | null;
        institutionName: string | null;
        status: string;
        lastSyncedAt: string | null;
        accounts: Array<{
          id: string;
          name: string;
          type: string;
          subtype: string | null;
          mask: string | null;
          balance: string | null;
          currency: string;
          apr?: string | null;
          metadata?: Record<string, unknown> | null;
          frozen?: boolean;
          propertyAccountId?: string | null;
          valueSource?: "synced" | "estimated" | "manual";
        }>;
      }>;
    }>("/plaid/items"),

  deleteItem: (id: string) =>
    request(`/plaid/items/${id}`, { method: "DELETE" }),

  syncPlaidItem: (id: string) =>
    request<{ ok: boolean }>(`/plaid/items/${id}/sync`, { method: "POST" }),

  // Accounts
  getAccounts: () =>
    request<{
      accounts: Array<{
        id: string;
        name: string;
        type: string;
        mask: string | null;
      }>;
    }>("/accounts"),

  getBalances: () =>
    request<{
      balances: Array<{
        accountId: string;
        name: string;
        type: string;
        mask: string | null;
        institutionId: string | null;
        institutionName: string | null;
        balance: string | null;
        effectiveBalance: number | null;
        available: string | null;
        currency: string;
        asOf: string | null;
        excludeFromNetWorth: boolean;
        invertBalance: boolean;
      }>;
    }>("/accounts/balances"),

  getFacts: () => request<AccountFacts & DebtFacts & MonthlyNetFlowFacts>("/facts"),

  getHistory: (accountId: string) =>
    request<{
      account: { id: string; name: string; type: string };
      snapshots: Array<{
        balance: string | null;
        snapshotAt: string;
      }>;
    }>(`/accounts/${accountId}/history`),

  getDebts: () =>
    request<{
      debts: Array<{
        id: string;
        name: string;
        type: string;
        subtype: string | null;
        property: { id: string; name: string } | null;
        balance: number;
        interestRate: number | null;
        termMonths: number | null;
        originationDate: string | null;
        minimumPayment: number;
        payoffDate: string | null;
        planRole: "payoff" | "clears-monthly" | "needs-rate";
        /** Why a needs-rate card is off the plan. Absent on an older API: read it as "no-rate". */
        needsRateReason?: "no-rate" | "unknown-carry" | null;
        paidInFull: boolean;
        paidInFullMonthly: boolean;
        /** The user's own "I carry a balance on this card". Absent on an older API: read it as false. */
        carriesBalanceByUser?: boolean;
        liabilitySource: "plaid" | "manual" | null;
        liabilityLastSyncedAt: string | null;
        lastUpdated: string | null;
      }>;
      monthlyInterest: number;
      /** The journey's extra above the minimum on its current debt. Null: none. */
      suggestedExtra?: number | null;
    } & DebtFacts>("/accounts/debts"),

  patchLoanDetails: (accountId: string, body: Record<string, unknown>) =>
    request<{ metadata: Record<string, unknown> }>(
      `/accounts/${accountId}/loan-details`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
    ),

  patchPropertyDetails: (accountId: string, body: Record<string, unknown>) =>
    request<{ metadata: Record<string, unknown> }>(
      `/accounts/${accountId}/property-details`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
    ),

  // Poll an async address-based value estimate for a property account.
  getValueEstimate: (accountId: string) =>
    request<{
      status: "none" | "pending" | "ready" | "failed";
      value?: number;
      reason?: "no_home_value";
    }>(`/accounts/${accountId}/value-estimate`),

  // Google Places proxy — the API keeps the key server-side.
  placesAutocomplete: (q: string) =>
    request<{ predictions: Array<{ description: string; placeId: string }> }>(
      `/places/autocomplete?q=${encodeURIComponent(q)}`,
    ),
  placeDetails: (placeId: string) =>
    request<{
      address: string | null;
      placeId: string;
      lat: number | null;
      lng: number | null;
      types: string[];
      isBusiness: boolean;
    }>(`/places/details?placeId=${encodeURIComponent(placeId)}`),

  // Days are the viewer's calendar days, so each `date` is a stored day (read
  // it with the stored-date helpers) that matches local "today".
  getNetWorthHistory: () =>
    request<{
      history: Array<{ date: string; value: number }>;
    }>(`/accounts/net-worth/history?tz=${encodeURIComponent(viewerTimeZone())}`),

  recordPageView: (path: string) =>
    request<{ ok: true }>("/page-views", { method: "POST", body: JSON.stringify({ path }) }),
  getLastVisit: () => request<{ lastVisitAt: string | null }>("/page-views/last-visit"),

  // Holdings
  getHoldings: () =>
    request<{
      holdings: Array<{
        id: string;
        accountName: string | null;
        tickerSymbol: string | null;
        securityName: string | null;
        quantity: string | null;
        institutionValue: string | null;
        costBasis: string | null;
      }>;
    }>("/holdings"),

  // Sync
  triggerSync: () => request("/sync", { method: "POST" }),
  triggerResync: () => request("/sync/resync", { method: "POST" }),
  syncItem: (itemId: string) =>
    request<{ ok: boolean; message: string }>(`/sync/${itemId}`, { method: "POST" }),
  syncAccount: (accountId: string) =>
    request<{ ok: boolean; itemId: string }>(`/sync/account/${accountId}`, { method: "POST" }),
  createUpdateLinkToken: (itemId: string) =>
    request<{ linkToken: string }>("/plaid/link-token/update", {
      method: "POST",
      body: JSON.stringify({ itemId }),
    }),

  // Plans
  getPlans: () => request<{ plans: Plan[] }>("/plans"),

  getPlan: (id: string) => request<Plan>(`/plans/${id}`),

  createPlan: (type: PlanType, title?: string) =>
    request<{ plan: Plan }>("/plans", {
      method: "POST",
      body: JSON.stringify({ type, title }),
    }),

  updatePlan: (id: string, updates: { title?: string; status?: PlanStatus }) =>
    request(`/plans/${id}`, {
      method: "PATCH",
      body: JSON.stringify(updates),
    }),

  deletePlan: (id: string) => request(`/plans/${id}`, { method: "DELETE" }),

  getPlanHistory: (id: string) =>
    request<{ history: PlanEdit[] }>(`/plans/${id}/history`),

  clonePlan: (id: string) =>
    request<{ plan: Plan }>(`/plans/${id}/clone`, { method: "POST" }),

  /** The household's system financial plan ("Your plan"). Read-only. */
  getSystemPlan: () => request<FinancialPlanResponse>("/plans/financial"),

  listScenarios: () => request<ScenarioListResponse>("/scenarios"),
  getScenario: (id: string, version?: number, compare?: ScenarioCompareKey) => {
    const q = new URLSearchParams();
    if (version) q.set("v", String(version));
    if (compare) q.set("compare", compare);
    const qs = q.toString();
    return request<ScenarioDetailResponse>(`/scenarios/${id}${qs ? `?${qs}` : ""}`);
  },
  createScenario: (body: { scenario: string; mode: "new" | "fork"; from?: { planId: string; version?: number } }) =>
    request<{ id: string; version: number }>("/scenarios", { method: "POST", body: JSON.stringify(body) }),
  scenarioFeedback: (id: string, feedback: string) =>
    request<{ id: string; version: number }>(`/scenarios/${id}/feedback`, { method: "POST", body: JSON.stringify({ feedback }) }),
  retryScenario: (id: string) => request<{ id: string; version: number }>(`/scenarios/${id}/retry`, { method: "POST" }),
  renameScenario: (id: string, title: string) =>
    request<{ id: string; title: string }>(`/scenarios/${id}`, { method: "PATCH", body: JSON.stringify({ title }) }),
  deleteScenario: (id: string) => request<{ ok: true }>(`/scenarios/${id}`, { method: "DELETE" }),

  // Threads
  getThreads: (planId?: string) =>
    request<{ threads: ChatThread[] }>(
      planId ? `/threads?planId=${planId}` : "/threads"
    ),

  getThread: (id: string) =>
    request<{ thread: ChatThread; messages: Message[] }>(`/threads/${id}`),

  createThread: (planId?: string, title?: string, tags?: string[], financialPlanId?: string) =>
    request<{ thread: ChatThread }>("/threads", {
      method: "POST",
      body: JSON.stringify({ planId, title, tags, financialPlanId }),
    }),

  deleteThread: (id: string) =>
    request<{ success: boolean }>(`/threads/${id}`, { method: "DELETE" }),

  // Admin-only: selectable chat provider+model catalog for the model picker.
  getChatModels: () =>
    request<{ providers: { id: string; label: string; models: { id: string; label: string }[] }[] }>("/chat/models"),

  // Tax Documents
  getTaxDocuments: () =>
    request<{ documents: TaxDocumentSummary[] }>("/tax/documents"),

  getTaxDocument: (id: string) =>
    request<{ document: TaxDocument }>(`/tax/documents/${id}`),

  getTaxSummary: () =>
    request<{ summary: string | null; generatedAt: string | null }>("/tax/documents/summary"),

  extractTaxDocument: async (file: File): Promise<ExtractionResult> => {
    const formData = new FormData();
    formData.append("file", file);
    const res = await fetch(`${API_BASE}/api/tax/documents/extract`, {
      method: "POST",
      credentials: "include",
      // No Content-Type: the browser sets the multipart boundary itself.
      headers: authHeaders(),
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Extraction failed" }));
      throw new Error(err.error || "Extraction failed");
    }
    return res.json();
  },

  confirmTaxDocument: (extraction: ExtractionResult): Promise<UploadResult> =>
    request<UploadResult>("/tax/documents/confirm", {
      method: "POST",
      body: JSON.stringify(extraction),
    }),

  uploadTaxDocument: async (file: File): Promise<UploadResult> => {
    const formData = new FormData();
    formData.append("file", file);
    const res = await fetch(`${API_BASE}/api/tax/documents/upload`, {
      method: "POST",
      credentials: "include",
      // No Content-Type: the browser sets the multipart boundary itself.
      headers: authHeaders(),
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Upload failed" }));
      throw new Error(err.error || "Upload failed");
    }
    return res.json();
  },

  submitTaxInput: async (params: {
    file?: File;
    text?: string;
  }): Promise<TaxInputResult[]> => {
    const formData = new FormData();
    if (params.file) formData.append("file", params.file);
    if (params.text) formData.append("text", params.text);

    const res = await fetch(`${API_BASE}/api/tax/documents`, {
      method: "POST",
      credentials: "include",
      // No Content-Type: the browser sets the multipart boundary itself.
      headers: authHeaders(),
      body: formData,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Request failed" })) as { error: string };
      throw new Error(err.error || "Submission failed");
    }

    const data = await res.json() as { documents?: TaxInputResult[] };
    return data.documents ?? [];
  },

  updateTaxDocument: (id: string, data: { taxYear?: number | null }) =>
    request<{ document: TaxDocument }>(`/tax/documents/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  deleteTaxDocument: (id: string) =>
    request<{ success: boolean }>(`/tax/documents/${id}`, { method: "DELETE" }),

  // Settings
  getProfile: () =>
    request<{
      profile: {
        email: string;
        name: string | null;
        plan: string;
        createdAt: string;
      };
    }>("/settings/profile"),

  updateProfile: (data: { name?: string }) =>
    request<{
      profile: { name: string | null; plan: string };
    }>("/settings/profile", {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  changePassword: (data: { currentPassword: string; newPassword: string }) =>
    request<{ ok: boolean }>("/settings/change-password", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  getFinancialProfile: () =>
    request<{
      financialProfile: {
        dateOfBirth: string | null;
        age: number | null;
        annualIncome: number | null;
        filingStatus: string | null;
        stateOfResidence: string | null;
        employmentType: string | null;
        riskTolerance: string | null;
        retirementAge: number | null;
        employerMatchPercent: number | null;
        /** Percent of gross pay into their workplace plan. Absent from an API older than migration 0044. */
        workplaceContributionPercent?: number | null;
        dependentCount: number | null;
        hasHDHP: boolean | null;
        isPSLFEligible: boolean | null;
      } & StoredMatch | null;
    }>("/settings/financial-profile"),

  updateFinancialProfile: (data: {
    dateOfBirth?: string | null;
    annualIncome?: number | null;
    filingStatus?: string | null;
    stateOfResidence?: string | null;
    employmentType?: string | null;
    riskTolerance?: string | null;
    retirementAge?: number | null;
    employerMatchPercent?: number | null;
    workplaceContributionPercent?: number | null;
    dependentCount?: number | null;
    hasHDHP?: boolean | null;
    isPSLFEligible?: boolean | null;
  } & ReturnType<typeof matchUpdates>) =>
    // `financialProfile` and `matchRead` are absent from an API older than migration 0045.
    request<{ ok: boolean; financialProfile?: StoredMatch & Record<string, unknown>; matchRead?: boolean }>("/settings/financial-profile", {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  // Household sharing — members, invites, and the shared personal-profile view.
  household: {
    members: () =>
      request<{ members: Array<{ id: string; email: string; name: string | null; role: string; isYou: boolean }> }>(
        "/household/members",
      ),
    listInvites: () =>
      request<{ invites: Array<{ id: string; email: string; role: string; expiresAt: string; createdAt: string }> }>(
        "/household/invites",
      ),
    createInvite: (email: string) =>
      request<{ invite: { id: string; email: string; role: string; expiresAt: string } }>("/household/invites", {
        method: "POST",
        body: JSON.stringify({ email }),
      }),
    revokeInvite: (id: string) =>
      request<{ ok: true }>(`/household/invites/${id}`, { method: "DELETE" }),
    removeMember: (userId: string) =>
      request<{ ok: true }>(`/household/members/${userId}`, { method: "DELETE" }),
    leave: () => request<{ ok: true }>("/household/leave", { method: "POST" }),
    // Public — reachable logged-out via the /api/household/invite/ guard exemption.
    validateInvite: (token: string) =>
      request<{ status: "ok" | "expired" | "used" | "revoked" | "not_found"; householdName?: string | null; inviterName?: string | null }>(
        `/household/invite/${encodeURIComponent(token)}`,
      ),
    householdProfiles: () =>
      request<{
        members: Array<{
          userId: string;
          name: string | null;
          email: string;
          role: string;
          isYou: boolean;
          profile: {
            dateOfBirth: string | null;
            age: number | null;
            annualIncome: number | null;
            filingStatus: string | null;
            stateOfResidence: string | null;
            employmentType: string | null;
            riskTolerance: string | null;
            retirementAge: number | null;
            employerMatchPercent: number | null;
            dependentCount: number | null;
            hasHDHP: boolean | null;
            isPSLFEligible: boolean | null;
          };
        }>;
      }>("/settings/household-profiles"),
  },

  // Admin membership tooling (operator only — 403 for non-admin sessions)
  adminMoveUserToTenant: (userId: string, tenantId: string) =>
    request<{ ok: true; user: { id: string; tenantId: string } }>(`/admin/users/${userId}/move-tenant`, {
      method: "POST",
      body: JSON.stringify({ tenantId }),
    }),

  adminSetUserRole: (userId: string, role: string) =>
    request<{ ok: true; user: { id: string; role: string } }>(`/admin/users/${userId}/role`, {
      method: "POST",
      body: JSON.stringify({ role }),
    }),

  adminRemoveUser: (userId: string) =>
    request<{ ok: true; deleted: string }>(`/admin/users/${userId}`, { method: "DELETE" }),

  // Account deletion (two-step: re-authenticate → confirm). An account with a
  // password confirms with it; a passwordless one confirms with an emailed code.
  requestDeletionCode: () =>
    request<{ ok: true }>("/account/deletion-code", { method: "POST" }),

  deleteAccount: (proof: { password: string } | { code: string }) =>
    request<{ ok: true; plaidRemoved: number; plaidFailed: number }>("/account", {
      method: "DELETE",
      body: JSON.stringify(proof),
    }),

  // Billing
  getBillingStatus: () =>
    request<{
      plan: "free" | "pro";
      subscriptionStatus: string | null;
      currentPeriodEnd: string | null;
      cancelAtPeriodEnd: boolean;
      usage: { institutions: number; maxInstitutions: number };
      models: { allowed: string[]; all: string[] };
    }>("/billing/status"),

  startCheckout: (opts?: { native?: boolean }) =>
    request<{ url: string }>("/billing/checkout", { method: "POST", body: JSON.stringify(opts ?? {}) }),

  openBillingPortal: (opts?: { native?: boolean }) =>
    request<{ url: string }>("/billing/portal", { method: "POST", body: JSON.stringify(opts ?? {}) }),

  // Admin (operator only — endpoints 403 for non-admin sessions)
  adminGetUsers: () =>
    request<{
      totals: { users: number; paid: number; comped: number; demo: number; free: number; connectedAccounts: number; syncableAccountsStaleCount: number; staleActionsTenantCount: number };
      users: Array<{
        userId: string;
        tenantId: string;
        email: string;
        name: string | null;
        createdAt: string;
        lastLoginAt: string | null;
        isDemo: boolean;
        isAdmin: boolean;
        effectivePlan: "free" | "pro";
        planSource: "paid" | "comped" | "demo" | "free";
        compedUntil: string | null;
        disabledAt: string | null;
        accountCount: number;
        lastSyncAt: string | null;
        lastActionsGeneratedAt: string | null;
        spend30d: string;
      }>;
    }>("/admin/users"),

  adminCompTenant: (tenantId: string, days: number) =>
    request<{ ok: true; tenantId: string; compedUntil: string | null; effectivePlan: "free" | "pro" }>(
      `/admin/tenants/${tenantId}/comp`,
      { method: "POST", body: JSON.stringify({ days }) },
    ),

  adminGetObservations: () =>
    request<{ since: string; types: Array<{ type: string; count: number; households: number }> }>("/admin/observations"),
  adminGetSpend: (days: number) =>
    request<{
      days: number;
      totals: { llmCost: string; plaidCost: string; llmCalls: number; plaidEvents: number; inputTokens: number; outputTokens: number };
      series: Array<{ day: string; llmCost: string; plaidCost: string; events: number }>;
      bySource: Array<{ kind: "llm" | "plaid"; source: string; cost: string; events: number; inputTokens: number; outputTokens: number }>;
      byModel: Array<{ model: string | null; cost: string; calls: number; inputTokens: number; outputTokens: number }>;
      byTenant: Array<{ tenantId: string | null; tenantName: string | null; email: string | null; llmCost: string; plaidCost: string; events: number }>;
    }>(`/admin/spend?days=${days}`),

  adminGetTenantDetail: (tenantId: string) =>
    request<{
      tenant: { id: string; name: string; plan: string; planSource: "paid" | "comped" | "demo" | "free"; compedUntil: string | null; disabledAt: string | null; createdAt: string };
      isSelf: boolean;
      stripe: { customerId: string; subscriptionId: string | null; dashboardUrl: string } | null;
      authMode: "workos" | "local";
      users: Array<{ id: string; email: string; name: string | null; isAdmin: boolean; isDemo: boolean; lastLoginAt: string | null; createdAt: string; hasWorkosIdentity: boolean }>;
      plaidItems: Array<{ id: string; institutionName: string | null; status: string; lastSyncedAt: string | null; isManual: boolean }>;
      accounts: Array<{ id: string; name: string; type: string; subtype: string | null; frozen: boolean; balance: string | null }>;
      recentActivity: Array<{ kind: "llm" | "plaid"; source: string; model: string | null; costUsd: string; createdAt: string }>;
      spend30d: { llmCost: string; plaidCost: string };
    }>(`/admin/tenants/${tenantId}/detail`),

  adminDeleteTenant: (tenantId: string) =>
    request<{ ok: true; deleted: string }>(`/admin/tenants/${tenantId}`, { method: "DELETE" }),

  adminSetTenantDisabled: (tenantId: string, disabled: boolean) =>
    request<{ ok: true; tenantId: string; disabledAt: string | null }>(
      `/admin/tenants/${tenantId}/disable`,
      { method: "POST", body: JSON.stringify({ disabled }) },
    ),

  adminUpdateUser: (userId: string, patch: { name?: string | null; email?: string; isAdmin?: boolean }) =>
    request<{ ok: true; user: { id: string; email: string; name: string | null; isAdmin: boolean } }>(
      `/admin/users/${userId}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),

  adminSendPasswordReset: (userId: string) =>
    request<{ ok: true }>(`/admin/users/${userId}/password-reset`, { method: "POST" }),

  adminRevokeSessions: (userId: string) =>
    request<{ ok: true; sessionsRevokedAt: string }>(`/admin/users/${userId}/revoke-sessions`, { method: "POST" }),

  // Clears one connection's Plaid cursor so the next sync re-delivers its whole
  // history. Repairs a ledger still showing a pending row beside the posted one
  // that replaced it. Returns as soon as the replay is queued, not when it ends.
  adminResyncItem: (itemId: string) =>
    request<{ ok: true; itemId: string; tenantId: string }>(`/admin/items/${itemId}/resync`, { method: "POST" }),

  // Insights
  // Both producers, in one array, told apart by `producer`. A spend-cut row
  // carries a numeric figure, a receipt, the transactions behind it and where it
  // drills to; a model-authored row carries its advice in words.
  getInsights: () =>
    request<{
      insights: ApiActionRow[];
      lastActionsGeneratedAt: string | null;
      /** A refresh is waiting for the scheduled run. Absent on an older API. */
      refreshing?: boolean;
    }>("/insights"),

  dismissInsight: (id: string) =>
    request<{ ok: boolean }>(`/insights/${id}/dismiss`, { method: "POST" }),

  actOnInsight: (id: string) =>
    request<{ ok: boolean }>(`/insights/${id}/acted`, { method: "POST" }),

  // The actions marked done that serve a journey stage, newest first.
  getDoneInsights: () => request<{ insights: DoneAction[] }>('/insights/done'),

  snoozeInsight: (id: string, hours = 24) =>
    request<{ ok: boolean; snoozedUntil: string }>(`/insights/${id}/snooze`, {
      method: "POST",
      body: JSON.stringify({ hours }),
    }),

  // Recurring transactions (LLM-detected)
  getRecurring: () =>
    request<{
      recurring: Array<{
        id: string;
        accountId: string | null;
        name: string;
        merchantName: string | null;
        amount: string;
        frequency: "weekly" | "biweekly" | "monthly" | "quarterly" | "annually";
        category: string | null; // taxonomy systemKey (null for custom categories)
        nextDueDate: string | null;
        lastSeenDate: string | null;
        confidence: string | null;
        reasoning: string | null;
        isActive: boolean;
      }>;
    }>("/recurring"),

  detectRecurring: () =>
    request<{ ok: boolean; detected: number; written: number }>("/recurring/detect", {
      method: "POST",
    }),

  dismissRecurring: (id: string) =>
    request<{ ok: boolean }>(`/recurring/${id}/dismiss`, { method: "POST" }),

  generateInsights: () =>
    request<{ ok: boolean; generated: number }>("/insights/generate", { method: "POST" }),

  // Redoes the detected savings and pays for the rewrite. Throttled per
  // household server-side, which answers 429, so a refusal is a real answer and
  // has to reach the caller rather than be swallowed into a silent no-op.
  refreshSpendCuts: () =>
    request<{ ok: boolean; generated: number }>("/insights/refresh-spend-cuts", { method: "POST" }),

  // Portfolio
  getPortfolioComposition: () =>
    request<{
      totalValue: number;
      assetClasses: Array<{
        name: string;
        value: number;
        percentage: number;
        color: string;
        categories: Array<{
          name: string;
          value: number;
          percentage: number;
          holdings: Array<{
            ticker: string;
            name: string;
            shares: number;
            value: number;
            costBasis: number | null;
            account: string;
          }>;
        }>;
      }>;
    }>("/portfolio/composition"),

  getPortfolioSymbolAccounts: (symbol: string) =>
    request<{
      symbol: string;
      totalValue: number;
      accounts: Array<{ account: string; shares: number; value: number; percentage: number }>;
    }>(`/portfolio/holdings/${encodeURIComponent(symbol)}/accounts`),

  getPortfolioAllocation: () =>
    request<{
      allocation: {
        usStocks: number;
        intlStocks: number;
        bonds: number;
        reits: number;
        cash: number;
      };
      totalValue: number;
    }>("/portfolio/allocation"),

  getPortfolioExposure: () =>
    request<{
      totalValue: number;
      blendedReturn: number;
      perClassReturns: { usStocks: number; intlStocks: number; bonds: number; reits: number; cash: number };
      exposures: Array<{
        name: string;
        assetClass: string;
        value: number;
        percentage: number;
        historicalReturn: number;
        holdings: Array<{ ticker: string; name: string; value: number; account: string; shares: number }>;
      }>;
    }>("/portfolio/exposure"),

  // Transactions
  getTransactions: (params?: { page?: number; limit?: number; category?: string; categories?: string[]; excludeCategories?: string[]; startDate?: string; endDate?: string; accountId?: string; search?: string; direction?: 'credit' | 'debit' }) => {
    const searchParams = new URLSearchParams();
    if (params) {
      // Comma-joined, so the list the address bar carries is the list the API
      // reads (String(array) would join the same way, but not on purpose).
      Object.entries(params).forEach(([k, v]) => {
        if (v === undefined) return;
        if (Array.isArray(v)) {
          if (v.length > 0) searchParams.set(k, v.join(','));
          return;
        }
        searchParams.set(k, String(v));
      });
    }
    const qs = searchParams.toString();
    return request<{
      transactions: Array<{ id: string; accountId: string; accountName: string | null; date: string; name: string; merchantName: string | null; amount: string; categoryId: string; pending: number; notes: string | null; excludedAt: string | null; createdAt: string }>;
      total: number;
      page: number;
      pageSize: number;
    }>(`/transactions${qs ? `?${qs}` : ''}`);
  },

  updateTransaction: (id: string, body: { category?: string; merchantName?: string | null; notes?: string; excluded?: boolean }) =>
    request<{ success: boolean }>(`/transactions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  getMerchants: () => request<{ merchants: string[] }>('/transactions/merchants'),
  /** Merchant names with their counts, most used first, narrowed by `q`. Feeds the filter's merchant picker. */
  getMerchantCounts: (q?: string) =>
    request<{ merchants: string[]; counts: Array<{ name: string; count: number }> }>(
      `/transactions/merchants${q ? `?q=${encodeURIComponent(q)}` : ''}`,
    ),

  bulkUpdateTransactions: (ids: string[], body: { category?: string; merchantName?: string | null; notes?: string; excluded?: boolean }) =>
    request<{ success: boolean; updated: number }>('/transactions/bulk', {
      method: 'PATCH',
      body: JSON.stringify({ ids, ...body }),
    }),

  updateTransactionCategory: (id: string, category: string) =>
    api.updateTransaction(id, { category }),

  getSpendingSummary: (params?: { startDate?: string; endDate?: string }) => {
    const searchParams = new URLSearchParams();
    if (params?.startDate) searchParams.set('startDate', params.startDate);
    if (params?.endDate) searchParams.set('endDate', params.endDate);
    const qs = searchParams.toString();
    return request<{
      categories: Array<{
        id: string;
        name: string;
        systemKey: string | null;
        groupId: string;
        groupName: string;
        groupType: 'income' | 'expense' | 'transfer';
        total: number;
        count: number;
        percentage: number;
        /** The category's usual month, on a one-month window with three months of history. */
        usual?: number | null;
        /** Refunds exceeded spending in the window: counts negative toward Spent, lists last as money back. */
        moneyBack?: boolean;
      }>;
      totalSpending: number;
      totalIncome: number;
      netCashFlow: number;
      period: { start: string; end: string };
    }>(`/transactions/spending-summary${qs ? `?${qs}` : ''}`);
  },

  getTrend: (params: { granularity: 'month' | 'year'; limit?: number; categories?: string[]; excludeCategories?: string[] }) => {
    const sp = new URLSearchParams({ granularity: params.granularity });
    if (params.limit !== undefined) sp.set('limit', String(params.limit));
    if (params.categories?.length) sp.set('categories', params.categories.join(','));
    if (params.excludeCategories?.length) sp.set('excludeCategories', params.excludeCategories.join(','));
    return request<{ periods: Array<{ period: string; income: number; expenses: number; net: number }> }>(
      `/transactions/monthly-trend?${sp.toString()}`,
    );
  },

  // Category rules
  getRules: () => request<{ rules: CategoryRule[] }>('/rules'),
  createRule: (body: CategoryRuleInput) => request<{ rule: CategoryRule }>('/rules', { method: 'POST', body: JSON.stringify(body) }),
  updateRule: (id: string, body: CategoryRuleInput) => request<{ rule: CategoryRule }>(`/rules/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteRule: (id: string) => request<{ success: boolean }>(`/rules/${id}`, { method: 'DELETE' }),
  previewRule: (id: string) => request<{ count: number; transactions: RulePreviewTxn[] }>(`/rules/${id}/preview`, { method: 'POST' }),
  applyRule: (id: string, excludeIds: string[] = []) =>
    request<{ updated: number }>(`/rules/${id}/apply`, { method: 'POST', body: JSON.stringify({ excludeIds }) }),

  // The plan writer's suggestions (routes/suggestions.ts). One state over them lives in hooks/useSuggestions.ts.
  listSuggestions: () => request<SuggestionsList>('/suggestions'),
  /** Answered in the last 30 days, newest first, with whether Undo is still open (7 days). */
  listSuggestionHistory: () => request<SuggestionsList>('/suggestions?status=history'),
  /** The asset class the household sets on one position, or null for the app's own. */
  setHoldingClass: (id: string, assetClass: string | null) =>
    request<{ ok: true; assetClass: string | null }>(`/portfolio/holdings/${id}`, { method: 'PATCH', body: JSON.stringify({ assetClass }) }),
  decideSuggestion: (id: string, action: 'approve' | 'dismiss' | 'undo') =>
    request<{ ok: true }>(`/suggestions/items/${id}/${action}`, { method: 'POST' }),
  bulkSuggestions: (body: { action: 'approve' | 'dismiss'; itemIds?: string[]; suggestionId?: string }) =>
    request<{ ok: boolean; decided: string[]; stale: string[]; forbidden: string[]; missing: string[]; rule?: 'created' | 'exists' | 'refused' }>('/suggestions/bulk', { method: 'POST', body: JSON.stringify(body) }),

  queryTransactions: (body: TxnQueryBody) =>
    request<TxnQueryListResponse | TxnQueryGroupsResponse>('/transactions/query', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Category taxonomy (tenant-owned groups → categories)
  getCategoryTaxonomy: () => request<{ groups: TaxonomyGroup[] }>('/categories'),
  createCategory: (body: { name: string; groupId: string; emoji?: string | null }) =>
    request<{ category: { id: string } }>('/categories', { method: 'POST', body: JSON.stringify(body) }),
  updateCategory: (id: string, body: { name?: string; emoji?: string | null; groupId?: string; disabled?: boolean }) =>
    request<{ category: { id: string } }>(`/categories/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteCategory: (id: string, reassignTo: string) =>
    request<{ success: boolean; moved: number }>(`/categories/${id}`, { method: 'DELETE', body: JSON.stringify({ reassignTo }) }),
  createCategoryGroup: (body: { name: string; type: 'income' | 'expense' | 'transfer' }) =>
    request<{ group: { id: string } }>('/categories/groups', { method: 'POST', body: JSON.stringify(body) }),
  updateCategoryGroup: (id: string, body: { name?: string; type?: 'income' | 'expense' | 'transfer' }) =>
    request<{ group: { id: string } }>(`/categories/groups/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteCategoryGroup: (id: string) =>
    request<{ success: boolean }>(`/categories/groups/${id}`, { method: 'DELETE' }),

  // Goals
  getGoals: () =>
    request<{
      goals: Array<{
        id: string;
        name: string;
        description: string | null;
        targetAmount: string;
        currentAmount: string;
        monthlyContribution: string | null;
        deadline: string | null;
        category: string;
        details: GoalDetails | null;
        status: string;
        icon: string | null;
        accountIds: string[];
        isAutoTracked: boolean;
        completedAt: string | null;
        createdAt: string;
      }>;
    }>('/goals'),

  createGoal: (data: { name: string; targetAmount: number; monthlyContribution?: number; deadline?: string; category?: string; icon?: string; description?: string; accountIds?: string[]; details?: GoalDetails | null }) =>
    request<{ goal: { id: string } }>('/goals', { method: 'POST', body: JSON.stringify(data) }),

  updateGoal: (id: string, data: { currentAmount?: number; name?: string; description?: string; targetAmount?: number; monthlyContribution?: number | null; deadline?: string | null; status?: string; accountIds?: string[]; details?: GoalDetails | null }) =>
    request<{ ok: boolean }>(`/goals/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),

  getGoalHistory: (id: string) =>
    request<{ history: Array<{ date: string; value: number }> }>(`/goals/${id}/history`),

  // The monthly spend an emergency-fund goal is priced from — the server's one
  // definition, so the form and the priorities ladder quote the same figure.
  getGoalSpendBaseline: () =>
    request<{ monthlySpend: number | null; windowMonths: number }>('/goals/spend-baseline'),

  deleteGoal: (id: string) =>
    request<{ ok: boolean }>(`/goals/${id}`, { method: 'DELETE' }),

  // The user's own financial path — the steps that apply to them, sized.
  getFinancialPath: () => request<FinancialPath>('/financial-path'),

  // Tick a stage done, or take the tick away. Returns the whole journey as it
  // stands after the mark.
  markPathStep: (stageKey: string, status: 'pending' | 'done') =>
    request<FinancialPath>(`/financial-path/steps/${encodeURIComponent(stageKey)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  // Tick a Protection item (its bare name, 'will'), or take the tick away.
  markProtectionItem: (item: string, done: boolean) =>
    request<FinancialPath>(`/financial-path/protection/${encodeURIComponent(item)}`, {
      method: 'PATCH',
      body: JSON.stringify({ done }),
    }),

  // Deployment-wide operator switches. Flipping one changes the app for every
  // user, so both endpoints sit behind the admin gate.
  adminGetFeatureFlags: () => request<{ flags: FeatureFlag[] }>('/admin/feature-flags'),

  adminSetFeatureFlag: (key: string, enabled: boolean) =>
    request<{ flags: FeatureFlag[] }>(`/admin/feature-flags/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),

  // Manual Accounts
  createManualAccount: (data: { name: string; type: string; subtype?: string; balance?: number; apr?: number; metadata?: Record<string, unknown>; valueSource?: 'market' | 'own'; linkedAccountId?: string }) =>
    request<{ account: { id: string; name: string; type: string } }>('/manual-accounts', { method: 'POST', body: JSON.stringify(data) }),

  updateManualAccount: (id: string, data: { name?: string; balance?: number; metadata?: Record<string, unknown> }) =>
    request<{ ok: boolean }>(`/manual-accounts/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),

  deleteManualAccount: (id: string) =>
    request<{ ok: boolean }>(`/manual-accounts/${id}`, { method: 'DELETE' }),

  // Account settings — classification + per-account overrides (Plaid or manual)
  updateAccount: (
    id: string,
    data: {
      name?: string;
      type?: string;
      subtype?: string | null;
      excludeFromNetWorth?: boolean;
      excludeTransactions?: boolean;
      invertBalance?: boolean;
      paidInFullMonthly?: boolean;
      /** "I carry a balance on this card". Excludes paidInFullMonthly: true. */
      carriesBalance?: boolean;
      propertyAccountId?: string | null;
    },
  ) => request<{ ok: boolean; account?: unknown }>(`/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),

  // Quick Import
  quickImportParse: (text: string) =>
    request<{
      parseResult: QuickImportParseResult;
      currentProfile: QuickImportCurrentProfile | null;
    }>('/quick-import/parse', { method: 'POST', body: JSON.stringify({ text }) }),

  quickImportCommit: (payload: QuickImportParseResult) =>
    request<{
      ok: boolean;
      created: { accounts: { id: string; name: string }[]; goals: { id: string; name: string }[] };
      profileUpdated: boolean;
    }>('/quick-import/commit', { method: 'POST', body: JSON.stringify(payload) }),

  // The plan the retirement sim runs on when nothing is overridden (server-resolved).
  getRetirementInputs: () =>
    request<RetirementSimInputs & { inputCheck: RetirementInputCheck | null }>('/retirement/inputs'),

  // Retirement Monte Carlo — server engine (same runRetirementSim the chat uses).
  simulateRetirement: (overrides: RetirementSimOverrides) =>
    request<SimResult>('/retirement/simulate', { method: 'POST', body: JSON.stringify(overrides) }),

  // Retirement historical backtest — same server engine the chat's run_backtest uses.
  backtestRetirement: (overrides: RetirementSimOverrides) =>
    request<BacktestSummary>('/retirement/backtest', { method: 'POST', body: JSON.stringify(overrides) }),
};

// ─── Retirement simulation types ───────────────────────────────────────────

// Partial overrides accepted by POST /retirement/simulate. `allocation` fields
// must be fractions summing to ~1.0 (the route validates the sum).
export interface RetirementSimOverrides {
  currentAge?: number;
  retirementAge?: number;
  planThroughAge?: number;
  startingBalance?: number;
  monthlySavings?: number;
  monthlySpend?: number;
  strategy?: string;
  strategyParams?: Record<string, unknown>;
  ssMonthly?: number;
  ssClaimAge?: number;
  otherMonthly?: number;
  otherStartAge?: number;
  allocation?: { usStocks: number; intlStocks: number; bonds: number; reits: number; cash: number };
  numSimulations?: number;
}

// Every input the server resolves for the sim. The page prefills from these and
// overrides only the fields the user has changed.
export type RetirementSimInputs = Required<Omit<RetirementSimOverrides, 'strategyParams' | 'allocation'>> &
  Pick<RetirementSimOverrides, 'strategyParams' | 'allocation'>;

// The one retirement input the page asks the user to confirm (server:
// retirement-input-check.ts), or null.
export type RetirementInputCheck =
  | { kind: 'missing_dob'; assumedAge: number }
  | { kind: 'age_passed'; currentAge: number; retirementAge: number }
  | {
      kind: 'soon_with_mortgage';
      currentAge: number;
      retirementAge: number;
      yearsAway: number;
      mortgageName: string;
      mortgageEndYear: number;
    }
  | { kind: 'missing_retirement_age'; assumedAge: number };

export interface SimResult {
  successRate: number; // 0..1
  percentiles: { p5: number[]; p25: number[]; p50: number[]; p75: number[]; p95: number[] }; // index 0 = currentAge
  medianLastsToAge: number | null;
  finalBalanceDistribution: { mean: number; median: number; stdDev: number };
  blendedExpectedReturn: number; // fraction, e.g. 0.092
  horizonYears: number;
}

// Result of POST /retirement/backtest — historical cohort backtest across
// start-years since 1928. cohortBands are real (today's) dollars, index 0 =
// currentAge; p5/p95 hold the 10th/90th percentiles across cohorts.
export interface BacktestSummary {
  successRate: number; // 0..1 across start-years
  startYearCount: number;
  firstStartYear: number; // e.g. 1928
  cohortBands: { p5: number[]; p25: number[]; p50: number[]; p75: number[]; p95: number[] };
  horizonYears: number;
}

// ─── Quick Import types ────────────────────────────────────────────────────

export type QuickImportFilingStatus =
  | 'single'
  | 'married_joint'
  | 'married_separate'
  | 'head_of_household';

export type QuickImportEmploymentType =
  | 'w2'
  | 'self_employed'
  | '1099'
  | 'business_owner';

export type QuickImportRiskTolerance =
  | 'conservative'
  | 'moderate_conservative'
  | 'moderate'
  | 'moderate_aggressive'
  | 'aggressive';

export type QuickImportAccountType =
  | 'depository'
  | 'investment'
  | 'credit'
  | 'loan'
  | 'real_estate'
  | 'alternative';

export interface QuickImportProfile {
  name?: string | null;
  dateOfBirth?: string | null;
  annualIncome?: number | null;
  filingStatus?: QuickImportFilingStatus | null;
  stateOfResidence?: string | null;
  employmentType?: QuickImportEmploymentType | null;
  riskTolerance?: QuickImportRiskTolerance | null;
  retirementAge?: number | null;
  employerMatch?: number | null;
  dependentCount?: number | null;
  hasHDHP?: boolean | null;
  isPSLFEligible?: boolean | null;
}

export interface QuickImportAccount {
  name: string;
  type: QuickImportAccountType;
  subtype: string | null;
  balance: number | null;
  apr?: number | null;
  apy?: number | null;
  metadata?: Record<string, unknown> | null;
  sourcePhrase: string;
}

export interface QuickImportGoal {
  name: string;
  targetAmount: number;
  currentAmount: number;
  deadline?: string | null;
  category: string;
  sourcePhrase: string;
}

export interface QuickImportParseResult {
  profile: QuickImportProfile | null;
  accounts: QuickImportAccount[];
  goals: QuickImportGoal[];
  unparsed: string[];
}

export interface QuickImportCurrentProfile {
  name: string | null;
  dateOfBirth: string | null;
  annualIncome: number | null;
  filingStatus: string | null;
  stateOfResidence: string | null;
  employmentType: string | null;
  riskTolerance: string | null;
  retirementAge: number | null;
  employerMatch: number | null;
  dependentCount: number | null;
  hasHDHP: boolean | null;
  isPSLFEligible: boolean | null;
}

// ─── Transactions query types ─────────────────────────────────────────────

export interface TxnQueryBody {
  filters?: {
    search?: string; categories?: string[]; excludeCategories?: string[]; accountIds?: string[];
    startDate?: string; endDate?: string;
    amountMin?: number; amountMax?: number; merchant?: string;
    /** Several merchants (exact names). */
    merchants?: string[];
    direction?: 'credit' | 'debit';
    /** in and out leave transfers out (the Spending rule), transfer is only them. */
    kind?: 'in' | 'out' | 'transfer';
    pending?: boolean;
    excluded?: boolean;
    recurring?: boolean;
    source?: 'bank' | 'manual';
    /** Only rows with a pending plan writer suggestion. */
    hasSuggestion?: boolean;
  };
  groupBy?: 'date' | 'category' | 'group' | 'merchant';
  sort?: { field: 'date' | 'amount'; dir: 'asc' | 'desc' };
  cursor?: string;
  limit?: number;
}
export interface TxnQueryRow {
  id: string; accountId: string; accountName: string | null; date: string;
  name: string; merchantName: string | null; amount: string; categoryId: string;
  pending: number; notes: string | null;
  excludedAt: string | null;
}
export interface TxnQuerySummary {
  count: number;
  totalSpent: number;
  totalIncome: number;
  /** Money out (sum of positive amounts, transfers left out) over the full filtered match. */
  totalDebits: number;
  /** Money in (sum of |negative amounts|, transfers left out) over the full filtered match. */
  totalCredits: number;
  /** Biggest single money in / money out over the match (excluded rows and transfers left out); null when there is none. First page only. */
  largestCredit?: TxnQueryRow | null;
  largestDebit?: TxnQueryRow | null;
  /** Money moved between the user's own accounts (each transfer's outgoing side). */
  totalTransferred?: number;
  /** Date span of the match; null when nothing matches. ISO timestamp strings. */
  earliest: string | null;
  latest: string | null;
}
export interface TxnQueryListResponse { mode: 'list'; transactions: TxnQueryRow[]; nextCursor: string | null; summary: TxnQuerySummary }
export interface TxnQueryGroupsResponse { mode: 'groups'; groups: Array<{ key: string; label: string; count: number; total: number }>; summary: TxnQuerySummary }

// ─── Category rule types ───────────────────────────────────────────────────

export interface RulePreviewTxn {
  id: string; date: string; name: string; merchantName: string | null;
  amount: string; categoryId: string; accountName: string | null;
}

export interface CategoryRuleInput {
  merchantContains?: string | null;
  amountEquals?: string | null;
  amountMin?: string | null;
  amountMax?: string | null;
  accountId?: string | null;
  matchCategory?: string | null;
  setCategory: string;
}

export interface CategoryRule {
  id: string;
  priority: number;
  merchantContains: string | null;
  amountEquals: string | null;
  amountMin: string | null;
  amountMax: string | null;
  accountId: string | null;
  matchCategoryId: string | null;
  setCategoryId: string;
  createdAt: string;
}

// ─── Category taxonomy types ───────────────────────────────────────────────

export interface TaxonomyCategory {
  id: string;
  name: string;
  systemKey: string | null;
  emoji: string | null;
  disabled: boolean;
  locked: boolean;
  sortOrder: number;
}

export interface TaxonomyGroup {
  id: string;
  name: string;
  type: 'income' | 'expense' | 'transfer';
  systemKey: string | null;
  sortOrder: number;
  categories: TaxonomyCategory[];
}
