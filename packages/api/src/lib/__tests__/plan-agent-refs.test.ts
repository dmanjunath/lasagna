import { describe, expect, it } from 'vitest';
import { REF_RE, RunState, capResult, collectFigures, stripUuids } from '../plan-agent-refs.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

describe('RunState refs', () => {
  it('gives one ref per id, numbered per kind', () => {
    const run = new RunState();
    expect(run.ref('transaction', U1)).toBe('t1');
    expect(run.ref('transaction', U1)).toBe('t1');
    expect(run.ref('transaction', U2)).toBe('t2');
    expect(run.ref('account', U1)).toBe('a1');
    expect(run.ref('category_group', U2)).toBe('cg1');
    expect(run.ref('goal', U2)).toBe('g1');
  });

  it('resolves only refs it issued', () => {
    const run = new RunState();
    run.ref('transaction', U1);
    expect(run.resolve('t1')).toEqual({ entity: 'transaction', id: U1 });
    expect(run.resolve('t9')).toBeNull();
    expect(run.resolve('a1')).toBeNull();
    expect(run.resolve(U1)).toBeNull();
  });

  it('resolves a ref only as the kinds asked for', () => {
    const run = new RunState();
    run.ref('account', U1);
    expect(run.resolveAs('a1', ['account'])).toBe(U1);
    expect(run.resolveAs('a1', ['category'])).toBeNull();
  });
});

describe('stripUuids', () => {
  it('drops any uuid left in a result', () => {
    expect(stripUuids({ a: U1, b: [`x ${U2} y`], n: 3 })).toEqual({ a: '[id]', b: ['x [id] y'], n: 3 });
  });
});

describe('capResult', () => {
  it('keeps a small result whole', () => {
    const small = { rows: [1, 2, 3] };
    expect(capResult(small, 10_000)).toEqual(small);
  });

  it('cuts the longest list and says how many were left out', () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({ ref: `t${i}`, merchant: 'Coffee shop', amount: i }));
    const out = capResult({ rows, note: 'kept' }, 2_000) as { rows: unknown[]; truncated: number; note: string };
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(2_000);
    expect(out.note).toBe('kept');
    expect(out.rows.length + out.truncated).toBe(500);
    expect(out.truncated).toBeGreaterThan(0);
  });
});

describe('collectFigures', () => {
  it('gathers every finite number as an absolute value', () => {
    const into = new Set<number>();
    collectFigures({ a: 1950, b: [-2000, { c: 12.5 }], d: 'x', e: Number.NaN }, into);
    expect([...into].sort((x, y) => x - y)).toEqual([12.5, 1950, 2000]);
  });
});

describe('REF_RE', () => {
  it('matches a ref in text and nothing else', () => {
    expect(REF_RE.test('moved t12 into rentals')).toBe(true);
    expect(REF_RE.test('see cg3')).toBe(true);
    expect(REF_RE.test('a 401k at 5%')).toBe(false);
    expect(REF_RE.test('Account 2')).toBe(false);
  });
});
