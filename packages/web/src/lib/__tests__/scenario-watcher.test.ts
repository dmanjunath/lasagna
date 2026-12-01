import { describe, it, expect } from 'vitest';
import { watchOutcome } from '../scenario-watcher';
import { failedToast, readyToast, scenarioHref } from '../scenarios';
import type { ScenarioDetailResponse, ScenarioVersionSummary } from '../api';

const v = (version: number, status: ScenarioVersionSummary['status']): ScenarioVersionSummary => ({
  version, status, writtenAt: '2026-11-26T15:00:00Z', reason: 'feedback', feedback: 'x', firstChange: null, baseVersion: version - 1,
});
const detail = (over: Partial<ScenarioDetailResponse>): ScenarioDetailResponse => ({
  id: 's1', isDefault: false, title: 'Retire at 58', scenario: null, source: null, versions: [], shown: null,
  writing: null, failed: null, defaultHeadline: null, nextWriteAt: null, canCreate: true, ...over,
});
const entry = { id: 's1', version: 4, title: 'Retire at 58' };

describe('watchOutcome', () => {
  it('waits while the watched version is still writing', () => {
    expect(watchOutcome(entry, detail({ writing: { version: 4 }, versions: [v(4, 'writing'), v(3, 'ready')] }))).toBe('wait');
  });

  it('says a ready version is ready, with the scenario to open', () => {
    expect(watchOutcome(entry, detail({ versions: [v(4, 'ready'), v(3, 'ready')] }))).toEqual({
      tone: 'positive', title: readyToast(4), description: 'Retire at 58', href: scenarioHref('s1'),
    });
  });

  it('says a failed version failed', () => {
    expect(watchOutcome(entry, detail({ failed: { version: 4 }, versions: [v(4, 'failed'), v(3, 'ready')] }))).toEqual({
      tone: 'negative', title: failedToast(4), href: scenarioHref('s1'),
    });
  });

  it('drops a scenario that is gone', () => {
    expect(watchOutcome(entry, 'not-found')).toBe('drop');
  });
});

describe('claimWatch', () => {
  it('lets only one tick toast a landed write', async () => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const { watchScenario, claimWatch } = await import('../scenario-watcher');
    watchScenario('s1', 4, 'Retire at 58');
    expect(claimWatch('s1', 4)).toBe(true);
    expect(claimWatch('s1', 4)).toBe(false);
    // A newer write on the same scenario is not claimed by an older tick.
    watchScenario('s1', 5, 'Retire at 58');
    expect(claimWatch('s1', 4)).toBe(false);
    expect(claimWatch('s1', 5)).toBe(true);
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });
});
