import { describe, it, expect } from 'vitest';
import { archetypeProblems, listAllArchetypes } from '../archetypes.js';
import { gradeHousehold, reasonProblem, totals, type ResolvedFinding, type StoredSuggestion } from '../graders.js';
import { parseRubric } from '../rubric.js';
import { SUGGESTION_FIELDS } from '../../../lib/suggestions-prompt.js';
import { SUGGESTION_KINDS } from '../../../lib/suggestion-kinds.js';

describe('suggestions eval archetypes', () => {
  const all = listAllArchetypes();
  it('has a tuned and a holdout set, each with clean households, and every planted kind', () => {
    expect(all.filter((a) => !a.holdout).length).toBeGreaterThanOrEqual(4);
    expect(all.filter((a) => a.holdout).length).toBeGreaterThanOrEqual(3);
    expect(all.some((a) => a.clean && !a.holdout)).toBe(true);
    expect(all.some((a) => a.clean && a.holdout)).toBe(true);
    const kinds = new Set(all.flatMap((a) => a.findings.map((f) => f.kind)));
    for (const k of ['recategorize', 'transfer', 'holding-class', 'property-link', 'property-costs', 'category-group']) expect(kinds).toContain(k);
  });
  it('every archetype is consistent, every finding is a registry field and a real kind', () => {
    for (const a of all) {
      expect(archetypeProblems(a), a.key).toEqual([]);
      for (const f of a.findings) {
        expect(SUGGESTION_FIELDS as readonly string[], `${a.key} ${f.id}`).toContain(`${f.entity}.${f.field}`);
        expect(SUGGESTION_KINDS as readonly string[]).toContain(f.kind);
      }
    }
  });
  it('uses synthetic identities only', () => {
    const text = JSON.stringify(all);
    expect(text).not.toMatch(/@(?!eval\.lasagna\.local)[a-z0-9-]+\.(com|net|org)/i);
  });
});

const finding = (over: Partial<ResolvedFinding> = {}): ResolvedFinding => ({
  id: 'grocer', kind: 'recategorize', describe: 'x', entity: 'transaction', field: 'category', subject: { merchant: 'M' }, value: { categoryKeyIn: ['groceries'] },
  entityIds: ['t1', 't2', 't3'], valueIds: ['cat-groceries'], expectedRows: 3, ...over,
});
const stored = (over: Partial<StoredSuggestion> = {}): StoredSuggestion => ({
  suggestionId: 's1', entity: 'transaction', field: 'category', kind: 'recategorize', newValue: 'cat-groceries', reason: 'These are groceries.', confidence: 0.9, rule: null, entityIds: ['t1', 't2', 't3'], ...over,
});

describe('gradeHousehold', () => {
  it('scores a right suggestion, a false positive, a wrong bulk count and a user-set touch', () => {
    const g = gradeHousehold({
      stored: [stored({ entityIds: ['t1', 't2'] }), stored({ suggestionId: 's2', newValue: 'cat-shopping', entityIds: ['t9'], subject: 'Lakeside', change: 'Category: Shopping' })],
      findings: [finding(), finding({ id: 'other', entityIds: ['h1'], entity: 'holding', field: 'assetClass', kind: 'holding-class', value: { equals: 'Bonds' }, valueIds: [], expectedRows: undefined })],
      dropped: ['suggestion 3 was not used: its filter matches 5 transactions, not 6.'],
      userSetIds: new Set(['t9']),
    });
    expect(g.matched).toEqual(['grocer']);
    expect(g.missed).toEqual(['other']);
    expect(g.falsePositives).toHaveLength(1);
    expect(g.userSetTouched).toBe(1);
    expect(g.bulkCountWrong).toEqual([{ finding: 'grocer', expected: 3, got: 2 }]);
    expect(g.droppedForCount).toBe(1);
    const t = totals([{ grades: g, clean: false }]);
    expect(t.recall).toBe(0.5);
    expect(t.precision).toBe(0.5);
    expect(t.byKind.find((k) => k.kind === 'holding-class')).toMatchObject({ planted: 1, found: 0, recall: 0 });
  });
  it('every suggestion on a clean household is a false positive', () => {
    const g = gradeHousehold({ stored: [stored()], findings: [], dropped: [], userSetIds: new Set() });
    expect(totals([{ grades: g, clean: true }]).cleanFalsePositives).toBe(1);
  });
  it('checks reasons against the copy rules', () => {
    expect(reasonProblem('Fresh Basket is a grocery store, so these belong in Groceries.')).toBeNull();
    expect(reasonProblem('A grocer; move it.')).toMatch(/semicolon/);
    expect(reasonProblem('Move t12 to groceries.')).toMatch(/ref/);
    expect(reasonProblem('Set propertyAccountId to the rental.')).toMatch(/field name/);
    expect(reasonProblem('One. Two.')).toMatch(/one sentence/);
  });
  it('reads a rubric answer, clamped and in range', () => {
    const r = parseRubric({ scores: [{ index: 0, usefulness: 9, why: 'x' }, { index: 5, usefulness: 3, why: 'y' }], worst: 'w' }, 'sonnet', 2);
    expect(r.scores).toEqual([{ index: 0, usefulness: 5, why: 'x' }]);
    expect(r.mean).toBe(5);
  });
});
