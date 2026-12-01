import { eq, and, inArray, transactions } from "@lasagna/core";
import { db } from "../db.js";
import { loadTaxonomy, UUID_RE } from "../taxonomy.js";

/** The bulk route's cap on one edit. */
export const BULK_TXN_MAX = 500;

/** The bulk route's check of its ids: an error message, or null. */
export function bulkTxnIdsError(ids: unknown): string | null {
  return !Array.isArray(ids) || ids.length === 0 || ids.length > BULK_TXN_MAX || !ids.every((id: unknown) => typeof id === "string" && UUID_RE.test(id))
    ? "ids must be 1-500 transaction ids"
    : null;
}

/** The columns a category change writes: the owner's own pick, and the row leaves its transfer pair. */
export function categoryUpdates(categoryId: string): Record<string, unknown> {
  return { categoryId, categorySource: "manual", linkedTransactionId: null };
}

// The editable fields of a PATCH body, validated. Shared by the single-row and
// the bulk route so both accept exactly the same fields.
export async function parseTxnUpdates(
  body: any,
  tenantId: string,
): Promise<{ updates: Record<string, unknown>; categoryChanged: boolean } | { error: string }> {
  const updates: Record<string, unknown> = {};
  let categoryChanged = false;

  if (body.category !== undefined) {
    // Category ids only. Disabled targets are rejected: pickers hide them,
    // so only stale clients send one.
    if (typeof body.category !== "string" || !UUID_RE.test(body.category)) {
      return { error: "Invalid category" };
    }
    const taxonomy = await loadTaxonomy(tenantId);
    const target = taxonomy.find((t) => t.id === body.category);
    if (!target) return { error: "Invalid category" };
    if (target.disabledAt) return { error: "Category is disabled" };
    Object.assign(updates, categoryUpdates(target.id));
    categoryChanged = true;
  }
  if (body.merchantName === null) {
    // Drops a rename, back to the bank's own description.
    updates.merchantName = null;
    updates.merchantEditedAt = null;
  } else if (body.merchantName !== undefined) {
    if (typeof body.merchantName !== 'string') return { error: "merchantName must be a string" };
    const m = body.merchantName.trim();
    if (!m || m.length > 255) return { error: "merchantName must be 1-255 characters" };
    updates.merchantName = m;
    updates.merchantEditedAt = new Date();
  }
  if (body.notes !== undefined) {
    if (typeof body.notes !== 'string') return { error: "notes must be a string" };
    const n = body.notes;
    if (n.length > 2000) return { error: "notes must be at most 2000 characters" };
    updates.notes = n.trim() === "" ? null : n;
  }
  if (body.excluded !== undefined) {
    if (typeof body.excluded !== 'boolean') return { error: "excluded must be a boolean" };
    updates.excludedAt = body.excluded ? new Date() : null;
  }
  return { updates, categoryChanged };
}

/**
 * Write parsed updates to these transactions of the tenant (the single-row and
 * the bulk route's writer). Every id must be the tenant's, or nothing is
 * written. A recategorized transfer frees its partner; a partner that is
 * itself in `ids` was just updated.
 */
export async function applyTxnUpdates(
  tenantId: string,
  ids: string[],
  updates: Record<string, unknown>,
  categoryChanged: boolean,
): Promise<{ updated: number } | { error: "Transaction not found" }> {
  const existing = await db.select({ id: transactions.id, linkedTransactionId: transactions.linkedTransactionId })
    .from(transactions)
    .where(and(eq(transactions.tenantId, tenantId), inArray(transactions.id, ids)));
  if (existing.length !== new Set(ids).size) return { error: "Transaction not found" };

  await db.transaction(async (tx) => {
    await tx.update(transactions)
      .set(updates as any)
      .where(and(eq(transactions.tenantId, tenantId), inArray(transactions.id, ids)));

    // Unlink the partner of a transfer pair only when category changed.
    // The partner keeps category=transfer and re-enters the matcher pool.
    const partners = categoryChanged
      ? existing.map((t) => t.linkedTransactionId).filter((p): p is string => p != null && !ids.includes(p))
      : [];
    if (partners.length > 0) {
      await tx.update(transactions)
        .set({ linkedTransactionId: null })
        .where(and(eq(transactions.tenantId, tenantId), inArray(transactions.id, partners)));
    }
  });

  return { updated: existing.length };
}
