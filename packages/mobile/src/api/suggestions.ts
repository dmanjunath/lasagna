import { post, request } from "./client";

// The plan writer's suggestions (packages/api/src/routes/suggestions.ts). One
// API and one state for every page: the plan, Transactions, Accounts, Actions.

export type SuggestionSurface = "transactions" | "accounts" | "categories" | "goals" | "profile" | "portfolio";
export type SuggestionMode = "apply-then-tell" | "ask-first";

/** A pending item, as a page shows it. `subject` is the row in real names, `label` the tag's question, `change` what Yes does. */
export interface SuggestionItem {
  id: string;
  suggestionId: string;
  entity: string;
  field: string;
  surface: SuggestionSurface;
  entityId: string;
  reason: string;
  /** How many rows the suggestion covers, this one included. */
  siblings: number;
  subject: string;
  label: string;
  change: string;
  /** What Yes did, for its toast ("Rent set to $1,950 a month"). */
  done: string;
  href: string;
  /** The value now and after Approve, short ("Dining Out", "Healthcare"). */
  from?: string | null;
  to?: string;
  /** The row without its amount, and a transaction's amount, so a group can say its total. */
  name?: string;
  amount?: number | null;
  /** What kind of fix (api lib/suggestion-kinds.ts). */
  kind?: string | null;
  confidence?: number | null;
  /** A merchant change offers a rule, made by approving them all. */
  ruleOffer?: { merchant: string; category: string | null } | null;
  /** History only. */
  status?: "approved" | "dismissed";
  decidedAt?: string | null;
  decidedVia?: string | null;
  undoable?: boolean;
}

/** A row's pending suggestion, as GET /transactions (and /accounts, /categories) carries it per row. */
export interface RowSuggestion {
  itemId: string;
  suggestionId: string;
  label: string;
  change: string;
  done: string;
  reason: string;
  siblings: number;
}

/** A suggestion the plan used, on its Assumptions line. */
export interface PlanGuess {
  suggestionId: string;
  pendingItemIds: string[];
  itemIds: string[];
  status: "pending" | "approved" | "dismissed" | "stale";
  mode: SuggestionMode;
  /** What Yes does, for its toast. Absent on plans written before it. */
  done?: string;
}

export type DecideResult = { ok: boolean; decided?: string[]; stale?: string[]; forbidden?: string[]; missing?: string[]; rule?: "created" | "exists" | "refused" };

export const suggestionsApi = {
  list: (surface?: SuggestionSurface) => request<{ mode: SuggestionMode; items: SuggestionItem[] }>(`/suggestions${surface ? `?surface=${surface}` : ""}`),
  /** `total` and `bySurface` count rows (the pills), `suggestions` and `suggestionsBySurface` count suggestions (the Actions row). */
  summary: () =>
    request<{ total: number; bySurface: Record<SuggestionSurface, number>; suggestions: number; suggestionsBySurface: Record<SuggestionSurface, number> }>("/suggestions/summary"),
  /** Answered in the last 30 days, newest first. */
  history: () => request<{ mode: SuggestionMode; items: SuggestionItem[] }>("/suggestions?status=history"),
  approve: (id: string) => post<DecideResult>(`/suggestions/items/${id}/approve`),
  dismiss: (id: string) => post<DecideResult>(`/suggestions/items/${id}/dismiss`),
  undo: (id: string) => post<{ ok: true }>(`/suggestions/items/${id}/undo`),
  bulk: (body: { action: "approve" | "dismiss"; itemIds: string[] } | { action: "approve" | "dismiss"; suggestionId: string }) =>
    post<DecideResult>("/suggestions/bulk", body),
};
