import { describe, it, expect } from 'vitest';
import {
  goalMonthlyLine,
  goalsWithoutActions,
  protectionCountLine,
  stageHelpPrompt,
  stageMarkedLine,
  stageMarkControl,
  stagePillLabel,
  stageProgress,
  stageRows,
  stageState,
  withProtectionItem,
  type JourneyStage,
  type ProtectionEntry,
} from '../journey';
import type { FinancialPath } from '../api';

const stage = (over: Partial<JourneyStage> = {}): JourneyStage => ({
  key: 'starter-fund',
  order: 1,
  title: 'Save a starter emergency fund of $1,000',
  subtitle: 'Cash set aside for the first surprise bill',
  unit: 'usd',
  target: 1000,
  current: 400,
  progress: 40,
  status: 'current',
  markedByUser: false,
  ...over,
});

describe('a stage on the rail', () => {
  it('reads upcoming as the rail state future, the rest as they are', () => {
    expect(stageState(stage({ status: 'upcoming' }))).toBe('future');
    expect(stageState(stage({ status: 'done' }))).toBe('done');
    expect(stageState(stage({ status: 'current' }))).toBe('current');
    expect(stageState(stage({ status: 'ongoing' }))).toBe('ongoing');
  });

  it('wears a pill that says its state in words', () => {
    expect(stagePillLabel('done')).toBe('Done');
    expect(stagePillLabel('current')).toBe('You are here');
    expect(stagePillLabel('ongoing')).toBe('Ongoing');
    expect(stagePillLabel('future')).toBe('Ahead');
  });
});

describe('the tick a stage offers', () => {
  it('offers Mark done on the stage you stand on', () => {
    expect(stageMarkControl(stage())).toBe('mark');
  });

  it('offers Mark not done only where the tick is your own', () => {
    expect(stageMarkControl(stage({ status: 'done', markedByUser: true }))).toBe('unmark');
    expect(stageMarkControl(stage({ status: 'done', markedByUser: false }))).toBeNull();
  });

  it('offers nothing on a stage ahead, and nothing on stage 8 once reached', () => {
    expect(stageMarkControl(stage({ status: 'upcoming' }))).toBeNull();
    expect(stageMarkControl(stage({ key: 'financial-independence', status: 'ongoing' }))).toBeNull();
  });
});

describe('the bar a stage shows', () => {
  it('shows the bar and the figures on the stage you stand on', () => {
    expect(stageProgress(stage())).toEqual({ pct: 40, label: '$400 of $1,000' });
  });

  it('shows no bar ahead, because a stage ahead never completes on its own', () => {
    expect(stageProgress(stage({ status: 'upcoming' }))).toBeNull();
  });

  it('shows no bar on a done stage', () => {
    expect(stageProgress(stage({ status: 'done', progress: 100 }))).toBeNull();
  });

  it('shows a percent stage as a bar alone, its figures being in the title and subtitle', () => {
    expect(stageProgress(stage({ key: 'invest-rate', unit: 'pct', target: 20, current: 10, progress: 50 }))).toEqual({ pct: 50, label: null });
  });

  it('shows no bar on a percent stage with nothing saved, since an empty track under "you spend more than you earn" says nothing', () => {
    const pct = { key: 'invest-rate', unit: 'pct' as const, target: 16, progress: 0 };
    expect(stageProgress(stage({ ...pct, current: 0 }))).toBeNull();
    expect(stageProgress(stage({ ...pct, current: -12 }))).toBeNull();
    expect(stageProgress(stage({ ...pct, current: null }))).toBeNull();
  });

  it('shows nothing on a stage with no target', () => {
    expect(stageProgress(stage({ key: 'high-interest-debt', target: null, current: 4200, progress: null }))).toBeNull();
  });
});

describe('the rows inside a stage', () => {
  it('lists the actions that serve the stage, and on the stage you stand on the actions for its unlocked goals', () => {
    const rows = [
      { id: '1', pathStepKey: 'emergency-fund' },
      { id: '2', pathStepKey: null },
      { id: '3', pathStepKey: 'goal:g1' },
      { id: '4', pathStepKey: 'goal:g9' },
      { id: '5', pathStepKey: 'protection:will' },
    ];
    const goals = [{ id: 'g1' }];
    expect(stageRows(rows, { key: 'emergency-fund', status: 'current' }, goals).map((r) => r.id)).toEqual(['1', '3']);
    expect(stageRows(rows, { key: 'emergency-fund', status: 'done' }, goals).map((r) => r.id)).toEqual(['1']);
    expect(stageRows(rows, { key: 'financial-independence', status: 'ongoing' }, goals).map((r) => r.id)).toEqual(['3']);
  });

  it('keeps a goal row only for an unlocked goal the plan has no action for', () => {
    const goals = [{ id: 'g1' }, { id: 'g2' }, { id: 'g3' }];
    const open = [{ pathStepKey: 'goal:g1' }];
    const done = [{ pathStepKey: 'goal:g2' }];
    expect(goalsWithoutActions(goals, open, done).map((g) => g.id)).toEqual(['g3']);
  });

  it('states a goal monthly figure only when there is one', () => {
    expect(goalMonthlyLine({ monthlyContribution: 250 })).toBe('$250 a month');
    expect(goalMonthlyLine({ monthlyContribution: 1234.6 })).toBe('$1,235 a month');
    expect(goalMonthlyLine({ monthlyContribution: 0 })).toBeNull();
    expect(goalMonthlyLine({ monthlyContribution: null })).toBeNull();
  });

  it('counts the protection items ticked', () => {
    expect(protectionCountLine([{ done: true }, { done: false }, { done: false }])).toBe('1 of 3 done');
  });

  it('names a ticked stage by its number, not its whole title', () => {
    expect(stageMarkedLine(stage({ order: 4 }), 'done')).toBe('Step 4 is done');
    expect(stageMarkedLine(stage({ order: 4 }), 'pending')).toBe('Step 4 is not done');
  });

  it('asks chat about the stage by its number and name', () => {
    expect(stageHelpPrompt(stage())).toBe(
      'Walk me through step 1 of my financial journey, "Save a starter emergency fund of $1,000". What exactly should I do on this step?',
    );
  });

  it('writes nothing with dashes, middots or semicolons', () => {
    const lines = [
      stageProgress(stage())?.label ?? '',
      goalMonthlyLine({ monthlyContribution: 250 }) ?? '',
      protectionCountLine([{ done: true }]),
      stageHelpPrompt(stage()),
      ...(['done', 'current', 'ongoing', 'future'] as const).map(stagePillLabel),
    ];
    for (const l of lines) expect(l).not.toMatch(/[—–·;]/);
  });
});

describe('ticking protection items in quick succession', () => {
  const entry = (item: string, done: boolean): ProtectionEntry => ({ key: `protection:${item}`, item, title: item, detail: '', done });
  const path = (...items: ProtectionEntry[]) => ({ protection: items }) as unknown as FinancialPath;

  it('takes only the item a reply answers, so a late reply cannot untick another', () => {
    // Will then trust ticked. The will reply lands after the trust tick, and still says trust is not done.
    const shown = path(entry('will', true), entry('trust', true));
    const lateWillReply = path(entry('will', true), entry('trust', false));
    const next = withProtectionItem(shown, 'will', lateWillReply);
    expect(next?.protection?.map((p) => p.done)).toEqual([true, true]);
  });

  it('puts the box back the way it was when the write fails', () => {
    const shown = path(entry('will', true), entry('trust', true));
    const rolledBack = withProtectionItem(shown, 'will', false);
    expect(rolledBack?.protection?.map((p) => p.done)).toEqual([false, true]);
  });

  it('leaves the data alone when there is none, or the reply lacks the item', () => {
    expect(withProtectionItem(null, 'will', true)).toBeNull();
    const shown = path(entry('will', true));
    expect(withProtectionItem(shown, 'will', path())).toBe(shown);
  });
});
