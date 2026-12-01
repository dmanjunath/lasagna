import { describe, expect, it } from 'vitest';
import {
  matchAsks,
  matchDraftFrom,
  matchErrors,
  matchFormView,
  matchReadLine,
  matchSummary,
  matchUpdates,
  pickRate,
  planAnswerFrom,
  rateChoice,
  type StoredMatch,
} from '../employer-match';

const read = (over: Partial<StoredMatch> = {}): StoredMatch => ({
  hasWorkplacePlan: true,
  employerMatchText: '50% of what I put in, up to 6% of pay',
  employerMatchRatePct: 50,
  employerMatchLimitPct: 6,
  employerMatchSource: 'model',
  employerMatchReadAt: '2026-11-27T10:00:00.000Z',
  ...over,
});

describe('matchReadLine', () => {
  it('says what the model read, in every result state', () => {
    expect(matchReadLine(read())).toBe('We read this as 50% of what you put in, up to 6% of pay.');
    expect(matchReadLine(read({ employerMatchLimitPct: null }))).toBe('We read this as 50% of what you put in.');
    expect(matchReadLine(read({ employerMatchRatePct: null }))).toBe('We read this as a match on up to 6% of your pay.');
    expect(matchReadLine(read({ employerMatchRatePct: null, employerMatchLimitPct: null }))).toBe('We could not read this.');
    expect(matchReadLine(read({ employerMatchRatePct: 0, employerMatchLimitPct: null }))).toBe('We read this as no employer match.');
  });

  it('says the numbers are theirs once they set them', () => {
    expect(matchReadLine(read({ employerMatchSource: 'user' }))).toBe('Your employer matches 50% of what you put in, up to 6% of pay. We use these numbers, not the words above.');
    expect(matchReadLine(read({ employerMatchSource: 'user', employerMatchText: null }))).toBe('Your employer matches 50% of what you put in, up to 6% of pay.');
    expect(matchReadLine(read({ employerMatchSource: 'user', employerMatchText: null, employerMatchRatePct: 0, employerMatchLimitPct: null }))).toBe('Your employer does not match.');
    expect(matchReadLine(read({ employerMatchSource: 'user', employerMatchText: null, employerMatchRatePct: null }))).toBe('Your employer matches up to 6% of your pay.');
  });

  it('says numbers that were not read (the old single match) as the employer\'s, and keeps them in view while words are typed', () => {
    const backfilled = read({ employerMatchText: null, employerMatchRatePct: 100, employerMatchLimitPct: 4, employerMatchSource: null, employerMatchReadAt: null });
    expect(matchReadLine(backfilled)).toBe('Your employer matches 100% of what you put in, up to 4% of pay.');
    expect(matchFormView({ ...matchDraftFrom(backfilled), text: 'Half up to 6%' }, backfilled).line).toBe('Your employer matches 100% of what you put in, up to 4% of pay.');
  });

  it('says nothing with no plan, or nothing written and nothing set', () => {
    expect(matchReadLine(read({ hasWorkplacePlan: false }))).toBeNull();
    expect(matchReadLine(read({ employerMatchText: null, employerMatchRatePct: null, employerMatchLimitPct: null, employerMatchSource: null }))).toBeNull();
  });
});

describe('matchAsks', () => {
  it('asks only for the missing numbers', () => {
    expect(matchAsks(read())).toEqual({ rate: false, limit: false });
    expect(matchAsks(read({ employerMatchLimitPct: null }))).toEqual({ rate: false, limit: true });
    expect(matchAsks(read({ employerMatchRatePct: null }))).toEqual({ rate: true, limit: false });
    expect(matchAsks(read({ employerMatchRatePct: null, employerMatchLimitPct: null }))).toEqual({ rate: true, limit: true });
  });

  it('asks nothing for no match, no plan, or no words', () => {
    expect(matchAsks(read({ employerMatchRatePct: 0, employerMatchLimitPct: null }))).toEqual({ rate: false, limit: false });
    expect(matchAsks(read({ hasWorkplacePlan: false }))).toEqual({ rate: false, limit: false });
    expect(matchAsks(read({ employerMatchText: null, employerMatchRatePct: null, employerMatchLimitPct: null }))).toEqual({ rate: false, limit: false });
  });
});

describe('matchFormView', () => {
  it('shows the read while the words are the ones read', () => {
    const d = matchDraftFrom(read());
    expect(matchFormView(d, read())).toEqual({ line: 'We read this as 50% of what you put in, up to 6% of pay.', askRate: false, askLimit: false, canEdit: true });
    expect(matchFormView({ ...d, text: 'Dollar for dollar' }, read()).line).toBeNull();
  });

  it('opens both numbers on Edit, and the follow-ups ask for what is missing', () => {
    const d = matchDraftFrom(read({ employerMatchLimitPct: null }));
    expect(matchFormView({ ...d, editing: true }, read())).toMatchObject({ line: null, askRate: true, askLimit: true });
    expect(matchFormView(d, read({ employerMatchLimitPct: null }))).toMatchObject({ askRate: false, askLimit: true, canEdit: true });
    const unreadable = read({ employerMatchRatePct: null, employerMatchLimitPct: null });
    expect(matchFormView(matchDraftFrom(unreadable), unreadable)).toMatchObject({ line: 'We could not read this.', askRate: true, askLimit: true, canEdit: false });
  });

  it('does not claim a read the model has not made yet (no read time), and still asks for what is missing', () => {
    const unread = read({ employerMatchReadAt: null, employerMatchLimitPct: null });
    expect(matchFormView(matchDraftFrom(unread), unread)).toEqual({ line: null, askRate: false, askLimit: true, canEdit: false });
    const kept = read({ employerMatchReadAt: null });
    expect(matchFormView(matchDraftFrom(kept), kept).line).toBeNull();
  });

  it('shows nothing without Yes', () => {
    expect(matchFormView({ ...matchDraftFrom(read()), plan: 'no' }, read()).line).toBeNull();
  });
});

describe('matchUpdates', () => {
  it('sends No as no plan, and nothing for no answer', () => {
    expect(matchUpdates({ ...matchDraftFrom(null), plan: 'no' })).toEqual({ hasWorkplacePlan: false });
    expect(matchUpdates(matchDraftFrom(null))).toEqual({});
  });

  it('sends the words, and the numbers only once they typed one', () => {
    const d = matchDraftFrom(read());
    expect(matchUpdates({ ...d, text: '  Half up to 6%  ' })).toEqual({ hasWorkplacePlan: true, employerMatchText: 'Half up to 6%' });
    expect(matchUpdates({ ...d, limit: '5', numbersTouched: true })).toEqual({
      hasWorkplacePlan: true, employerMatchText: '50% of what I put in, up to 6% of pay', employerMatchRatePct: 50, employerMatchLimitPct: 5,
    });
    expect(matchUpdates({ ...d, text: '', rate: '', limit: '', numbersTouched: true })).toEqual({
      hasWorkplacePlan: true, employerMatchText: null, employerMatchRatePct: null, employerMatchLimitPct: null,
    });
  });
});

describe('the rate choice', () => {
  it('is 100%, 50% or Other', () => {
    const d = matchDraftFrom(null);
    expect(rateChoice({ ...d, rate: '100' })).toBe('100');
    expect(rateChoice({ ...d, rate: '50' })).toBe('50');
    expect(rateChoice({ ...d, rate: '25' })).toBe('other');
    expect(rateChoice({ ...d, rate: '' })).toBe('');
    expect(rateChoice({ ...d, rate: '', rateOther: true })).toBe('other');
  });

  it('a pick is a number they set', () => {
    const d = matchDraftFrom(null);
    expect(pickRate(d, '50')).toEqual({ rate: '50', rateOther: false, numbersTouched: true });
    expect(pickRate({ ...d, rate: '50' }, 'other')).toEqual({ rate: '', rateOther: true, numbersTouched: true });
  });
});

describe('matchErrors', () => {
  it('holds the rate to 0 to 200 and the limit to 0 to 100', () => {
    const d = { ...matchDraftFrom(null), plan: 'yes' as const, numbersTouched: true };
    expect(matchErrors({ ...d, rate: '150', limit: '6' })).toEqual({});
    expect(matchErrors({ ...d, rate: '201' })).toEqual({ rate: 'Between 0 and 200' });
    expect(matchErrors({ ...d, limit: '101' })).toEqual({ limit: 'Between 0 and 100' });
  });
});

describe('the Settings rows', () => {
  it('summarises the match', () => {
    expect(matchSummary(read())).toBe('50% up to 6% of pay');
    expect(matchSummary(read({ employerMatchLimitPct: null }))).toBe('50% of what you put in');
    expect(matchSummary(read({ employerMatchRatePct: null }))).toBe('Up to 6% of pay');
    expect(matchSummary(read({ employerMatchRatePct: 0, employerMatchLimitPct: null }))).toBe('No match');
    expect(matchSummary(read({ employerMatchRatePct: null, employerMatchLimitPct: null }))).toBeNull();
    expect(matchSummary(read({ hasWorkplacePlan: false }))).toBeNull();
  });

  it('reads the plan answer, and an older API from its single match', () => {
    expect(planAnswerFrom(read())).toBe('yes');
    expect(planAnswerFrom(read({ hasWorkplacePlan: false }))).toBe('no');
    expect(planAnswerFrom({ hasWorkplacePlan: null })).toBe('');
    expect(planAnswerFrom({ employerMatchPercent: 4 })).toBe('yes');
    expect(planAnswerFrom({ workplaceContributionPercent: 6 })).toBe('yes');
    expect(planAnswerFrom(null)).toBe('');
  });
});
