import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import { ChatStoreProvider } from '../../lib/chat-store';
import type { Insight } from '../../hooks/useInsights';
import type { FinancialPath } from '../../lib/api';
import type { JourneyStage, ProtectionEntry } from '../../lib/journey';
import { ProtectionSection, StageBody, askedStage } from '../financial-level';

/**
 * What an opened stage offers, rendered to static markup: the bar only where
 * it counts, the tick only where the API accepts one, and the rows that serve
 * the stage (open actions, unlocked goals, done actions) in that order.
 */

const noop = () => {};
const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

const stage = (over: Partial<JourneyStage> = {}): JourneyStage => ({
  key: 'emergency-fund',
  order: 4,
  title: 'Build a full emergency fund of $18,000',
  subtitle: '6 months of what you spend',
  unit: 'usd',
  target: 18000,
  current: 6000,
  progress: 33,
  status: 'current',
  markedByUser: false,
  ...over,
});

const action = (id: string, title: string): Insight => ({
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
  pathStepKey: 'emergency-fund',
  effort: 'quick',
});

function body(s: JourneyStage, over: Partial<Parameters<typeof StageBody>[0]> = {}) {
  return words(
    renderToStaticMarkup(
      <Router ssrPath="/financial-level">
        <ChatStoreProvider>
          <StageBody
            stage={s}
            actions={[]}
            done={[]}
            goals={[]}
            canMark
            saving={null}
            onMark={noop}
            onAsk={noop}
            onComplete={noop}
            {...over}
          />
        </ChatStoreProvider>
      </Router>,
    ),
  );
}

describe('an opened stage', () => {
  it('shows the bar, its figures and Mark done on the stage you stand on', () => {
    const html = body(stage());
    expect(html).toContain('$6,000 of $18,000');
    expect(html).toContain('Mark done');
    expect(html).toContain('Walk me through this');
  });

  it('shows a stage ahead without a bar, its figures or a tick', () => {
    const html = body(stage({ status: 'upcoming' }));
    expect(html).toContain('6 months of what you spend');
    expect(html).not.toContain('$6,000 of');
    expect(html).not.toContain('Mark done');
    expect(html).not.toContain('Mark not done');
  });

  it('offers Mark not done only on a stage the user ticked', () => {
    expect(body(stage({ status: 'done', progress: 100, markedByUser: true }))).toContain('Mark not done');
    expect(body(stage({ status: 'done', progress: 100, markedByUser: false }))).not.toContain('Mark not done');
  });

  it('never offers Not applicable, and offers no tick to a demo account', () => {
    expect(body(stage())).not.toContain('Not applicable');
    expect(body(stage(), { canMark: false })).not.toContain('Mark done');
  });

  it('lists open actions, then unlocked goals, then done actions', () => {
    const html = body(stage(), {
      actions: [action('a1', 'Set up an automatic transfer')],
      goals: [{ id: 'g1', name: 'Car', monthlyContribution: 250 }],
      done: [{ id: 'd1', title: 'Open a high yield savings account', pathStepKey: 'emergency-fund', actedOnAt: '2026-11-20T12:00:00.000Z' }],
    });
    expect(html).toContain('Actions for this step');
    const order = ['Set up an automatic transfer', 'Car', '$250 a month', 'Open a high yield savings account', 'Done'];
    const at = order.map((w) => html.indexOf(w));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('says nothing about actions on a stage that has none', () => {
    expect(body(stage())).not.toContain('for this step');
  });
  it('asks for the employer match details on stage 2 while they are unknown, linking to the Settings field', () => {
    const raw = renderToStaticMarkup(
      <Router ssrPath="/financial-level">
        <ChatStoreProvider>
          <StageBody stage={stage({ key: 'employer-match', unit: null, target: null, current: null, progress: null })}
            actions={[]} done={[]} goals={[]} canMark saving={null} onMark={noop} onAsk={noop} onComplete={noop} matchDetails />
        </ChatStoreProvider>
      </Router>,
    );
    expect(words(raw)).toContain('Action for this step');
    expect(words(raw)).toContain('Add your match details');
    expect(raw).toContain('href="/profile?edit=income#financial"');
    expect(body(stage({ key: 'employer-match' }))).not.toContain('Add your match details');
  });
});

describe('the protection checklist', () => {
  const items: ProtectionEntry[] = [
    { key: 'protection:will', item: 'will', title: 'Write a will', detail: 'Says who gets what you own', done: true },
    { key: 'protection:health-insurance', item: 'health-insurance', title: 'Have health insurance', detail: 'Covers you and your household', done: false },
  ];
  const html = renderToStaticMarkup(<ProtectionSection items={items} canMark onToggle={noop} />);

  it('counts what is ticked and states each item', () => {
    expect(words(html)).toContain('Protection');
    expect(words(html)).toContain('1 of 2 done');
    expect(words(html)).toContain('Says who gets what you own');
  });

  it('is a list of real checkboxes', () => {
    expect(html.match(/role="checkbox"/g)?.length).toBe(2);
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-checked="false"');
  });

  it('renders nothing on an older API that sends no checklist', () => {
    expect(renderToStaticMarkup(<ProtectionSection items={[]} canMark onToggle={noop} />)).toBe('');
  });
});

describe('a link that names a stage', () => {
  const stages = [stage({ key: 'starter-fund' }), stage({ key: 'emergency-fund' })];

  it('opens that stage and asks for it to be scrolled into view', () => {
    expect(askedStage(stages, 'emergency-fund', 'starter-fund')).toEqual({ key: 'emergency-fund', scroll: true });
  });

  it('opens the current stage without scrolling when nothing or no stage is named', () => {
    expect(askedStage(stages, null, 'starter-fund')).toEqual({ key: 'starter-fund', scroll: false });
    expect(askedStage(stages, 'not-a-stage', 'starter-fund')).toEqual({ key: 'starter-fund', scroll: false });
  });
});

describe('the tick is one control', () => {
  it('renders a single tick button whichever way it points', () => {
    const count = (h: string) => (h.match(/Mark (not )?done/g) ?? []).length;
    expect(count(body(stage()))).toBe(1);
    expect(count(body(stage({ status: 'done', progress: 100, markedByUser: true })))).toBe(1);
  });
});
