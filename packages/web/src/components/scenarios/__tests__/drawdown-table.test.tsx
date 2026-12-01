import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DrawdownTableView, toggleAge } from '../drawdown-table';
import type { ScheduleSection } from '../../../lib/types';
import { scheduleFixture } from './schedule-fixture';

const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const render = (schedule: ScheduleSection, expanded: ReadonlySet<number> = new Set(), expectedReturn = 0.06) =>
  renderToStaticMarkup(<DrawdownTableView schedule={schedule} expanded={expanded} onToggle={() => {}} expectedReturn={expectedReturn} />);

describe('DrawdownTable', () => {
  const schedule = scheduleFixture();

  it('has the columns in order, with only the buckets that hold money', () => {
    const heads = [...render(schedule).matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => words(m[1]).trim());
    expect(heads.map((h) => h.split(' ').pop())).toEqual(['Year', 'Age', 'Taxable', '401(k)s', 'Withdrawal', 'Tax', 'Left']);
    expect(heads.join(' ')).not.toMatch(/Roth|HSA/);
  });

  it('shows the current year, the retirement year and every year of retirement', () => {
    const html = render(schedule);
    const years = [...html.matchAll(/data-year="(\d+)"/g)].map((m) => Number(m[1]));
    expect(years).toEqual([2026, ...Array.from({ length: 16 }, (_, i) => 2050 + i)]);
    expect(words(html)).toMatch(/2050 Retire/);
  });

  it('says when Social Security begins under that year\'s withdrawal', () => {
    expect(words(render(schedule))).toContain('Social Security begins, $32,400');
  });

  it('carries the bridge, tax-free and required withdrawal chips, and never a depleted one', () => {
    const text = words(render(schedule));
    expect(text).toContain('Bridge to 59½');
    expect(text).toContain('Covered');
    expect(text).toContain('Tax-free withdrawals');
    expect(text).toContain('$96,000/yr');
    expect(text).toContain('First required withdrawal');
    expect(text).toContain('$61,000 at 75');
    const depleted = { ...schedule, flags: { ...schedule.flags, depleted: true, firstShortfallAge: 70 } };
    expect(words(render(depleted))).not.toMatch(/depleted|runs out/i);
  });

  it('opens a year to the accounts that fund it', () => {
    expect(words(render(schedule))).not.toContain('Synthetic brokerage');
    const open = toggleAge(new Set(), 63);
    expect([...open]).toEqual([63]);
    const text = words(render(schedule, open));
    expect(text).toContain('Synthetic brokerage');
    expect(text).toContain('Synthetic 401(k)');
    expect(text).toMatch(/−\$\d[\d,]* .*left/);
    expect([...toggleAge(open, 63)]).toEqual([]);
  });

  it('says its amounts are future dollars, never today\'s', () => {
    const text = words(render(schedule));
    expect(text).not.toMatch(/today's dollars/i);
    expect(text).toContain('In future dollars, with spending and Social Security rising with inflation from retirement.');
  });

  it('says why its growth rate is not the chart\'s expected return', () => {
    expect(words(render(schedule))).toContain('One steady path at 5.4% a year (the 6.0% expected return less the drag of market swings), so its balances differ from the chart\'s simulated median.');
    expect(words(render(schedule, new Set(), 0.054))).toContain('One steady path at 5.4% a year.');
  });

  it('keeps Age and the bucket columns for widths where the whole table fits, so Left is never off-screen', () => {
    const html = render(schedule);
    const age = html.match(/<th[^>]*class="([^"]*)"[^>]*>Age<\/th>/)![1];
    expect(age).toContain('hidden xl:table-cell');
    expect(age).not.toMatch(/\bsm:table-cell/);
    // Three or more buckets need a wider screen still.
    const three = { ...schedule, rows: schedule.rows.map((r) => ({ ...r, buckets: { ...r.buckets, roth: { ...r.buckets.roth, end: 1000 } } })) };
    expect(render(three).match(/<th[^>]*class="([^"]*)"[^>]*>Age<\/th>/)![1]).toContain('hidden 2xl:table-cell');
  });

  it('is a row button for the keyboard', () => {
    const html = render(schedule);
    expect(html).toMatch(/<tr[^>]*aria-expanded="false"[^>]*tabindex="0"|<tr[^>]*tabindex="0"[^>]*aria-expanded="false"/);
  });
});
