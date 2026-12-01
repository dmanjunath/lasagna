import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthEnv } from '../middleware/auth.js';
import { readScenarioDetail, readScenarioList } from '../lib/scenario-read.js';
import {
  archiveScenario, beginVersion, convergeStaleWriting, createUserScenario, discardWritingVersion, listVersions, readLatestReady, readScenarioIdentity,
  readVersion, renameScenario, restartFailedVersion, revertRestart,
} from '../lib/scenario-store.js';
import { claimPlanRegeneration } from '../lib/plan-regen-guard.js';
import { readSystemDocument } from '../lib/financial-plan-store.js';
import { titleFromScenario } from '../lib/scenario.js';
import { launchScenarioWrite } from '../lib/scenario-launch.js';

/**
 * Financial scenarios (spec §12). Reads never call a model. The three writes
 * (POST /, /:id/feedback, /:id/retry) answer 202 with the writing version and
 * launch the write (lib/scenario-launch.ts), which runs inside a worker
 * request. Each spends one of the household's writes (plan-regen-guard.ts),
 * claimed before the work, so a write that fails still counts. Demo sessions
 * are stopped before any write by the demo guard in server.ts (non-GET is 403).
 */
export const scenarioRoutes = new Hono<AuthEnv>();

const idSchema = z.union([z.literal('default'), z.string().uuid()]);
const versionSchema = z.coerce.number().int().min(1).max(100000);

scenarioRoutes.get('/', async (c) => {
  const { tenantId, userId } = c.get('session');
  return c.json(await readScenarioList(tenantId, userId));
});

scenarioRoutes.get('/:id', async (c) => {
  const { tenantId, userId } = c.get('session');
  const id = c.req.param('id');
  if (!idSchema.safeParse(id).success) return c.json({ error: 'Invalid scenario id' }, 400);
  const v = c.req.query('v');
  const version = v === undefined ? undefined : versionSchema.safeParse(v);
  if (version && !version.success) return c.json({ error: 'Invalid version' }, 400);
  const compare = c.req.query('compare');
  const detail = await readScenarioDetail(tenantId, userId, id, version?.data, compare);
  if (!detail) return c.json({ error: 'Scenario not found' }, 404);
  if (detail === 'missing-version') return c.json({ error: 'Version not found', code: 'missing-version' as const }, 404);
  return c.json(detail);
});

scenarioRoutes.patch('/:id', async (c) => {
  const { tenantId, userId } = c.get('session');
  const id = c.req.param('id');
  if (!idSchema.safeParse(id).success) return c.json({ error: 'Invalid scenario id' }, 400);
  const body = z.object({ title: z.string().trim().min(1).max(120) }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'Invalid request body' }, 400);
  const plan = await readScenarioIdentity(tenantId, userId, id);
  if (!plan) return c.json({ error: 'Scenario not found' }, 404);
  if (plan.source === 'system') return c.json({ error: "The Default scenario can't be renamed." }, 400);
  await renameScenario(plan.id, body.data.title);
  return c.json({ id: plan.id, title: body.data.title });
});

scenarioRoutes.delete('/:id', async (c) => {
  const { tenantId, userId } = c.get('session');
  const id = c.req.param('id');
  if (!idSchema.safeParse(id).success) return c.json({ error: 'Invalid scenario id' }, 400);
  const plan = await readScenarioIdentity(tenantId, userId, id);
  if (!plan) return c.json({ error: 'Scenario not found' }, 404);
  if (plan.source === 'system') return c.json({ error: "The Default scenario can't be deleted." }, 400);
  await archiveScenario(plan.id);
  return c.json({ ok: true });
});

const NOT_READY = { error: "Scenarios start from your Default scenario, which isn't written yet.", code: 'default-not-ready' as const };
const BUSY = { error: 'A version is being written. Try again when it is done.' };

const writeSchema = z.object({
  scenario: z.string().trim().min(1).max(500),
  mode: z.enum(['new', 'fork']).default('new'),
  from: z.object({ planId: idSchema, version: z.number().int().min(1).optional() }).optional(),
});

// New scenario (from the Default's latest) and Fork (any scenario, any version) are one write.
scenarioRoutes.post('/', async (c) => {
  const { tenantId, userId } = c.get('session');
  const body = writeSchema.safeParse(await c.req.json().catch(() => ({})));
  // A new scenario always starts from the Default's latest: only a fork names where it starts.
  if (!body.success || (body.data.mode === 'new' && body.data.from)) return c.json({ error: 'Invalid request body' }, 400);
  if (!(await readSystemDocument(tenantId))?.monthly) return c.json(NOT_READY, 409);
  const source = await readScenarioIdentity(tenantId, userId, body.data.from?.planId ?? 'default');
  if (!source) return c.json({ error: 'Scenario not found' }, 404);
  const from = body.data.from?.version ? await readVersion(source.id, body.data.from.version) : await readLatestReady(source.id);
  if (!from || from.status !== 'ready') return c.json({ error: 'Version not found' }, 404);

  const fork = body.data.mode === 'fork';
  const denied = await claimPlanRegeneration(tenantId, fork ? 'scenario-fork' : 'scenario-create');
  if (denied) return c.json(denied, 429);
  const created = await createUserScenario({
    tenantId,
    userId,
    scenario: body.data.scenario,
    title: titleFromScenario(body.data.scenario),
    forkedFrom: { planId: source.id, version: from.version },
    reason: fork ? 'fork' : 'first',
  });
  await launchScenarioWrite({ tenantId, userId, planId: created.planId, version: created.version, startedAt: created.startedAt.toISOString() });
  return c.json({ id: created.planId, version: created.version }, 202);
});

scenarioRoutes.post('/:id/feedback', async (c) => {
  const { tenantId, userId } = c.get('session');
  const id = c.req.param('id');
  if (!idSchema.safeParse(id).success) return c.json({ error: 'Invalid scenario id' }, 400);
  const body = z.object({ feedback: z.string().trim().min(1).max(500) }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'Invalid request body' }, 400);
  const plan = await readScenarioIdentity(tenantId, userId, id);
  if (!plan) return c.json({ error: 'Scenario not found' }, 404);
  if (plan.source === 'system') return c.json({ error: 'The Default scenario takes no feedback. Fork it to try a change.' }, 400);
  // A write whose process died would otherwise refuse this one for 10 minutes.
  await convergeStaleWriting(plan.id);
  if (!(await readSystemDocument(tenantId))?.monthly) return c.json(NOT_READY, 409);
  const latest = await readLatestReady(plan.id);
  if (!latest) return c.json({ error: 'Nothing to build on yet.' }, 409);

  // The writing row first, so a scenario already writing spends nothing.
  const begun = await beginVersion(plan.id, tenantId, { reason: 'feedback', feedback: body.data.feedback, basePlanId: plan.id, baseVersion: latest.version });
  if (begun === null) return c.json(BUSY, 409);
  const denied = await claimPlanRegeneration(tenantId, 'scenario-feedback');
  if (denied) {
    await discardWritingVersion(plan.id, begun.version);
    return c.json(denied, 429);
  }
  await launchScenarioWrite({ tenantId, userId, planId: plan.id, version: begun.version, startedAt: begun.startedAt.toISOString() });
  return c.json({ id: plan.id, version: begun.version }, 202);
});

// "Try again" on the latest version when its write failed: the same inputs, a new attempt.
scenarioRoutes.post('/:id/retry', async (c) => {
  const { tenantId, userId } = c.get('session');
  const id = c.req.param('id');
  if (!idSchema.safeParse(id).success) return c.json({ error: 'Invalid scenario id' }, 400);
  const plan = await readScenarioIdentity(tenantId, userId, id);
  if (!plan || plan.source === 'system') return c.json({ error: 'Scenario not found' }, 404);
  // A write whose process died is failed first, so it can be tried again now.
  await convergeStaleWriting(plan.id);
  const [top] = await listVersions(plan.id);
  if (!top || top.status !== 'failed') return c.json({ error: 'Nothing to try again.' }, 409);
  if (!(await readSystemDocument(tenantId))?.monthly) return c.json(NOT_READY, 409);
  // Restart first (atomic, under the plan's lock), then claim: two retries
  // racing restart it once and spend one write. A refused claim puts it back.
  const restarted = await restartFailedVersion(plan.id, top.version);
  if (!restarted) return c.json(BUSY, 409);
  const denied = await claimPlanRegeneration(tenantId, 'scenario-retry');
  if (denied) {
    await revertRestart(plan.id, top.version, restarted.startedAt, restarted.error);
    return c.json(denied, 429);
  }
  await launchScenarioWrite({ tenantId, userId, planId: plan.id, version: top.version, startedAt: restarted.startedAt.toISOString() });
  return c.json({ id: plan.id, version: top.version }, 202);
});
