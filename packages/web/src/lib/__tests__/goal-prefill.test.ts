import { describe, it, expect } from 'vitest';
import { goalPrefill, startsPlain } from '../goal-prefill';

describe('goalPrefill', () => {
  it('reads the kind, name and monthly amount a scenario row links with', () => {
    expect(goalPrefill('?kind=home_purchase&name=House+down+payment&monthly=1500')).toEqual({ kind: 'home_purchase', name: 'House down payment', monthly: '1500' });
  });

  it('drops a monthly amount that is not a number, or is negative', () => {
    expect(goalPrefill('?kind=home_purchase&monthly=abc').monthly).toBeUndefined();
    expect(goalPrefill('?monthly=-5').monthly).toBeUndefined();
  });

  it('cuts a long name at 80 characters', () => {
    expect(goalPrefill(`?name=${'x'.repeat(120)}`).name).toHaveLength(80);
  });

  it('reads the target and the month it is wanted by, as the last day of that month', () => {
    expect(goalPrefill('?kind=home_purchase&target=120000&by=2029-03')).toEqual({ kind: 'home_purchase', target: '120000', deadline: '2029-03-31' });
    expect(goalPrefill('?by=2028-02').deadline).toBe('2028-02-29');
    expect(goalPrefill('?target=0&by=2029-13')).toEqual({});
    expect(goalPrefill('?target=abc&by=March').target).toBeUndefined();
  });

  it('starts a described kind on a plain target when the link names a target or a date', () => {
    expect(startsPlain(goalPrefill('?kind=home_purchase&target=120000'))).toBe(true);
    expect(startsPlain(goalPrefill('?kind=car&by=2029-03'))).toBe(true);
    expect(startsPlain(goalPrefill('?kind=home_purchase&monthly=1500'))).toBe(false);
    expect(startsPlain(goalPrefill('?kind=vacation&target=5000'))).toBe(false);
  });

  it('is empty with no query', () => {
    expect(goalPrefill('')).toEqual({});
  });
});
