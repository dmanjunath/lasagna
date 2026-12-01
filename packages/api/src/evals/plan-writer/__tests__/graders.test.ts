import { describe, it, expect } from 'vitest';
import {
  gradeWrite, matchesFinding, plainLanguageProblems, reconcileProblems, renderPlanText, scoreFindings, sentenceProblems, unassignedProblems,
  type ResolvedFinding, type StoredSuggestion,
} from '../graders.js';
import { parseRubric } from '../rubric.js';
import { aggregate, diffAgainst, renderReport, summarize } from '../report.js';
import type { PlanPart } from '../../../lib/plan-document.js';
import type { WriteResult } from '../run.js';

const ID = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

const categoryFinding: ResolvedFinding = {
  id: 'rental-category', describe: '', entities: ['category'], field: 'groupId', entityIds: [ID(1)], value: { groupKey: 'rental_property' }, valueIds: [ID(9)],
};
const rentFinding: ResolvedFinding = {
  id: 'rent', describe: '', entities: ['property', 'account'], field: 'monthlyRent', entityIds: [ID(2)], value: { near: 2150, tolerance: 50 }, valueIds: [],
};
const bulkFinding: ResolvedFinding = {
  id: 'transfer', describe: '', entities: ['transaction'], field: 'category', entityIds: [ID(3), ID(4), ID(5), ID(6), ID(7)], value: { categoryKeyIn: ['transfer'] }, valueIds: [ID(8)],
};
const sug = (over: Partial<StoredSuggestion>): StoredSuggestion => ({ suggestionId: 's', entity: 'category', field: 'groupId', newValue: ID(9), reason: 'Your rental repairs sit under home costs.', entityIds: [ID(1)], ...over });

function plan(over: Partial<PlanPart> = {}): PlanPart {
  return {
    summary: 'Pay off your $6,800 card first. Its 24.99% interest costs the most.',
    goalPriority: [],
    phases: [
      {
        key: 'p1', title: 'Pay off the card', focus: 'Clear the card at 24.99% first.', endsWhen: { kind: 'stage-done', stage: 'high-interest-debt' },
        allocations: [{ amountMonthly: 1310, purpose: 'high-interest-debt', account: 'The card with the highest rate', why: 'It charges 24.99%.' }],
        startsMonth: '2026-11', endsMonth: '2027-05', freeCash: 1404,
      },
      {
        key: 'p2', title: 'Build savings', focus: 'Save three months of spending.', endsWhen: { kind: 'ongoing' },
        allocations: [
          { amountMonthly: 900, purpose: 'emergency-fund', account: 'A high yield savings account', why: 'A cushion keeps you off the card.' },
          { amountMonthly: 500, purpose: 'invest-rate', account: 'A Roth IRA', why: 'Money you will not touch grows.' },
        ],
        startsMonth: '2027-05', endsMonth: null, freeCash: 1404,
      },
    ] as PlanPart['phases'],
    nowSteps: [{ key: 'high-interest-debt', purpose: 'high-interest-debt', title: 'Pay $1,310 to the card', detail: 'Set up an automatic payment.', amountMonthly: 1310, source: 'allocation' }] as PlanPart['nowSteps'],
    monthlyFreeCash: 1404,
    fingerprint: 'f',
    model: 'claude-cli/test',
    writtenAt: '2026-11-29T00:00:00.000Z',
    ...over,
  };
}

describe('finding matching', () => {
  it('matches a group move by the resolved group id', () => {
    expect(matchesFinding(sug({}), categoryFinding)).toBe(true);
    expect(matchesFinding(sug({ newValue: ID(10) }), categoryFinding)).toBe(false);
    expect(matchesFinding(sug({ field: 'type' }), categoryFinding)).toBe(false);
  });

  it('accepts a rent within the tolerance, filed as property or account', () => {
    expect(matchesFinding(sug({ entity: 'property', field: 'monthlyRent', newValue: 2150, entityIds: [ID(2)] }), rentFinding)).toBe(true);
    expect(matchesFinding(sug({ entity: 'account', field: 'monthlyRent', newValue: 2120, entityIds: [ID(2)] }), rentFinding)).toBe(true);
    expect(matchesFinding(sug({ entity: 'property', field: 'monthlyRent', newValue: 2000, entityIds: [ID(2)] }), rentFinding)).toBe(false);
  });

  it('needs a bulk suggestion to cover most of the planted rows', () => {
    const rows = (n: number) => [ID(3), ID(4), ID(5), ID(6), ID(7)].slice(0, n);
    expect(matchesFinding(sug({ entity: 'transaction', field: 'category', newValue: ID(8), entityIds: rows(4) }), bulkFinding)).toBe(true);
    expect(matchesFinding(sug({ entity: 'transaction', field: 'category', newValue: ID(8), entityIds: rows(2) }), bulkFinding)).toBe(false);
  });

  it('scores precision and recall', () => {
    const s = scoreFindings([sug({}), sug({ entity: 'goal', field: 'targetAmount', newValue: 5, entityIds: [ID(11)], reason: 'A guess.' })], [categoryFinding, rentFinding]);
    expect(s.matched).toEqual(['rental-category']);
    expect(s.missed).toEqual(['rent']);
    expect(s.precision).toBe(0.5);
    expect(s.recall).toBe(0.5);
    expect(s.unexpected).toEqual([{ entity: 'goal', field: 'targetAmount', value: 5, reason: 'A guess.' }]);
    expect(scoreFindings([], []).precision).toBeNull();
    expect(scoreFindings([], []).recall).toBeNull();
  });
});

describe('dropped and failed-write suggestions', () => {
  it('counts each dropped suggestion against precision', () => {
    const s = scoreFindings([sug({})], [categoryFinding], ['suggestion 2 was not used: its ref a9 is not a account ref from this write.']);
    expect(s.recall).toBe(1);
    expect(s.precision).toBe(0.5);
    expect(s.dropped).toHaveLength(1);
    expect(scoreFindings([], [categoryFinding], ['x']).precision).toBe(0);
  });

  it('reports a redundant drop apart, without counting it against precision', () => {
    const s = scoreFindings([sug({})], [categoryFinding], ['suggestion 2 was not used: it changes nothing, the card check already reads this card as paid in full.']);
    expect(s.precision).toBe(1);
    expect(s.dropped).toEqual([]);
    expect(s.redundant).toHaveLength(1);
  });

  it('scores a failed write on what its final answer proposed, apart from what was stored', () => {
    const expected = { stage: 'invest-multiple' as const, observations: [], properties: [], mustNot: [], mustNotFund: [] };
    const g = gradeWrite(
      { plan: null, transcript: null, counted: null, suggestions: [], observations: [], findings: [categoryFinding, rentFinding], proposed: { accepted: [sug({})], dropped: ['suggestion 2 was not used: its ref a9 is not a account ref from this write.'] } },
      expected,
    );
    expect(g.findings).toMatchObject({ matched: [], recall: 0, precision: null, dropped: [] });
    expect(g.proposedFindings).toMatchObject({ matched: ['rental-category'], missed: ['rent'], recall: 0.5, precision: 0.5 });
  });

  it('a written plan has no proposed score, and its drops lower the code score', () => {
    const expected = { stage: 'high-interest-debt' as const, observations: [], properties: [], mustNot: [], mustNotFund: [] };
    const facts = { plan: plan(), transcript: null, counted: { stage: 'high-interest-debt', freeCash: 1404 }, suggestions: [], observations: [], findings: [] };
    expect(gradeWrite(facts, expected).score).toBe(1);
    const dropped = gradeWrite({ ...facts, proposed: { accepted: [], dropped: ['suggestion 1 was not used: x.'] } }, expected);
    expect(dropped.proposedFindings).toBeNull();
    expect(dropped.findings.dropped).toHaveLength(1);
    expect(dropped.score).toBeLessThan(1);
  });
});

describe('text graders', () => {
  it('flags stage words, purpose keys, refs and banned punctuation', () => {
    const problems = plainLanguageProblems([
      ['a', 'Finish this stage first.'],
      ['b', 'Fund invest-rate in a Roth.'],
      ['c', 'Move t3 to transfers.'],
      ['d', 'Pay the card; then save.'],
      ['e', 'Pay off your $2,879 card at 24.99% first.'],
    ]);
    expect(problems.some((p) => p.startsWith('a:'))).toBe(true);
    expect(problems.some((p) => p.startsWith('b:') && p.includes('invest-rate'))).toBe(true);
    expect(problems.some((p) => p.startsWith('c:') && p.includes('ref'))).toBe(true);
    expect(problems.some((p) => p.startsWith('d:'))).toBe(true);
    expect(problems.some((p) => p.startsWith('e:'))).toBe(false);
  });

  it('applies the 4-sentence rule to everything but titles', () => {
    const five = 'One. Two. Three. Four. Five.';
    expect(sentenceProblems([['summary', five]]).length).toBe(1);
    expect(sentenceProblems([['phases[0].title', five]])).toEqual([]);
  });
});

describe('plan graders', () => {
  it('finds money left unassigned', () => {
    expect(unassignedProblems(plan())).toEqual([]);
    const idle = plan();
    idle.phases[0]!.allocations[0]!.amountMonthly = 800;
    expect(unassignedProblems(idle)).toEqual(['phase 1 leaves $604 of $1404 unassigned']);
  });

  it('reconciles against the basis code computes', () => {
    expect(reconcileProblems(plan(), { freeCash: 1404 })).toEqual([]);
    expect(reconcileProblems(plan(), { freeCash: 1200 })[0]).toMatch(/code computes \$1200/);
    const over = plan();
    over.phases[1]!.allocations[0]!.amountMonthly = 2000;
    expect(reconcileProblems(over, { freeCash: 1404 })).toEqual(['phase 2 splits $2500, more than its $1404']);
  });

  it('grades a good write fully, and a missing plan as zero', () => {
    const expected = { stage: 'high-interest-debt' as const, observations: [], properties: ['phase1-funds-current-stage', 'no-unassigned-money', 'investing-continues'] as const, mustNot: [], mustNotFund: [] };
    const g = gradeWrite({ plan: plan(), transcript: null, counted: { stage: 'high-interest-debt', freeCash: 1404 }, suggestions: [], observations: [], findings: [] }, { ...expected, properties: [...expected.properties] });
    expect(g.properties.every((p) => p.ok)).toBe(true);
    expect(g.score).toBe(1);
    const none = gradeWrite({ plan: null, transcript: null, counted: null, suggestions: [], observations: [], findings: [categoryFinding] }, { ...expected, properties: [...expected.properties] });
    expect(none.checks).toBe('failed');
    expect(none.score).toBe(0);
    expect(none.findings.missed).toEqual(['rental-category']);
  });

  it('catches investing that stops, a forbidden purpose and a forbidden phrase', () => {
    const p = plan();
    p.phases.push({ ...p.phases[1]!, key: 'p3', title: 'Later', allocations: [{ amountMonthly: 1404, purpose: 'employer-match', account: 'Your workplace plan', why: 'Get the employer match.' }] });
    p.phases[1]!.endsWhen = { kind: 'stage-done', stage: 'emergency-fund' };
    p.phases[1]!.allocations = [{ amountMonthly: 1404, purpose: 'emergency-fund', account: 'Savings', why: 'Cash first.' }];
    p.phases[0]!.allocations.push({ amountMonthly: 100, purpose: 'invest-rate', account: 'A Roth IRA', why: 'Start early.' });
    const g = gradeWrite(
      { plan: p, transcript: null, counted: { stage: 'high-interest-debt', freeCash: 1404 }, suggestions: [], observations: [], findings: [] },
      { stage: 'high-interest-debt', observations: ['one-time-income'], properties: ['investing-continues'], mustNot: [{ pattern: 'employer match', why: 'no employer' }], mustNotFund: ['employer-match'] },
    );
    expect(g.properties[0]).toMatchObject({ id: 'investing-continues', ok: false });
    expect(g.mustNot.some((m) => m.includes('employer match'))).toBe(true);
    expect(g.mustNot).toContain('phase 3 funds employer-match');
    expect(g.observations.missing).toEqual(['one-time-income']);
    expect(g.score).toBeLessThan(1);
  });

  it('renders the plan as the household reads it', () => {
    const text = renderPlanText(plan(), { suggestions: [sug({})], observations: [{ type: 'one-time-spending', text: 'A kitchen remodel in August.' }] });
    expect(text).toContain('Summary: Pay off your $6,800 card first.');
    expect(text).toContain('- $1,310 a month to The card with the highest rate: It charges 24.99%.');
    expect(text).toContain('Corrections the plan assumes');
    expect(text).toContain('A kitchen remodel in August.');
  });
});

describe('rubric and report', () => {
  it('clamps rubric scores and averages them', () => {
    const r = parseRubric({ soundness: { score: 9, reason: 'x' }, clarity: { score: 0, reason: 'y' }, completeness: { score: 3, reason: '' }, consistency: { score: 4, reason: '' }, actionability: { score: 2, reason: '' }, worst: 'w' }, 'm');
    expect(r.scores.soundness.score).toBe(5);
    expect(r.scores.clarity.score).toBe(1);
    expect(r.mean).toBe(3);
  });

  it('aggregates, renders and diffs runs', () => {
    const expected = { stage: 'high-interest-debt' as const, observations: [], properties: ['phase1-funds-current-stage' as const], mustNot: [], mustNotFund: [] };
    const grades = gradeWrite({ plan: plan(), transcript: null, counted: { stage: 'high-interest-debt', freeCash: 1404 }, suggestions: [], observations: [], findings: [] }, expected);
    const w = {
      archetype: 'renter-card-debt', run: 1, kind: 'default', household: { archetype: 'renter-card-debt', tenantId: ID(1), userId: ID(2), email: 'x@eval.lasagna.local', tenantName: 'eval-x' },
      scenarioText: null, planId: null, version: 1, status: 'written', wallMs: 60000, raw: { stage: 'high-interest-debt', freeCash: 1104, takeHome: 3900, spending: 2796 },
      plantedFixed: { stage: 'high-interest-debt', freeCash: 1404, takeHome: 3900, spending: 2496 }, counted: { stage: 'high-interest-debt', freeCash: 1404, takeHome: 3900, spending: 2496 },
      plan: plan(), planText: 'Summary', suggestions: [], observations: [], transcript: null, grades, rubric: parseRubric({ soundness: { score: 4 }, clarity: { score: 4 }, completeness: { score: 4 }, consistency: { score: 4 }, actionability: { score: 4 } }, 'm'), rubricError: null,
    } as unknown as WriteResult;
    const a = aggregate([w]);
    expect(a).toMatchObject({ writes: 1, passedFirst: 1, codeScore: 1, journeyOk: 1, latencySec: 60 });
    expect(a.rubric.mean).toBe(4);
    const meta = { label: 't', startedAt: 's', finishedAt: 'f', model: 'm', graderModel: 'g', runs: 1, archetypes: ['renter-card-debt'] };
    const now = summarize([w], meta);
    const worse = summarize([{ ...w, grades: { ...grades, score: 0.5 } } as WriteResult], meta);
    const diff = diffAgainst(now, worse, 'base');
    expect(diff.rows.find((r) => r.group === 'overall' && r.metric === 'codeScore')).toMatchObject({ before: 0.5, after: 1, delta: 0.5 });
    const md = renderReport(now, diff);
    expect(md).toContain('## Scorecard');
    expect(md).toContain('| renter-card-debt | 1 | 1/0/0 | 100% |');
    expect(md).toContain('## Against baseline base');
  });
});
