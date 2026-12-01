import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import { ChatStoreProvider } from '../../lib/chat-store';
import type { Insight } from '../../hooks/useInsights';
import type { JourneyStage } from '../../lib/journey';
import { ActionsSection, LevelSection } from '../simple-home';

/**
 * Actions on home stand apart from the path.
 *
 * They used to be drawn inside the level section, which filtered them to the
 * step being stood on. That put the list behind the path: somebody with no
 * profile yet, and somebody whose path request failed, both saw an empty panel
 * while ten actions sat open on their account, and somebody standing on a step
 * saw only the few that happened to name it.
 *
 * The two are separate sections now, so the independence is structural rather
 * than something a branch has to remember: `ActionsSection` is handed no path
 * input at all and has nothing to filter on. These tests hold that boundary in
 * place, and hold the ranking that decides which three of them home shows.
 *
 * Rendered to static markup rather than driven in a browser: the question is
 * what each component puts on the page for a given set of props, which is a
 * pure function of them, and no DOM is needed to read the answer.
 */

const noop = () => {};

function action(
  id: string,
  title: string,
  over: Partial<Insight> = {},
): Insight {
  return {
    id,
    category: 'savings',
    urgency: 'medium',
    type: 'savings',
    title,
    description: 'What to do and why.',
    impact: '+$120/yr',
    impactColor: 'green',
    chatPrompt: null,
    generatedBy: 'ai',
    createdAt: '2026-01-01T00:00:00.000Z',
    pathStepKey: null,
    effort: 'quick',
    ...over,
  };
}

const STAGES: JourneyStage[] = [
  { key: 'starter-fund', order: 1, title: 'Save a starter emergency fund of $1,000', subtitle: 'Cash set aside for the first surprise bill', unit: 'usd', target: 1000, current: 1400, progress: 100, status: 'done', markedByUser: false },
  { key: 'emergency-fund', order: 2, title: 'Emergency fund', subtitle: 'Three months of costs', unit: 'usd', target: 10000, current: 4000, progress: 40, status: 'current', markedByUser: false },
  { key: 'invest-rate', order: 3, title: 'Save and invest 18% of your income each month', subtitle: 'You save 10% now', unit: 'pct', target: 18, current: 10, progress: 56, status: 'upcoming', markedByUser: false },
];

function renderActions(actions: Insight[], over: { loading?: boolean; generating?: boolean; failed?: boolean; refreshing?: boolean } = {}) {
  return renderToStaticMarkup(
    <Router ssrPath="/">
      <ChatStoreProvider>
        <ActionsSection
          actions={actions}
          loading={over.loading ?? false}
          failed={over.failed}
          refreshing={over.refreshing}
          generating={over.generating ?? false}
          onGenerate={noop}
          onComplete={noop}
          onSnooze={noop}
          onDismiss={noop}
        />
      </ChatStoreProvider>
    </Router>,
  );
}

function renderLevel(stages: JourneyStage[], currentStageKey: string, canMark = true) {
  return renderToStaticMarkup(
    <Router ssrPath="/">
      <ChatStoreProvider>
        <LevelSection
          stages={stages}
          currentStageKey={currentStageKey}
          canMark={canMark}
          loading={false}
          onHelp={noop}
          onDid={noop}
          onSetupProfile={noop}
        />
      </ChatStoreProvider>
    </Router>,
  );
}

/** The rendered words, with the markup taken out. */
const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

describe('actions are shown whatever the path is doing', () => {
  const open = [
    action('a1', 'Move idle cash to a high yield account'),
    action('a2', 'Raise your 401k contribution to the match'),
  ];

  it('shows open actions, none of which serves a step', () => {
    const html = renderActions(open);
    for (const a of open) expect(words(html)).toContain(a.title);
  });

  it('shows an action that does serve a step, without singling it out', () => {
    const html = renderActions([action('a1', 'Top up the buffer', { pathStepKey: 'emergency-fund' }), ...open]);
    // Every open action is shown. The step it names changes nothing here.
    expect(words(html)).toContain('Top up the buffer');
    for (const a of open) expect(words(html)).toContain(a.title);
  });

  it('offers to generate when there is no action at all', () => {
    expect(words(renderActions([]))).toContain('Generate actions');
  });

});

describe('home leads with what can actually be finished', () => {
  it('puts a quick action above an involved one that is more urgent', () => {
    // The case that prompted this: a critical backdoor Roth conversion runs for
    // months, and a payroll change takes ten minutes. Ranked on urgency alone
    // the ten-minute one never surfaced.
    const html = words(
      renderActions([
        action('slow', 'Convert your backdoor Roth contributions', { effort: 'involved', urgency: 'critical' }),
        action('fast', 'Raise your HSA payroll election', { effort: 'quick', urgency: 'low' }),
      ]),
    );
    expect(html.indexOf('Raise your HSA payroll election')).toBeLessThan(
      html.indexOf('Convert your backdoor Roth contributions'),
    );
  });

  it('sorts an unrated action as moderate, between quick and involved', () => {
    const html = words(
      renderActions([
        action('slow', 'Involved action', { effort: 'involved' }),
        action('none', 'Unrated action', { effort: null }),
        action('fast', 'Quick action', { effort: 'quick' }),
      ]),
    );
    expect(html.indexOf('Quick action')).toBeLessThan(html.indexOf('Unrated action'));
    expect(html.indexOf('Unrated action')).toBeLessThan(html.indexOf('Involved action'));
  });

  it('keeps every action written before effort existed on the list', () => {
    // All null, which is what an untouched database looks like. Ranking must
    // still produce three rows rather than treating them all as unshowable.
    const many = Array.from({ length: 8 }, (_, i) =>
      action(`a${i}`, `Legacy action ${i}`, { effort: null }),
    );
    const html = words(renderActions(many));
    expect(html).toContain('Legacy action 0');
    expect(html).toContain('View all');
  });

  it('puts the urgent ones above the rest at equal effort', () => {
    const html = words(
      renderActions([
        action('low', 'Review your subscriptions', { urgency: 'low' }),
        action('high', 'Cover the overdraft', { urgency: 'high' }),
      ]),
    );
    expect(html.indexOf('Cover the overdraft')).toBeLessThan(html.indexOf('Review your subscriptions'));
  });

  it('breaks a tie on the newer action', () => {
    const html = words(
      renderActions([
        action('older', 'Older action', { createdAt: '2026-01-01T00:00:00.000Z' }),
        action('newer', 'Newer action', { createdAt: '2026-02-01T00:00:00.000Z' }),
      ]),
    );
    expect(html.indexOf('Newer action')).toBeLessThan(html.indexOf('Older action'));
  });

  it('stops at three and offers the way to the others', () => {
    const many = Array.from({ length: 8 }, (_, i) => action(`a${i}`, `Action number ${i}`));
    const html = words(renderActions(many));
    for (const i of [0, 1, 2]) expect(html).toContain(`Action number ${i}`);
    for (const i of [3, 4, 5, 6, 7]) expect(html).not.toContain(`Action number ${i}`);
    expect(html).toContain('View all');
  });

  it('does not offer the way to others at exactly three', () => {
    const three = Array.from({ length: 3 }, (_, i) => action(`a${i}`, `Action number ${i}`));
    const html = words(renderActions(three));
    for (const i of [0, 1, 2]) expect(html).toContain(`Action number ${i}`);
    expect(html).not.toContain('View all');
  });

  it('does not offer the way to others when it is showing all of them', () => {
    const html = words(renderActions([action('a1', 'The only action')]));
    expect(html).toContain('The only action');
    expect(html).not.toContain('View all');
  });
});

/**
 * Home is the only actions surface with no producer filter, so it is the only
 * embedded one that meets a detected row at all, and it read the wire row
 * directly. That printed the row's stored `impact` verbatim: green pills reading
 * "Saves $367/mo" on four rows whose whole offer is to go and look. It was
 * invisible only because five quicker rows happened to fill the shortlist.
 */
describe('home reads a detected row the same way the full surfaces do', () => {
  const detected = (over: Partial<Insight> = {}): Insight =>
    action('c1', 'Check what drove Groceries up', {
      producer: 'spend-cuts',
      type: 'spending',
      category: 'general',
      // The label as the detector stores it today. The old prescriptive one is
      // passed explicitly below, because the point is that home prints neither.
      impact: '$367 above usual',
      monthlyValue: 367.42,
      oneTimeValue: null,
      evidence: 'Groceries was $1,132.50 in August 2026, up 86% on your usual $264.71.',
      ...over,
    });

  it('prints the figure as an amount, not as the stored words', () => {
    const html = words(renderActions([detected()]));
    expect(html).toContain('Check what drove Groceries up');
    expect(html).toContain('about $367 a month');
    expect(html).not.toContain('above usual');
  });

  it('prints no savings claim even when the stored label still carries one', () => {
    // A row written before the stored wording was fixed, which is what sits in
    // the table until that household is recomputed.
    const html = words(renderActions([detected({ impact: 'Saves $367/mo' })]));
    expect(html).not.toContain('Saves $367/mo');
    expect(html).not.toContain('Saves');
    expect(html).toContain('about $367 a month');
  });

  it('still prints a written row\'s own impact words', () => {
    const html = words(renderActions([action('a1', 'Raise your HSA payroll election')]));
    expect(html).toContain('+$120/yr');
  });
});

describe('the level section is the ladder, and nothing about actions', () => {
  it('says nothing about actions while standing on a step', () => {
    const html = words(renderLevel(STAGES, 'emergency-fund'));
    expect(html).toContain('Emergency fund');
    expect(html).not.toContain('Generate actions');
    expect(html).not.toContain('All actions');
    expect(html).not.toContain('for this step');
  });

  it('names the section as every other journey surface does, now that the stages are the same for everyone', () => {
    const html = words(renderLevel(STAGES, 'emergency-fund'));
    expect(html).toContain('Financial journey');
    expect(html).not.toContain('Personalized');
  });

  it('stands on the current stage, with its bar, and offers Mark done but never Not applicable', () => {
    const html = words(renderLevel(STAGES, 'emergency-fund'));
    expect(html).toContain('$4,000 of $10,000');
    expect(html).toContain('Mark done');
    expect(html).not.toContain('Not applicable');
  });

  it('offers no tick to a demo account, whose every write the API refuses', () => {
    expect(words(renderLevel(STAGES, 'emergency-fund', false))).not.toContain('Mark done');
  });

  it('offers no tick on stage 8 once reached', () => {
    const fi: JourneyStage = { key: 'financial-independence', order: 8, title: 'Reach financial independence', subtitle: null, unit: 'usd', target: null, current: 0, progress: null, status: 'ongoing', markedByUser: false };
    expect(words(renderLevel([fi], 'financial-independence'))).not.toContain('Mark done');
  });

  it('still asks for a profile when there is no journey, and still says nothing about actions', () => {
    const html = words(renderLevel([], ''));
    expect(html).toContain('Set up your profile');
    expect(html).not.toContain('Generate actions');
  });
});

describe('a failed actions fetch is not an empty list', () => {
  it('says the actions did not load, and does not offer to generate them', () => {
    const text = words(renderActions([], { failed: true }));
    expect(text).toContain('Couldn&#x27;t load your actions');
    expect(text).toContain('Try again');
    expect(text).not.toContain('Generate actions');
  });

  it('still offers to generate when the list loaded empty', () => {
    expect(words(renderActions([]))).toContain('Generate actions');
  });
});

describe('a queued refresh is said, not spun', () => {
  const REFRESHING = 'New actions arrive within a day.';

  it('says so under the rows it will replace', () => {
    const html = words(renderActions([action('a1', 'Move idle cash')], { refreshing: true }));
    expect(html).toContain(REFRESHING);
    expect(html).toContain('Move idle cash');
  });

  it('says so in place of the empty prompt, and keeps Generate', () => {
    const html = words(renderActions([], { refreshing: true }));
    expect(html).toContain('New actions arrive within a day, or generate them now.');
    expect(html).not.toContain('Get personalized actions');
    expect(html).toContain('Generate actions');
  });

  it('says nothing about it when no refresh is queued', () => {
    expect(words(renderActions([action('a1', 'Move idle cash')]))).not.toContain('within a day');
  });
});
