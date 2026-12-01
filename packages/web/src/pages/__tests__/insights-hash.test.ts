import { describe, it, expect } from 'vitest';
import { rowFromHash } from '../insights';

describe('rowFromHash', () => {
  it('reads a row id from the hash, and nothing else', () => {
    expect(rowFromHash('#3f1c2d4e-0000-4000-8000-000000000000', ['3f1c2d4e-0000-4000-8000-000000000000'])).toBe('3f1c2d4e-0000-4000-8000-000000000000');
    expect(rowFromHash('#gone', ['a'])).toBeNull();
    expect(rowFromHash('', ['a'])).toBeNull();
  });
});
