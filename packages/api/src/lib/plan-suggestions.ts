import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { and, eq, inArray, sql, accounts, categories, categoryGroups, categoryRules, planSuggestions, planSuggestionItems, planObservations, transactions } from '@lasagna/core';
import { db, inTransaction } from './db.js';
import { editFor, type EditEntity, type EditSurface } from './edits/registry.js';
import { REF_RE, type RefEntity, type RunState } from './plan-agent-refs.js';
import { txnFilterConditions, type TxnFilter } from './txn-filter.js';
import { sentenceCount } from './sentences.js';
import { textViolations } from '../services/strategy-section.js';
import { kindOf } from './suggestion-kinds.js';
import { effectiveHoldingClasses } from './edits/holdings.js';

/**
 * The plan writer agent's suggestions and observations (spec §5).
 *
 * A suggestion is a field-level edit over a field the user can already edit:
 * the registry (lib/edits/registry.ts) is the whitelist, and its parse, read
 * and apply are the edit routes' own code. Code checks every one (§5.3) and
 * drops what fails, with the reason logged. Each row it touches is one item,
 * decided alone. An observation is what no field holds, logged by type.
 *
 * Items: pending (shown, and in "apply, then tell" counted in the plan),
 * approved (written to the data, undoable for 7 days), dismissed (remembered:
 * not proposed again while the field still holds the value it held then),
 * stale (the field moved underneath, never shown).
 */

export const OBSERVATION_TYPES = [
  'one-time-spending', 'one-time-income', 'rent-deposit', 'set-aside', 'not-their-account',
  'wrong-account-type', 'ended-bill', 'missing-income', 'other',
] as const;
export type ObservationType = (typeof OBSERVATION_TYPES)[number];

export const MAX_SUGGESTIONS = 10;
export const MAX_ROWS = 500;
export const MAX_OBSERVATIONS = 5;
export const UNDO_DAYS = 7;

export type ItemStatus = 'pending' | 'approved' | 'dismissed' | 'stale';

// ── The answer's extra fields, as the model writes them ─────────────────────

const rawSuggestion = z.object({
  entity: z.string(),
  field: z.string(),
  ref: z.string().optional(),
  filter: z.object({ category: z.string().optional(), account: z.string().optional(), merchant: z.string().optional() }).optional(),
  count: z.number().int().optional(),
  value: z.unknown(),
  reason: z.string(),
  evidence: z.array(z.string()).optional(),
  /** How sure the model is, 0 to 1 (the suggestions job). */
  confidence: z.number().min(0).max(1).optional(),
  /** A bulk { merchant } category change: also offer a rule for the merchant. */
  rule: z.boolean().optional(),
});
const rawObservation = z.object({ type: z.string(), text: z.string(), refs: z.array(z.string()).optional() });

/** The suggestions and observations in the answer text (the v3 reader keeps only the plan's own fields). */
export function readExtras(text: string): { suggestions: unknown[]; observations: unknown[] } {
  const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
  try {
    const raw = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1)) as { suggestions?: unknown; observations?: unknown };
    return {
      suggestions: Array.isArray(raw.suggestions) ? raw.suggestions : [],
      observations: Array.isArray(raw.observations) ? raw.observations : [],
    };
  } catch {
    return { suggestions: [], observations: [] };
  }
}

/** The kinds of ref the subject of a suggestion on each entity may be. */
const SUBJECT_KINDS: Record<EditEntity, RefEntity[]> = {
  holding: ['holding'],
  transaction: ['transaction'],
  account: ['account'],
  debt: ['account'],
  property: ['account'],
  category: ['category'],
  category_group: ['category_group'],
  goal: ['goal'],
  profile: [],
};
const BARE_REF = /^(?:cg|t|c|a|g|s|h)\d+$/;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const BANNED_PUNCTUATION = /[—–·;]/;

/** What is wrong with a reason or a note the household will read, or null. One sentence for a reason, two for a note. */
export function textProblem(text: string, grounding: ReadonlySet<number>, maxSentences: number): string | null {
  const t = text.trim();
  if (!t) return 'it is empty';
  if (sentenceCount(t) > maxSentences) return `it has ${sentenceCount(t)} sentences, at most ${maxSentences}`;
  if (BANNED_PUNCTUATION.test(t)) return 'it uses a dash, a middot or a semicolon';
  if (REF_RE.test(t) || UUID_RE.test(t)) return 'it names a ref';
  const bad = textViolations(t, new Set(grounding));
  return bad.length > 0 ? `it states ${bad.join(', ')}, which no tool returned` : null;
}

export const dedupeKey = (entity: string, entityId: string, field: string, value: unknown) =>
  createHash('sha256').update(`${entity}|${entityId}|${field}|${JSON.stringify(value ?? null)}`).digest('hex');

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export interface ResolvedSuggestion {
  entity: EditEntity;
  field: string;
  /** Ids resolved, normalized by the field's parser. */
  value: unknown;
  /** The bulk form's filter, with ids. Null for one row. */
  bulkFilter: { categoryIds?: string[]; accountIds?: string[]; merchants?: string[] } | null;
  /** As the model wrote it (alias form). The caller descrubs it before storing. */
  reason: string;
  evidence: Array<{ entity: RefEntity; id: string }>;
  /** The rows it changes, with each one's value now. */
  rows: Array<{ id: string; oldValue: unknown }>;
  /** The model's confidence, 0 to 1, or null. */
  confidence?: number | null;
  /** The rule offered with a bulk merchant category change. */
  rule?: { merchantContains: string; setCategoryId: string } | null;
}

export interface ResolvedObservation {
  type: ObservationType;
  text: string;
  refs: Array<{ entity: RefEntity; id: string }>;
}

/** Every one of these accounts is a card the card check reads as paid in full. */
async function allPayInFull(tenantId: string, ids: readonly string[]): Promise<boolean> {
  const rows = await db.select({ carryStatus: accounts.carryStatus }).from(accounts).where(and(eq(accounts.tenantId, tenantId), inArray(accounts.id, [...ids])));
  return rows.length === ids.length && rows.every((r) => r.carryStatus === 'pays-in-full');
}

/** Of these transactions, the ones whose category the household set: by hand (manual) or by their own rule. */
async function userSetTransactions(tenantId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.tenantId, tenantId), inArray(transactions.id, [...ids]), inArray(transactions.categorySource, ['manual', 'rule'])));
  return new Set(rows.map((r) => r.id));
}

/** Dismissed items of these keys whose field still holds the value it held when dismissed: those rows are never proposed again. */
async function dismissedHolding(tenantId: string, keys: Map<string, unknown>): Promise<Set<string>> {
  if (keys.size === 0) return new Set();
  const rows = await db
    .select({ key: planSuggestionItems.dedupeKey, oldValue: planSuggestionItems.oldValue })
    .from(planSuggestionItems)
    .where(and(eq(planSuggestionItems.tenantId, tenantId), eq(planSuggestionItems.status, 'dismissed'), inArray(planSuggestionItems.dedupeKey, [...keys.keys()])));
  return new Set(rows.filter((r) => same(r.oldValue, keys.get(r.key))).map((r) => r.key));
}

/**
 * The model's suggestions that pass every check (spec §5.3), resolved to ids,
 * and why each other one was dropped. `ownerUserId` is the user a profile
 * suggestion is for. `grounding` the figures a reason may state.
 */
export async function validateSuggestions(
  tenantId: string,
  ownerUserId: string,
  raw: readonly unknown[],
  run: RunState,
  grounding: ReadonlySet<number>,
): Promise<{ accepted: ResolvedSuggestion[]; dropped: string[] }> {
  const accepted: ResolvedSuggestion[] = [];
  const dropped: string[] = [];
  let rowsSoFar = 0;
  for (const [n, item] of raw.entries()) {
    const label = `suggestion ${n + 1}`;
    const drop = (why: string) => dropped.push(`${label} was not used: ${why}.`);
    if (accepted.length >= MAX_SUGGESTIONS) {
      drop(`at most ${MAX_SUGGESTIONS} suggestions a write`);
      continue;
    }
    const parsed = rawSuggestion.safeParse(item);
    if (!parsed.success) {
      drop('it is not in the suggestion shape');
      continue;
    }
    const s = parsed.data;
    // "account.propertyAccountId" as the field of an account: the field list's own spelling.
    if (s.field.startsWith(`${s.entity}.`)) s.field = s.field.slice(s.entity.length + 1);
    const edit = editFor(s.entity, s.field);
    if (!edit) {
      drop(`${s.entity}.${s.field} is not a field a suggestion may change`);
      continue;
    }
    const reasonProblem = textProblem(s.reason, grounding, 1);
    if (reasonProblem) {
      drop(`its reason ${reasonProblem}`);
      continue;
    }
    // Evidence is what the model cites, kept where it names a row of this run. A name in place of a ref costs the suggestion nothing.
    const evidence: ResolvedSuggestion['evidence'] = (s.evidence ?? []).flatMap((ref) => {
      const hit = run.resolve(ref);
      return hit ? [hit] : [];
    });
    // The value: a ref where it names a row.
    let value: unknown = s.value;
    if (typeof value === 'string' && BARE_REF.test(value)) {
      const hit = run.resolve(value);
      if (!hit) {
        drop(`its value ${value} is not a ref from this write`);
        continue;
      }
      value = hit.id;
    }
    // The rows it changes.
    let ids: string[];
    let bulkFilter: ResolvedSuggestion['bulkFilter'] = null;
    if (edit.entity === 'profile') {
      ids = [ownerUserId];
    } else if (s.filter) {
      if (edit.entity !== 'transaction') {
        drop('only transactions take the bulk form');
        continue;
      }
      const categoryId = s.filter.category ? run.resolveAs(s.filter.category, ['category']) : undefined;
      const accountId = s.filter.account ? run.resolveAs(s.filter.account, ['account']) : undefined;
      if (categoryId === null || accountId === null) {
        drop('its filter names a ref from no tool');
        continue;
      }
      bulkFilter = {
        ...(categoryId ? { categoryIds: [categoryId] } : {}),
        ...(accountId ? { accountIds: [accountId] } : {}),
        ...(s.filter.merchant ? { merchants: [s.filter.merchant] } : {}),
      };
      if (Object.keys(bulkFilter).length === 0) {
        drop('its filter matches every transaction');
        continue;
      }
      const conds = await txnFilterConditions(tenantId, bulkFilter as TxnFilter);
      const matched = await db.select({ id: transactions.id }).from(transactions).where(and(...conds)).limit(MAX_ROWS + 1);
      if (matched.length > MAX_ROWS) {
        drop(`its filter matches more than ${MAX_ROWS} transactions`);
        continue;
      }
      ids = matched.map((m) => m.id);
      // A category change is counted over the rows it may change (user-set ones left out, below).
      const counted = edit.field === 'category' ? ids.length - (await userSetTransactions(tenantId, ids)).size : ids.length;
      if (s.count !== counted) {
        drop(`its filter matches ${counted} transactions, not ${s.count ?? 'the count given'}`);
        continue;
      }
    } else {
      const id = s.ref ? run.resolveAs(s.ref, SUBJECT_KINDS[edit.entity]) : null;
      if (!id) {
        drop(`its ref ${s.ref ?? '(none)'} is not a ${edit.entity} ref from this write`);
        continue;
      }
      ids = [id];
    }
    // A category the household set (by hand or by their own rule) is theirs: never suggested over.
    if (edit.entity === 'transaction' && edit.field === 'category') {
      const own = await userSetTransactions(tenantId, ids);
      if (own.size > 0) {
        if (!s.filter) {
          drop('the household set this category themselves');
          continue;
        }
        ids = ids.filter((id) => !own.has(id));
        if (s.count !== ids.length) {
          drop(`its filter changes ${ids.length} transactions (the household set ${own.size} themselves), not ${s.count ?? 'the count given'}`);
          continue;
        }
        if (ids.length === 0) {
          drop('the household set every one of these categories themselves');
          continue;
        }
      }
    }
    const checked = await edit.parse(tenantId, value, ids);
    if ('error' in checked) {
      drop(`the edit would be refused: ${checked.error}`);
      continue;
    }
    value = checked.ok;
    const current = await edit.read(tenantId, ids);
    let changing = ids.filter((id) => current.has(id) && !same(current.get(id), value));
    // A position already counted in that class (by the ticker list or a lookup) needs nothing set.
    if (edit.entity === 'holding' && value != null) {
      const shown = await effectiveHoldingClasses(tenantId, changing);
      changing = changing.filter((id) => shown.get(id) !== value);
    }
    if (changing.length === 0) {
      drop('it changes nothing, the field already holds that value');
      continue;
    }
    // The card check's own answer already takes the card off the payoff plan: the flag would change nothing.
    if (edit.entity === 'account' && edit.field === 'paidInFullMonthly' && value === true && (await allPayInFull(tenantId, changing))) {
      drop('it changes nothing, the card check already reads this card as paid in full');
      continue;
    }
    const keys = new Map(changing.map((id) => [dedupeKey(edit.entity, id, edit.field, value), current.get(id)]));
    const blocked = await dismissedHolding(tenantId, keys);
    const rows = changing.filter((id) => !blocked.has(dedupeKey(edit.entity, id, edit.field, value))).map((id) => ({ id, oldValue: current.get(id) ?? null }));
    if (rows.length === 0) {
      drop('the household said no to it, and nothing has changed since');
      continue;
    }
    if (rowsSoFar + rows.length > MAX_ROWS) {
      drop(`at most ${MAX_ROWS} rows a write`);
      continue;
    }
    rowsSoFar += rows.length;
    const rule = s.rule && edit.entity === 'transaction' && edit.field === 'category' && s.filter?.merchant && typeof value === 'string'
      ? { merchantContains: s.filter.merchant, setCategoryId: value }
      : null;
    accepted.push({ entity: edit.entity, field: edit.field, value, bulkFilter, reason: s.reason.trim(), evidence, rows, confidence: s.confidence ?? null, rule });
  }
  return { accepted, dropped };
}

/** The model's observations that pass (type, text gates, refs), at most 5, and why each other one was dropped. */
export function validateObservations(raw: readonly unknown[], run: RunState, grounding: ReadonlySet<number>): { accepted: ResolvedObservation[]; dropped: string[] } {
  const accepted: ResolvedObservation[] = [];
  const dropped: string[] = [];
  for (const [n, item] of raw.entries()) {
    const drop = (why: string) => dropped.push(`observation ${n + 1} was not used: ${why}.`);
    if (accepted.length >= MAX_OBSERVATIONS) {
      drop(`at most ${MAX_OBSERVATIONS} observations a write`);
      continue;
    }
    const parsed = rawObservation.safeParse(item);
    if (!parsed.success) {
      drop('it is not in the observation shape');
      continue;
    }
    const o = parsed.data;
    if (!(OBSERVATION_TYPES as readonly string[]).includes(o.type)) {
      drop(`${o.type} is not an observation type`);
      continue;
    }
    const problem = textProblem(o.text, grounding, 2);
    if (problem) {
      drop(`its text ${problem}`);
      continue;
    }
    const refs: ResolvedObservation['refs'] = [];
    const unknown = (o.refs ?? []).find((ref) => {
      const hit = run.resolve(ref);
      if (hit) refs.push(hit);
      return !hit;
    });
    if (unknown) {
      drop(`its ref ${unknown} is not from this write`);
      continue;
    }
    accepted.push({ type: o.type as ObservationType, text: o.text.trim(), refs });
  }
  return { accepted, dropped };
}

// ── Storage ──────────────────────────────────────────────────────────────────

/**
 * Store the accepted suggestions, one item per row. An item already pending
 * or approved is kept as it is. A dismissed or stale one whose key comes back
 * (only possible once the field moved, validateSuggestions checks it) is
 * replaced. Returns the ids of the pending items these suggestions stand for.
 */
export async function storeSuggestions(
  tenantId: string,
  accepted: readonly ResolvedSuggestion[],
  source: { planId: string | null; version: number | null; from?: 'plan' | 'job' } = { planId: null, version: null },
): Promise<string[]> {
  if (accepted.length === 0) return [];
  const transferCats = await transferCategoryIds(tenantId);
  return inTransaction(async () => {
    const pendingIds: string[] = [];
    for (const s of accepted) {
      const [row] = await db
        .insert(planSuggestions)
        .values({
          tenantId, entity: s.entity, field: s.field, newValue: s.value as never, bulkFilter: s.bulkFilter as never, reason: s.reason, evidence: s.evidence as never,
          sourcePlanId: source.planId, sourceVersion: source.version, source: source.from ?? 'plan',
          kind: kindOf(s.entity, s.field, s.value, (id) => transferCats.has(id)), confidence: s.confidence ?? null, rule: (s.rule ?? null) as never,
        })
        .returning({ id: planSuggestions.id });
      let added = 0;
      for (const r of s.rows) {
        const key = dedupeKey(s.entity, r.id, s.field, s.value);
        const [existing] = await db.select().from(planSuggestionItems).where(and(eq(planSuggestionItems.tenantId, tenantId), eq(planSuggestionItems.dedupeKey, key)));
        if (!existing) {
          const [item] = await db
            .insert(planSuggestionItems)
            .values({ suggestionId: row!.id, tenantId, entityId: r.id, oldValue: r.oldValue as never, status: 'pending', dedupeKey: key })
            .returning({ id: planSuggestionItems.id });
          pendingIds.push(item!.id);
          added++;
        } else if (existing.status === 'pending') {
          pendingIds.push(existing.id);
        } else if (existing.status === 'dismissed' || existing.status === 'stale') {
          await db
            .update(planSuggestionItems)
            .set({ suggestionId: row!.id, oldValue: r.oldValue as never, status: 'pending', decidedAt: null, decidedBy: null, decidedVia: null })
            .where(eq(planSuggestionItems.id, existing.id));
          pendingIds.push(existing.id);
          added++;
        }
      }
      // Every row already pending under an older suggestion: this one adds nothing.
      if (added === 0) await db.delete(planSuggestions).where(eq(planSuggestions.id, row!.id));
    }
    return pendingIds;
  });
}

/** The tenant's categories in a transfer group (a recategorize into one is a transfer). */
async function transferCategoryIds(tenantId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: categories.id })
    .from(categories)
    .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(and(eq(categories.tenantId, tenantId), eq(categoryGroups.type, 'transfer')));
  return new Set(rows.map((r) => r.id));
}

/** Log the observations for a plan version. */
export async function storeObservations(tenantId: string, observations: readonly ResolvedObservation[], plan: { planId: string | null; version: number | null; ids?: string[] }): Promise<void> {
  if (observations.length === 0) return;
  await db.insert(planObservations).values(
    observations.map((o, i) => ({ id: plan.ids?.[i] ?? randomUUID(), tenantId, type: o.type, text: o.text, refs: o.refs as never, planId: plan.planId, version: plan.version })),
  );
}

// ── Reading items back ───────────────────────────────────────────────────────

export interface SuggestionItem {
  id: string;
  suggestionId: string;
  entity: EditEntity;
  field: string;
  surface: EditSurface;
  entityId: string;
  oldValue: unknown;
  newValue: unknown;
  reason: string;
  status: ItemStatus;
  decidedAt: Date | null;
  decidedBy: string | null;
  createdAt: Date;
  /** How many items the suggestion has, this one included. */
  siblings: number;
  kind: string | null;
  confidence: number | null;
  source: string;
  /** The rule offered with a bulk merchant change, and the rule "Approve all" made from it, if it made one. */
  rule: { merchantContains: string; setCategoryId: string; createdRuleId?: string } | null;
  decidedVia: string | null;
}

async function itemsWhere(tenantId: string, where: ReturnType<typeof and>): Promise<SuggestionItem[]> {
  const rows = await db
    .select({
      id: planSuggestionItems.id,
      suggestionId: planSuggestionItems.suggestionId,
      entityId: planSuggestionItems.entityId,
      oldValue: planSuggestionItems.oldValue,
      status: planSuggestionItems.status,
      decidedAt: planSuggestionItems.decidedAt,
      decidedBy: planSuggestionItems.decidedBy,
      entity: planSuggestions.entity,
      field: planSuggestions.field,
      newValue: planSuggestions.newValue,
      reason: planSuggestions.reason,
      createdAt: planSuggestions.createdAt,
      kind: planSuggestions.kind,
      confidence: planSuggestions.confidence,
      source: planSuggestions.source,
      rule: planSuggestions.rule,
      decidedVia: planSuggestionItems.decidedVia,
      siblings: sql<number>`(select count(*)::int from plan_suggestion_items s where s.suggestion_id = ${planSuggestionItems.suggestionId})`,
    })
    .from(planSuggestionItems)
    .innerJoin(planSuggestions, eq(planSuggestionItems.suggestionId, planSuggestions.id))
    .where(and(eq(planSuggestionItems.tenantId, tenantId), where))
    // One order for every list (Actions, Assumptions, pages), whatever has been decided, so a line never jumps.
    .orderBy(planSuggestions.createdAt, planSuggestionItems.suggestionId, planSuggestionItems.entityId);
  return rows.flatMap((r) => {
    const edit = editFor(r.entity, r.field);
    return edit ? [{ ...r, rule: (r.rule ?? null) as SuggestionItem['rule'], entity: edit.entity, surface: edit.surface, status: r.status as ItemStatus }] : [];
  });
}

/**
 * The pending items, re-validated (§5.4): one whose field no longer holds its
 * old value (the user edited it, sync moved it), whose row is gone, or whose
 * new value the field's parser now refuses turns stale and is left out.
 */
export async function listPending(tenantId: string): Promise<SuggestionItem[]> {
  const items = await itemsWhere(tenantId, eq(planSuggestionItems.status, 'pending'));
  const groups = new Map<string, SuggestionItem[]>();
  for (const it of items) groups.set(`${it.entity}.${it.field}`, [...(groups.get(`${it.entity}.${it.field}`) ?? []), it]);
  const live: SuggestionItem[] = [];
  const stale: string[] = [];
  for (const group of groups.values()) {
    const edit = editFor(group[0]!.entity, group[0]!.field)!;
    const current = await edit.read(tenantId, group.map((g) => g.entityId));
    // The parser once per new value (a bulk suggestion is hundreds of rows with one value).
    const refused = new Set<string>();
    for (const value of new Set(group.map((g) => JSON.stringify(g.newValue ?? null)))) {
      const rows = group.filter((g) => JSON.stringify(g.newValue ?? null) === value && current.has(g.entityId));
      if (rows.length > 0 && 'error' in (await edit.parse(tenantId, rows[0]!.newValue, rows.map((r) => r.entityId)))) refused.add(value);
    }
    for (const it of group) {
      const ok = current.has(it.entityId) && same(current.get(it.entityId), it.oldValue) && !refused.has(JSON.stringify(it.newValue ?? null));
      if (ok) live.push(it);
      else stale.push(it.id);
    }
  }
  if (stale.length > 0) {
    await db.update(planSuggestionItems).set({ status: 'stale' }).where(and(eq(planSuggestionItems.tenantId, tenantId), inArray(planSuggestionItems.id, stale)));
  }
  const order = new Map(items.map((it, k) => [it.id, k]));
  return live.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

/** Every item proposed since `since`, in any status (the plan's Assumptions shows what became of the ones it used). */
export async function recentItems(tenantId: string, since: Date): Promise<SuggestionItem[]> {
  return itemsWhere(tenantId, sql`${planSuggestions.createdAt} >= ${since.toISOString()}::timestamptz`);
}

/** Items answered since `since` (approved or dismissed), newest answer first: the central page's History. */
export async function decidedSince(tenantId: string, since: Date): Promise<SuggestionItem[]> {
  const items = await itemsWhere(tenantId, sql`${planSuggestionItems.status} in ('approved', 'dismissed') and ${planSuggestionItems.decidedAt} >= ${since.toISOString()}::timestamptz`);
  return items.sort((a, b) => (b.decidedAt?.getTime() ?? 0) - (a.decidedAt?.getTime() ?? 0));
}

/** These items in any status. */
export async function readItems(tenantId: string, ids: readonly string[]): Promise<SuggestionItem[]> {
  if (ids.length === 0) return [];
  return itemsWhere(tenantId, inArray(planSuggestionItems.id, [...ids]));
}

// ── Yes, No and Undo (§5.6) ──────────────────────────────────────────────────

export type DecideResult = { decided: string[]; stale: string[]; forbidden: string[]; missing: string[] };

/** Whether this user may decide this item: anyone the edit route lets make the same edit (owner decision 3). The profile route writes the caller's own profile only. */
const mayDecide = (it: SuggestionItem, userId: string | null) => it.entity !== 'profile' || it.entityId === userId;

/**
 * One answer for these items, through each field's edit code. `userId` null
 * with `via` 'auto' is the app applying on its own (lib/suggestion-kinds.ts,
 * not on yet): the same writes, recorded as decided_via 'auto'.
 */
async function decide(tenantId: string, userId: string | null, itemIds: readonly string[], action: 'approve' | 'dismiss', via: 'user' | 'auto' = 'user'): Promise<DecideResult> {
  return inTransaction(async () => {
    const items = await readItems(tenantId, itemIds);
    // An item already decided, or another tenant's, counts as missing.
    const pending = items.filter((i) => i.status === 'pending');
    const out: DecideResult = { decided: [], stale: [], forbidden: [], missing: itemIds.filter((id) => !pending.some((i) => i.id === id)) };
    const allowed = pending.filter((i) => mayDecide(i, userId));
    out.forbidden.push(...pending.filter((i) => !mayDecide(i, userId)).map((i) => i.id));
    // Grouped by suggestion: one edit for all its rows.
    const bySuggestion = new Map<string, SuggestionItem[]>();
    for (const it of allowed) bySuggestion.set(it.suggestionId, [...(bySuggestion.get(it.suggestionId) ?? []), it]);
    for (const group of bySuggestion.values()) {
      const edit = editFor(group[0]!.entity, group[0]!.field)!;
      const current = await edit.read(tenantId, group.map((g) => g.entityId));
      const live = group.filter((g) => current.has(g.entityId) && same(current.get(g.entityId), g.oldValue));
      const gone = group.filter((g) => !live.includes(g));
      if (gone.length > 0) {
        out.stale.push(...gone.map((g) => g.id));
        await db.update(planSuggestionItems).set({ status: 'stale' }).where(inArray(planSuggestionItems.id, gone.map((g) => g.id)));
      }
      if (live.length === 0) continue;
      if (action === 'approve') await edit.apply(tenantId, live.map((g) => g.entityId), group[0]!.newValue);
      await db
        .update(planSuggestionItems)
        .set({ status: action === 'approve' ? 'approved' : 'dismissed', decidedAt: new Date(), decidedBy: userId, decidedVia: via })
        .where(inArray(planSuggestionItems.id, live.map((g) => g.id)));
      out.decided.push(...live.map((g) => g.id));
    }
    return out;
  });
}

/** Yes: write each item through its field's edit code, in one transaction. */
export const approveItems = (tenantId: string, userId: string, itemIds: readonly string[]) => decide(tenantId, userId, itemIds, 'approve');
/** No: remembered, and nothing in the data changes. */
export const dismissItems = (tenantId: string, userId: string, itemIds: readonly string[]) => decide(tenantId, userId, itemIds, 'dismiss');
/** The app's own Yes (auto-apply, designed and unused): the same writes as approveItems, decided by no one, via 'auto'. */
export const autoApplyItems = (tenantId: string, itemIds: readonly string[]) => decide(tenantId, null, itemIds, 'approve', 'auto');

/** The pending item ids of one suggestion (the bulk "Approve all"). */
export async function pendingIdsOf(tenantId: string, suggestionId: string): Promise<string[]> {
  const rows = await db
    .select({ id: planSuggestionItems.id })
    .from(planSuggestionItems)
    .where(and(eq(planSuggestionItems.tenantId, tenantId), eq(planSuggestionItems.suggestionId, suggestionId), eq(planSuggestionItems.status, 'pending')));
  return rows.map((r) => r.id);
}

export type UndoResult = 'undone' | 'missing' | 'forbidden' | 'expired' | 'changed';

/**
 * Undo within 7 days: an approved item writes its old value back, only while
 * the field still holds the new one ("changed" otherwise), and goes back to
 * pending. A dismissed item goes back to pending.
 */
export async function undoItem(tenantId: string, userId: string, itemId: string, now: Date = new Date()): Promise<UndoResult> {
  return inTransaction(async () => {
    const [it] = await readItems(tenantId, [itemId]);
    if (!it || (it.status !== 'approved' && it.status !== 'dismissed')) return 'missing';
    if (!mayDecide(it, userId)) return 'forbidden';
    if (!it.decidedAt || now.getTime() - it.decidedAt.getTime() > UNDO_DAYS * 24 * 60 * 60 * 1000) return 'expired';
    if (it.status === 'approved') {
      const edit = editFor(it.entity, it.field)!;
      const current = await edit.read(tenantId, [it.entityId]);
      if (!same(current.get(it.entityId), it.newValue)) return 'changed';
      await edit.apply(tenantId, [it.entityId], it.oldValue);
      // The rule "Approve all" made goes with the approval: undone, future payments are no longer filed by it.
      if (it.rule?.createdRuleId) {
        await db.delete(categoryRules).where(and(eq(categoryRules.id, it.rule.createdRuleId), eq(categoryRules.tenantId, tenantId)));
        const { createdRuleId: _gone, ...offer } = it.rule;
        await db.update(planSuggestions).set({ rule: offer as never }).where(eq(planSuggestions.id, it.suggestionId));
      }
    }
    await db.update(planSuggestionItems).set({ status: 'pending', decidedAt: now, decidedBy: userId, decidedVia: null }).where(eq(planSuggestionItems.id, it.id));
    return 'undone';
  });
}

// ── What the plan used (§5.5, decision 4) ────────────────────────────────────

export type SuggestionsMode = 'apply-then-tell' | 'ask-first';

/**
 * Whether a decision since the plan was written changes its basis, so the
 * plan is due. "Apply, then tell": an item it used is no longer pending or
 * approved (a No), or an item it did not use was decided since and is now
 * counted (an Undo of a No). "Ask first": an item was approved since (Yes).
 */
export function basisChangedFor(
  used: readonly string[],
  items: ReadonlyArray<Pick<SuggestionItem, 'id' | 'status' | 'decidedAt'>>,
  writtenAt: Date,
  mode: SuggestionsMode,
): boolean {
  const usedSet = new Set(used);
  const since = (i: Pick<SuggestionItem, 'decidedAt'>) => i.decidedAt != null && i.decidedAt.getTime() > writtenAt.getTime();
  if (mode === 'ask-first') return items.some((i) => i.status === 'approved' && since(i));
  const counted = (i: Pick<SuggestionItem, 'status'>) => i.status === 'pending' || i.status === 'approved';
  for (const id of usedSet) {
    const it = items.find((i) => i.id === id);
    if (!it || !counted(it)) return true;
  }
  return items.some((i) => !usedSet.has(i.id) && counted(i) && since(i));
}

/** The items `basisChangedFor` needs: the ones the plan used and every one decided since it was written. */
export async function itemsForBasisCheck(tenantId: string, used: readonly string[], writtenAt: Date): Promise<SuggestionItem[]> {
  return itemsWhere(
    tenantId,
    used.length > 0
      ? sql`(${inArray(planSuggestionItems.id, [...used])} or ${planSuggestionItems.decidedAt} > ${writtenAt.toISOString()}::timestamptz)`
      : sql`${planSuggestionItems.decidedAt} > ${writtenAt.toISOString()}::timestamptz`,
  );
}
