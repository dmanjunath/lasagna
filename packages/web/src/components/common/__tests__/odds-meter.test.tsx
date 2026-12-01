import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { OddsMeter } from '../odds-meter';

describe('OddsMeter', () => {
  it('fills to the odds in the verdict tone, ticks the target, and rings the baseline', () => {
    const html = renderToStaticMarkup(<OddsMeter value={79} target={85} verdict="needs_attention" baseline={86} baselineName="Default" />);
    expect(html).toContain('width:79%');
    expect(html).toContain('left:85%');
    expect(html).toContain('left:86%');
    expect(html).toContain('--ui-caution');
    expect(html).toContain('aria-label="79% retirement odds, target 85%, Default 86%"');
  });
  it('draws the compact form with no baseline', () => {
    const html = renderToStaticMarkup(<OddsMeter value={92} target={85} verdict="on_track" compact />);
    expect(html).toContain('h-[5px]');
    expect(html).not.toContain('rounded-full border-2');
  });
});
