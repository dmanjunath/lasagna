import { describe, it, expect } from 'vitest';
import { initialFocusIndex } from '../Modal';

describe('initialFocusIndex', () => {
  it('lands in the content by default, past Back and Close, and on the header control on touch', () => {
    expect(initialFocusIndex({ coarse: false, hasBack: false })).toBe(1);
    expect(initialFocusIndex({ coarse: false, hasBack: true })).toBe(2);
    expect(initialFocusIndex({ coarse: true, hasBack: false })).toBe(0);
  });
  it('takes Close when asked, never the first content control', () => {
    expect(initialFocusIndex({ coarse: false, hasBack: false, initialFocus: 'close' })).toBe(0);
    expect(initialFocusIndex({ coarse: true, hasBack: true, initialFocus: 'close' })).toBe(1);
  });
});
