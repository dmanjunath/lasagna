import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { WriteBody, WriteFooter, canSubmit, rejectionOutcome, showCounter, startFromList, START_FAILED, type WriteBodyProps } from '../write-modal';
import { CREATE_BLOCKED, WAITING_COPY, limitLine } from '../../../lib/scenarios';
import { RenameBody, RENAME_FAILED } from '../rename-modal';

const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

const START = [
  { planId: 'd', title: 'Default scenario', versions: [7] },
  { planId: 'h', title: 'What if we buy a house', versions: [3, 2, 1] },
];
const base: WriteBodyProps = {
  mode: 'new', text: '', onText: () => {}, submitting: false, error: false,
  startFrom: START, from: { planId: 'd', version: 7 }, onFrom: () => {},
  nextVersion: 1, baseVersion: null, nextWriteAt: null, canCreate: true, waitingBody: null,
};
const body = (over: Partial<WriteBodyProps> = {}) => renderToStaticMarkup(<WriteBody {...base} {...over} />);
const footer = (over: Partial<Parameters<typeof WriteFooter>[0]> = {}) =>
  renderToStaticMarkup(<WriteFooter mode="new" nextVersion={1} canSubmit={false} submitting={false} onCancel={() => {}} {...over} />);

describe('WriteModal', () => {
  it('needs text before it writes, and caps it at 500 characters', () => {
    expect(canSubmit({ text: '', submitting: false, blocked: false })).toBe(false);
    expect(canSubmit({ text: '   ', submitting: false, blocked: false })).toBe(false);
    expect(canSubmit({ text: 'Buy a house', submitting: false, blocked: false })).toBe(true);
    expect(footer()).toMatch(/<button[^>]*disabled=""[^>]*>Write scenario<\/button>/);
    expect(footer({ canSubmit: true })).not.toMatch(/disabled=""[^>]*>Write scenario/);
    expect(body()).toMatch(/maxlength="500"/i);
  });

  it('counts the characters from 450', () => {
    expect(showCounter(449)).toBe(false);
    expect(showCounter(450)).toBe(true);
    expect(words(body({ text: 'x'.repeat(449) }))).not.toContain('of 500');
    expect(words(body({ text: 'x'.repeat(450) }))).toContain('450 of 500');
  });

  it('says the limit in place of the text box', () => {
    const html = body({ mode: 'feedback', nextVersion: 4, nextWriteAt: '2026-11-28T14:05:00Z' });
    expect(html).not.toContain('<textarea');
    expect(words(html)).toContain(words(limitLine('2026-11-28T14:05:00Z')));
    expect(canSubmit({ text: 'x', submitting: false, blocked: true })).toBe(false);
  });

  it('says a new scenario waits on the Default', () => {
    const html = body({ canCreate: false, waitingBody: WAITING_COPY.pending.body });
    expect(html).not.toContain('<textarea');
    const text = words(html);
    expect(text).toContain(words(CREATE_BLOCKED));
    expect(text).toContain(WAITING_COPY.pending.body);
  });

  it('shows the write in progress', () => {
    const f = footer({ canSubmit: true, submitting: true });
    expect(f).toContain('Writing…');
    expect(f).toContain('animate-spin');
    expect(body({ text: 'x', submitting: true })).toMatch(/<textarea[^>]*disabled=""/);
    // Cancel waits too: the write has been asked for and is about to start.
    expect(f).toMatch(/<button[^>]*disabled=""[^>]*>Cancel<\/button>/);
    expect(footer({ canSubmit: true })).not.toMatch(/disabled=""[^>]*>Cancel/);
  });

  it('keeps the text and says why when a write does not start', () => {
    expect(rejectionOutcome(Object.assign(new Error('limit'), { status: 429 }))).toBe('limit');
    expect(rejectionOutcome(Object.assign(new Error('x'), { status: 500 }))).toBe('error');
    expect(rejectionOutcome(new Error('offline'))).toBe('error');
    const html = body({ text: 'Buy a house', error: true });
    expect(words(html)).toContain(words(START_FAILED));
    expect(html).toContain('Buy a house');
  });

  it('starts a fork from any scenario, and from one of its versions', () => {
    const html = body({ mode: 'fork', from: { planId: 'h', version: 2 } });
    expect(words(html)).toContain('Start from');
    expect(html).toContain('aria-label="Start from: What if we buy a house"');
    expect(html).toContain('aria-label="Version: Version 2"');
    expect(body({ mode: 'fork' })).toContain('aria-label="Start from: Default scenario"');
    // The Default has one version to start from, so no version field.
    expect(body({ mode: 'fork' })).not.toContain('aria-label="Version:');
  });

  it('asks only for the change on feedback', () => {
    const text = words(body({ mode: 'feedback', nextVersion: 4 }));
    expect(text).not.toContain('Start from');
    expect(text).toContain('What should change?');
    expect(footer({ mode: 'feedback', nextVersion: 4 })).toContain('Write version 4');
  });

});

describe('RenameModal', () => {
  it('says a failed rename inline and keeps the name', () => {
    const html = renderToStaticMarkup(<RenameBody name="Retire at 58" onName={() => {}} error />);
    expect(words(html)).toContain(words(RENAME_FAILED));
    expect(html).toContain('value="Retire at 58"');
    expect(renderToStaticMarkup(<RenameBody name="x" onName={() => {}} error={false} />)).not.toContain('role="status"');
  });
});

describe('startFromList', () => {
  it('offers the Default and each scenario at the versions it really has', () => {
    const list = {
      default: { status: 'ready' as const, id: 'd', version: 7, writtenAt: '', summary: '', allocatedMonthly: null, monthlyFreeCash: null, successRate: null },
      scenarios: [
        { id: 'h', title: 'House', scenario: null, source: null, updatedAt: '', versionCount: 2, readyVersions: [3, 1], latest: { version: 4, status: 'failed' as const } },
        { id: 'w', title: 'Writing', scenario: null, source: null, updatedAt: '', versionCount: 0, readyVersions: [], latest: { version: 1, status: 'writing' as const } },
      ],
      nextWriteAt: null,
    };
    expect(startFromList(list)).toEqual([
      { planId: 'd', title: 'Default scenario', versions: [7] },
      { planId: 'h', title: 'House', versions: [3, 1] },
    ]);
    expect(startFromList({ ...list, default: { status: 'pending' } }).map((s) => s.planId)).toEqual(['h']);
  });
});
