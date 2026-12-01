import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { VersionRows, VersionTrigger } from '../version-picker';
import type { ScenarioVersionSummary } from '../../../lib/api';

const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

const V = (over: Partial<ScenarioVersionSummary>): ScenarioVersionSummary => ({
  version: 1, status: 'ready', writtenAt: '2026-11-20T15:00:00Z', reason: 'first', feedback: null, firstChange: null, baseVersion: null, ...over,
});
const VERSIONS = [
  V({ version: 4, status: 'writing', writtenAt: '2026-11-27T15:00:00Z', reason: 'feedback', feedback: 'Keep the Roth.' }),
  V({ version: 3, writtenAt: '2026-11-26T15:00:00Z', reason: 'feedback', feedback: 'Push the purchase to spring 2029.', firstChange: 'Purchase date: March 2029, was June 2028', baseVersion: 2 }),
  V({ version: 2, writtenAt: '2026-11-22T15:00:00Z', reason: 'feedback', feedback: 'Put 20% down.', firstChange: 'House fund: $1,500 a month, was $1,100', baseVersion: 1 }),
  V({ version: 1, status: 'ready' }),
];
const FAILED = [V({ version: 2, status: 'failed', writtenAt: '2026-11-27T15:00:00Z', reason: 'feedback', feedback: 'x' }), V({ version: 1 })];

describe('VersionPicker', () => {
  it('labels the trigger with the version shown', () => {
    const html = renderToStaticMarkup(<VersionTrigger label="Version 3 of 3" open={false} onClick={() => {}} />);
    expect(words(html)).toContain('Version 3 of 3');
    expect(html).toContain('lucide-chevron-down');
    expect(html).toContain('aria-haspopup="listbox"');
  });

  it('lists each version with its date, reason and first change, and checks the one shown', () => {
    const html = renderToStaticMarkup(<VersionRows versions={VERSIONS} shown={3} sourceTitle={null} onPick={() => {}} />);
    const text = words(html);
    expect(html).toContain('role="listbox"');
    expect(text).toContain('Version 3');
    expect(text).toContain('Nov 26, 2026');
    expect(text).toContain('Your feedback: Push the purchase to spring 2029.');
    expect(text).toContain('Purchase date: March 2029, was June 2028');
    expect(text).toContain('First version');
    const selected = [...html.matchAll(/<button[^>]*aria-selected="true"[^>]*>([\s\S]*?)<\/button>/g)];
    expect(selected).toHaveLength(1);
    expect(words(selected[0][1])).toContain('Version 3');
    expect(selected[0][1]).toContain('lucide-check');
  });

  it('shows a writing version as writing and a failed one as failed, neither pickable', () => {
    const html = renderToStaticMarkup(<VersionRows versions={VERSIONS} shown={3} sourceTitle={null} onPick={() => {}} />);
    const writing = /<button[^>]*aria-disabled="true"[^>]*>([\s\S]*?)<\/button>/.exec(html)!;
    expect(words(writing[1])).toContain('Writing');
    expect(writing[1]).toContain('animate-spin');
    const failed = renderToStaticMarkup(<VersionRows versions={FAILED} shown={1} sourceTitle={null} onPick={() => {}} />);
    const row = /<button[^>]*aria-disabled="true"[^>]*>([\s\S]*?)<\/button>/.exec(failed)!;
    expect(words(row[1])).toContain("Couldn't be written");
    expect(row[1]).toContain('text-negative');
  });
});
