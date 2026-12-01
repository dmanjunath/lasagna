import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import type { ScenarioDetailResponse, ScenarioVersionSummary } from '../../lib/api';
import { DEFAULT, PLAN, RETIREMENT, SHOWN, USER } from '../../components/scenarios/__tests__/plan-fixtures';
import {
  DEFAULT_RETIREMENT_HREF, LEGACY_LINE, NOT_COMPUTABLE, NO_MONTHLY, RETIREMENT_AGE_HREF, START_FAILED_RETRY, WAITING_COPY, WHATIF_ACTIONS_LINE, oldVersionLine,
  whatChangedLead, writeFailedLine, writingAlert,
} from '../../lib/scenarios';

vi.stubEnv('TZ', 'America/New_York');
// The disclaimer shows on the hosted plan only.
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ tenant: { plan: 'pro' }, user: null }) }));
vi.mock('../../hooks/useInsights', () => ({ useInsights: () => ({ insights: [], isLoading: false }) }));

const { ScenarioBody, overflowItems, retryOutcome, loadFailure, VersionMissing, DefaultWaiting } = await import('../scenario-detail');
const labels = (d: ScenarioDetailResponse, isDemo: boolean) => overflowItems(d, isDemo, H).map((i) => i.label);

const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const sum = (version: number, status: ScenarioVersionSummary['status'] = 'ready'): ScenarioVersionSummary => ({
  version, status, writtenAt: `2026-11-2${version}T15:00:00Z`, reason: version === 1 ? 'first' : 'feedback', feedback: version === 1 ? null : 'x',
  firstChange: null, baseVersion: version - 1 || null,
});
const DIVE = {
  kind: 'strategy', severity: 0, facts: {}, analysis: 'A synthetic headline.', factsHash: '',
  recommendations: [{ title: 'Do two', detail: 'Detail two.', purpose: null, when: null }], ideas: [],
};
/** Every section present: a retirement part, one dive, risks and assumptions. */
const FULL = { ...USER, shown: { ...SHOWN, plan: PLAN({ dives: [DIVE] }) } };

const H = {
  onAsk: () => {}, onFeedback: () => {}, onFork: () => {}, onRename: () => {}, onDelete: () => {}, onPdf: () => {}, onRetry: () => {},
  onPick: () => {}, onLatest: () => {}, onCompare: () => {},
};
const render = (detail: ScenarioDetailResponse, isDemo = false) =>
  renderToStaticMarkup(<Router ssrPath="/scenarios/x"><ScenarioBody detail={detail} isDemo={isDemo} assistant="Lasagna" {...H} /></Router>);
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => words(m[1]).trim()).filter(Boolean);

describe('scenario detail', () => {
  it('reads top to bottom: the header, then the nine numbered sections in order', () => {
    const html = render(FULL);
    const text = words(html);
    const head = ['Financial scenarios', 'What if we buy a house', 'Somewhere near the office.', 'Version 3 of 3', 'Updated Nov 26, 2026', 'From Default scenario', 'Update with feedback'];
    const at = head.map((s) => text.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const ids = ['summary', 'now', 'where-you-are', 'goals', 'phases', 'readiness', 'deep-dives', 'risks', 'assumptions'];
    const pos = ids.map((id) => html.indexOf(`<section id="${id}"`));
    expect(pos.every((i) => i >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    for (let n = 1; n <= 9; n++) expect(html).toMatch(new RegExp(`<span class="ui-tnum text-\\[14px\\][^"]*">${n}</span>`));
    expect(text.indexOf('Projections are based')).toBeGreaterThan(text.indexOf('One-time purchases'));
    expect(html).toMatch(/<blockquote[^>]*>[\s\S]*Somewhere near the office\.[\s\S]*<\/blockquote>/);
    expect(html).toContain('href="/scenarios/d1?v=6"');
  });

  it('lists the sections in a contents rail, and offers the Contents menu below 1280px', () => {
    const html = render(FULL);
    expect(html).toMatch(/<nav aria-label="Contents"/);
    expect(html).toMatch(/hidden md:inline-flex xl:hidden[\s\S]*?Contents/);
  });

  it('shows a what-if section 2 as a preview with no link to Actions', () => {
    const html = render(USER);
    expect(words(html)).toContain('What this plan would have you do');
    expect(words(html)).toContain(WHATIF_ACTIONS_LINE);
    expect(html).not.toContain('href="/insights');
    expect(words(html)).not.toMatch(/\d+ steps? this month/);
  });

  it('gives the Default Fork, Ask, a PDF, the actions link and Open Actions, and no feedback', () => {
    const html = render(DEFAULT);
    const b = buttons(html);
    expect(b).toContain('Fork');
    expect(b).toContain('Ask Lasagna');
    expect(b).not.toContain('Update with feedback');
    expect(labels(DEFAULT, false)).toEqual(['Download PDF']);
    expect(html).toContain('aria-haspopup="menu"');
    const text = words(html);
    expect(text).toContain('1 step this month');
    expect(text).toContain('What to do now');
    expect(html).toContain('href="/insights"');
    expect(text).not.toContain('Your actions are written from this scenario.');
    expect(html).toMatch(/<button[^>]*bg-\[rgb\(var\(--ui-brand-ink\)\)\][^>]*>[\s\S]*?Fork/);
  });

  it('gives a user scenario feedback, fork, ask and its menu, and says what changed in the summary', () => {
    const html = render(USER);
    const b = buttons(html);
    expect(b).toEqual(expect.arrayContaining(['Update with feedback', 'Fork', 'Ask Lasagna']));
    expect(labels(USER, false)).toEqual(['Rename', 'Download PDF', 'Delete']);
    const text = words(html);
    expect(text.replace(/ ,/g, ',').replace(/ :/g, ':')).toContain(whatChangedLead(SHOWN, USER.source)!.replace(/ ,/g, ','));
    expect(b).toContain('See changes');
    expect(text).toContain('Retirement odds drop 7 points against the Default.');
  });

  it('shows an older version with a way back and a fork, and no feedback', () => {
    const html = render({ ...USER, shown: { ...SHOWN, version: 2, writtenAt: '2026-11-22T15:00:00Z' } });
    const text = words(html);
    expect(text).toContain(oldVersionLine({ version: 2, writtenAt: '2026-11-22T15:00:00Z' }));
    expect(text).toContain('Version 2 of 3');
    expect(text).toContain('Figures as of today.');
    const b = buttons(html);
    expect(b).toContain('Back to latest');
    expect(b).toContain('Fork this version');
    expect(b).not.toContain('Update with feedback');
    expect(b).not.toContain('Fork');
  });

  it('shows a version being written over the last one', () => {
    const html = render({ ...USER, writing: { version: 4 }, versions: [sum(4, 'writing'), ...USER.versions] });
    const text = words(html);
    expect(text).toContain(writingAlert(4).title);
    expect(text).toContain('Version 4 (writing)');
    expect(html).toContain('<section id="summary"');
    expect(html).toContain('animate-spin');
  });

  it('shows a first version being written as a section-shaped skeleton', () => {
    const html = render({ ...USER, shown: null, writing: { version: 1 }, versions: [sum(1, 'writing')] });
    const text = words(html);
    expect(text).toContain(writingAlert(1).title);
    expect(html).not.toContain('<section id=');
    expect(html).not.toContain('aria-label="Contents"');
    expect(html).toContain('ui-shimmer');
    expect(buttons(html)).not.toContain('Update with feedback');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?Ask Lasagna/);
  });

  it('says a write failed, with Try again', () => {
    const html = render({ ...USER, failed: { version: 4 }, versions: [sum(4, 'failed'), ...USER.versions] });
    expect(words(html)).toContain(writeFailedLine(4, 3));
    const gap = render({ ...USER, failed: { version: 5 }, versions: [sum(5, 'failed'), sum(4, 'failed'), ...USER.versions] });
    expect(words(gap)).toContain("Version 5 couldn't be written. Version 3 is unchanged.");
    expect(buttons(html)).toContain('Try again');
    const first = render({ ...USER, shown: null, failed: { version: 1 }, versions: [sum(1, 'failed')] });
    expect(words(first)).toContain("This scenario couldn't be written.");
    expect(buttons(first)).toEqual(expect.arrayContaining(['Try again', 'Delete']));
    expect(words(first)).not.toContain('Version 0');
    expect(first).not.toContain('aria-haspopup="listbox"');
  });

  it('shows a freeform report in a sandbox under one notice, with no contents', () => {
    const html = render({ ...USER, shown: { ...SHOWN, retirement: null, legacyHtml: '<p>Old report</p>', plan: null } });
    expect(words(html)).toContain(LEGACY_LINE);
    expect(html).toMatch(/<iframe[^>]*sandbox="allow-same-origin"/);
    expect(html).toMatch(/srcdoc="&lt;p&gt;Old report/i);
    expect(html).not.toContain('aria-label="Contents"');
    expect(html).not.toContain('<section id=');
  });

  it('says a migrated version has no monthly split', () => {
    const html = render({ ...USER, shown: { ...SHOWN, plan: PLAN({ phases: [], nowSteps: [], stand: null, goals: [] }) } });
    expect(words(html)).toContain(NO_MONTHLY);
  });

  it('asks for a retirement age when retirement cannot be projected', () => {
    const html = render({ ...USER, shown: { ...SHOWN, retirement: { ...RETIREMENT, notComputable: true, schedule: null } } });
    expect(words(html)).toContain(NOT_COMPUTABLE.body);
    expect(html).toContain(`href="${RETIREMENT_AGE_HREF}"`);
  });

  it('draws In retirement with the readiness strip and the drawdown order', () => {
    const text = words(render(USER));
    for (const s of ['Needs attention', '79%', 'Money lasts to', 'At retirement', 'Projected balance', 'Paying for each year', 'Taxable brokerage', '$310,000', 'See every year', 'Try other retirement ages']) {
      expect(text).toContain(s);
    }
    expect(render(USER)).toContain('href="/retirement"');
    expect(text).not.toContain('Things to watch');
  });

  it("gives In retirement the anchor the Retirement page's link lands on, and keeps the old one", () => {
    const [path, hash] = DEFAULT_RETIREMENT_HREF.split('#');
    expect(path).toBe('/scenarios/default');
    const html = render(DEFAULT);
    expect(html).toContain(`<section id="${hash}"`);
    const readiness = html.slice(html.indexOf('<section id="readiness"'));
    expect(readiness.slice(0, readiness.indexOf('</section>'))).toContain('id="in-retirement"');
  });

  it('says a one-time purchase is left out, once, under the projection', () => {
    const note = 'This projection does not include one-time purchases.';
    const text = words(render({ ...USER, shown: { ...SHOWN, retirement: { ...RETIREMENT, note } } }));
    expect(text.indexOf(note)).toBeGreaterThan(text.indexOf('Projected balance'));
    expect(text.split(note)).toHaveLength(2);
  });

  it('leaves out the quote when the scenario text only says the title again', () => {
    expect(render({ ...USER, scenario: 'We buy a house.' })).not.toContain('<blockquote');
  });

  it('leaves the back link and More to the phone top bar below 768px', () => {
    const html = render(USER);
    expect(html).toMatch(/<a[^>]*hidden md:inline-flex[^>]*>[\s\S]*?Financial scenarios/);
    expect(html).toMatch(/<span class="hidden md:inline-flex">[\s\S]*?aria-haspopup="menu"/);
  });

  it('gives Ask the full row on a phone when it is the only button', () => {
    const askAlone = (html: string) => /class="[^"]*max-sm:col-span-2[^"]*"[^>]*>[^<]*<button[^>]*>[\s\S]{0,1500}?Ask Lasagna/.test(html);
    expect(askAlone(render(USER, true))).toBe(true);
    expect(askAlone(render({ ...USER, shown: { ...SHOWN, version: 2 } }))).toBe(true);
    expect(askAlone(render(DEFAULT))).toBe(false);
  });

  it('lets a demo user ask and download only', () => {
    const html = render(USER, true);
    const b = buttons(html);
    expect(b).toContain('Ask Lasagna');
    expect(b).not.toContain('Update with feedback');
    expect(b).not.toContain('Fork');
    expect(labels(USER, true)).toEqual(['Download PDF']);
  });

  it('does not wait forever on a scenario with nothing to show', () => {
    const empty = { ...DEFAULT, shown: null, writing: null, failed: null, versions: [] };
    const text = words(render(empty));
    expect(text).toContain(WAITING_COPY.pending.title);
    expect(render(empty)).not.toContain('ui-shimmer');
    const mine = words(render({ ...USER, shown: null, writing: null, failed: null, versions: [] }));
    expect(mine).toContain("This scenario couldn't be written.");
  });
});

describe('scenario detail notices', () => {
  it('says an old version is not available, with the latest one a click away', () => {
    const html = renderToStaticMarkup(<Router ssrPath="/scenarios/h1"><VersionMissing id="h1" /></Router>);
    expect(words(html)).toContain("That version isn't available.");
    expect(words(html)).not.toMatch(/deleted/);
    expect(html).toContain('href="/scenarios/h1"');
  });

  it('says what a Default that is not written yet waits on', () => {
    const html = renderToStaticMarkup(<Router ssrPath="/scenarios/default"><DefaultWaiting status="needs-spending" /></Router>);
    expect(words(html)).toContain(WAITING_COPY['needs-spending'].body);
    expect(html).toContain('href="/accounts"');
  });

  it('says why Try again did not start', () => {
    expect(retryOutcome(Object.assign(new Error('limit'), { status: 429 }))).toBe('limit');
    expect(retryOutcome(Object.assign(new Error('A version is being written. Try again when it is done.'), { status: 409 })))
      .toEqual({ tone: 'caution', title: 'A version is being written. Try again when it is done.' });
    expect(retryOutcome(Object.assign(new Error('boom'), { status: 500 }))).toEqual({ tone: 'negative', title: START_FAILED_RETRY });
    expect(retryOutcome(new Error('offline'))).toEqual({ tone: 'negative', title: START_FAILED_RETRY });
  });

  it('reads a failed load by status and code, and keeps the page through a blip while polling', () => {
    const err = (status: number | undefined, code?: string) => Object.assign(new Error('x'), { status, code });
    expect(loadFailure(err(404, 'missing-version'), { poll: false, id: 'h1' })).toBe('missing-version');
    // The message no longer decides it: a 404 without the code is the scenario itself.
    expect(loadFailure(Object.assign(new Error('Version not found'), { status: 404 }), { poll: false, id: 'h1' })).toBe('not-found');
    expect(loadFailure(err(404), { poll: false, id: 'default' })).toBe('check-default');
    expect(loadFailure(err(500), { poll: false, id: 'h1' })).toBe('error');
    expect(loadFailure(err(500), { poll: true, id: 'h1' })).toBe('keep');
    expect(loadFailure(new Error('Cannot reach the server.'), { poll: true, id: 'h1' })).toBe('keep');
    // Deleted elsewhere while open: say so, even on a poll.
    expect(loadFailure(err(404), { poll: true, id: 'h1' })).toBe('not-found');
  });
});

describe('Compare with (slice 7e)', () => {
  const compare = { options: [{ key: 'default' as const, label: 'Default' }, { key: 'v2' as const, label: 'Version 2' }, { key: 'off' as const, label: 'Off' }], selected: 'default' as const };
  const baseView = { ...SHOWN, version: 6, headline: { ...SHOWN.headline, successRate: 86 }, retirement: { ...RETIREMENT, readiness: { ...RETIREMENT.readiness, successRate: 86 } } };
  it('offers the server\u2019s options and dots each section that differs', () => {
    const html = render({ ...FULL, compare, baseline: { key: 'default', label: 'Default', view: baseView } });
    expect(html).toContain('data-compare');
    expect(words(html)).toContain('Compare with');
    expect(buttons(html)).toEqual(expect.arrayContaining(['Default', 'Version 2', 'Off']));
    expect(html).toContain('data-differs');
    expect(words(html)).toContain('differs from default');
  });
  it('turns the control off while a version is written', async () => {
    const { TooltipProvider } = await import('../../components/uikit');
    const html = renderToStaticMarkup(
      <TooltipProvider><Router ssrPath="/scenarios/x"><ScenarioBody detail={{ ...FULL, compare, baseline: null, writing: { version: 4 } }} isDemo={false} assistant="Lasagna" {...H} /></Router></TooltipProvider>,
    );
    expect(html).toMatch(/role="radio"[^>]*disabled=""/);
    expect(words(html)).toContain('Available when version 4 is ready');
  });
  it('draws no control with nothing to compare with', () => {
    expect(render({ ...FULL, compare: { options: [], selected: 'off' }, baseline: null })).not.toContain('data-compare');
    expect(render(FULL)).not.toContain('data-compare');
  });
});
