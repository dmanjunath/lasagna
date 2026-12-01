import { z } from "zod";
import { eq, and, accounts, accountTypeEnum } from "@lasagna/core";
import { db } from "../db.js";
import { validatePropertyLink } from "../account-links.js";
import { USER_CARRY_REASON } from "../debt-accounts.js";

type Account = typeof accounts.$inferSelect;

/** A refused edit: the route's 400 body. */
export interface EditRefusal {
  error: string;
  details?: z.ZodIssue[];
}

/** The route's 400 body for a refusal, keys in the order it always sent them. */
export const refusalBody = (r: EditRefusal) => (r.details ? { error: r.error, details: r.details } : { error: r.error });

// ── PATCH /:id ──────────────────────────────────────────────────────────────

const accountPatchSchema = z
  .object({
    // Rename sticks across syncs — sync only sets name on first insert.
    name: z.string().trim().min(1).max(255),
    type: z.enum(accountTypeEnum.enumValues),
    subtype: z.string().max(100).nullable(),
    excludeFromNetWorth: z.boolean(),
    excludeTransactions: z.boolean(),
    invertBalance: z.boolean(),
    // The user's own "this card clears every month" designation.
    paidInFullMonthly: z.boolean(),
    // The other half of that answer: "I carry a balance on this card". Kept
    // in the card check's columns with carry_reason 'user', which the check
    // never overwrites.
    carriesBalance: z.boolean(),
    propertyAccountId: z.string().uuid().nullable(),
  })
  .partial();

/**
 * The account columns a PATCH body writes on `acct` (the tenant's own
 * account), or the route's refusal. Empty changes: nothing to write.
 */
export async function parseAccountPatch(
  tenantId: string,
  acct: Account,
  raw: unknown,
): Promise<{ changes: Record<string, unknown> } | EditRefusal> {
  const parsed = accountPatchSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: "Invalid request", details: parsed.error.issues };
  }
  if (Object.keys(parsed.data).length === 0) {
    return { error: "No fields to update" };
  }

  if ("propertyAccountId" in parsed.data) {
    const targetId = parsed.data.propertyAccountId;
    const target =
      targetId == null
        ? null
        : await db.query.accounts.findFirst({
            where: and(eq(accounts.id, targetId), eq(accounts.tenantId, tenantId)),
          });
    const linkError = validatePropertyLink(acct, target);
    if (linkError) return { error: linkError };
  }

  // The two carry answers exclude each other. "I carry a balance" turns paid in
  // full off. Paid in full, or taking the carry answer back, clears the user's
  // carry answer and only theirs: a model answer stays for the check to
  // revisit. An older client that sends only paidInFullMonthly gets this too.
  const { carriesBalance, ...columns } = parsed.data;
  if (carriesBalance !== undefined && acct.type !== "credit") {
    return { error: "Only a credit card can carry a balance from month to month" };
  }
  if (carriesBalance === true && columns.paidInFullMonthly === true) {
    return { error: "A card cannot both clear every month and carry a balance" };
  }
  const carry =
    carriesBalance === true
      ? { carryStatus: "carries-balance", carryReason: USER_CARRY_REASON, carryCheckedAt: new Date(), paidInFullMonthly: false }
      : (carriesBalance === false || columns.paidInFullMonthly === true) && acct.carryReason === USER_CARRY_REASON
        ? { carryStatus: null, carryReason: null, carryCheckedAt: null }
        : {};
  return { changes: { ...columns, ...carry } };
}

/** Write parsed account changes. Returns the updated row. */
export async function applyAccountPatch(accountId: string, changes: Record<string, unknown>): Promise<Account> {
  const [updated] = await db
    .update(accounts)
    .set(changes)
    .where(eq(accounts.id, accountId))
    .returning();
  return updated;
}

// ── PATCH /:id/loan-details ─────────────────────────────────────────────────

const loanDetailsSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mortgage"),
    maturityDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    interestRatePercentage: z.number().min(0).max(100).optional(),
    interestRateType: z.enum(["fixed", "variable"]).optional(),
    originationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    originationPrincipal: z.number().min(0).optional(),
    loanTermYears: z.number().int().min(1).max(50).optional(),
    loanTerm: z.string().optional(),
  }),
  z.object({
    type: z.literal("student_loan"),
    expectedPayoffDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    interestRatePercentage: z.number().min(0).max(100).optional(),
    minimumPaymentAmount: z.number().min(0).optional(),
    originationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    loanTermYears: z.number().int().min(1).max(50).optional(),
    repaymentPlanType: z.string().optional(),
    nextPaymentDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }),
  z.object({
    type: z.literal("credit_card"),
    minimumPaymentAmount: z.number().min(0).optional(),
    nextPaymentDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    aprs: z
      .array(
        z.object({
          aprType: z.string(),
          aprPercentage: z.number().min(0).max(100),
          balanceSubjectToApr: z.number().min(0).optional(),
        }),
      )
      .optional(),
  }),
  z.object({
    type: z.literal("other_loan"),
    maturityDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    interestRatePercentage: z.number().min(0).max(100).optional(),
    minimumPaymentAmount: z.number().min(0).optional(),
    originationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    loanTermYears: z.number().int().min(1).max(50).optional(),
  }),
]);

export type LoanDetails = z.infer<typeof loanDetailsSchema>;
export type LoanType = LoanDetails["type"];

/** A loan-details body, validated, or the route's refusal. */
export function parseLoanDetails(raw: unknown): { data: LoanDetails } | EditRefusal {
  const parsed = loanDetailsSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: "Invalid request", details: parsed.error.issues };
  }
  return { data: parsed.data };
}

/** Write loan details onto `acct`'s metadata, keeping `accounts.apr` in step. Returns the stored metadata. */
export async function applyLoanDetails(acct: Pick<Account, "id" | "metadata">, data: LoanDetails) {
  // Read existing metadata to preserve Plaid-synced fields not included in this update
  let existingFields: Record<string, unknown> = {};
  if (acct.metadata) {
    try {
      const existing = JSON.parse(acct.metadata);
      if (existing && typeof existing === "object" && !Array.isArray(existing)) {
        // Only carry forward fields from the same loan type to avoid type mismatch
        if (existing.type === data.type) {
          existingFields = existing;
        }
      }
    } catch {
      // malformed — start fresh
    }
  }

  const metadata = {
    ...existingFields,
    ...data,
    source: "manual" as const,
    lastSyncedAt: new Date().toISOString(),
  };

  // Keep the `apr` column in sync with the edited rate so the chat tools
  // (which read accounts.apr) and the Debt page (which reads metadata) agree.
  let apr: string | undefined;
  if (data.type === "credit_card") {
    const purchase = data.aprs?.find((a) => a.aprType === "purchase_apr");
    if (purchase) apr = String(purchase.aprPercentage);
  } else if (data.interestRatePercentage !== undefined) {
    apr = String(data.interestRatePercentage);
  }

  await db
    .update(accounts)
    .set({
      metadata: JSON.stringify(metadata),
      ...(apr !== undefined ? { apr } : {}),
    })
    .where(eq(accounts.id, acct.id));

  return metadata;
}

/** The loan type a client sends for this account (the web and iOS debt forms' own rule). */
export function loanTypeOf(acct: Pick<Account, "type" | "subtype" | "name">): LoanType {
  const lower = (acct.name ?? "").toLowerCase();
  if (acct.type === "credit") return "credit_card";
  if (acct.subtype === "mortgage" || lower.includes("mortgage")) return "mortgage";
  if (acct.subtype === "student" || acct.subtype === "student_loan" || lower.includes("student")) return "student_loan";
  return "other_loan";
}

// ── PATCH /:id/property-details ─────────────────────────────────────────────

const propertyDetailsSchema = z
  .object({
    address: z.string().max(300).nullable(),
    placeId: z.string().max(300).nullable(),
    lat: z.number().min(-90).max(90).nullable(),
    lng: z.number().min(-180).max(180).nullable(),
    monthlyRent: z.number().min(0).nullable(),
    annualInsurance: z.number().min(0).nullable(),
    annualMaintenance: z.number().min(0).nullable(),
    // Value source: "market" re-enables the auto-estimate (clears any
    // override); "own" persists the user's own value as the source of truth.
    valueSource: z.enum(["market", "own"]),
    // The user's own value, sent alongside valueSource === "own".
    ownValue: z.number().min(0),
  })
  .partial();

export type PropertyDetails = z.infer<typeof propertyDetailsSchema>;

export const NOT_A_PROPERTY_ERROR = "Property details only apply to real_estate accounts";

/** A property-details body, validated, or the route's refusal. */
export function parsePropertyDetails(raw: unknown): { data: PropertyDetails } | EditRefusal {
  const parsed = propertyDetailsSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: "Invalid request", details: parsed.error.issues };
  }
  if (Object.keys(parsed.data).length === 0) {
    return { error: "No fields to update" };
  }
  return { data: parsed.data };
}

/**
 * Merge property details into `acct`'s metadata and write it. Merge-only, so
 * unknown keys survive; null clears. Returns what the route's follow-ups (the
 * own-value snapshot, the value-estimate kick) read.
 */
export async function applyPropertyDetails(acct: Pick<Account, "id" | "metadata">, data: PropertyDetails) {
  let existing: Record<string, unknown> = {};
  if (acct.metadata) {
    try {
      const p = JSON.parse(acct.metadata);
      if (p && typeof p === "object" && !Array.isArray(p)) existing = p;
    } catch {
      // malformed — start fresh
    }
  }
  const metadata: Record<string, unknown> = { ...existing };
  // Only the persisted property fields go straight into metadata — valueSource /
  // ownValue are control signals handled separately.
  const { valueSource, ownValue, ...fields } = data;
  for (const [k, v] of Object.entries(fields)) {
    if (v === null) delete metadata[k];
    else metadata[k] = v;
  }

  // Value-source override handling. "own" pins the user's value; "market" clears
  // the override so the auto-estimate resumes. We manage the valueEstimate blob
  // here so the route's address re-kick sees the right state.
  const existingVe =
    existing.valueEstimate && typeof existing.valueEstimate === "object"
      ? (existing.valueEstimate as Record<string, unknown>)
      : undefined;
  const switchingToOwn = valueSource === "own";
  const switchingToMarket = valueSource === "market";
  if (switchingToOwn) {
    // Persist the override flag so the auto-estimate never overwrites the value.
    metadata.valueEstimate = { ...(existingVe ?? {}), override: true };
  } else if (switchingToMarket) {
    // Drop the override — the route (re)kicks a fresh estimate off the address.
    delete metadata.valueEstimate;
  }

  const metaStr = Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : null;
  await db.update(accounts).set({ metadata: metaStr }).where(eq(accounts.id, acct.id));

  return { existing, metadata, metaStr, fields, ownValue, switchingToOwn, switchingToMarket };
}
