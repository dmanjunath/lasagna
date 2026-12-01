import { describe, it, expect } from 'vitest';
import { arrivalScrollId } from '../financial-level';

// Where the journey scrolls on arrival: the Protection checklist when a link
// asks for it (a protection row on the Plans page), else a `?step=` stage.
describe('the journey scrolls to what a link asked for', () => {
  it('scrolls to the Protection checklist for ?section=protection', () => {
    expect(arrivalScrollId('protection', { key: 'starter-fund', scroll: false })).toBe('protection');
    expect(arrivalScrollId('protection', { key: 'emergency-fund', scroll: true })).toBe('protection');
  });

  it('scrolls to a named stage, and nowhere when nothing is named', () => {
    expect(arrivalScrollId(null, { key: 'emergency-fund', scroll: true })).toBe('stage-emergency-fund');
    expect(arrivalScrollId(null, { key: 'starter-fund', scroll: false })).toBeNull();
    expect(arrivalScrollId('elsewhere', { key: 'starter-fund', scroll: false })).toBeNull();
  });
});
