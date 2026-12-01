import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import { Figure, NextLink, PlanSection } from '../plan-section';

describe('PlanSection', () => {
  it('boxes a numbered section with its finding first and an anchor that clears the mobile header', () => {
    const html = renderToStaticMarkup(
      <PlanSection id="goals" number={4} title="Goals" finding="1 of 2 goals lands on time.">
        <Figure title="Goal dates"><svg /></Figure>
      </PlanSection>,
    );
    expect(html).toMatch(/<section[^>]*id="goals"/);
    expect(html).toContain('aria-labelledby="goals-title"');
    expect(html).toContain('rounded-ui-xl border border-line bg-panel shadow-ui-sm');
    expect(html).toContain('scroll-mt-[calc(env(safe-area-inset-top)+4rem)]');
    expect(html.indexOf('>4<')).toBeLessThan(html.indexOf('>Goals<'));
    expect(html.indexOf('1 of 2 goals')).toBeLessThan(html.indexOf('Goal dates'));
    expect(html).toContain('bg-canvas-sunken/50');
  });
  it('leaves out an empty finding, and a sub-section uses the smaller title', () => {
    const html = renderToStaticMarkup(<PlanSection id="dive-bridge" number="7.1" title="Bridge to 59½" sub>x</PlanSection>);
    expect(html).not.toContain('<p class="mt-2.5');
    expect(html).toContain('text-[17px]');
    expect(html).not.toContain('rounded-ui-xl border');
  });
  it('right-aligns a next step link with an arrow', () => {
    const html = renderToStaticMarkup(<Router ssrPath="/scenarios/x"><NextLink href="/retirement">Try other retirement ages</NextLink></Router>);
    expect(html).toContain('href="/retirement"');
    expect(html).toContain('justify-end');
  });
});
