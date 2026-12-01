import { and, eq, sql, categoryRules, planSuggestions } from '@lasagna/core';
import { db } from './db.js';
import { validateRule } from './category-rules.js';
import { loadTaxonomy } from './taxonomy.js';
import { pendingIdsOf, readItems } from './plan-suggestions.js';

/**
 * The rule a bulk merchant suggestion offers ("merchant contains X goes to
 * category Y"), made when the household approves the whole suggestion at once
 * ("Approve all N"). Checked by the rules route's own validateRule, placed
 * last in priority as POST /api/rules places a new rule, and never made twice.
 */
export async function createOfferedRule(tenantId: string, rule: { merchantContains: string; setCategoryId: string }): Promise<{ result: 'created'; id: string } | { result: 'exists' | 'refused' }> {
  const taxonomy = await loadTaxonomy(tenantId);
  const body = { merchantContains: rule.merchantContains, setCategory: rule.setCategoryId };
  if (validateRule(body, taxonomy)) return { result: 'refused' };
  const [same] = await db
    .select({ id: categoryRules.id })
    .from(categoryRules)
    .where(and(eq(categoryRules.tenantId, tenantId), sql`lower(${categoryRules.merchantContains}) = lower(${rule.merchantContains})`, eq(categoryRules.setCategoryId, rule.setCategoryId)));
  if (same) return { result: 'exists' };
  const [{ max }] = await db
    .select({ max: sql<number>`coalesce(max(${categoryRules.priority}), 0)::int` })
    .from(categoryRules)
    .where(eq(categoryRules.tenantId, tenantId));
  const [made] = await db.insert(categoryRules).values({ tenantId, priority: max + 1, merchantContains: rule.merchantContains, setCategoryId: rule.setCategoryId }).returning({ id: categoryRules.id });
  return { result: 'created', id: made!.id };
}

/**
 * After "Approve all": the suggestion's offered rule, once none of its items is
 * still pending and at least one was approved. A rule it made is recorded on
 * the suggestion, so an Undo of any of its rows takes the rule away again
 * (undoItem). A rule the household already had is never recorded, never removed.
 */
export async function ruleAfterApproveAll(tenantId: string, suggestionId: string, decidedIds: readonly string[]): Promise<'created' | 'exists' | 'refused' | null> {
  if (decidedIds.length === 0 || (await pendingIdsOf(tenantId, suggestionId)).length > 0) return null;
  const [item] = await readItems(tenantId, [decidedIds[0]!]);
  if (!item?.rule || item.suggestionId !== suggestionId || item.status !== 'approved') return null;
  const made = await createOfferedRule(tenantId, item.rule);
  if (made.result === 'created') {
    await db.update(planSuggestions).set({ rule: { ...item.rule, createdRuleId: made.id } as never }).where(and(eq(planSuggestions.id, suggestionId), eq(planSuggestions.tenantId, tenantId)));
  }
  return made.result;
}
