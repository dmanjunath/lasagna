import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthEnv } from '../middleware/auth.js';
import {
  MAX_ROWS, UNDO_DAYS, approveItems, decidedSince, dismissItems, listPending, pendingIdsOf, undoItem, type DecideResult, type SuggestionItem,
} from '../lib/plan-suggestions.js';
import { ruleAfterApproveAll } from '../lib/suggestion-rules.js';
import { and, eq, inArray, categories } from '@lasagna/core';
import { db } from '../lib/db.js';
import { describeItems } from '../lib/suggestion-display.js';
import { suggestionsMode } from '../lib/plan-overlay.js';
import type { EditSurface } from '../lib/edits/registry.js';

/**
 * The plan writer's suggestions (spec §7.1), one API and one state for every
 * page: the plan, Transactions, Accounts, the Actions row. Reads never call a
 * model, and a pending item whose field moved underneath is left out
 * (lib/plan-suggestions.ts listPending). Yes, No and Undo go through the
 * fields' own edit code, decided by anyone the edit route lets make the edit.
 */
export const suggestionRoutes = new Hono<AuthEnv>();

const SURFACES = ['transactions', 'accounts', 'categories', 'goals', 'profile', 'portfolio'] as const satisfies readonly EditSurface[];
const DAY_MS = 24 * 60 * 60 * 1000;
/** How far back History reaches. Undo stays open for UNDO_DAYS of it. */
const HISTORY_DAYS = 30;

/** A pending item as a page shows it. */
export async function itemViews(tenantId: string, items: readonly SuggestionItem[], now: Date = new Date()) {
  const display = await describeItems(tenantId, items);
  const ruleCats = [...new Set(items.flatMap((i) => (i.rule ? [i.rule.setCategoryId] : [])))];
  const catNames = ruleCats.length
    ? new Map((await db.select({ id: categories.id, name: categories.name }).from(categories).where(and(eq(categories.tenantId, tenantId), inArray(categories.id, ruleCats)))).map((c) => [c.id, c.name]))
    : new Map<string, string>();
  return items.map((i) => ({
    kind: i.kind,
    confidence: i.confidence,
    // A bulk merchant change offers a rule, made by "Approve all".
    ruleOffer: i.rule ? { merchant: i.rule.merchantContains, category: catNames.get(i.rule.setCategoryId) ?? null } : null,
    ...(i.status !== 'pending' ? {
      status: i.status,
      decidedAt: i.decidedAt?.toISOString() ?? null,
      decidedVia: i.decidedVia,
      undoable: i.decidedAt != null && now.getTime() - i.decidedAt.getTime() <= UNDO_DAYS * DAY_MS,
    } : {}),
    id: i.id,
    suggestionId: i.suggestionId,
    entity: i.entity,
    field: i.field,
    surface: i.surface,
    entityId: i.entityId,
    reason: i.reason,
    siblings: i.siblings,
    ...display.get(i.id)!,
  }));
}

suggestionRoutes.get('/', async (c) => {
  const { tenantId } = c.get('session');
  const surface = c.req.query('surface');
  if (c.req.query('status') === 'history') {
    const now = new Date();
    const decided = await decidedSince(tenantId, new Date(now.getTime() - HISTORY_DAYS * DAY_MS));
    return c.json({ mode: suggestionsMode(), items: await itemViews(tenantId, decided, now) });
  }
  const items = await listPending(tenantId);
  const shown = surface && (SURFACES as readonly string[]).includes(surface) ? items.filter((i) => i.surface === surface) : items;
  return c.json({ mode: suggestionsMode(), items: await itemViews(tenantId, shown) });
});

suggestionRoutes.get('/summary', async (c) => {
  const { tenantId } = c.get('session');
  const items = await listPending(tenantId);
  // Rows (items) and suggestions, by page: every count a page shows says which one it counts (review 7g #3).
  const bySurface = Object.fromEntries(SURFACES.map((s) => [s, items.filter((i) => i.surface === s).length]));
  const suggestionsBySurface = Object.fromEntries(SURFACES.map((s) => [s, new Set(items.filter((i) => i.surface === s).map((i) => i.suggestionId)).size]));
  return c.json({ total: items.length, bySurface, suggestions: new Set(items.map((i) => i.suggestionId)).size, suggestionsBySurface });
});

/** One answer for a decision on one item: 404 when it is not there to decide, 403 when it is not theirs to, 409 when its field moved. */
function decided(c: { json: (body: unknown, status?: number) => Response }, r: DecideResult) {
  if (r.decided.length > 0) return c.json({ ok: true, ...r });
  if (r.forbidden.length > 0) return c.json({ error: 'Only the person whose profile it is can answer this one.' }, 403);
  if (r.stale.length > 0) return c.json({ error: 'This changed since it was suggested.' }, 409);
  return c.json({ error: 'Suggestion not found' }, 404);
}

suggestionRoutes.post('/items/:id/approve', async (c) => {
  const { tenantId, userId } = c.get('session');
  return decided(c, await approveItems(tenantId, userId, [c.req.param('id')]));
});

suggestionRoutes.post('/items/:id/dismiss', async (c) => {
  const { tenantId, userId } = c.get('session');
  return decided(c, await dismissItems(tenantId, userId, [c.req.param('id')]));
});

suggestionRoutes.post('/items/:id/undo', async (c) => {
  const { tenantId, userId } = c.get('session');
  const r = await undoItem(tenantId, userId, c.req.param('id'));
  if (r === 'undone') return c.json({ ok: true });
  if (r === 'forbidden') return c.json({ error: 'Only the person whose profile it is can answer this one.' }, 403);
  if (r === 'expired') return c.json({ error: 'Undo is only open for 7 days.' }, 409);
  if (r === 'changed') return c.json({ error: 'This changed since, so it cannot be undone.' }, 409);
  return c.json({ error: 'Suggestion not found' }, 404);
});

const bulkBody = z.object({
  action: z.enum(['approve', 'dismiss']),
  itemIds: z.array(z.string().uuid()).min(1).max(MAX_ROWS).optional(),
  suggestionId: z.string().uuid().optional(),
}).refine((b) => (b.itemIds ? 1 : 0) + (b.suggestionId ? 1 : 0) === 1, { message: 'Send itemIds or suggestionId' });

/** The chosen rows, or every pending row of one suggestion ("Approve all 6"). Returns the decided ids, for Undo. */
suggestionRoutes.post('/bulk', async (c) => {
  const { tenantId, userId } = c.get('session');
  const body = bulkBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Invalid request' }, 400);
  const ids = body.data.itemIds ?? (await pendingIdsOf(tenantId, body.data.suggestionId!)).slice(0, MAX_ROWS);
  if (ids.length === 0) return c.json({ error: 'Suggestion not found' }, 404);
  const r = body.data.action === 'approve' ? await approveItems(tenantId, userId, ids) : await dismissItems(tenantId, userId, ids);
  // "Approve all" on a merchant change also makes the rule it offered, so the next ones are filed the same way.
  const rule = body.data.action === 'approve' && body.data.suggestionId ? await ruleAfterApproveAll(tenantId, body.data.suggestionId, r.decided) : null;
  return c.json({ ok: r.decided.length > 0, ...r, ...(rule ? { rule } : {}) });
});

/** A row's pending suggestion as a list shows it, or nothing. */
export interface RowSuggestion {
  itemId: string;
  suggestionId: string;
  label: string;
  change: string;
  /** What Yes did, for the toast. */
  done: string;
  reason: string;
  /** How many rows the suggestion covers, this one included. */
  siblings: number;
}

/**
 * Each row of one page's kind with a pending suggestion (re-validated, so a
 * stale one is gone), by the row's id. One per row: the oldest.
 */
export async function rowSuggestions(tenantId: string, surface: EditSurface): Promise<Map<string, RowSuggestion>> {
  const items = (await listPending(tenantId)).filter((i) => i.surface === surface);
  const display = await describeItems(tenantId, items);
  const out = new Map<string, RowSuggestion>();
  for (const i of items) {
    if (out.has(i.entityId)) continue;
    const d = display.get(i.id)!;
    out.set(i.entityId, { itemId: i.id, suggestionId: i.suggestionId, label: d.label, change: d.change, done: d.done, reason: i.reason, siblings: i.siblings });
  }
  return out;
}
