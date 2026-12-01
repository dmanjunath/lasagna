import { and, eq, goals } from '@lasagna/core';
import { db } from './db.js';
import { JOURNEY_STAGE_ORDER, isStageKey, unlockedGoals, type JourneyView } from './journey-stages.js';
import { isProtectionItem } from './protection.js';

/**
 * The keys an action may carry in `pathStepKey` (spec §4): a fixed stage key,
 * `goal:<id>` for one of the household's unlocked goals (`unlockedActionGoals`),
 * `protection:<item>`, or `dive:<kind>` for a deep dive's recommendation
 * (content design §2).
 * The insights engine validates with it on the way in, the actions route on
 * the way out, so a row written before a goal was deleted reads as no key.
 */

export const GOAL_PREFIX = 'goal:';
export const PROTECTION_PREFIX = 'protection:';
export const DIVE_PREFIX = 'dive:';

/** The deep dives (content design §1 row 7). Here, not in plan-document.ts, so this module imports nothing that imports it. */
export const DIVE_KINDS = [
  'bridge', 'rmd', 'concentration', 'real-estate', 'sequence', 'debt-drag', 'cash-drag', 'social-security', 'match-gap', 'strategy',
] as const;
const DIVE_KIND_SET = new Set<string>(DIVE_KINDS);

export function isActionKey(key: string | null | undefined, liveGoalIds: ReadonlySet<string>): boolean {
  if (!key) return false;
  if (isStageKey(key)) return true;
  if (key.startsWith(GOAL_PREFIX)) return liveGoalIds.has(key.slice(GOAL_PREFIX.length));
  if (key.startsWith(PROTECTION_PREFIX)) return isProtectionItem(key.slice(PROTECTION_PREFIX.length));
  if (key.startsWith(DIVE_PREFIX)) return DIVE_KIND_SET.has(key.slice(DIVE_PREFIX.length));
  return false;
}

export function actionKeyOrNull(key: string | null | undefined, liveGoalIds: ReadonlySet<string>): string | null {
  return isActionKey(key, liveGoalIds) ? key! : null;
}

const STAGE_POSITION = new Map<string, number>(JOURNEY_STAGE_ORDER.map((s) => [s.key, s.step]));
const GOAL_RANK = 100;
const DIVE_RANK = 150;
const PROTECTION_RANK = 200;

/**
 * Where an action sorts on the Actions page: a key of the current phase at its
 * place in that phase (`phaseOrder`, the phase's step keys in order, content
 * design §2), before everything else; then by stage position, then goal
 * actions, dives, protection actions, and actions that serve none. Pass a key
 * already through `actionKeyOrNull`.
 */
export function actionKeyRank(key: string | null, phaseOrder: readonly string[] = []): number {
  const inPhase = key == null ? -1 : phaseOrder.indexOf(key);
  if (inPhase >= 0) return inPhase - phaseOrder.length;
  const stage = STAGE_POSITION.get(key ?? '');
  if (stage != null) return stage;
  if (key?.startsWith(GOAL_PREFIX)) return GOAL_RANK;
  if (key?.startsWith(DIVE_PREFIX)) return DIVE_RANK;
  if (key?.startsWith(PROTECTION_PREFIX)) return PROTECTION_RANK;
  return Number.MAX_SAFE_INTEGER;
}

/** The household's active goals. Only the unlocked ones may be named by a `goal:<id>` key the engine writes. */
export function activeGoals(tenantId: string): Promise<Array<{ id: string; name: string; deadline: Date | null }>> {
  return db
    .select({ id: goals.id, name: goals.name, deadline: goals.deadline })
    .from(goals)
    .where(and(eq(goals.tenantId, tenantId), eq(goals.status, 'active')));
}

/**
 * The goals an action may be written for: the active goals unlocked on the
 * stage the household stands on (spec §5). With no journey (it could not be
 * read) none, so no action is written for a goal that has not unlocked.
 */
export function unlockedActionGoals<G extends { deadline: Date | null }>(
  goalRows: G[],
  journey: Pick<JourneyView, 'currentStageKey'> | null,
  now: Date,
): G[] {
  return journey ? unlockedGoals(journey, goalRows, now) : [];
}
