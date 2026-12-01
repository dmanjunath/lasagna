/**
 * GET /api/admin/observations: the agent's observations by type over 30 days,
 * for an operator only. Requires Postgres at DATABASE_URL. Self-skips without one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';
import { eq, tenants, users, planObservations } from '@lasagna/core';
import { db } from '../../lib/db.js';
import type { AuthEnv } from '../../middleware/auth.js';
import { adminRoutes } from '../admin.js';

let tid = '';
let admin = '';
let member = '';
beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: 'admin-observations' }).returning({ id: tenants.id });
    tid = t!.id;
    const [a] = await db.insert(users).values({ tenantId: tid, email: `ops-${tid}@example.test`, role: 'owner', isAdmin: true } as never).returning({ id: users.id });
    const [m] = await db.insert(users).values({ tenantId: tid, email: `m-${tid}@example.test`, role: 'member' } as never).returning({ id: users.id });
    admin = a!.id;
    member = m!.id;
    const old = new Date(Date.now() - 40 * 86_400_000);
    await db.insert(planObservations).values([
      { tenantId: tid, type: 'zz-test-set-aside', text: 'A note.' },
      { tenantId: tid, type: 'zz-test-set-aside', text: 'Another note.' },
      { tenantId: tid, type: 'zz-test-one-time', text: 'A burst.' },
      { tenantId: tid, type: 'zz-test-one-time', text: 'Too old to count.', createdAt: old },
    ] as never);
  } catch (e) {
    console.warn('admin-observations-db setup failed:', e);
  }
});
afterAll(async () => {
  if (tid) await db.delete(tenants).where(eq(tenants.id, tid));
});

function app(userId: string) {
  const a = new Hono<AuthEnv>();
  a.use('*', async (c, next) => {
    c.set('session', { userId, tenantId: tid, role: 'owner', isDemo: false, isAdmin: true } as never);
    await next();
  });
  a.route('/admin', adminRoutes);
  return a;
}

describe('GET /admin/observations', () => {
  it('counts each type over the last 30 days, for an operator only', async () => {
    if (!tid) return console.warn('SKIP: no DB at DATABASE_URL');
    const res = await app(admin).request('/admin/observations');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { types: Array<{ type: string; count: number; households: number }> };
    const mine = body.types.filter((t) => t.type.startsWith('zz-test-'));
    expect(mine).toEqual([
      { type: 'zz-test-set-aside', count: 2, households: 1 },
      { type: 'zz-test-one-time', count: 1, households: 1 },
    ]);
    expect((await app(member).request('/admin/observations')).status).toBe(403);
  });
});
