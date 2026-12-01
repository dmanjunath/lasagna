/**
 * The rolled-back scope behind the plan overlay (lib/db.ts): every `db` call
 * inside it sees the writes made inside it, and nothing outlives it.
 * Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, tenants } from '@lasagna/core';
import { db, inTransaction, withRolledBack } from '../db.js';

let tid: string | null = null;
beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: 'db-scope-before' }).returning({ id: tenants.id });
    tid = t!.id;
  } catch (e) {
    console.warn('db-scope-db setup failed:', e);
  }
});
afterAll(async () => {
  if (tid) await db.delete(tenants).where(eq(tenants.id, tid));
});

const nameOf = async () => (await db.query.tenants.findFirst({ where: eq(tenants.id, tid!) }))?.name;

describe('withRolledBack', () => {
  it('sees its own writes inside and leaves nothing behind', async () => {
    if (!tid) return console.warn('SKIP: no DB at DATABASE_URL');
    const inside = await withRolledBack(async () => {
      await db.update(tenants).set({ name: 'db-scope-inside' }).where(eq(tenants.id, tid!));
      // A nested transaction (a savepoint) and parallel reads see it too.
      await db.transaction(async (tx) => tx.update(tenants).set({ name: 'db-scope-nested' }).where(eq(tenants.id, tid!)));
      const [a, b] = await Promise.all([nameOf(), nameOf()]);
      return [a, b];
    });
    expect(inside).toEqual(['db-scope-nested', 'db-scope-nested']);
    expect(await nameOf()).toBe('db-scope-before');
  });

  it('nests: an inner rollback keeps the outer writes and drops its own', async () => {
    if (!tid) return console.warn('SKIP: no DB at DATABASE_URL');
    const seen = await withRolledBack(async () => {
      await db.update(tenants).set({ name: 'db-scope-outer' }).where(eq(tenants.id, tid!));
      const inner = await withRolledBack(async () => {
        const before = await nameOf();
        await db.update(tenants).set({ name: 'db-scope-inner' }).where(eq(tenants.id, tid!));
        return [before, await nameOf()];
      });
      return [...inner, await nameOf()];
    });
    expect(seen).toEqual(['db-scope-outer', 'db-scope-inner', 'db-scope-outer']);
    expect(await nameOf()).toBe('db-scope-before');
  });

  it('passes a thrown error through and still rolls back', async () => {
    if (!tid) return console.warn('SKIP: no DB at DATABASE_URL');
    await expect(withRolledBack(async () => {
      await db.update(tenants).set({ name: 'db-scope-thrown' }).where(eq(tenants.id, tid!));
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(await nameOf()).toBe('db-scope-before');
  });
});

describe('inTransaction', () => {
  it('commits every db call inside it together', async () => {
    if (!tid) return console.warn('SKIP: no DB at DATABASE_URL');
    await expect(inTransaction(async () => {
      await db.update(tenants).set({ name: 'db-scope-half' }).where(eq(tenants.id, tid!));
      throw new Error('undo');
    })).rejects.toThrow('undo');
    expect(await nameOf()).toBe('db-scope-before');
  });
});
