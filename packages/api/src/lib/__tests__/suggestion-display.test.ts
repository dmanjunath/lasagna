import { describe, expect, it } from 'vitest';
import { doneOf } from '../suggestion-display.js';

describe('doneOf (the toast says what changed)', () => {
  it('turns each change into what Yes did', () => {
    expect(doneOf('Rent: $1,950 a month')).toBe('Rent set to $1,950 a month');
    expect(doneOf('Category: Rental property')).toBe('Category set to Rental property');
    expect(doneOf('In the Rental property group')).toBe('Moved into the Rental property group');
    expect(doneOf('Linked to Synthetic rental house')).toBe('Linked to Synthetic rental house');
    expect(doneOf('Paid in full each month')).toBe('Paid in full each month');
  });
});

describe('valueOf (the short value for "old → new")', () => {
  it('takes the value part of each change', async () => {
    const { valueOf } = await import('../suggestion-display.js');
    expect(valueOf('Category: Groceries')).toBe('Groceries');
    expect(valueOf('In REITs')).toBe('REITs');
    expect(valueOf('In the Rental property group')).toBe('Rental property group');
    expect(valueOf('Linked to Cedar Lane Rental')).toBe('Linked to Cedar Lane Rental');
  });
});
