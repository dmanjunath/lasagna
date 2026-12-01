import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../db.js', () => ({ db: {} }));
import { runSuggestionsJob, JOB_LIMITS, type HouseholdRun } from '../suggestions-job.js';

const ORIGINAL = { ...process.env };
afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe('runSuggestionsJob', () => {
  it('does nothing while SUGGESTIONS_JOB is off', async () => {
    delete process.env.SUGGESTIONS_JOB;
    const runOne = vi.fn();
    expect(await runSuggestionsJob({ households: ['a'], runOne })).toMatchObject({ off: true, households: 0 });
    expect(runOne).not.toHaveBeenCalled();
  });

  it('runs at most 2 at a time and counts each outcome', async () => {
    process.env.SUGGESTIONS_JOB = 'on';
    let live = 0;
    let most = 0;
    const results: HouseholdRun['result'][] = ['stored', 'none', 'unchanged', 'failed', 'not-due'];
    const runOne = vi.fn(async (id: string): Promise<HouseholdRun> => {
      live++;
      most = Math.max(most, live);
      await new Promise((r) => setTimeout(r, 5));
      live--;
      return { result: results[Number(id)]!, stored: 0, dropped: [], costUsd: 0.05 };
    });
    const out = await runSuggestionsJob({ households: ['0', '1', '2', '3', '4'], runOne });
    expect(most).toBe(JOB_LIMITS.concurrency);
    expect(out).toMatchObject({ households: 5, stored: 1, none: 1, unchanged: 1, failed: 1, notDue: 1, stoppedEarly: false });
    expect(out.spentUsd).toBeCloseTo(0.25);
  });

  it('claims no household once the run has spent its cap', async () => {
    process.env.SUGGESTIONS_JOB = 'on';
    process.env.SUGGESTIONS_RUN_CAP_USD = '0.1';
    const runOne = vi.fn(async (): Promise<HouseholdRun> => ({ result: 'stored', stored: 3, dropped: [], costUsd: 0.06 }));
    const out = await runSuggestionsJob({ households: ['a', 'b', 'c', 'd', 'e', 'f'], runOne });
    expect(runOne.mock.calls.length).toBeLessThan(6);
    expect(out.stoppedEarly).toBe(true);
  });
});
