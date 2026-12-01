import type { DoneAction, FinancialPath } from './api';

/**
 * The rules of a journey stage on screen, in one place for the web page, web
 * Home, the iOS screen and the iOS Home card. Pure and React free: the iOS
 * bundle imports it.
 */

export type JourneyStage = FinancialPath['stages'][number];
export type ProtectionEntry = NonNullable<FinancialPath['protection']>[number];
export type UnlockedGoal = NonNullable<FinancialPath['unlockedGoals']>[number];
export type { DoneAction };

/** A stage's state on the rail and its pill. The server's `upcoming` is the rail's `future`. */
export type StageState = 'done' | 'current' | 'ongoing' | 'future';

export function stageState(stage: Pick<JourneyStage, 'status'>): StageState {
  return stage.status === 'upcoming' ? 'future' : stage.status;
}

/** Never color alone: every state says itself in words. */
export function stagePillLabel(state: StageState): string {
  if (state === 'done') return 'Done';
  if (state === 'current') return 'You are here';
  if (state === 'ongoing') return 'Ongoing';
  return 'Ahead';
}

/**
 * The tick a stage offers. The stage you stand on can be marked done (stage 8
 * is `ongoing` once reached, never `current`, so it never can). A stage done by
 * your own tick can be unmarked. A stage done by its figures, and every stage
 * ahead, offers nothing: the API refuses a tick ahead of where you stand.
 */
export function stageMarkControl(stage: Pick<JourneyStage, 'status' | 'markedByUser'>): 'mark' | 'unmark' | null {
  if (stage.status === 'current') return 'mark';
  if (stage.status === 'done' && stage.markedByUser) return 'unmark';
  return null;
}

function usd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(value);
}

/**
 * The bar a stage shows, on the stage you stand on only. A stage ahead never
 * completes on its own, so a bar there would show progress that does not count
 * yet, and its title already names the target. A percent stage shows the bar
 * alone: its target is in the title and its current rate in the subtitle.
 */
export function stageProgress(
  stage: Pick<JourneyStage, 'status' | 'progress' | 'unit' | 'current' | 'target'>,
): { pct: number; label: string | null } | null {
  if (stage.status !== 'current' || stage.progress == null) return null;
  // A rate at or below zero is an empty track under "you spend more than you
  // earn", which says nothing the subtitle has not.
  if (stage.unit === 'pct' && (stage.current == null || stage.current <= 0)) return null;
  const label =
    stage.unit === 'usd' && stage.current != null && stage.target != null
      ? `${usd(stage.current)} of ${usd(stage.target)}`
      : null;
  return { pct: stage.progress, label };
}

/**
 * The rows (open actions, or done ones) a stage lists: the ones keyed to it,
 * and on the stage you stand on, the plan's actions for an unlocked goal
 * (spec §5: an unlocked goal belongs to the current stage). A goal action for
 * a goal that has not unlocked, or no longer exists, is listed nowhere here.
 */
export function stageRows<T extends { pathStepKey: string | null }>(
  rows: T[],
  stage: Pick<JourneyStage, 'key' | 'status'>,
  goals: ReadonlyArray<{ id: string }>,
): T[] {
  const here = stage.status === 'current' || stage.status === 'ongoing';
  const goalKeys = new Set(goals.map((g) => `goal:${g.id}`));
  return rows.filter((r) => r.pathStepKey === stage.key || (here && r.pathStepKey != null && goalKeys.has(r.pathStepKey)));
}

/** The unlocked goals still shown as goal rows: a goal the plan turned into an action is shown as that action instead. */
export function goalsWithoutActions<G extends { id: string }>(
  goals: G[],
  ...rows: ReadonlyArray<ReadonlyArray<{ pathStepKey: string | null }>>
): G[] {
  const taken = new Set(rows.flat().map((r) => r.pathStepKey));
  return goals.filter((g) => !taken.has(`goal:${g.id}`));
}

/** "$250 a month", or null when the goal has no monthly figure. */
export function goalMonthlyLine(goal: Pick<UnlockedGoal, 'monthlyContribution'>): string | null {
  return goal.monthlyContribution != null && goal.monthlyContribution > 0
    ? `${usd(goal.monthlyContribution)} a month`
    : null;
}

export function protectionCountLine(items: ReadonlyArray<{ done: boolean }>): string {
  return `${items.filter((i) => i.done).length} of ${items.length} done`;
}

/** What "Walk me through this" asks chat. Names the stage. Chat reads the journey itself. */
export function stageHelpPrompt(stage: Pick<JourneyStage, 'order' | 'title'>): string {
  return `Walk me through step ${stage.order} of my financial journey, "${stage.title}". What exactly should I do on this step?`;
}

/** The toast after a tick: "Step 4 is done". By number, the word the stage rows and the rail use. */
export function stageMarkedLine(stage: Pick<JourneyStage, 'order'>, status: 'done' | 'pending'): string {
  return `Step ${stage.order} is ${status === 'done' ? 'done' : 'not done'}`;
}

/**
 * One Protection item set from a value, or from a reply. Only that item is
 * taken from a reply, so a reply that lands after a later tick cannot undo it.
 */
export function withProtectionItem(
  d: FinancialPath | null,
  item: string,
  from: boolean | FinancialPath,
): FinancialPath | null {
  if (!d) return d;
  const done = typeof from === 'boolean'
    ? from
    : (from.protection ?? []).find((p) => p.item === item)?.done;
  if (done === undefined) return d;
  return { ...d, protection: (d.protection ?? []).map((p) => (p.item === item ? { ...p, done } : p)) };
}
