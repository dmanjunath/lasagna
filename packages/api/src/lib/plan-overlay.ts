import { withRolledBack } from './db.js';
import { env } from './env.js';
import { editFor } from './edits/registry.js';
import { listPending, type ResolvedSuggestion, type SuggestionsMode } from './plan-suggestions.js';

/**
 * The plan's overlay (spec §6.1): the money basis read as if every pending
 * suggestion had been approved. Each item is applied through its field's own
 * edit code inside a transaction that is rolled back once the reads are done
 * (lib/db.ts withRolledBack), so a pending item behaves exactly as a Yes
 * would, and nothing outside the reads ever sees it.
 */

export interface OverlayItem {
  entity: string;
  field: string;
  entityId: string;
  newValue: unknown;
  /** The stored item, absent for one this write proposes. */
  id?: string;
}

export function suggestionsMode(): SuggestionsMode {
  return env.SUGGESTIONS_MODE;
}

/** The items the plan counts: every pending one in "apply, then tell", none in "ask first". */
export async function overlayItems(tenantId: string, mode: SuggestionsMode = suggestionsMode()): Promise<OverlayItem[]> {
  if (mode !== 'apply-then-tell') return [];
  return (await listPending(tenantId)).map((i) => ({ id: i.id, entity: i.entity, field: i.field, entityId: i.entityId, newValue: i.newValue }));
}

/** This write's accepted suggestions as overlay items. */
export function asOverlay(accepted: readonly ResolvedSuggestion[]): OverlayItem[] {
  return accepted.flatMap((s) => s.rows.map((r) => ({ entity: s.entity, field: s.field, entityId: r.id, newValue: s.value })));
}

/**
 * Run `fn` (reads only, never a model call) on the data with these items
 * applied. No items: `fn` runs on the data as it is. An item whose edit is
 * refused now (its row went away) is left out.
 */
export async function withOverlay<T>(tenantId: string, items: readonly OverlayItem[], fn: () => Promise<T>): Promise<T> {
  if (items.length === 0) return fn();
  return withRolledBack(async () => {
    const groups = new Map<string, OverlayItem[]>();
    for (const it of items) {
      const key = `${it.entity}.${it.field}|${JSON.stringify(it.newValue ?? null)}`;
      groups.set(key, [...(groups.get(key) ?? []), it]);
    }
    for (const group of groups.values()) {
      const edit = editFor(group[0]!.entity, group[0]!.field);
      if (!edit) continue;
      try {
        await edit.apply(tenantId, group.map((g) => g.entityId), group[0]!.newValue);
      } catch (e) {
        console.warn(`[plan-overlay] ${group[0]!.entity}.${group[0]!.field} left out for ${tenantId}:`, e instanceof Error ? e.message : e);
      }
    }
    return fn();
  });
}
