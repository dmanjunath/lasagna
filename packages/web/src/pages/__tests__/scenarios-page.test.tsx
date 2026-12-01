import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import { ScenariosBody } from '../scenarios-page';
import type { ScenarioListResponse, ScenarioRow } from '../../lib/api';
import { EMPTY_LIST, WAITING_COPY } from '../../lib/scenarios';

vi.stubEnv('TZ', 'America/New_York');

const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const row = (over: Partial<ScenarioRow>): ScenarioRow => ({
  id: 'h1', title: 'What if we buy a $600,000 house in 2028', scenario: 'Somewhere near the office. Keep both 401(k) contributions as they are.',
  source: { planId: 'd1', title: 'Default scenario', version: 6, isDefault: true }, updatedAt: '2026-11-26T15:00:00Z', versionCount: 3, readyVersions: [3, 2, 1],
  latest: { version: 3, status: 'ready' }, ...over,
});
const DATA: ScenarioListResponse = {
  default: {
    status: 'ready', id: 'd1', version: 7, writtenAt: '2026-11-26T15:00:00Z',
    summary: 'You are building your emergency fund while keeping both employer matches.', allocatedMonthly: 2645, monthlyFreeCash: 2900, successRate: 86,
  },
  scenarios: [
    row({}),
    row({ id: 'r58', title: 'Retire at 58', scenario: 'Retire at 58', versionCount: 1, readyVersions: [1], latest: { version: 2, status: 'writing' } }),
  ],
  nextWriteAt: null,
};
const noop = () => {};
const render = (data: ScenarioListResponse, isDemo = false) =>
  renderToStaticMarkup(
    <Router ssrPath="/scenarios">
      <ScenariosBody data={data} isDemo={isDemo} onNew={noop} onRename={noop} onDelete={noop} />
    </Router>,
  );

describe('Financial scenarios list', () => {
  it('has one h1, and the Default as a single card link with its figures', () => {
    const html = render(DATA);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(words(html)).toContain('Financial scenarios');
    const card = /<a[^>]*href="\/scenarios\/default"[^>]*>([\s\S]*?)<\/a>/.exec(html)!;
    expect(card).not.toBeNull();
    const text = words(card[1]);
    expect(text).toContain('Default scenario');
    expect(text).toContain('Updated Nov 26, 2026');
    expect(text).toContain('You are building your emergency fund');
    expect(card[1]).toContain('line-clamp-2');
    expect(text).toContain('$2,645 of $2,900 put to work each month');
    expect(text).toContain('86% retirement odds');
  });

  it('says what a waiting Default waits on, with its action', () => {
    const html = render({ ...DATA, default: { status: 'needs-spending' } });
    const text = words(html);
    expect(text).toContain(WAITING_COPY['needs-spending'].title);
    expect(text).toContain(WAITING_COPY['needs-spending'].body);
    expect(html).toContain('href="/accounts"');
    expect(html).not.toContain('href="/scenarios/default"');
  });

  it('lists the scenarios in one list, each row with its meta and a menu', () => {
    const html = render(DATA);
    expect(words(html)).toContain('Your scenarios');
    expect(html.match(/<ul/g)).toHaveLength(1);
    const text = words(html);
    expect(text).toContain('What if we buy a $600,000 house in 2028');
    expect(text).toContain('Somewhere near the office.');
    expect(text).toContain('From Default scenario');
    expect(text).toContain('Updated Nov 26');
    expect(text).toContain('3 versions');
    expect(html).not.toContain('·');
    expect(html).toContain('href="/scenarios/h1"');
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(2);
    // The text is not repeated when it is the title.
    expect(text.match(/Retire at 58/g)).toHaveLength(1);
  });

  it('shows a row writing with a spinner', () => {
    const html = render(DATA);
    const r58 = /href="\/scenarios\/r58"[\s\S]*?<\/a>/.exec(html)![0];
    expect(words(r58)).toContain('Writing version 2');
    expect(r58).toContain('animate-spin');
  });

  it('says there are none yet, with the New scenario button', () => {
    const html = render({ ...DATA, scenarios: [] });
    const text = words(html);
    expect(text).toContain(EMPTY_LIST.title);
    expect(text).toContain(EMPTY_LIST.body);
    expect(text.match(/New scenario/g)!.length).toBeGreaterThanOrEqual(2);
  });

  it('lets a demo user read only', () => {
    const html = render(DATA, true);
    expect(words(html)).not.toContain('New scenario');
    expect(html).not.toContain('aria-haspopup="menu"');
  });
});
