import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AllocationBar } from '../allocation-bar';

describe('AllocationBar', () => {
  it('draws one segment per slice with value, in order, and a hatched unassigned slice', () => {
    const html = renderToStaticMarkup(
      <AllocationBar
        slices={[{ key: 'a', label: 'House', value: 1500, color: 'var(--ui-viz-3)' }, { key: 'b', label: 'Roth IRAs', value: 600, color: 'var(--ui-viz-1)' }]}
        unassigned={255}
        hovered={null}
        onHover={() => {}}
      />,
    );
    expect(html.indexOf('House')).toBeLessThan(html.indexOf('Roth IRAs'));
    expect(html).toContain('data-unassigned');
    expect(html).not.toContain('--color-');
  });
});
