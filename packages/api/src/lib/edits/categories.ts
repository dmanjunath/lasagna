import { eq, and, categories, categoryGroups } from "@lasagna/core";
import { db } from "../db.js";
import { categoryPatchError, groupPatchError } from "../category-admin.js";

type Category = typeof categories.$inferSelect;
type CategoryGroup = typeof categoryGroups.$inferSelect;

/** The columns a category PATCH body writes on `cat` (the tenant's own), or the route's error. */
export async function parseCategoryPatch(
  tenantId: string,
  cat: Category,
  body: any,
): Promise<{ updates: Record<string, unknown> } | { error: string }> {
  const err = categoryPatchError(cat, body);
  if (err) return { error: err };

  const updates: Record<string, unknown> = {};
  if (body.name !== undefined) updates.name = (body.name as string).trim();
  if (body.emoji !== undefined) updates.emoji = body.emoji === "" || body.emoji === null ? null : String(body.emoji);
  if (body.disabled !== undefined) updates.disabledAt = body.disabled ? new Date() : null;
  if (body.groupId !== undefined) {
    const group = await db.query.categoryGroups.findFirst({
      where: and(eq(categoryGroups.id, String(body.groupId)), eq(categoryGroups.tenantId, tenantId)),
    }).catch(() => null);
    if (!group) return { error: "Unknown group" };
    updates.groupId = group.id;
  }
  return { updates };
}

/** Write parsed category updates. Returns the updated row. */
export async function applyCategoryPatch(tenantId: string, id: string, updates: Record<string, unknown>): Promise<Category> {
  const [row] = await db.update(categories)
    .set(updates as any)
    .where(and(eq(categories.id, id), eq(categories.tenantId, tenantId)))
    .returning();
  return row;
}

/** The columns a group PATCH body writes on `group`, or the route's error. */
export function parseGroupPatch(group: CategoryGroup, body: any): { updates: Record<string, unknown> } | { error: string } {
  const err = groupPatchError(group, body);
  if (err) return { error: err };

  const updates: Record<string, unknown> = {};
  if (body.name !== undefined) updates.name = (body.name as string).trim();
  if (body.type !== undefined) updates.type = body.type;
  return { updates };
}

/** Write parsed group updates. Returns the updated row. */
export async function applyGroupPatch(tenantId: string, id: string, updates: Record<string, unknown>): Promise<CategoryGroup> {
  const [row] = await db.update(categoryGroups)
    .set(updates as any)
    .where(and(eq(categoryGroups.id, id), eq(categoryGroups.tenantId, tenantId)))
    .returning();
  return row;
}
