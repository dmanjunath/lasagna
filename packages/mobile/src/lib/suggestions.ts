import type { PlanGuess, RowSuggestion, SuggestionItem, SuggestionMode, SuggestionSurface } from "@/api/suggestions";

// The words and rules every suggestion surface shares (the plan's guess
// lines, the Actions row and its sheet, the tags and panels on rows), so each
// page says the same thing.

/** The Actions row's title. */
export function reviewTitle(n: number): string {
  return n === 1 ? "Review 1 suggestion to fix your data" : `Review ${n} suggestions to fix your data`;
}

const ONE: Record<SuggestionSurface, string> = { transactions: "transaction", accounts: "account", categories: "category", goals: "goal", profile: "answer", portfolio: "holding" };

/** A page's pill: the rows it tags, by name ("6 transactions to review"). */
export function pillLabel(n: number, surface: SuggestionSurface): string {
  return `${n} ${n === 1 ? ONE[surface] : NOUN[surface]} to review`;
}

/** Approve and Deny, saying how many rows a group's answer covers. */
export function answerLabels(rows: number): { yes: string; no: string } {
  return rows > 1 ? { yes: `Approve all ${rows}`, no: `Deny all ${rows}` } : { yes: "Approve", no: "Deny" };
}

/** The toast after Approve: "Approved", naming the item, with the rule an "Approve all" also made. */
export function approvedToast(a: { subject: string; rule?: string | null }): string {
  return a.rule ? `Approved: ${a.subject}. ${a.rule}` : `Approved: ${a.subject}`;
}

/** The toast after Deny. */
export function dismissedToast(subject: string): string {
  return `Denied: ${subject}`;
}

/** The toast after Undo, naming what was undone. */
export function undoneToast(subject: string): string {
  return `Undone: ${subject}`;
}

/** What "Approve all" also does when the suggestion offers a rule. */
export function ruleNote(offer: { merchant: string; category: string | null } | null | undefined): string | null {
  return offer?.category ? `Also files future ${offer.merchant} payments under ${offer.category}.` : null;
}

/** An answer button's accessible name: the action, the item, what it becomes, and the rows it covers. */
export function answerAria(action: "approve" | "dismiss", t: { subject: string; to?: string; rows?: string }): string {
  return `${action === "approve" ? "Approve" : "Deny"}: ${t.subject}${t.to ? ` to ${t.to}` : ""}${t.rows ? `, ${t.rows}` : ""}`;
}

export type GuessStatus = PlanGuess["status"];

/**
 * The line a guess carries under its value, by what became of it. Null where
 * the line needs nothing more: a pending guess in Apply, then tell is already
 * counted (its marker says so), and an approved one is just an assumption.
 */
export function decidedLine(status: GuessStatus, mode: SuggestionMode): string | null {
  if (status === "pending") return mode === "ask-first" ? "Yes uses it in your plan." : null;
  if (status === "approved") return mode === "ask-first" ? "Your plan updates within a day." : null;
  // A No in Ask first changes nothing the plan counted, so there is nothing to update.
  return mode === "ask-first" ? "Not counted." : "Not counted. Your plan updates within a day.";
}

/** What this phone decided on an item, ahead of the server's next read. `pending` is an Undo. */
export type Outcome = "approved" | "dismissed" | "pending";

/** A guess line's status, with this phone's own answers laid over what the plan was read with. */
export function guessStatus(guess: PlanGuess, local: ReadonlyMap<string, Outcome>): GuessStatus {
  const pending = new Set(guess.pendingItemIds);
  const statuses = guess.itemIds.map((id) => local.get(id) ?? (pending.has(id) ? "pending" : guess.status === "pending" ? "approved" : guess.status));
  if (statuses.includes("pending")) return "pending";
  if (statuses.includes("approved")) return "approved";
  return statuses.includes("dismissed") ? "dismissed" : "stale";
}

/** Whether an item still waits for an answer on this phone (one decided here is gone at once, before the lists read again). */
export function isOpen(itemId: string, local: ReadonlyMap<string, Outcome>): boolean {
  const o = local.get(itemId);
  return o === undefined || o === "pending";
}

/** A row's suggestion, when the row carries one (GET /transactions and the like). */
export function rowSuggestionOf(row: unknown): RowSuggestion | null {
  const s = (row as { suggestion?: RowSuggestion | null } | null)?.suggestion;
  return s ?? null;
}

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

const NOUN: Record<SuggestionSurface, string> = {
  transactions: "transactions",
  accounts: "accounts",
  categories: "categories",
  goals: "goals",
  profile: "answers",
  portfolio: "holdings",
};

const LINK: Record<SuggestionSurface, string> = {
  transactions: "See transactions",
  accounts: "Open account",
  categories: "See spending",
  goals: "See goals",
  profile: "Open profile",
  portfolio: "See portfolio",
};

/** One suggestion, its pending items together: the sheet's entry. */
export interface SuggestionGroup {
  suggestionId: string;
  itemIds: string[];
  subject: string;
  label: string;
  change: string;
  done: string;
  reason: string;
  surface: SuggestionSurface;
  href: string;
  link: string;
  /** The value now and after Approve, and the row's name without its amount. */
  from?: string | null;
  to?: string;
  name?: string;
  ruleOffer?: { merchant: string; category: string | null } | null;
}

/** Pending items by suggestion, first seen first. Several rows read "3 transactions like Blue Bottle", as the plan's line does. */
export function groupItems(items: readonly SuggestionItem[]): SuggestionGroup[] {
  const out = new Map<string, SuggestionGroup>();
  for (const i of items) {
    const g = out.get(i.suggestionId);
    if (g) g.itemIds.push(i.id);
    else
      out.set(i.suggestionId, {
        suggestionId: i.suggestionId,
        itemIds: [i.id],
        subject: i.subject,
        label: i.label,
        change: i.change,
        done: i.done,
        reason: i.reason,
        surface: i.surface,
        href: i.href,
        link: LINK[i.surface],
        from: i.from,
        to: i.to,
        name: i.name,
        ruleOffer: i.ruleOffer,
      });
  }
  const first = new Map(items.map((i) => [i.suggestionId, i]));
  const mine = (id: string) => items.filter((i) => i.suggestionId === id);
  return [...out.values()].map((g) => {
    if (g.itemIds.length === 1) return g;
    const rows = mine(g.suggestionId);
    const lead = first.get(g.suggestionId)!;
    // A group of transactions says its merchant and total, never one row's amount.
    if (lead.entity === "transaction" && lead.name && rows.every((r) => typeof r.amount === "number")) {
      const total = rows.reduce((t, r) => t + (r.amount ?? 0), 0);
      return { ...g, subject: `${g.itemIds.length} ${lead.name} transactions, ${usd(total)} in all` };
    }
    return { ...g, subject: `${g.itemIds.length} ${NOUN[g.surface]} like ${lead.subject}` };
  });
}

/** An entry's status from this phone's answers: waiting while any row is, else what was said. */
export function entryStatus(g: SuggestionGroup, local: ReadonlyMap<string, Outcome>): GuessStatus {
  const statuses = g.itemIds.map((id) => local.get(id) ?? "pending");
  if (statuses.includes("pending")) return "pending";
  return statuses.includes("approved") ? "approved" : "dismissed";
}

/**
 * The sheet's entries after a read, in one fixed order: an entry keeps its
 * place while it is still listed or was answered here (so it stays put, with
 * Undo), one gone for any other reason (answered elsewhere, stale) leaves,
 * and new ones join at the end.
 */
export function mergeGroups(prev: readonly SuggestionGroup[], next: readonly SuggestionGroup[], local: ReadonlyMap<string, Outcome>): SuggestionGroup[] {
  const byId = new Map(next.map((g) => [g.suggestionId, g]));
  const answered = (g: SuggestionGroup) => g.itemIds.some((id) => local.has(id));
  const kept = prev
    .filter((g) => byId.has(g.suggestionId) || answered(g))
    .map((g) => {
      const n = byId.get(g.suggestionId);
      if (!n) return g;
      const itemIds = [...new Set([...g.itemIds.filter((id) => local.has(id)), ...n.itemIds])];
      // Rows answered here still count in the entry's name.
      return { ...n, itemIds, subject: itemIds.length === n.itemIds.length ? n.subject : g.subject };
    });
  const seen = new Set(prev.map((g) => g.suggestionId));
  return [...kept, ...next.filter((g) => !seen.has(g.suggestionId))];
}

/** The pending items on one page's kind, by the row's id (the oldest first, as the row routes pick one). */
export function itemsByEntity(items: readonly SuggestionItem[], surface: SuggestionSurface, local: ReadonlyMap<string, Outcome>): Map<string, SuggestionItem[]> {
  const out = new Map<string, SuggestionItem[]>();
  for (const i of items) {
    if (i.surface !== surface || !isOpen(i.id, local)) continue;
    out.set(i.entityId, [...(out.get(i.entityId) ?? []), i]);
  }
  return out;
}

// ── This phone's answers, shared by every screen ───────────────────────────
// A Yes or No hides the item everywhere at once (the tag, the panel, the
// sheet's entry, the plan's guess marker) while the lists read again, and an
// Undo brings it back. Items being sent are busy, so a second tap can't
// answer twice.

let outcomes: ReadonlyMap<string, Outcome> = new Map();
let busy: ReadonlySet<string> = new Set();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function subscribeSuggestions(cb: () => void): () => void {
  subs.add(cb);
  return () => subs.delete(cb);
}
export const outcomesSnapshot = () => outcomes;
export const busySnapshot = () => busy;

export function setOutcome(ids: readonly string[], o: Outcome) {
  const next = new Map(outcomes);
  for (const id of ids) next.set(id, o);
  outcomes = next;
  emit();
}

export function setBusy(ids: readonly string[], on: boolean) {
  const next = new Set(busy);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  busy = next;
  emit();
}

/** For tests. */
export function resetSuggestionState() {
  outcomes = new Map();
  busy = new Set();
  emit();
}

// ── The Suggestions screen ─────────────────────────────────────────────────

/** The screen's sections, in its order (api lib/suggestion-kinds.ts KIND_GROUPS). */
const KIND_SECTIONS: ReadonlyArray<{ key: string; title: string; kinds: readonly string[] }> = [
  { key: "categories", title: "Transaction categories", kinds: ["recategorize", "transfer", "exclude-transaction"] },
  { key: "category-groups", title: "Category groups", kinds: ["category-group"] },
  { key: "portfolio", title: "Asset classes", kinds: ["holding-class"] },
  { key: "accounts", title: "Accounts and properties", kinds: ["property-link", "property-costs", "account-flag", "debt-terms"] },
  { key: "goals", title: "Goals and profile", kinds: ["goal", "profile"] },
];

/** The entries by kind of fix, skipping empty sections. A kind the screen does not know goes last, under "Other fixes". */
export function kindSections(groups: readonly SuggestionGroup[], items: readonly SuggestionItem[]): Array<{ key: string; title: string; groups: SuggestionGroup[] }> {
  const kindOf = new Map(items.map((i) => [i.suggestionId, i.kind ?? ""]));
  const known = new Set(KIND_SECTIONS.flatMap((k) => k.kinds));
  return [...KIND_SECTIONS, { key: "other", title: "Other fixes", kinds: [] as string[] }]
    .map((k) => ({
      key: k.key,
      title: k.title,
      groups: groups.filter((g) => {
        const kind = kindOf.get(g.suggestionId) ?? "";
        return k.key === "other" ? !known.has(kind) : k.kinds.includes(kind);
      }),
    }))
    .filter((k) => k.groups.length > 0);
}

/** What became of a suggestion, for History. */
export function historyLine(i: { status?: string; decidedVia?: string | null }): string {
  if (i.status === "dismissed") return "Denied";
  return i.decidedVia === "auto" ? "Applied for you" : "Approved";
}

// ── Suggestion mode on a screen (the web's "Normal | Suggestions (N)") ───────

/** The toggle's suggestion side. */
export function modeLabel(n: number): string {
  return `Suggestions (${n})`;
}

/** A screen's open items: its surface, and on one row's screen (an account) only that row's. */
export function screenItems(items: readonly SuggestionItem[], surface: SuggestionSurface, local: ReadonlyMap<string, Outcome>, entityIds?: readonly string[]): SuggestionItem[] {
  return items.filter((i) => i.surface === surface && isOpen(i.id, local) && (!entityIds || entityIds.includes(i.entityId)));
}

/**
 * What suggestion mode lists on top of a screen. Where the rows carry their
 * own Approve and Deny, only the suggestions covering several rows (their
 * "Approve all N"); elsewhere every one.
 */
export function modeGroups(items: readonly SuggestionItem[], rowsInline: boolean): SuggestionGroup[] {
  const groups = groupItems(items);
  return rowsInline ? groups.filter((g) => g.itemIds.length > 1) : groups;
}

let modes: ReadonlyMap<SuggestionSurface, boolean> = new Map();
const modeSubs = new Set<() => void>();
export function subscribeModes(cb: () => void): () => void {
  modeSubs.add(cb);
  return () => modeSubs.delete(cb);
}
export const modesSnapshot = () => modes;
/** Turn a screen's suggestion mode on or off. Its rows read it. */
export function setSuggestionMode(surface: SuggestionSurface, on: boolean) {
  if ((modes.get(surface) ?? false) === on) return;
  const next = new Map(modes);
  next.set(surface, on);
  modes = next;
  modeSubs.forEach((f) => f());
}
