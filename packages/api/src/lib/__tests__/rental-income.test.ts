import { describe, it, expect } from 'vitest';
import { rentalIncome } from '../rental-income.js';

const prop = (monthlyRent: number, annualInsurance?: number, annualMaintenance?: number) => ({
  monthlyRent, annualInsurance, annualMaintenance,
});
/** A deposit `amount` in window month `month`. */
const dep = (amount: number, month: number) => ({ amount, month });

describe('rentalIncome', () => {
  it('is nothing with no rental on file', () => {
    expect(rentalIncome([], [dep(5700, 0), dep(2800, 1)], 0)).toEqual({ monthly: 0, rentByMonth: new Map() });
  });

  it('counts net rent for a rental whose rent never lands in a connected account', () => {
    // $1,500 a month less $2,400 a year of insurance and maintenance on file.
    expect(rentalIncome([prop(1500, 1200, 1200)], [dep(2800, 0), dep(2900, 1)], 0)).toEqual({ monthly: 1300, rentByMonth: new Map() });
  });

  it('counts the full rent for a rental whose rent lands, and says which months it landed so pay does not count it', () => {
    const deposits = [dep(2800, 0), dep(2000, 0), dep(2900, 1), dep(2000, 1), dep(2800, 2), dep(2900, 2)];
    expect(rentalIncome([prop(2000, 1200, 1200)], deposits, 0)).toEqual({
      monthly: 2000,
      rentByMonth: new Map([[0, 2000], [1, 2000]]),
    });
  });

  it('takes the rental costs read from the transactions off the rent, since they are no longer household spending', () => {
    const deposits = [dep(2000, 0), dep(2000, 1)];
    expect(rentalIncome([prop(2000, 1200, 1200)], deposits, 450).monthly).toBe(1550);
  });

  it('can be negative when the costs paid exceed the rent', () => {
    expect(rentalIncome([prop(1000)], [dep(1000, 0)], 1500).monthly).toBe(-500);
  });

  it('treats each rental on its own', () => {
    const deposits = [dep(2000, 0), dep(2000, 1), dep(2000, 2), dep(5700, 2)];
    const r = rentalIncome([prop(2000, 600, 600), prop(1500, 1200, 1200)], deposits, 0);
    expect(r.monthly).toBe(2000 + 1300);
    expect([...r.rentByMonth.values()].reduce((a, b) => a + b, 0)).toBe(6000);
  });

  it('matches a deposit to one rental only, and one rent a month per rental', () => {
    // Two rentals at the same rent, one deposit: one matches, the other is counted net.
    expect(rentalIncome([prop(2000), prop(2000, 1200)], [dep(2000.4, 3)], 0)).toEqual({
      monthly: 2000 + 1900,
      rentByMonth: new Map([[3, 2000.4]]),
    });
    // One rental, two $2,000 deposits in the same month: only one is its rent.
    expect(rentalIncome([prop(2000)], [dep(2000, 1), dep(2000, 1)], 0).rentByMonth).toEqual(new Map([[1, 2000]]));
  });

  it('counts rent once when what arrives differs from the rent on file (review 7g #1)', () => {
    // $1,950 arrives each month against $2,000 on file: it is the rent, counted at what arrives, and kept out of pay.
    const deposits = [dep(2600, 0), dep(2600, 0), dep(1950, 0), dep(2600, 1), dep(2600, 1), dep(1950, 1)];
    expect(rentalIncome([prop(2000, 1200, 1500)], deposits, 0)).toEqual({ monthly: 1950, rentByMonth: new Map([[0, 1950], [1, 1950]]) });
    // The same with $1,950 on file.
    expect(rentalIncome([prop(1950, 1200, 1500)], deposits, 0)).toEqual({ monthly: 1950, rentByMonth: new Map([[0, 1950], [1, 1950]]) });
  });

  it('takes the deposit closest to the rent in a month, and nothing past 10% of it', () => {
    expect(rentalIncome([prop(2000)], [dep(2150, 0), dep(1990, 0)], 0).rentByMonth).toEqual(new Map([[0, 1990]]));
    // $2,600 is a paycheck, not a $2,000 rent: the rental is counted net, from what is on file.
    expect(rentalIncome([prop(2000)], [dep(2600, 0)], 0)).toEqual({ monthly: 2000, rentByMonth: new Map() });
  });
});
