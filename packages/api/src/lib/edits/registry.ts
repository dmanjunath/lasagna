/**
 * The fields a suggestion may edit (spec §5.1), each through the same parse
 * and write its edit route uses (lib/edits/*). The whitelist is this map's
 * keys: a suggestion for anything else is dropped.
 *
 * Every function reads `db` at call time, so a caller can scope it (a
 * rolled-back overlay, a transaction).
 */
import {
  eq, and, inArray, accounts, transactions, categories, categoryGroups, goals, users, userProfiles,
  parseLoanMetadata, resolveGoalTarget, type GoalDetails,
} from "@lasagna/core";
import { db } from "../db.js";
import { UUID_RE, loadTaxonomy } from "../taxonomy.js";
import { resolveDebtApr } from "../debt-accounts.js";
import { resolveProfile } from "../profile-resolver.js";
import { applyTxnUpdates, bulkTxnIdsError, categoryUpdates, parseTxnUpdates } from "./transactions.js";
import {
  applyAccountPatch, applyLoanDetails, applyPropertyDetails, loanTypeOf, parseAccountPatch, parseLoanDetails,
  parsePropertyDetails, NOT_A_PROPERTY_ERROR, type LoanType,
} from "./accounts.js";
import { applyCategoryPatch, applyGroupPatch, parseCategoryPatch, parseGroupPatch } from "./categories.js";
import { applyGoalUpdates, goalUpdatesFrom } from "./goals.js";
import { applyFinancialProfile, financialProfileError } from "./profile.js";
import { applyHoldingClass, parseAssetClass, readHoldingClasses } from "./holdings.js";

export type EditEntity = 'transaction' | 'account' | 'debt' | 'property' | 'category' | 'category_group' | 'goal' | 'profile' | 'holding';
export type EditSurface = 'transactions' | 'accounts' | 'categories' | 'goals' | 'profile' | 'portfolio';
export interface FieldEdit {
  entity: EditEntity;
  field: string;
  /** The page whose suggestions this belongs to. transaction->transactions, account/debt/property->accounts, category/category_group->categories, goal->goals, profile->profile */
  surface: EditSurface;
  /** The field's current value (JSON-serializable, e.g. a category id string or null, a boolean, a number or null, 'YYYY-MM-DD' or null) for each id that belongs to this tenant. An id missing from the map is not this tenant's or not an entity of this kind (e.g. a non-real_estate account for property.*, a non-debt account for debt.*). For profile, ids are user ids of this tenant. */
  read(tenantId: string, ids: string[]): Promise<Map<string, unknown>>;
  /** The route's own check of a new value for these ids: the normalized value, or the route's error message. Must refuse whatever the route refuses for that field. */
  parse(tenantId: string, value: unknown, ids: string[]): Promise<{ ok: unknown } | { error: string }>;
  /** Write the value through the same code the route uses: a value parse returned, or a value read returned earlier (used for undo, so it must accept e.g. a null category or a null property link). */
  apply(tenantId: string, ids: string[], value: unknown): Promise<void>;
}

type Parsed = { ok: unknown } | { error: string };

const uuids = (ids: string[]) => [...new Set(ids.filter((id) => UUID_RE.test(id)))];

/** Each id's row, or the route's not-found message for the first id that is not the tenant's. */
async function rowsOrMissing<T extends { id: string }>(ids: string[], rows: T[], missing: string): Promise<T[] | { error: string }> {
  if (ids.length === 0) return { error: missing };
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: T[] = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) return { error: missing };
    out.push(r);
  }
  return out;
}

/** Run `parse` and throw its error, for an apply. */
async function orThrow(p: Parsed | Promise<Parsed>): Promise<unknown> {
  const r = await p;
  if ("error" in r) throw new Error(r.error);
  return r.ok;
}

// ── Transactions ────────────────────────────────────────────────────────────

const tenantTxns = (tenantId: string, ids: string[]) =>
  uuids(ids).length === 0
    ? Promise.resolve([])
    : db.select({ id: transactions.id, categoryId: transactions.categoryId, excludedAt: transactions.excludedAt })
        .from(transactions)
        .where(and(eq(transactions.tenantId, tenantId), inArray(transactions.id, uuids(ids))));

async function txnParse(tenantId: string, ids: string[], body: Record<string, unknown>): Promise<Parsed> {
  const idsError = bulkTxnIdsError(ids);
  if (idsError) return { error: idsError };
  const parsed = await parseTxnUpdates(body, tenantId);
  if ("error" in parsed) return parsed;
  const found = await rowsOrMissing(ids, await tenantTxns(tenantId, ids), "Transaction not found");
  if ("error" in found) return found;
  return { ok: Object.values(body)[0] };
}

async function txnApply(tenantId: string, ids: string[], updates: Record<string, unknown>, categoryChanged: boolean) {
  const idsError = bulkTxnIdsError(ids);
  if (idsError) throw new Error(idsError);
  const applied = await applyTxnUpdates(tenantId, ids, updates, categoryChanged);
  if ("error" in applied) throw new Error(applied.error);
}

const transactionCategory: FieldEdit = {
  entity: "transaction", field: "category", surface: "transactions",
  async read(tenantId, ids) {
    return new Map((await tenantTxns(tenantId, ids)).map((t) => [t.id, t.categoryId]));
  },
  parse: (tenantId, value, ids) => txnParse(tenantId, ids, { category: value }),
  async apply(tenantId, ids, value) {
    // The value read earlier may be a category disabled since, so the undo
    // skips the picker's enabled check, but never leaves the tenant's taxonomy.
    // A transaction always has a category (the column is NOT NULL).
    if (typeof value !== "string" || !(await loadTaxonomy(tenantId)).some((t) => t.id === value)) {
      throw new Error("Invalid category");
    }
    await txnApply(tenantId, ids, categoryUpdates(value), true);
  },
};

const transactionExcluded: FieldEdit = {
  entity: "transaction", field: "excluded", surface: "transactions",
  async read(tenantId, ids) {
    return new Map((await tenantTxns(tenantId, ids)).map((t) => [t.id, t.excludedAt != null]));
  },
  parse: (tenantId, value, ids) => txnParse(tenantId, ids, { excluded: value }),
  async apply(tenantId, ids, value) {
    const parsed = await parseTxnUpdates({ excluded: value }, tenantId);
    if ("error" in parsed) throw new Error(parsed.error);
    await txnApply(tenantId, ids, parsed.updates, parsed.categoryChanged);
  },
};

// ── Accounts ────────────────────────────────────────────────────────────────

type Account = typeof accounts.$inferSelect;
const DEBT_TYPES = ["credit", "loan"];

const tenantAccounts = async (tenantId: string, ids: string[]): Promise<Account[]> =>
  uuids(ids).length === 0
    ? []
    : db.query.accounts.findMany({ where: and(eq(accounts.tenantId, tenantId), inArray(accounts.id, uuids(ids))) });

const accountsOrMissing = async (tenantId: string, ids: string[]) =>
  rowsOrMissing(ids, await tenantAccounts(tenantId, ids), "Account not found");

/** A PATCH /accounts/:id field. `of` narrows which accounts carry it, for read. */
function accountField(field: string, readValue: (a: Account) => unknown, of: (a: Account) => boolean = () => true): FieldEdit {
  const check = async (tenantId: string, ids: string[], value: unknown) => {
    const accts = await accountsOrMissing(tenantId, ids);
    if ("error" in accts) return accts;
    const out: Array<[Account, Record<string, unknown>]> = [];
    for (const acct of accts) {
      const parsed = await parseAccountPatch(tenantId, acct, { [field]: value });
      if ("error" in parsed) return { error: parsed.error };
      out.push([acct, parsed.changes]);
    }
    return out;
  };
  return {
    entity: "account", field, surface: "accounts",
    async read(tenantId, ids) {
      return new Map((await tenantAccounts(tenantId, ids)).filter(of).map((a) => [a.id, readValue(a)]));
    },
    async parse(tenantId, value, ids) {
      const r = await check(tenantId, ids, value);
      return "error" in r ? r : { ok: value };
    },
    async apply(tenantId, ids, value) {
      const r = await check(tenantId, ids, value);
      if ("error" in r) throw new Error(r.error);
      for (const [acct, changes] of r) {
        // `carriesBalance: false` on a card with no answer of theirs changes nothing.
        if (Object.keys(changes).length > 0) await applyAccountPatch(acct.id, changes);
      }
    },
  };
}

const isDebt = (a: Account) => DEBT_TYPES.includes(a.type);

// ── Debts (loan-details) ────────────────────────────────────────────────────

/** The loan type to write as: the typed metadata already on file, else the debt form's own rule. */
const debtLoanType = (a: Account): LoanType => parseLoanMetadata(a.metadata ?? null)?.type ?? loanTypeOf(a);

const columnApr = (a: Account) => {
  const n = a.apr != null ? parseFloat(a.apr) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** The loan-details body that sets this one field, the way the debt form sends it. */
function loanBody(a: Account, field: "interestRatePercentage" | "minimumPaymentAmount", value: unknown) {
  const type = debtLoanType(a);
  if (field === "interestRatePercentage" && type === "credit_card") {
    return { type, aprs: [{ aprType: "purchase_apr", aprPercentage: value }] };
  }
  return { type, [field]: value };
}

/**
 * Take one loan field off the metadata (no route writes a null: this is the
 * undo of a value that was never on file). The APR also leaves the column,
 * since a read of null means neither held one.
 */
async function clearLoanField(a: Account, field: "interestRatePercentage" | "minimumPaymentAmount") {
  let meta: Record<string, unknown> | null = null;
  try {
    const p = a.metadata ? JSON.parse(a.metadata) : null;
    if (p && typeof p === "object" && !Array.isArray(p)) meta = p;
  } catch {
    // malformed: nothing to take off
  }
  if (meta) {
    if (field === "interestRatePercentage" && meta.type === "credit_card" && Array.isArray(meta.aprs)) {
      meta.aprs = (meta.aprs as Array<{ aprType?: string }>).filter((x) => x?.aprType !== "purchase_apr");
    } else {
      delete meta[field];
    }
  }
  await db.update(accounts)
    .set({
      ...(meta ? { metadata: JSON.stringify(meta) } : {}),
      ...(field === "interestRatePercentage" ? { apr: null } : {}),
    })
    .where(eq(accounts.id, a.id));
}

function debtField(field: "interestRatePercentage" | "minimumPaymentAmount"): FieldEdit {
  const has = (a: Account) => isDebt(a) && (field === "interestRatePercentage" || debtLoanType(a) !== "mortgage");
  const check = async (tenantId: string, ids: string[], value: unknown) => {
    const accts = await accountsOrMissing(tenantId, ids);
    if ("error" in accts) return accts;
    const out: Array<[Account, ReturnType<typeof parseLoanDetails>]> = [];
    for (const a of accts) {
      if (!isDebt(a)) return { error: "Only a loan or a credit card has loan details" };
      if (!has(a)) return { error: "A mortgage has no minimum payment to set" };
      out.push([a, parseLoanDetails(loanBody(a, field, value))]);
    }
    return out;
  };
  return {
    entity: "debt", field, surface: "accounts",
    async read(tenantId, ids) {
      return new Map((await tenantAccounts(tenantId, ids)).filter(has).map((a) => {
        if (field === "interestRatePercentage") return [a.id, resolveDebtApr(a.metadata ?? null) ?? columnApr(a)];
        const meta = parseLoanMetadata(a.metadata ?? null);
        const v = meta && "minimumPaymentAmount" in meta ? meta.minimumPaymentAmount : null;
        return [a.id, typeof v === "number" ? v : null];
      }));
    },
    async parse(tenantId, value, ids) {
      const r = await check(tenantId, ids, value);
      if ("error" in r) return r;
      const refused = r.find(([, p]) => "error" in p);
      return refused && "error" in refused[1] ? { error: refused[1].error } : { ok: value };
    },
    async apply(tenantId, ids, value) {
      const r = await check(tenantId, ids, value);
      if ("error" in r) throw new Error(r.error);
      for (const [a, parsed] of r) {
        if (value === null) await clearLoanField(a, field);
        else if ("error" in parsed) throw new Error(parsed.error);
        else await applyLoanDetails(a, parsed.data);
      }
    },
  };
}

// ── Properties (property-details) ───────────────────────────────────────────

function propertyField(field: "monthlyRent" | "annualInsurance" | "annualMaintenance"): FieldEdit {
  const check = async (tenantId: string, ids: string[], value: unknown) => {
    const accts = await accountsOrMissing(tenantId, ids);
    if ("error" in accts) return accts;
    if (accts.some((a) => a.type !== "real_estate")) return { error: NOT_A_PROPERTY_ERROR };
    const parsed = parsePropertyDetails({ [field]: value });
    if ("error" in parsed) return { error: parsed.error };
    return { accts, data: parsed.data };
  };
  return {
    entity: "property", field, surface: "accounts",
    async read(tenantId, ids) {
      return new Map((await tenantAccounts(tenantId, ids)).filter((a) => a.type === "real_estate").map((a) => {
        let v: unknown = null;
        try {
          const p = a.metadata ? JSON.parse(a.metadata) : null;
          if (p && typeof p === "object") v = p[field];
        } catch {
          // malformed: no value on file
        }
        return [a.id, typeof v === "number" ? v : null];
      }));
    },
    async parse(tenantId, value, ids) {
      const r = await check(tenantId, ids, value);
      return "error" in r ? r : { ok: value };
    },
    async apply(tenantId, ids, value) {
      const r = await check(tenantId, ids, value);
      if ("error" in r) throw new Error(r.error);
      for (const a of r.accts) await applyPropertyDetails(a, r.data);
    },
  };
}

// ── Categories and groups ───────────────────────────────────────────────────

const tenantCategories = async (tenantId: string, ids: string[]) =>
  uuids(ids).length === 0
    ? []
    : db.query.categories.findMany({ where: and(eq(categories.tenantId, tenantId), inArray(categories.id, uuids(ids))) });

const categoryGroupId: FieldEdit = {
  entity: "category", field: "groupId", surface: "categories",
  async read(tenantId, ids) {
    return new Map((await tenantCategories(tenantId, ids)).map((c) => [c.id, c.groupId]));
  },
  async parse(tenantId, value, ids) {
    const cats = await rowsOrMissing(ids, await tenantCategories(tenantId, ids), "Category not found");
    if ("error" in cats) return cats;
    for (const cat of cats) {
      const parsed = await parseCategoryPatch(tenantId, cat, { groupId: value });
      if ("error" in parsed) return parsed;
    }
    return { ok: value };
  },
  async apply(tenantId, ids, value) {
    await orThrow(categoryGroupId.parse(tenantId, value, ids));
    for (const cat of await tenantCategories(tenantId, ids)) {
      const parsed = await parseCategoryPatch(tenantId, cat, { groupId: value });
      if ("error" in parsed) throw new Error(parsed.error);
      await applyCategoryPatch(tenantId, cat.id, parsed.updates);
    }
  },
};

const tenantGroups = async (tenantId: string, ids: string[]) =>
  uuids(ids).length === 0
    ? []
    : db.query.categoryGroups.findMany({ where: and(eq(categoryGroups.tenantId, tenantId), inArray(categoryGroups.id, uuids(ids))) });

const categoryGroupType: FieldEdit = {
  entity: "category_group", field: "type", surface: "categories",
  async read(tenantId, ids) {
    return new Map((await tenantGroups(tenantId, ids)).map((g) => [g.id, g.type]));
  },
  async parse(tenantId, value, ids) {
    const groups = await rowsOrMissing(ids, await tenantGroups(tenantId, ids), "Group not found");
    if ("error" in groups) return groups;
    for (const g of groups) {
      const parsed = parseGroupPatch(g, { type: value });
      if ("error" in parsed) return parsed;
    }
    return { ok: value };
  },
  async apply(tenantId, ids, value) {
    await orThrow(categoryGroupType.parse(tenantId, value, ids));
    for (const g of await tenantGroups(tenantId, ids)) {
      const parsed = parseGroupPatch(g, { type: value });
      if ("error" in parsed) throw new Error(parsed.error);
      await applyGroupPatch(tenantId, g.id, parsed.updates);
    }
  },
};

// ── Goals ───────────────────────────────────────────────────────────────────

type Goal = typeof goals.$inferSelect;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const tenantGoals = async (tenantId: string, ids: string[]): Promise<Goal[]> =>
  uuids(ids).length === 0
    ? []
    : db.query.goals.findMany({ where: and(eq(goals.tenantId, tenantId), inArray(goals.id, uuids(ids))) });

/** The goal PATCH's normalisation of one field, or why it is refused. */
function goalValue(field: "targetAmount" | "deadline" | "monthlyContribution", g: Goal, value: unknown): Parsed {
  const details = (g.details ?? null) as GoalDetails | null;
  if (field === "targetAmount") {
    // A described goal's target is computed from its details, and the route
    // recomputes it on every details save, so a set target would not stick.
    if (resolveGoalTarget(g.category, details)) return { error: "This goal's target comes from its details" };
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? { ok: value }
      : { error: "targetAmount must be greater than zero" };
  }
  if (field === "deadline") {
    // Same for the date of a goal that describes itself.
    if (details) return { error: "This goal's date comes from its details" };
    if (value === null) return { ok: null };
    return typeof value === "string" && DATE_RE.test(value) && !Number.isNaN(new Date(value).getTime())
      ? { ok: value }
      : { error: "deadline must be a date (YYYY-MM-DD) or null" };
  }
  if (value === null) return { ok: null };
  if (typeof value !== "number" || !Number.isFinite(value)) return { error: "monthlyContribution must be a number" };
  // The route stores a contribution of zero or less as none.
  return { ok: value > 0 ? value : null };
}

function goalField(field: "targetAmount" | "deadline" | "monthlyContribution"): FieldEdit {
  const check = async (tenantId: string, ids: string[], value: unknown): Promise<{ error: string } | { goals: Goal[]; ok: unknown }> => {
    const gs = await rowsOrMissing(ids, await tenantGoals(tenantId, ids), "Goal not found");
    if ("error" in gs) return gs;
    let ok: unknown = value;
    for (const g of gs) {
      const r = goalValue(field, g, value);
      if ("error" in r) return r;
      ok = r.ok;
    }
    return { goals: gs, ok };
  };
  return {
    entity: "goal", field, surface: "goals",
    async read(tenantId, ids) {
      return new Map((await tenantGoals(tenantId, ids)).map((g): [string, unknown] => {
        if (field === "deadline") return [g.id, g.deadline ? g.deadline.toISOString().slice(0, 10) : null];
        const v = g[field];
        return [g.id, v != null ? parseFloat(v) : null];
      }));
    },
    async parse(tenantId, value, ids) {
      const r = await check(tenantId, ids, value);
      return "error" in r ? r : { ok: r.ok };
    },
    async apply(tenantId, ids, value) {
      const r = await check(tenantId, ids, value);
      if ("error" in r) throw new Error(r.error);
      for (const g of r.goals) {
        const updates = goalUpdatesFrom(
          { [field]: r.ok },
          { computedTarget: null, describesItself: false, derivedDeadline: undefined, isAutoTracked: true, completedAt: g.completedAt },
        );
        await applyGoalUpdates(tenantId, g.id, updates);
      }
    },
  };
}

// ── Profile (the user's own personal profile) ───────────────────────────────

const tenantUsers = async (tenantId: string, ids: string[]) =>
  uuids(ids).length === 0
    ? []
    : db.query.users.findMany({ where: and(eq(users.tenantId, tenantId), inArray(users.id, uuids(ids))), columns: { id: true } });

function profileField(field: "workplaceContributionPercent" | "employerMatchRatePct" | "employerMatchLimitPct"): FieldEdit {
  const check = async (tenantId: string, ids: string[], value: unknown): Promise<{ error: string } | { users: Array<{ id: string }> }> => {
    const us = await rowsOrMissing(ids, await tenantUsers(tenantId, ids), "User not found");
    if ("error" in us) return us;
    if (value !== null && typeof value !== "number") return { error: `${field} must be a number` };
    const error = financialProfileError({ [field]: value });
    return error ? { error } : { users: us };
  };
  return {
    entity: "profile", field, surface: "profile",
    async read(tenantId, ids) {
      const us = await tenantUsers(tenantId, ids);
      if (us.length === 0) return new Map();
      const personals = await db.query.userProfiles.findMany({
        where: and(eq(userProfiles.tenantId, tenantId), inArray(userProfiles.userId, us.map((u) => u.id))),
      });
      const byUser = new Map(personals.map((p) => [p.userId, p]));
      return new Map(us.map((u) => [u.id, resolveProfile(null, byUser.get(u.id) ?? null)[field]]));
    },
    async parse(tenantId, value, ids) {
      const r = await check(tenantId, ids, value);
      return "error" in r ? r : { ok: value };
    },
    async apply(tenantId, ids, value) {
      const r = await check(tenantId, ids, value);
      if ("error" in r) throw new Error(r.error);
      // No match reader: the registry edits numbers only, and never asks the model.
      for (const u of r.users) await applyFinancialProfile(tenantId, u.id, { [field]: value });
    },
  };
}

// ── Holdings (PATCH /portfolio/holdings/:id) ────────────────────────────────

const holdingAssetClass: FieldEdit = {
  entity: "holding", field: "assetClass", surface: "portfolio",
  read: (tenantId, ids) => readHoldingClasses(tenantId, ids),
  async parse(tenantId, value, ids) {
    const parsed = parseAssetClass(value);
    if ("error" in parsed) return parsed;
    const found = await readHoldingClasses(tenantId, ids);
    if (ids.length === 0 || ids.some((id) => !found.has(id))) return { error: "Holding not found" };
    return { ok: parsed.ok };
  },
  async apply(tenantId, ids, value) {
    const parsed = parseAssetClass(value);
    if ("error" in parsed) throw new Error(parsed.error);
    await applyHoldingClass(tenantId, ids, parsed.ok);
  },
};

// ── The registry ────────────────────────────────────────────────────────────

const ENTRIES: FieldEdit[] = [
  transactionCategory,
  transactionExcluded,
  accountField("excludeFromNetWorth", (a) => a.excludeFromNetWorth),
  accountField("excludeTransactions", (a) => a.excludeTransactions),
  accountField("paidInFullMonthly", (a) => a.paidInFullMonthly),
  accountField("carriesBalance", (a) => a.carryStatus === "carries-balance", (a) => a.type === "credit"),
  accountField("propertyAccountId", (a) => a.propertyAccountId ?? null, isDebt),
  accountField("subtype", (a) => a.subtype ?? null),
  debtField("interestRatePercentage"),
  debtField("minimumPaymentAmount"),
  propertyField("monthlyRent"),
  propertyField("annualInsurance"),
  propertyField("annualMaintenance"),
  categoryGroupId,
  categoryGroupType,
  goalField("targetAmount"),
  goalField("deadline"),
  goalField("monthlyContribution"),
  profileField("workplaceContributionPercent"),
  profileField("employerMatchRatePct"),
  profileField("employerMatchLimitPct"),
  holdingAssetClass,
];

export const EDIT_REGISTRY: ReadonlyMap<string, FieldEdit> = new Map(ENTRIES.map((e) => [`${e.entity}.${e.field}`, e]));

export function editFor(entity: string, field: string): FieldEdit | null {
  return EDIT_REGISTRY.get(`${entity}.${field}`) ?? null;
}
