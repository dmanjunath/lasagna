import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { GoalDates } from '../goal-dates';

const goals = [
  { key: 'goal:g1', name: 'Kitchen redo', wantedBy: '2028-06', reachMonth: '2028-11', onTrack: false },
  { key: 'goal:g2', name: 'Trip', wantedBy: '2027-06', reachMonth: '2027-05', onTrack: true },
];

describe('GoalDates', () => {
  it('draws a ring at the wanted date and a dot at the projected one, late in negative ink', () => {
    const html = renderToStaticMarkup(<GoalDates goals={goals as never} now="2026-11" lit={null} onLit={() => {}} narrow={false} />);
    expect(html).toContain('role="img"');
    expect(html.match(/data-goal=/g)).toHaveLength(2);
    expect(html).toContain('rgb(var(--ui-negative))');
    expect(html).toContain('rgb(var(--ui-positive))');
    expect(html).not.toContain('--color-');
  });
  it('skips a goal with no wanted-by date, as the chart only compares dates', () => {
    const html = renderToStaticMarkup(<GoalDates goals={[{ ...goals[0], wantedBy: null }] as never} now="2026-11" lit={null} onLit={() => {}} narrow />);
    expect(html.match(/data-goal=/g) ?? []).toHaveLength(0);
  });
  it('skips a goal with no dates', () => {
    const html = renderToStaticMarkup(<GoalDates goals={[{ ...goals[0], reachMonth: null }] as never} now="2026-11" lit={null} onLit={() => {}} narrow />);
    expect(html.match(/data-goal=/g) ?? []).toHaveLength(0);
  });
});
