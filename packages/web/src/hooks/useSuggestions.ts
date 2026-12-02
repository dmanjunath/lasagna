import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { api } from '../lib/api';
import { useToast } from '../components/uikit';
import { useFeatureAccess } from '../lib/feature-access';
import {
  countBySurface,
  suggestionCount,
  decisionToast,
  ruleNote,
  undoToast,
  itemsSubject,
  type SuggestionItem,
  type SuggestionSurface,
  type SuggestionsMode,
} from '../lib/suggestions';

/**
 * One state for the plan writer's suggestions across every page (spec §7): a
 * Yes on Accounts clears the plan's guess line and the Actions row at once.
 * The list lives at module level; each hook instance subscribes to it and
 * reads it again on mount, so a page always opens on the current list.
 */
interface State {
  loaded: boolean;
  mode: SuggestionsMode;
  items: SuggestionItem[];
  /** Answers given this session, by item id, so a plan read before them still shows them. */
  decided: Record<string, 'approved' | 'dismissed'>;
  /** Item ids with a call in flight. */
  busy: ReadonlySet<string>;
}

const EMPTY: State = { loaded: false, mode: 'apply-then-tell', items: [], decided: {}, busy: new Set() };
let state: State = EMPTY;
const listeners = new Set<() => void>();
const decisionListeners = new Set<() => void>();

function setState(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => state;

let inflight: Promise<void> | null = null;
let readAt = 0;
/** Reads the list again. Concurrent callers share one request. */
export function refreshSuggestions(): Promise<void> {
  if (inflight) return inflight;
  readAt = Date.now();
  inflight = api.listSuggestions()
    .then((r) => setState({ loaded: true, mode: r.mode, items: r.items }))
    // A failed read keeps what was there. Before the first read, no tags show.
    .catch(() => {})
    .finally(() => { inflight = null; });
  return inflight;
}

function setBusy(ids: readonly string[], on: boolean) {
  const busy = new Set(state.busy);
  for (const id of ids) { if (on) busy.add(id); else busy.delete(id); }
  setState({ busy });
}

function markDecided(ids: readonly string[], as: 'approved' | 'dismissed' | null) {
  const decided = { ...state.decided };
  for (const id of ids) { if (as) decided[id] = as; else delete decided[id]; }
  const gone = new Set(ids);
  setState({ decided, items: as ? state.items.filter((i) => !gone.has(i.id)) : state.items });
}

/** Each answer's open toast, by item id: an Undo given elsewhere closes it, so no stale Undo stays on screen. */
const toastFor = new Map<string, () => void>();
function closeToasts(ids: readonly string[]) {
  for (const id of ids) { toastFor.get(id)?.(); toastFor.delete(id); }
}

function emitDecision() {
  for (const l of decisionListeners) l();
}

/**
 * Runs `fn` after any Yes, No or Undo on any page, for a page whose own data
 * the answer changed (a transaction's category, an account's flag).
 */
export function useSuggestionDecisions(fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l = () => ref.current();
    decisionListeners.add(l);
    return () => { decisionListeners.delete(l); };
  }, []);
}

/** What one answer covers: one item, the chosen items, or every pending item of one suggestion. */
export type DecideTarget =
  | { kind: 'item'; item: SuggestionItem }
  | { kind: 'items'; items: SuggestionItem[] }
  | { kind: 'suggestion'; suggestionId: string; ids: string[]; subject: string; change: string; done?: string };

function targetIds(t: DecideTarget): string[] {
  return t.kind === 'item' ? [t.item.id] : t.kind === 'items' ? t.items.map((i) => i.id) : t.ids;
}

/** The shared list, read only (tags and pills). Needs no toast provider. */
export function useSuggestionState() {
  const { canSeeSuggestions } = useFeatureAccess();
  const live = useSyncExternalStore(subscribe, snapshot, snapshot);
  // Hidden from this user: never read, so every tag, toggle and panel stays empty.
  const s = canSeeSuggestions ? live : EMPTY;
  // A page opening reads the list again. Rows mounting as a list scrolls (a
  // second or more later) don't each ask.
  useEffect(() => { if (canSeeSuggestions && Date.now() - readAt > 2000) void refreshSuggestions(); }, [canSeeSuggestions]);
  return {
    loaded: s.loaded,
    mode: s.mode,
    items: s.items,
    decided: s.decided,
    pendingIds: new Set(s.items.map((i) => i.id)),
    counts: countBySurface(s.items),
    /** Suggestions (not rows) per page, the toggles' unit. */
    suggestionCounts: Object.fromEntries((['transactions', 'accounts', 'categories', 'goals', 'profile', 'portfolio'] as SuggestionSurface[]).map((x) => [x, suggestionCount(s.items.filter((i) => i.surface === x))])) as Record<SuggestionSurface, number>,
    isBusy: (ids: readonly string[]) => ids.some((id) => s.busy.has(id)),
    /** The pending items on one row (an account, a transaction, a category), oldest first. */
    itemsFor: (entityIds: readonly string[], surface?: SuggestionSurface) =>
      s.items.filter((i) => entityIds.includes(i.entityId) && (!surface || i.surface === surface)),
  };
}

/** The shared list with Yes, No and Undo, each confirmed by a toast. */
export function useSuggestions() {
  const read = useSuggestionState();
  const toast = useToast();

  const undo = useCallback(async (ids: string[], subject?: string) => {
    closeToasts(ids);
    setBusy(ids, true);
    const results = await Promise.allSettled(ids.map((id) => api.decideSuggestion(id, 'undo')));
    setBusy(ids, false);
    const done = ids.filter((_, i) => results[i]!.status === 'fulfilled');
    if (done.length > 0) {
      markDecided(done, null);
      await refreshSuggestions();
      emitDecision();
      toast({ tone: 'info', ...undoToast(subject ?? (state.items.find((i) => ids.includes(i.id))?.subject ?? 'Your answer')) });
    } else {
      const err = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason as Error | undefined;
      toast({ tone: 'negative', title: err?.message || "Couldn't undo. Try again." });
    }
  }, [toast]);

  const decide = useCallback(async (action: 'approve' | 'dismiss', target: DecideTarget): Promise<boolean> => {
    const ids = targetIds(target);
    const subject = target.kind === 'item' ? target.item.subject : target.kind === 'items' ? itemsSubject(target.items) : target.subject;
    const lead = target.kind === 'item' ? target.item : target.kind === 'items' ? target.items[0] : state.items.find((i) => ids.includes(i.id));
    const done = target.kind === 'suggestion' ? target.done ?? lead?.done : lead?.done;
    const entity = lead?.entity ?? 'item';
    setBusy(ids, true);
    let decided: string[] = [];
    let ruleMade = false;
    try {
      if (target.kind === 'item') {
        await api.decideSuggestion(target.item.id, action);
        decided = ids;
      } else {
        const r = await api.bulkSuggestions(
          target.kind === 'items' ? { action, itemIds: ids } : { action, suggestionId: target.suggestionId },
        );
        decided = r.decided;
        ruleMade = r.rule === 'created' || r.rule === 'exists';
        if (decided.length === 0) {
          const e = Object.assign(new Error(r.stale.length > 0 ? 'This changed since it was suggested.' : 'Suggestion not found'), { status: 409 });
          throw e;
        }
      }
    } catch (err) {
      setBusy(ids, false);
      const status = (err as { status?: number }).status;
      if (status === 409 || status === 404 || status === 403) {
        // Not there to decide any more: say why, and read the list again so it goes.
        toast({ tone: 'negative', title: (err as Error).message });
        await refreshSuggestions();
      } else {
        toast({
          tone: 'negative',
          title: "Couldn't save your answer",
          duration: 8000,
          action: { label: 'Retry', onClick: () => void decide(action, target) },
        });
      }
      return false;
    }
    setBusy(ids, false);
    markDecided(decided, action === 'approve' ? 'approved' : 'dismissed');
    void refreshSuggestions();
    emitDecision();
    const close = toast({
      tone: action === 'approve' ? 'positive' : 'info',
      ...decisionToast(action, { subject, done, entity, n: decided.length, rule: ruleMade ? ruleNote(lead?.ruleOffer) : null }),
      duration: 6000,
      action: { label: 'Undo', onClick: () => void undo(decided, subject) },
    });
    for (const id of decided) toastFor.set(id, close);
    return true;
  }, [toast, undo]);

  return {
    ...read,
    approve: (t: DecideTarget) => decide('approve', t),
    dismiss: (t: DecideTarget) => decide('dismiss', t),
    undo,
  };
}

/**
 * The multi-select's "Approve suggestions (N)": the selected transactions'
 * pending items, answered Yes together. Null when the selection has none.
 */
export function useSelectionSuggestions(selectedIds: ReadonlySet<string>, onDone: () => void) {
  const s = useSuggestions();
  const items = s.items.filter((i) => i.surface === 'transactions' && selectedIds.has(i.entityId));
  if (items.length === 0) return null;
  return { count: items.length, approve: () => void s.approve({ kind: 'items', items }).then((ok) => { if (ok) onDone(); }) };
}
