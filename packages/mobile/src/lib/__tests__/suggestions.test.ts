import type { PlanGuess, SuggestionItem } from "@/api/suggestions";
import {
  answerLabels,
  approvedToast,
  decidedLine,
  dismissedToast,
  entryStatus,
  groupItems,
  guessStatus,
  isOpen,
  itemsByEntity,
  mergeGroups,
  outcomesSnapshot,
  pillLabel,
  resetSuggestionState,
  reviewTitle,
  rowSuggestionOf,
  setOutcome,
  kindSections,
  historyLine,
  modeGroups,
  modeLabel,
  undoneToast,
  ruleNote,
  answerAria,
  modesSnapshot,
  screenItems,
  setSuggestionMode,
  type Outcome,
} from "../suggestions";

const item = (over: Partial<SuggestionItem>): SuggestionItem => ({
  id: "i1",
  suggestionId: "s1",
  entity: "transaction",
  field: "categoryId",
  surface: "transactions",
  entityId: "t1",
  reason: "Paid on the first of each month from the rental account.",
  siblings: 1,
  subject: "Maple Street Rent",
  label: "Rental property?",
  change: "Category: Rental property",
  done: "Category set to Rental property",
  href: "/transactions?hasSuggestion=true",
  ...over,
});

const guess = (over: Partial<PlanGuess> = {}): PlanGuess => ({
  suggestionId: "s1",
  pendingItemIds: ["i1", "i2"],
  itemIds: ["i1", "i2"],
  status: "pending",
  mode: "apply-then-tell",
  ...over,
});

test("the Actions row counts suggestions, singular for one", () => {
  expect(reviewTitle(5)).toBe("Review 5 suggestions to fix your data");
  expect(reviewTitle(1)).toBe("Review 1 suggestion to fix your data");
});

test("a pill counts the rows it tags and names them", () => {
  expect(pillLabel(6, "transactions")).toBe("6 transactions to review");
  expect(pillLabel(1, "transactions")).toBe("1 transaction to review");
  expect(pillLabel(2, "accounts")).toBe("2 accounts to review");
  expect(pillLabel(1, "categories")).toBe("1 category to review");
});

test("a group's answers say how many rows they answer", () => {
  expect(answerLabels(1)).toEqual({ yes: "Approve", no: "Deny" });
  expect(answerLabels(6)).toEqual({ yes: "Approve all 6", no: "Deny all 6" });
});

test("the Yes toast says what changed, with the count for a group", () => {
  expect(approvedToast({ subject: "Synthetic rental house" })).toBe("Approved: Synthetic rental house");
  expect(approvedToast({ subject: "6 Green Basket Grocers transactions, $1,214 in all", rule: "Also files future Green Basket Grocers payments under Groceries." })).toBe(
    "Approved: 6 Green Basket Grocers transactions, $1,214 in all. Also files future Green Basket Grocers payments under Groceries.",
  );
  expect(dismissedToast("Everyday Card")).toBe("Denied: Everyday Card");
  expect(undoneToast("Everyday Card")).toBe("Undone: Everyday Card");
  expect(ruleNote({ merchant: "Green Basket Grocers", category: "Groceries" })).toBe("Also files future Green Basket Grocers payments under Groceries.");
  expect(ruleNote(null)).toBeNull();
  expect(answerAria("approve", { subject: "Green Basket Grocers", to: "Groceries", rows: "6 transactions" })).toBe("Approve: Green Basket Grocers to Groceries, 6 transactions");
});

test("a guess line's words follow what became of it and the mode", () => {
  expect(decidedLine("pending", "apply-then-tell")).toBeNull();
  expect(decidedLine("pending", "ask-first")).toBe("Yes uses it in your plan.");
  expect(decidedLine("approved", "apply-then-tell")).toBeNull();
  expect(decidedLine("dismissed", "apply-then-tell")).toBe("Not counted. Your plan updates within a day.");
  expect(decidedLine("stale", "apply-then-tell")).toBe("Not counted. Your plan updates within a day.");
  expect(decidedLine("dismissed", "ask-first")).toBe("Not counted.");
});

test("this phone's answers lie over the plan's status until it reads again", () => {
  const none = new Map<string, Outcome>();
  expect(guessStatus(guess(), none)).toBe("pending");
  expect(guessStatus(guess(), new Map<string, Outcome>([["i1", "approved"]]))).toBe("pending");
  expect(guessStatus(guess(), new Map<string, Outcome>([["i1", "approved"], ["i2", "approved"]]))).toBe("approved");
  expect(guessStatus(guess(), new Map<string, Outcome>([["i1", "dismissed"], ["i2", "dismissed"]]))).toBe("dismissed");
  // An Undo puts a decided line back to waiting, before the plan reads again.
  expect(guessStatus(guess({ status: "approved", pendingItemIds: [] }), new Map<string, Outcome>([["i1", "pending"]]))).toBe("pending");
  expect(guessStatus(guess({ status: "stale", pendingItemIds: [] }), none)).toBe("stale");
});

test("suggestions group by suggestion, several rows named as the plan names them", () => {
  const groups = groupItems([
    item({ id: "i1", subject: "Maple Street Rent" }),
    item({ id: "i2", subject: "Maple Street Rent", entityId: "t2" }),
    item({ id: "i3", suggestionId: "s2", surface: "accounts", entityId: "a1", subject: "Everyday Card", label: "Paid in full?", change: "Paid in full each month", href: "/accounts/a1" }),
  ]);
  expect(groups.map((g) => [g.subject, g.itemIds, g.link, g.change])).toEqual([
    ["2 transactions like Maple Street Rent", ["i1", "i2"], "See transactions", "Category: Rental property"],
    ["Everyday Card", ["i3"], "Open account", "Paid in full each month"],
  ]);
});

test("an answered entry keeps its place when the list reads again without it", () => {
  const a = groupItems([item({ id: "i1", suggestionId: "s1" }), item({ id: "i2", suggestionId: "s2", subject: "Everyday Card" }), item({ id: "i3", suggestionId: "s3", subject: "Home Fund" })]);
  // s1 was answered here, s3 went stale elsewhere, s4 is new.
  const b = groupItems([item({ id: "i2", suggestionId: "s2", subject: "Everyday Card" }), item({ id: "i4", suggestionId: "s4", subject: "Car Loan" })]);
  const local = new Map<string, Outcome>([["i1", "approved"]]);
  expect(mergeGroups(a, b, local).map((g) => g.suggestionId)).toEqual(["s1", "s2", "s4"]);
  expect(mergeGroups([], a, new Map()).map((g) => g.suggestionId)).toEqual(["s1", "s2", "s3"]);
});

test("an entry's status comes from this phone's answers", () => {
  const [g] = groupItems([item({ id: "i1" }), item({ id: "i2", entityId: "t2" })]);
  expect(entryStatus(g, new Map())).toBe("pending");
  expect(entryStatus(g, new Map<string, Outcome>([["i1", "approved"]]))).toBe("pending");
  expect(entryStatus(g, new Map<string, Outcome>([["i1", "approved"], ["i2", "approved"]]))).toBe("approved");
  expect(entryStatus(g, new Map<string, Outcome>([["i1", "dismissed"], ["i2", "dismissed"]]))).toBe("dismissed");
});

test("a page's items by row leave out other pages and anything answered here", () => {
  const items = [item({ id: "i1", entityId: "t1" }), item({ id: "i2", surface: "accounts", entityId: "a1" }), item({ id: "i3", surface: "accounts", entityId: "a2" })];
  const byRow = itemsByEntity(items, "accounts", new Map<string, Outcome>([["i3", "dismissed"]]));
  expect([...byRow.keys()]).toEqual(["a1"]);
});

test("a row's suggestion is read off the row, or nothing", () => {
  const s = { itemId: "i1", suggestionId: "s1", label: "Rental property?", change: "Category: Rental property", done: "Category set to Rental property", reason: "", siblings: 1 };
  expect(rowSuggestionOf({ id: "t1", suggestion: s })).toBe(s);
  expect(rowSuggestionOf({ id: "t1", suggestion: null })).toBeNull();
  expect(rowSuggestionOf({ id: "t1" })).toBeNull();
});

test("an answer hides the item everywhere, and Undo brings it back", () => {
  resetSuggestionState();
  expect(isOpen("i1", outcomesSnapshot())).toBe(true);
  setOutcome(["i1"], "approved");
  expect(isOpen("i1", outcomesSnapshot())).toBe(false);
  setOutcome(["i1"], "pending");
  expect(isOpen("i1", outcomesSnapshot())).toBe(true);
  resetSuggestionState();
});

test("the Suggestions screen sections entries by kind of fix and says what became of each", () => {
  const item = (id: string, suggestionId: string, kind: string | null, surface: SuggestionItem["surface"] = "transactions"): SuggestionItem => ({
    id, suggestionId, entity: "transaction", field: "category", surface, entityId: id, reason: "r", siblings: 1, subject: "s", label: "l", change: "c", done: "d", href: "/transactions", kind,
  });
  const items = [item("h", "sh", "holding-class", "portfolio"), item("a", "s1", "recategorize"), item("b", "s1", "recategorize"), item("x", "sx", null)];
  const sections = kindSections(groupItems(items), items);
  expect(sections.map((s) => [s.title, s.groups.length])).toEqual([["Transaction categories", 1], ["Asset classes", 1], ["Other fixes", 1]]);
  expect(historyLine({ status: "dismissed" })).toBe("Denied");
  expect(historyLine({ status: "approved", decidedVia: "user" })).toBe("Approved");
});

test("suggestion mode: a screen's items, what it lists on top, and the mode its rows read", () => {
  const item = (id: string, suggestionId: string, entityId: string, surface: SuggestionItem["surface"] = "accounts"): SuggestionItem => ({
    id, suggestionId, entity: "account", field: "subtype", surface, entityId, reason: "r", siblings: 1, subject: "s", label: "l", change: "c", done: "d", href: "/accounts/x",
  });
  const items = [item("a", "s1", "acct-1"), item("b", "s2", "acct-2"), item("c", "s3", "t1", "transactions"), item("d", "s3", "t2", "transactions")];
  const local = new Map<string, Outcome>([["b", "dismissed"]]);
  expect(screenItems(items, "accounts", local).map((i) => i.id)).toEqual(["a"]);
  expect(screenItems(items, "accounts", new Map(), ["acct-2"]).map((i) => i.id)).toEqual(["b"]);
  const txns = screenItems(items, "transactions", new Map());
  expect(modeGroups(txns, true).map((g) => g.itemIds)).toEqual([["c", "d"]]);
  expect(modeGroups(screenItems(items, "accounts", new Map()), true)).toEqual([]);
  expect(modeGroups(screenItems(items, "accounts", new Map()), false)).toHaveLength(2);
  expect(modeLabel(4)).toBe("Suggestions (4)");
  setSuggestionMode("portfolio", true);
  expect(modesSnapshot().get("portfolio")).toBe(true);
  setSuggestionMode("portfolio", false);
  expect(modesSnapshot().get("portfolio")).toBe(false);
});

test("a group of transactions is named by its merchant and total, never one row's amount", () => {
  const t = (id: string, amount: number): SuggestionItem => ({
    id, suggestionId: "s1", entity: "transaction", field: "category", surface: "transactions", entityId: id, reason: "r", siblings: 2, subject: `Green Basket Grocers $${amount}`, label: "Groceries?", change: "Category: Groceries", done: "d", href: "/transactions", name: "Green Basket Grocers", amount,
  });
  expect(groupItems([t("a", 200), t("b", 214.5)])[0]!.subject).toBe("2 Green Basket Grocers transactions, $415 in all");
});
