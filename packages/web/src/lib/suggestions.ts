/**
 * The plan writer's suggestions (spec §7), as every page shows them: pure copy,
 * counts and grouping. The data and the Yes, No and Undo calls live in
 * hooks/useSuggestions.ts, which keeps one state for every page.
 */

export type SuggestionsMode = 'apply-then-tell' | 'ask-first';
export type SuggestionSurface = 'transactions' | 'accounts' | 'categories' | 'goals' | 'profile' | 'portfolio';
export type GuessStatus = 'pending' | 'approved' | 'dismissed' | 'stale';

/** One pending item, as GET /api/suggestions serves it. Mirrors api routes/suggestions.ts itemViews. */
export interface SuggestionItem {
  id: string;
  suggestionId: string;
  entity: string;
  field: string;
  surface: SuggestionSurface;
  entityId: string;
  /** One sentence: why. */
  reason: string;
  /** How many rows the suggestion covers, this one included. */
  siblings: number;
  /** The row in real names ("Handyman services $400"). */
  subject: string;
  /** The tag's short question ("Rental property?"). */
  label: string;
  /** What the row is after Yes ("Category: Rental property"). */
  change: string;
  /** What Yes did, for its toast ("Category set to Rental property"). Absent on an older API. */
  done?: string;
  href: string;
  /** The value now and after Approve, short ("Dining Out", "Healthcare"). Absent on an older API. */
  from?: string | null;
  to?: string;
  /** The row without its amount, and a transaction's amount, so a group can say its total. */
  name?: string;
  amount?: number | null;
  /** What kind of fix (api lib/suggestion-kinds.ts). Null on an older suggestion. */
  kind?: string | null;
  confidence?: number | null;
  /** A merchant change offers a rule, made by "Approve all". */
  ruleOffer?: { merchant: string; category: string | null } | null;
  /** History only. */
  status?: 'approved' | 'dismissed';
  decidedAt?: string | null;
  decidedVia?: string | null;
  undoable?: boolean;
}

export interface SuggestionsList {
  mode: SuggestionsMode;
  items: SuggestionItem[];
}

/** The plan's guess line (plan view assumptions). */
export interface PlanGuess {
  suggestionId: string;
  pendingItemIds: string[];
  itemIds: string[];
  status: GuessStatus;
  mode: SuggestionsMode;
  /** What Yes does, for its toast. Absent on an older API. */
  done?: string;
}

/** The Actions row's title. */
export function reviewTitle(n: number): string {
  return n === 1 ? 'Review 1 suggestion to fix your data' : `Review ${n} suggestions to fix your data`;
}

/** The plan line's caption once it is decided (or while pending, in ask-first mode). Null when there is nothing to add. */
export function decidedLine(status: GuessStatus, mode: SuggestionsMode): string | null {
  if (status === 'dismissed' || status === 'stale') return 'Not counted. Your plan updates within a day.';
  if (status === 'pending' && mode === 'ask-first') return 'Yes uses it in your plan.';
  return null;
}

/**
 * A decision's toast: "Approved" or "Denied", naming the item, with what
 * changed and the rule an "Approve all" also made as the detail.
 */
export function decisionToast(
  action: 'approve' | 'dismiss',
  t: { subject: string; done?: string; entity: string; n: number; rule?: string | null },
): { title: string; description?: string } {
  if (action === 'dismiss') return { title: `Denied: ${t.subject}` };
  const description = t.rule ? `${t.done ? `${t.done}. ` : ''}${t.rule}` : t.done;
  return description ? { title: `Approved: ${t.subject}`, description } : { title: `Approved: ${t.subject}` };
}

/** An Undo's toast, naming what was undone. */
export function undoToast(subject: string): { title: string } {
  return { title: `Undone: ${subject}` };
}

/** What "Approve all" also does when the suggestion offers a rule. */
export function ruleNote(offer: { merchant: string; category: string | null } | null | undefined): string | null {
  return offer?.category ? `Also files future ${offer.merchant} payments under ${offer.category}.` : null;
}

/** An answer button's accessible name: the action, the item, what it becomes, and the rows it covers. */
export function answerAria(action: 'approve' | 'dismiss', t: { subject: string; to?: string; rows?: string }): string {
  return `${action === 'approve' ? 'Approve' : 'Deny'}: ${t.subject}${t.to ? ` to ${t.to}` : ''}${t.rows ? `, ${t.rows}` : ''}`;
}

/** The answer buttons: a group is answered whole, and says so. */
export function answerLabels(n: number): { yes: string; no: string } {
  return n > 1 ? { yes: `Approve all ${n}`, no: `Deny all ${n}` } : { yes: 'Approve', no: 'Deny' };
}

const NOUNS: Record<string, [string, string]> = {
  transaction: ['transaction', 'transactions'],
  account: ['account', 'accounts'],
  property: ['property', 'properties'],
  category: ['category', 'categories'],
  goal: ['goal', 'goals'],
  holding: ['holding', 'holdings'],
};

/** "6 transactions", "1 account". */
export function countNoun(entity: string, n: number): string {
  const [one, many] = NOUNS[entity] ?? ['item', 'items'];
  return `${n} ${n === 1 ? one : many}`;
}

const SURFACE_ENTITY: Record<SuggestionSurface, string> = {
  transactions: 'transaction', accounts: 'account', categories: 'category', goals: 'goal', profile: 'item', portfolio: 'holding',
};

/** A page's pill: the rows it tags, named ("6 transactions to review"). */
export function pillLabel(surface: SuggestionSurface, n: number): string {
  return `${countNoun(SURFACE_ENTITY[surface], n)} to review`;
}

/** Pending items per page, for the pills. Every surface is present, zero where none. */
export function countBySurface(items: readonly SuggestionItem[]): Record<SuggestionSurface, number> {
  const out: Record<SuggestionSurface, number> = { transactions: 0, accounts: 0, categories: 0, goals: 0, profile: 0, portfolio: 0 };
  for (const i of items) out[i.surface] = (out[i.surface] ?? 0) + 1;
  return out;
}

export interface SuggestionGroup {
  suggestionId: string;
  items: SuggestionItem[];
  /** The first item, which speaks for the group (they share reason, label and change). */
  lead: SuggestionItem;
}

/** One entry per suggestion, in the order their first item arrives. */
export function groupBySuggestion(items: readonly SuggestionItem[]): SuggestionGroup[] {
  const map = new Map<string, SuggestionItem[]>();
  for (const i of items) {
    const list = map.get(i.suggestionId);
    if (list) list.push(i);
    else map.set(i.suggestionId, [i]);
  }
  return [...map.entries()].map(([suggestionId, list]) => ({ suggestionId, items: list, lead: list[0]! }));
}

const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);

/** Some items' name: the row itself, or "6 Green Basket Grocers transactions, $1,214 in all" (the total, never one row's amount). */
export function itemsSubject(items: readonly SuggestionItem[]): string {
  const lead = items[0]!;
  if (items.length === 1) return lead.subject;
  if (lead.entity === 'transaction' && lead.name && items.every((i) => typeof i.amount === 'number')) {
    const total = items.reduce((t, i) => t + (i.amount ?? 0), 0);
    return `${items.length} ${lead.name} transactions, ${usd(total)} in all`;
  }
  return `${countNoun(lead.entity, items.length)} like ${lead.subject}`;
}

/** A group's name, as itemsSubject. */
export function groupSubject(g: SuggestionGroup): string {
  return itemsSubject(g.items);
}

/** The link to a suggestion's page. */
export function hrefLabel(surface: SuggestionSurface): string {
  switch (surface) {
    case 'transactions': return 'View transactions';
    case 'accounts': return 'View account';
    case 'categories': return 'View spending';
    case 'goals': return 'View goal';
    case 'portfolio': return 'View portfolio';
    default: return 'View profile';
  }
}

/** The page a suggestion's link opens, read from the link itself. */
export function surfaceOfHref(href: string): SuggestionSurface {
  if (href.startsWith('/transactions')) return 'transactions';
  if (href.startsWith('/spending')) return 'categories';
  if (href.startsWith('/goals')) return 'goals';
  if (href.startsWith('/accounts')) return 'accounts';
  if (href.startsWith('/portfolio')) return 'portfolio';
  return 'profile';
}

/**
 * A plan guess line's status now. The plan was read once; the shared list and
 * this session's answers move on from it, so a Yes on any page shows here.
 */
export function liveGuessStatus(
  guess: PlanGuess,
  live: { loaded: boolean; pendingIds: ReadonlySet<string>; decided: Readonly<Record<string, 'approved' | 'dismissed'>> },
): GuessStatus {
  if (live.loaded && guess.itemIds.some((id) => live.pendingIds.has(id))) return 'pending';
  const local = guess.itemIds.map((id) => live.decided[id]).find(Boolean);
  if (local) return local;
  // Pending when the plan was read, gone from the list now: its field moved.
  if (live.loaded && guess.status === 'pending') return 'stale';
  return guess.status;
}

/** The central page's groups, in its order (api lib/suggestion-kinds.ts KIND_GROUPS). */
const KIND_GROUPS: ReadonlyArray<{ key: string; title: string; kinds: readonly string[] }> = [
  { key: 'categories', title: 'Transaction categories', kinds: ['recategorize', 'transfer', 'exclude-transaction'] },
  { key: 'category-groups', title: 'Category groups', kinds: ['category-group'] },
  { key: 'portfolio', title: 'Asset classes', kinds: ['holding-class'] },
  { key: 'accounts', title: 'Accounts and properties', kinds: ['property-link', 'property-costs', 'account-flag', 'debt-terms'] },
  { key: 'goals', title: 'Goals and profile', kinds: ['goal', 'profile'] },
];

export interface KindGroup {
  key: string;
  title: string;
  suggestions: SuggestionGroup[];
  /** How many rows they cover. */
  items: number;
}

/** Open suggestions by kind, for the central page. A kind it does not know goes last, under "Other fixes". */
export function kindGroups(items: readonly SuggestionItem[]): KindGroup[] {
  const known = new Set(KIND_GROUPS.flatMap((g) => g.kinds));
  const all = [...KIND_GROUPS, { key: 'other', title: 'Other fixes', kinds: [] as string[] }];
  return all
    .map((g) => {
      const mine = items.filter((i) => (g.key === 'other' ? !known.has(i.kind ?? '') : g.kinds.includes(i.kind ?? '')));
      return { key: g.key, title: g.title, suggestions: groupBySuggestion(mine), items: mine.length };
    })
    .filter((g) => g.items > 0);
}

/** How many suggestions these items are: one per suggestion, however many rows it covers. */
export function suggestionCount(items: readonly SuggestionItem[]): number {
  return new Set(items.map((i) => i.suggestionId)).size;
}

/** The header toggle's suggestion side. */
export function modeLabel(n: number): string {
  return `Suggestions (${n})`;
}

/** What became of a suggestion, for History. */
export function historyLine(i: { status?: string; decidedVia?: string | null }): string {
  if (i.status === 'dismissed') return 'Denied';
  return i.decidedVia === 'auto' ? 'Applied for you' : 'Approved';
}
