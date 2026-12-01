import { compareChoices } from './scenario-compare.js';
import { readFixedJourney } from './journey-state.js';
import { activeGoals } from './action-keys.js';
import { buildPathContext } from './path-context.js';
import { requestActionsRefresh } from './actions-refresh.js';
import { pendingStatus, planWaitingOn } from './financial-plan.js';
import { readPlanFailures } from './financial-plan-store.js';
import { readNextWriteAt } from './plan-regen-guard.js';
import { parseAssumptions } from '../services/plan-grounding.js';
import {
  convergeStaleWriting, insertFirstVersion, listUserScenarios, listVersions, readLatestReady, readLegacyDocuments, readScenarioIdentity, readVersion,
  versionSummaries, type ScenarioIdentity,
} from './scenario-store.js';
import { scenarioHeadline, type ScenarioDocument } from './scenario.js';
import { versionView, type VersionView } from './scenario-view.js';
import { readPlanInputs } from './plan-inputs.js';
import { currentPhaseIndex, readPlanDocument } from './plan-document.js';

/**
 * Financial scenarios as routes/scenarios.ts serves them (spec §12): the list,
 * one scenario at a version, and why the Default is not there yet. Reads never
 * call a model. A stale writing version is converged to failed on the read.
 */

export type DefaultWaiting = 'needs-accounts' | 'needs-spending' | 'pending' | 'delayed';

/**
 * Why the household has no Default yet. When it waits only on the daily run,
 * the read records a refresh request (as GET /insights does), never a model call.
 */
export async function readDefaultWaiting(tenantId: string, userId: string): Promise<DefaultWaiting> {
  const waiting = planWaitingOn(await buildPathContext(tenantId, userId));
  if (waiting) return waiting;
  try {
    await requestActionsRefresh(tenantId);
  } catch (e) {
    console.error(`[Scenarios] Refresh request failed for ${tenantId}:`, e instanceof Error ? e.message : e);
  }
  return pendingStatus(await readPlanFailures(tenantId));
}

/**
 * Give a report an older API inserted while migration 0046 deployed (no
 * version) its version 1 from its document column, as the migration makes
 * them. False, and nothing written, when the document does not parse or the
 * report already has a version.
 */
async function healLegacyReport(plan: Pick<ScenarioIdentity, 'id' | 'tenantId' | 'source'>, document: string | null): Promise<boolean> {
  if (plan.source === 'system' || !document) return false;
  let legacy: unknown;
  try {
    legacy = JSON.parse(document);
  } catch {
    return false;
  }
  if (!legacy || typeof legacy !== 'object') return false;
  const doc = { schema: 2, monthly: null, retirement: null, legacy } as ScenarioDocument;
  return insertFirstVersion(plan.id, plan.tenantId, doc);
}

async function titlesFor(tenantId: string, userId: string) {
  const [goals, { view }] = await Promise.all([activeGoals(tenantId), readFixedJourney(tenantId, userId)]);
  return { goalNames: new Map(goals.map((g) => [g.id, g.name])), journey: view };
}

/**
 * The Default card's plan at a glance: its phases and the one they are in now
 * (computed on read from the journey), only for a plan with two phases or more.
 * The journey is read only then.
 */
async function defaultGlance(tenantId: string, userId: string, stored: unknown) {
  const o = stored && typeof stored === 'object' ? (stored as { schema?: unknown; plan?: { phases?: unknown[] } }) : null;
  if (o?.schema !== 3 || (o.plan?.phases?.length ?? 0) < 2) return null;
  const { ctx, view } = await readFixedJourney(tenantId, userId);
  const phases = readPlanDocument(stored, view, null).doc.plan?.phases ?? [];
  if (phases.length < 2) return null;
  const done = new Set<string>(view.stages.filter((s) => s.status === 'done').map((s) => s.key));
  const currentPhase = currentPhaseIndex(phases, {
    stageDone: (k) => done.has(k),
    goalReached: (key) => {
      const g = ctx.goals.find((x) => `goal:${x.id}` === key);
      return !g || g.currentAmount >= g.targetAmount;
    },
  });
  return {
    phases: phases.map((p) => ({ key: p.key, title: p.title, startsMonth: p.startsMonth, endsMonth: p.endsMonth, endsWhen: p.endsWhen })),
    currentPhase,
  };
}

export async function readScenarioList(tenantId: string, userId: string) {
  const [system, mine, nextWriteAt] = await Promise.all([
    readScenarioIdentity(tenantId, userId, 'default'),
    listUserScenarios(tenantId, userId),
    readNextWriteAt(tenantId),
  ]);
  const systemLatest = system ? await readLatestReady(system.id) : null;
  const glance = systemLatest ? await defaultGlance(tenantId, userId, systemLatest.stored) : null;
  const defaultCard = system && systemLatest?.document
    ? (() => {
        const h = scenarioHeadline(systemLatest.document!);
        return {
          status: 'ready' as const,
          id: system.id,
          version: systemLatest.version,
          writtenAt: systemLatest.writtenAt.toISOString(),
          summary: systemLatest.document!.monthly?.summary ?? '',
          allocatedMonthly: h.putToWorkMonthly,
          monthlyFreeCash: h.monthlyFreeCash,
          successRate: h.successRate,
          ...(glance ?? {}),
        };
      })()
    : { status: await readDefaultWaiting(tenantId, userId) };

  const titleOf = new Map<string, { title: string; isDefault: boolean }>([
    ...(system ? [[system.id, { title: 'Default scenario', isDefault: true }] as const] : []),
    ...mine.map((p) => [p.id, { title: p.title, isDefault: false }] as const),
  ]);
  // One converge statement and one grouped read for every scenario, not two queries each.
  const ids = mine.map((p) => p.id);
  await convergeStaleWriting(ids);
  let sums = await versionSummaries(ids);
  // Rare: only reports an older API inserted during the deploy. Their
  // documents are read only then, never on every (polled) list read.
  const unversioned = mine.filter((p) => !sums.has(p.id));
  const documents = await readLegacyDocuments(unversioned.map((p) => p.id));
  let healed = false;
  for (const p of unversioned) if (await healLegacyReport(p, documents.get(p.id) ?? null)) healed = true;
  if (healed) sums = await versionSummaries(ids);
  const scenarios = mine.map((p) => {
    const sum = sums.get(p.id);
    const from = p.forkedFromPlanId ? titleOf.get(p.forkedFromPlanId) : undefined;
    return {
      id: p.id,
      title: p.title,
      scenario: p.scenario,
      source: p.forkedFromPlanId && from ? { planId: p.forkedFromPlanId, title: from.title, version: p.forkedFromVersion, isDefault: from.isDefault } : null,
      updatedAt: p.updatedAt.toISOString(),
      versionCount: sum?.readyCount ?? 0,
      /** The ready versions, newest first: what a fork can start from. */
      readyVersions: sum?.readyVersions ?? [],
      latest: sum?.latest ?? null,
    };
  });
  return { default: defaultCard, scenarios, nextWriteAt };
}

export type ScenarioDetail = NonNullable<Awaited<ReturnType<typeof readScenarioDetail>>>;

/** One scenario at `version` (latest ready when absent). 'missing-version' when that version does not exist or is not ready. */
export async function readScenarioDetail(tenantId: string, userId: string, id: string, version?: number, compare?: string) {
  const plan = await readScenarioIdentity(tenantId, userId, id);
  if (!plan) return null;
  await convergeStaleWriting(plan.id);
  const isDefault = plan.source === 'system';
  if (!isDefault && !(await readLatestReady(plan.id))) await healLegacyReport(plan, plan.document);
  const rowRead = version ? readVersion(plan.id, version) : readLatestReady(plan.id);
  // The page polls this read while a version is written: the plan document's
  // live inputs are read only when a ready version will be shown, else just the titles.
  const liveRead = rowRead.then((r) => (r?.status === 'ready' ? readPlanInputs(tenantId, userId) : null));
  const [versions, row, live, titlesOnly, systemLatest, source, nextWriteAt] = await Promise.all([
    listVersions(plan.id),
    rowRead,
    liveRead,
    liveRead.then((l) => (l ? null : titlesFor(tenantId, userId))),
    isDefault
      ? null
      : readScenarioIdentity(tenantId, userId, 'default').then((system) => (system ? readLatestReady(system.id) : null)),
    sourceOf(tenantId, userId, plan),
    readNextWriteAt(tenantId),
  ]);
  if (version && (!row || row.status !== 'ready')) return 'missing-version' as const;
  const titles = live ? { goalNames: live.goalNames, journey: live.journey } : titlesOnly!;
  // Only the Default's latest version lists the live actions, so only it leaves out a step whose action is done.
  const onLiveActions = isDefault && row?.version === versions.find((v) => v.status === 'ready')?.version;
  const liveFor = live && !onLiveActions ? { ...live, closedSeeds: undefined } : live;
  const shown: VersionView | null = row
    ? versionView(row, { ...titles, ...(liveFor ? { live: liveFor } : {}), legacyAssumptions: parseAssumptions(plan.assumptions) })
    : null;
  // Compare with (slice 7e): the version this one is set against, read through the same view with the same live inputs.
  const choices = row && row.status === 'ready'
    ? compareChoices({ isDefault, shown: row.version, ready: versions.filter((x) => x.status === 'ready').map((x) => x.version), hasDefault: !!systemLatest?.document }, compare)
    : { options: [], selected: 'off' as const };
  const baselineRow = !live || choices.selected === 'off'
    ? null
    : choices.selected === 'default'
      ? systemLatest
      : choices.selected === 'latest'
        ? await readLatestReady(plan.id)
        : await readVersion(plan.id, Number(choices.selected.slice(1)));
  const baseline = baselineRow && baselineRow.status === 'ready'
    ? {
        key: choices.selected,
        label: choices.options.find((o) => o.key === choices.selected)!.label,
        view: versionView(baselineRow, {
          ...titles,
          live: { ...live!, closedSeeds: undefined },
          legacyAssumptions: choices.selected === 'default' ? null : parseAssumptions(plan.assumptions),
        }),
      }
    : null;
  const top = versions[0];
  return {
    id: plan.id,
    isDefault,
    title: isDefault ? 'Default scenario' : plan.title,
    scenario: plan.scenario,
    source,
    versions: versions.map((v) => ({
      version: v.version,
      status: v.status,
      writtenAt: v.writtenAt.toISOString(),
      reason: v.reason,
      feedback: v.feedback,
      firstChange: v.changes[0] ?? null,
      baseVersion: v.baseVersion,
    })),
    shown,
    writing: top?.status === 'writing' ? { version: top.version } : null,
    failed: top?.status === 'failed' ? { version: top.version } : null,
    defaultHeadline: systemLatest?.document ? scenarioHeadline(systemLatest.document) : null,
    compare: choices,
    baseline,
    nextWriteAt,
    canCreate: !!(isDefault ? row : systemLatest),
  };
}

async function sourceOf(tenantId: string, userId: string, plan: ScenarioIdentity) {
  if (!plan.forkedFromPlanId) return null;
  const from = await readScenarioIdentity(tenantId, userId, plan.forkedFromPlanId);
  if (!from) return null;
  const isDefault = from.source === 'system';
  return { planId: from.id, title: isDefault ? 'Default scenario' : from.title, version: plan.forkedFromVersion, isDefault };
}
