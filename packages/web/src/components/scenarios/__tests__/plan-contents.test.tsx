import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlanContents, ContentsList } from '../plan-contents';

const sections = [
  { key: 'summary', id: 'summary', number: 1, title: 'Summary', subs: [] },
  { key: 'dives', id: 'deep-dives', number: 2, title: 'Deep dives', subs: [{ id: 'dive-bridge', number: '2.1', title: 'Bridge to 59½' }, { id: 'dive-rmd', number: '2.2', title: 'Required withdrawals and taxes' }] },
] as const;

describe('PlanContents', () => {
  it('lists the sections with their numbers, marks the current one, and nests deep dives', () => {
    const html = renderToStaticMarkup(<PlanContents sections={sections as never} current="summary" actionsLink="3 actions this month" />);
    expect(html).toContain('aria-label="Contents"');
    expect(html).toMatch(/aria-current="location"[^>]*>.*Summary/);
    expect(html).toContain('2.1');
    expect(html).toContain('href="#now"');
    expect(html).toContain('bg-brand-soft');
  });
  it('drops the actions link off the Default', () => {
    expect(renderToStaticMarkup(<PlanContents sections={sections as never} current="summary" actionsLink={null} />)).not.toContain('#now');
  });
  it('renders the same list for the menu', () => {
    expect(renderToStaticMarkup(<ContentsList sections={sections as never} onPick={() => {}} />)).toContain('Required withdrawals and taxes');
  });
});
