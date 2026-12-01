import { describe, it, expect, vi } from 'vitest';

const values = vi.fn(() => ({ catch: () => undefined }));
vi.mock('../db.js', () => ({ db: { insert: () => ({ values }) } }));
import { logLlmUsage } from '../activity.js';

describe('logLlmUsage', () => {
  it('writes a row by default, and none with persist false (a script with no database), billing the same', () => {
    const a = logLlmUsage({ tenantId: null, source: 'rules-refresh', model: 'x', costUsd: 0.01 });
    expect(values).toHaveBeenCalledTimes(1);
    const b = logLlmUsage({ tenantId: null, source: 'rules-refresh', model: 'x', costUsd: 0.01, persist: false });
    expect(values).toHaveBeenCalledTimes(1);
    expect(b).toBe(a);
  });
});
