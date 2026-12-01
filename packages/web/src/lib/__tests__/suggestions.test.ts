import { describe, it, expect } from 'vitest';
import {
  countBySurface,
  countNoun,
  decidedLine,
  answerLabels,
  decisionToast,
  groupBySuggestion,
  groupSubject,
  liveGuessStatus,
  pillLabel,
  surfaceOfHref,
  reviewTitle,
  kindGroups,
  historyLine,
  modeLabel,
  suggestionCount,
  undoToast,
  ruleNote,
  answerAria,
  type PlanGuess,
  type SuggestionItem,
} from '../suggestions';

const item = (over: Partial<SuggestionItem> = {}): SuggestionItem => ({
  id: 'i1',
  suggestionId: 's1',
  entity: 'transaction',
  field: 'category',
  surface: 'transactions',
  entityId: 't1',
  reason: 'These visits were at the rental.',
  siblings: 1,
  subject: 'Handyman services $400',
  name: 'Handyman services',
  amount: 400,
  label: 'Rental property?',
  change: 'Moves to Rental property',
  href: '/transactions?hasSuggestion=true',
  ...over,
});

describe('copy', () => {
  it('titles the Actions row, singular for one', () => {
    expect(reviewTitle(3)).toBe('Review 3 suggestions to fix your data');
    expect(reviewTitle(1)).toBe('Review 1 suggestion to fix your data');
  });

  it('says what a decided plan line means', () => {
    expect(decidedLine('dismissed', 'apply-then-tell')).toBe('Not counted. Your plan updates within a day.');
    expect(decidedLine('stale', 'apply-then-tell')).toBe('Not counted. Your plan updates within a day.');
    expect(decidedLine('pending', 'ask-first')).toBe('Yes uses it in your plan.');
    expect(decidedLine('pending', 'apply-then-tell')).toBeNull();
    expect(decidedLine('approved', 'apply-then-tell')).toBeNull();
  });

  it('says Approved or Denied naming the item, with what changed and any rule as the detail', () => {
    expect(decisionToast('approve', { subject: 'Synthetic rental house', done: 'Rent set to $1,950 a month', entity: 'property', n: 1 })).toEqual({ title: 'Approved: Synthetic rental house', description: 'Rent set to $1,950 a month' });
    expect(decisionToast('approve', { subject: '6 Green Basket Grocers transactions', done: 'Category set to Groceries', entity: 'transaction', n: 6, rule: 'Also files future Green Basket Grocers payments under Groceries.' }))
      .toEqual({ title: 'Approved: 6 Green Basket Grocers transactions', description: 'Category set to Groceries. Also files future Green Basket Grocers payments under Groceries.' });
    expect(decisionToast('approve', { subject: 'Synthetic rewards card', entity: 'account', n: 1 })).toEqual({ title: 'Approved: Synthetic rewards card' });
    expect(decisionToast('dismiss', { subject: '6 Green Basket Grocers transactions', done: 'x', entity: 'transaction', n: 6 })).toEqual({ title: 'Denied: 6 Green Basket Grocers transactions' });
    expect(undoToast('Synthetic rental house')).toEqual({ title: 'Undone: Synthetic rental house' });
  });

  it('names a rule offer and describes an answer for a screen reader', () => {
    expect(ruleNote({ merchant: 'Green Basket Grocers', category: 'Groceries' })).toBe('Also files future Green Basket Grocers payments under Groceries.');
    expect(ruleNote(null)).toBeNull();
    expect(answerAria('approve', { subject: 'Green Basket Grocers', to: 'Groceries', rows: '6 transactions' })).toBe('Approve: Green Basket Grocers to Groceries, 6 transactions');
    expect(answerAria('dismiss', { subject: 'Card', to: 'Paid in full each month' })).toBe('Deny: Card to Paid in full each month');
  });

  it('answers a group with "all N" and a single item plainly', () => {
    expect(answerLabels(6)).toEqual({ yes: 'Approve all 6', no: 'Deny all 6' });
    expect(answerLabels(1)).toEqual({ yes: 'Approve', no: 'Deny' });
  });

  it('counts with the right noun', () => {
    expect(countNoun('transaction', 6)).toBe('6 transactions');
    expect(countNoun('account', 1)).toBe('1 account');
    expect(pillLabel('transactions', 6)).toBe('6 transactions to review');
    expect(pillLabel('accounts', 1)).toBe('1 account to review');
    expect(pillLabel('categories', 2)).toBe('2 categories to review');
  });
});

describe('links', () => {
  it('reads the page from the link', () => {
    expect(surfaceOfHref('/transactions?hasSuggestion=true')).toBe('transactions');
    expect(surfaceOfHref('/spending?month=2026-10')).toBe('categories');
    expect(surfaceOfHref('/accounts/x')).toBe('accounts');
  });
});

describe('grouping', () => {
  it('groups items by suggestion in arrival order, and names a group by its rows', () => {
    const items = [item({ id: 'a' }), item({ id: 'b', suggestionId: 's2', entity: 'account', surface: 'accounts', subject: 'Card' }), item({ id: 'c' })];
    const groups = groupBySuggestion(items);
    expect(groups.map((g) => g.suggestionId)).toEqual(['s1', 's2']);
    expect(groups[0]!.items.map((i) => i.id)).toEqual(['a', 'c']);
    expect(groupSubject(groups[0]!)).toBe('2 Handyman services transactions, $800 in all');
    expect(groupSubject(groups[1]!)).toBe('Card');
    // Without amounts (an older API): the count and the row.
    expect(groupSubject(groupBySuggestion([item({ amount: undefined, name: undefined }), item({ id: 'z', amount: undefined, name: undefined })])[0]!)).toBe('2 transactions like Handyman services $400');
  });

  it('counts every surface, zero where none', () => {
    expect(countBySurface([item(), item({ surface: 'accounts' })])).toEqual({ transactions: 1, accounts: 1, categories: 0, goals: 0, profile: 0, portfolio: 0 });
  });
});

describe('liveGuessStatus', () => {
  const guess: PlanGuess = { suggestionId: 's1', pendingItemIds: ['a', 'b'], itemIds: ['a', 'b'], status: 'pending', mode: 'apply-then-tell' };
  const live = (over: Partial<Parameters<typeof liveGuessStatus>[1]> = {}) => ({ loaded: true, pendingIds: new Set<string>(), decided: {}, ...over });

  it('keeps the plan status until the list arrives', () => {
    expect(liveGuessStatus(guess, live({ loaded: false }))).toBe('pending');
  });
  it('is pending while any of its items is', () => {
    expect(liveGuessStatus({ ...guess, status: 'approved' }, live({ pendingIds: new Set(['b']) }))).toBe('pending');
  });
  it('follows an answer given on any page this session', () => {
    expect(liveGuessStatus(guess, live({ decided: { a: 'approved' } }))).toBe('approved');
    expect(liveGuessStatus(guess, live({ decided: { b: 'dismissed' } }))).toBe('dismissed');
  });
  it('reads as stale when it left the list unanswered', () => {
    expect(liveGuessStatus(guess, live())).toBe('stale');
    expect(liveGuessStatus({ ...guess, status: 'approved' }, live())).toBe('approved');
  });
});

describe('the central page and suggestion mode', () => {
  it('groups open suggestions by kind, in the page\'s order, skipping empty groups', () => {
    const groups = kindGroups([
      item({ id: 'h', suggestionId: 'sh', kind: 'holding-class', surface: 'portfolio' }),
      item({ id: 'a', suggestionId: 's1', kind: 'recategorize' }),
      item({ id: 'b', suggestionId: 's1', kind: 'recategorize' }),
      item({ id: 'x', suggestionId: 'sx', kind: null }),
    ]);
    expect(groups.map((g) => [g.title, g.suggestions.length, g.items])).toEqual([
      ['Transaction categories', 1, 2],
      ['Asset classes', 1, 1],
      ['Other fixes', 1, 1],
    ]);
  });
  it('names the mode with its suggestions, counting each suggestion once however many rows it covers', () => {
    expect(modeLabel(3)).toBe('Suggestions (3)');
    expect(suggestionCount([item({ id: 'a' }), item({ id: 'b' }), item({ id: 'c', suggestionId: 's2' })])).toBe(2);
  });
  it('says what became of a suggestion in History', () => {
    expect(historyLine({ status: 'approved', decidedVia: 'user' })).toBe('Approved');
    expect(historyLine({ status: 'dismissed', decidedVia: 'user' })).toBe('Denied');
    expect(historyLine({ status: 'approved', decidedVia: 'auto' })).toBe('Applied for you');
  });
  it('counts the portfolio and opens it from its link', () => {
    expect(pillLabel('portfolio', 2)).toBe('2 holdings to review');
    expect(surfaceOfHref('/portfolio')).toBe('portfolio');
  });
});
