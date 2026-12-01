import type { ReactElement } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import { AS_OF_TODAY, GOALS_EMPTY, NOT_COMPUTABLE, NO_MONTHLY, PROJECTIONS_DISCLAIMER, WHATIF_ACTIONS_LINE } from '../../../lib/scenarios';
import { DEFAULT, PLAN, READINESS, RETIREMENT, SHOWN, USER } from './plan-fixtures';

// The disclaimer shows on the hosted plan only.
vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ tenant: { plan: 'pro' }, user: null }) }));
vi.mock('../../../hooks/useInsights', () => ({ useInsights: () => ({ insights: [], isLoading: false }) }));
const { SummarySection } = await import('../sections/summary');
const { NowSection } = await import('../sections/now');
const { StandSection } = await import('../sections/stand');
const { GoalsSection } = await import('../sections/goals');
const { PhasesSection } = await import('../sections/phases');
const { ReadinessSection } = await import('../sections/readiness');
const { DivesSection } = await import('../sections/dives');
const { RisksSection } = await import('../sections/risks');
const { AssumptionsSection } = await import('../sections/assumptions');
const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');


describe('Summary', () => {
  it('opens with the lede and three takeaways that link to their sections', () => {
    const html = renderToStaticMarkup(<Router ssrPath="/scenarios/x"><SummarySection number={1} detail={USER} shown={SHOWN} /></Router>);
    expect(words(html)).toContain('The house comes first.');
    expect(html.match(/data-takeaway/g)).toHaveLength(3);
    expect(words(html)).toContain('Retirement odds drop 7 points against the Default.');
  });
});

describe('What to do now', () => {
  it('is a numbered preview on a what-if, with no links to Actions', () => {
    const html = renderToStaticMarkup(<Router ssrPath="/scenarios/x"><NowSection number={2} detail={USER} shown={SHOWN} onFeedback={() => {}} /></Router>);
    expect(words(html)).toContain('What this plan would have you do');
    expect(words(html)).toContain(WHATIF_ACTIONS_LINE);
    expect(html).not.toContain('href="/insights');
  });
  it('offers Open Actions on the Default', () => {
    const html = renderToStaticMarkup(<Router ssrPath="/scenarios/x"><NowSection number={2} detail={{ ...USER, isDefault: true }} shown={SHOWN} onFeedback={() => {}} /></Router>);
    expect(words(html)).toContain('Open Actions');
    expect(words(html)).not.toContain(WHATIF_ACTIONS_LINE);
  });
});

const OLD = { ...USER, versions: [{ ...USER.versions[0]!, version: 4 }, ...USER.versions] };
const R = (el: ReactElement) => renderToStaticMarkup(<Router ssrPath="/scenarios/x">{el}</Router>);

describe('Where you are', () => {
  it('shows the money today: income with its rent, spending, what is left, and net worth by type', () => {
    const html = words(R(<StandSection number={3} detail={USER} shown={SHOWN} />));
    expect(html).toContain('Where you are');
    expect(html).toContain('You have $2,900 of $11,800 left each month.');
    expect(html).toContain('Your money today');
    expect(html).toContain('Paychecks $10,300 and rent $1,500');
    expect(html).toContain('+$2,900');
    expect(html).toContain('25% of take-home');
    expect(html).toContain('A typical month');
    expect(html).toContain('Take-home');
    expect(html).toContain('Net worth $287,600');
    expect(html).toContain('-$12,400');
    expect(html).not.toContain(AS_OF_TODAY);
  });
  it('lists all 8 steps with status, evidence, bar and phase, and links the current step to the journey', () => {
    const raw = R(<StandSection number={3} detail={USER} shown={SHOWN} />);
    const html = words(raw);
    expect(raw.match(/data-progress-row/g)).toHaveLength(8);
    expect(html).toContain('Your progress');
    expect(html).toContain('Save and invest 15% of your income each month already meets its target, so it is done once you reach it.');
    expect(html).toContain('$30,000 of $36,000, 83% there');
    expect(html).toContain('Handled while you build a full emergency fund');
    expect(html).not.toMatch(/\bstep \d|\bphase \d/i);
    expect(raw.match(/>Done</g)).toHaveLength(3);
    expect(raw.match(/>You are here</g)).toHaveLength(1);
    expect(raw.match(/>Ahead</g)).toHaveLength(4);
    expect(raw.match(/href="\/financial-level"/g)).toHaveLength(1);
    expect(raw.match(/role="progressbar"/g)).toHaveLength(4);
  });
  it('draws only the money on an older API with no steps', () => {
    const raw = R(<StandSection number={3} detail={USER} shown={{ ...SHOWN, plan: PLAN({ progress: undefined }) }} />);
    expect(raw).not.toContain('data-progress-row');
    expect(words(raw)).not.toContain('Your progress');
  });
  it('says the figures are as of today on an old version', () => {
    expect(words(R(<StandSection number={3} detail={OLD} shown={SHOWN} />))).toContain(AS_OF_TODAY);
  });
});

describe('Goals', () => {
  it('lists each goal in priority order with its status, then retirement', () => {
    const html = R(<GoalsSection number={4} detail={USER} shown={SHOWN} />);
    expect(words(html)).toContain('1 of 2 goals lands on time. Kitchen redo is 5 months late.');
    expect(html.match(/data-goal-row/g)).toHaveLength(3);
    expect(words(html)).toContain('5 months late');
    expect(words(html)).toContain('Retire at 62');
  });
  it('says what to do with no goals', () => {
    const html = words(R(<GoalsSection number={4} detail={USER} shown={{ ...SHOWN, plan: PLAN({ goals: [] }) }} />));
    expect(html).toContain(GOALS_EMPTY);
    expect(html).toContain('Add goal');
  });
  it('says the figures are as of today on an old version', () => {
    expect(words(R(<GoalsSection number={4} detail={OLD} shown={SHOWN} />))).toContain(AS_OF_TODAY);
  });
});

describe('The plan, phase by phase', () => {
  const shown = DEFAULT.shown!;
  it('opens the current phase with its split, its rows in group order, when it ends and the actions it creates', () => {
    const html = R(<PhasesSection number={5} detail={DEFAULT} shown={shown} onFeedback={() => {}} />);
    const w = words(html);
    expect(w).toContain('Now, until your emergency fund holds $36,000');
    expect(w).toContain('Now');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('data-unassigned');
    expect(w).toContain('$255');
    // Group order: the goal row, then the journey item's row (named, with no step number above it).
    expect(w.indexOf('Build a full emergency fund', w.indexOf('House down payment'))).toBeGreaterThan(-1);
    // The section's own title ("phase by phase") runs into the phase number in flattened text.
    expect(w.replace('phase by phase', '')).not.toMatch(/\bstages?\b|\bstep \d|\bphase \d/i);
    expect(w).toContain('Ends when your emergency fund holds $36,000');
    expect(w).toContain('See the 1 step in What to do now');
    expect(w).not.toContain('Send $900 a month to Joint savings');
  });
  it('draws one timeline row per phase, the current one open, and a split only when a phase funds two things or more', () => {
    const plan = shown.plan!;
    const [p] = plan.phases;
    const later = { ...p!, key: 'p2', title: 'Invest the rest', focus: 'Investing comes once the cushion is full.', startsMonth: '2030-10', endsMonth: null, endsLine: null, groups: [p!.groups[0]!] };
    const two = { ...shown, plan: { ...plan, phases: [{ ...p!, endsMonth: '2030-10' }, later] } };
    const html = R(<PhasesSection number={5} detail={DEFAULT} shown={two} onFeedback={() => {}} />);
    expect([...html.matchAll(/data-marker="(\w+)"/g)].map((m) => m[1])).toEqual(['now', 'next']);
    expect([...html.matchAll(/aria-expanded="(\w+)"/g)].map((m) => m[1]).slice(0, 1)).toEqual(['true']);
    const w = words(html);
    expect(w).toContain('Now to Oct 2030');
    expect(w).toContain('From Oct 2030');
    expect(w).toContain('Ends when your emergency fund holds $36,000, about Oct 2030');
    expect(w).not.toMatch(/Phase map|Bar thickness/);
    const single = words(R(<PhasesSection number={5} detail={DEFAULT} shown={{ ...shown, plan: { ...plan, phases: [later] } }} onFeedback={() => {}} />));
    // One phase: its reason still explains the split, as a plain paragraph without the order label.
    expect(single).not.toContain('Why this order');
    expect(single).toContain('Investing comes once the cushion is full.');
    // One phase, two purposes, and a purpose reason that says the same: said once.
    // (The row itself carries the reason twice in markup, a phone cut and a wide one, so look for the phase's paragraph.)
    const sameHtml = R(<PhasesSection number={5} detail={DEFAULT} shown={{ ...shown, plan: { ...plan, phases: [{ ...p!, focus: 'Six months by 2031.' }] } }} onFeedback={() => {}} />);
    expect(sameHtml).toContain('Six months by 2031.');
    expect(sameHtml).not.toMatch(/<p[^>]*>Six months by 2031/);
    // Nothing funded: the phase's reason is the only thing to say.
    const empty = words(R(<PhasesSection number={5} detail={DEFAULT} shown={{ ...shown, plan: { ...plan, phases: [{ ...later, groups: [], allocatedMonthly: 0, focus: 'You spend more than you take home.' }] } }} onFeedback={() => {}} />));
    expect(empty).toContain('You spend more than you take home.');
    // One purpose whose reason repeats the phase's: said once.
    const twice = { ...later, focus: 'Builds $120,000 for the house.' };
    const once = words(R(<PhasesSection number={5} detail={DEFAULT} shown={{ ...shown, plan: { ...plan, currentPhase: 1, phases: [{ ...p!, endsMonth: '2030-10' }, twice] } }} onFeedback={() => {}} />));
    expect(once.split('Builds $120,000').length - 1).toBe(1);
    // Open the later phase alone: one purpose, so no split bar.
    const one = { ...shown, plan: { ...plan, currentPhase: 1, phases: [{ ...p!, endsMonth: '2030-10' }, later] } };
    const h1 = R(<PhasesSection number={5} detail={DEFAULT} shown={one} onFeedback={() => {}} />);
    expect([...h1.matchAll(/data-marker="(\w+)"/g)].map((m) => m[1])).toEqual(['past', 'now']);
    expect(h1).not.toContain('data-unassigned');
    // One purpose: its reason and link show directly, with no second disclosure, and the order is explained.
    const w1 = words(h1);
    expect(w1).toContain('Why this order');
    expect(w1).toContain('Ended when your emergency fund held $36,000, in Oct 2030');
    expect([...h1.matchAll(/aria-expanded=/g)].length).toBe(2);
  });
  it('says the version has no monthly split when it has no phases', () => {
    const html = words(R(<PhasesSection number={5} detail={USER} shown={{ ...SHOWN, plan: PLAN({ phases: [] }) }} onFeedback={() => {}} />));
    expect(html).toContain(NO_MONTHLY);
    expect(html).toContain('Update with feedback');
  });
});

describe('In retirement', () => {
  it('states the verdict, then the odds, how long the money lasts and the balance at retirement', () => {
    const html = R(<ReadinessSection number={6} detail={USER} shown={SHOWN} />);
    const w = words(html);
    expect(w).toContain('Needs attention. 79% odds your money lasts to 95, retiring at 62. The target is 85%.');
    expect(w).toContain('Retirement odds');
    expect(w).toContain('Money lasts to');
    expect(w).toContain('At retirement');
    expect(w).toMatch(/Money lasts to.*84/);
    expect(html).toContain('id="in-retirement"');
    expect(w).toContain('Try other retirement ages');
    expect(w).not.toContain('Things to watch');
  });
  it('draws the fan with where weak markets run out, the year bars with the year card, and what moves the odds (slice 7e)', () => {
    const levers = [
      { key: 'retire-later' as const, label: 'Retire at 65', successRate: 90, delta: 11, detail: null },
      { key: 'roth-first' as const, label: 'Draw Roth IRAs before 401(k)s', successRate: null, delta: null, detail: '$41,000 more tax over retirement.' },
    ];
    const html = R(<ReadinessSection number={6} detail={USER} shown={{ ...SHOWN, retirement: { ...RETIREMENT, levers } }} />);
    const w = words(html);
    expect(w).toContain('Projected balance');
    expect(w).toContain('Weak markets run out at 84');
    expect(w).toContain('In weak markets money runs out at 84.');
    expect(w).toContain('Paying for each year');
    expect(html).toContain('data-yearcard');
    expect(w).toContain('Your first year of retirement.');
    expect(w).toContain('See every year');
    expect(w).toContain('What moves your odds');
    expect(w).toContain('As planned');
    expect(w).toContain('Retire at 65');
    expect(w).toContain('Draw Roth IRAs before 401(k)s: $41,000 more tax over retirement.');
    const withDetail = words(R(<ReadinessSection number={6} detail={USER} shown={{ ...SHOWN, retirement: { ...RETIREMENT, levers: [{ key: 'mortgage-extra' as const, label: 'Pay $300 extra on the mortgage', successRate: 83, delta: 4, detail: 'Paid off at 64, not 72.' }] } }} />));
    expect(withDetail).toContain('Paid off at 64, not 72.');
  });
  it('compares with the baseline it is given: its odds tick, dashed median, and the differences', () => {
    const baseView = { ...SHOWN, version: 6, headline: { ...SHOWN.headline, successRate: 86, cautiousLastsToAge: null, balanceAtRetirement: 1_500_000 }, retirement: { ...RETIREMENT, readiness: { ...READINESS, successRate: 86 } } };
    const detail = { ...USER, compare: { options: [{ key: 'default' as const, label: 'Default' }, { key: 'off' as const, label: 'Off' }], selected: 'default' as const }, baseline: { key: 'default' as const, label: 'Default', view: baseView } };
    const html = R(<ReadinessSection number={6} detail={detail} shown={SHOWN} />);
    const w = words(html);
    expect(w).toContain('-7 pts against Default');
    expect(w).toContain('Default lasts past 95');
    expect(w).toContain('-$300K against Default');
    expect(html).toContain('data-baseline');
    const noFigures = words(R(<ReadinessSection number={6} detail={{ ...detail, baseline: { ...detail.baseline, view: { ...baseView, retirement: null } } }} shown={SHOWN} />));
    expect(noFigures).toContain('Default has no retirement figures to compare with.');
    const off = words(R(<ReadinessSection number={6} detail={{ ...detail, compare: { ...detail.compare, selected: 'off' }, baseline: null }} shown={SHOWN} />));
    expect(off).not.toContain('against Default');
  });
  it('asks for the retirement age when nothing was computed', () => {
    const html = R(<ReadinessSection number={6} detail={USER} shown={{ ...SHOWN, retirement: { ...RETIREMENT, notComputable: true } }} />);
    expect(html).toContain('border-dashed');
    expect(words(html)).toContain(NOT_COMPUTABLE.action);
    expect(words(html)).not.toContain('Things to watch');
  });
});

const DIVE = {
  kind: 'strategy', severity: 0, facts: {}, analysis: 'A synthetic headline.', factsHash: '',
  recommendations: [{ title: 'Do two', detail: 'Detail two.', quantifiedImpact: 'About $1,000 a year.', purpose: null, when: null }],
  ideas: [{ title: 'Explore', detail: 'An idea.' }],
};

describe('Deep dives', () => {
  it('shows a healed strategy as one dive with its recommendation and a way to ask about it', () => {
    const w = words(R(<DivesSection number={7} detail={USER} shown={{ ...SHOWN, plan: PLAN({ dives: [DIVE] }) }} onAsk={() => {}} />));
    expect(w).toContain('Retirement strategy');
    expect(w).toContain('A synthetic headline.');
    expect(w).toContain('Do two');
    expect(w).toContain('About $1,000 a year.');
    expect(w).toContain('Ask about this');
  });
});

describe('Risks', () => {
  it('lists each risk with whether the plan covers it', () => {
    const w = words(R(<RisksSection number={8} shown={SHOWN} />));
    expect(w).toContain('1 risk the plan does not cover yet.');
    expect(w).toContain('Money may run out at 84');
    expect(w).toContain('Not covered');
  });
  it('says so when nothing is uncovered', () => {
    expect(words(R(<RisksSection number={8} shown={{ ...SHOWN, plan: PLAN({ risks: [] }) }} />))).toContain('Nothing major the plan does not cover.');
  });
});

describe('Assumptions', () => {
  it('states each assumption, with Change only where the household sets it, then the disclaimer', () => {
    const html = R(<AssumptionsSection number={9} shown={SHOWN} />);
    const w = words(html);
    for (const a of PLAN().assumptions) { expect(w).toContain(a.label); expect(w).toContain(a.value); }
    expect(html.match(/>Change</g)).toHaveLength(1);
    expect(w).toContain(PROJECTIONS_DISCLAIMER);
  });
});

describe('review fixes', () => {
  it('offers to save a goal the plan proposes', () => {
    const shown = { ...SHOWN, plan: PLAN({ goals: [{ ...PLAN().goals[0]!, key: 'new-goal:home_purchase', kind: 'new-goal', name: 'House down payment' }] }) };
    const w = words(R(<GoalsSection number={4} detail={USER} shown={shown} />));
    expect(w).toContain('Save as a goal');
  });
  it('lists the Default steps with no numbers, and every expandable row has a down chevron', () => {
    const html = R(<NowSection number={2} detail={{ ...DEFAULT, versions: [{ ...DEFAULT.versions[0]!, version: 8 }, ...DEFAULT.versions] }} shown={DEFAULT.shown!} onFeedback={() => {}} />);
    expect(html).not.toMatch(/rounded-full bg-canvas-sunken[^"]*"[^>]*>1</);
    expect(html).toContain('lucide-chevron-down');
    expect(html).not.toContain('lucide-chevron-right');
  });
  it('shows one recommendation per dive, the rest behind More', () => {
    const dive = { ...DIVE, recommendations: [DIVE.recommendations[0]!, { title: 'Do three', detail: 'Detail three.', purpose: null, when: null }] };
    const w = words(R(<DivesSection number={7} detail={USER} shown={{ ...SHOWN, plan: PLAN({ dives: [dive] }) }} onAsk={() => {}} />));
    expect(w).toContain('Do two');
    expect(w).not.toContain('Do three');
    expect(w).toContain('More');
  });
  it('marks a covered risk with a positive dot', () => {
    const html = R(<RisksSection number={8} shown={{ ...SHOWN, plan: PLAN({ risks: [{ key: 'high-interest-debt', severity: 'negative', title: 'High-interest debt', detail: 'x', covered: true, link: null }] }) }} />);
    expect(html).toContain('rgb(var(--ui-positive))');
  });
});

describe('risk notes', () => {
  it('shows a note with a neutral To watch badge, counted apart from the risks', () => {
    const html = R(<RisksSection number={8} shown={{ ...SHOWN, plan: PLAN({ risks: [{ key: 'watch:0', severity: 'caution', title: 'Tax picture', detail: 'Taxes are not modelled.', covered: null, link: null }] }) }} />);
    const w = words(html);
    expect(w).toContain('Tax picture');
    expect(w).not.toContain('Not covered');
    expect(w).toContain('To watch');
    expect(w).toContain('1 to watch.');
    expect(w).not.toContain('Nothing major');
  });
});

describe('Compare with (slice 7e)', () => {
  const base = { ...SHOWN, version: 6, plan: PLAN({ goals: [], phases: PLAN().phases.slice(0, 1) }) };
  const withBase = { ...USER, compare: { options: [{ key: 'default' as const, label: 'Default' }, { key: 'off' as const, label: 'Off' }], selected: 'default' as const }, baseline: { key: 'default' as const, label: 'Default', view: base } };
  it('lists reach dates against the comparison under the goal dates', () => {
    const w = words(R(<GoalsSection number={4} detail={withBase} shown={SHOWN} />));
    if (SHOWN.plan!.goals.length > 0) {
      expect(w).toContain('Reach dates against Default');
      expect(w).toContain('Not in Default');
    }
    expect(words(R(<GoalsSection number={4} detail={USER} shown={SHOWN} />))).not.toContain('Reach dates against');
  });
  it('lays this plan\u2019s phases over the comparison\u2019s', () => {
    const html = R(<PhasesSection number={5} detail={withBase} shown={SHOWN} onFeedback={() => {}} />);
    expect(words(html)).toContain('Phases against Default');
    expect(html).toContain('data-phase-timeline');
    expect(words(html)).toContain('This plan');
  });
  it('shows the changes as bars and dates behind See changes', async () => {
    const { ChangeBars } = await import('../sections/summary');
    const html = R(<ChangeBars changes={['Purchase date: March 2029, was June 2028', 'Roth IRAs: $400 a month, was $200', 'Retirement odds: 79%, was 76%']} />);
    const w = words(html);
    expect(w).toContain('June 2028');
    expect(w).toContain('March 2029');
    expect(w).toContain('was $200');
    expect(w).toContain('$400 a month');
    expect(w).toContain('Retirement odds:');
  });
});
