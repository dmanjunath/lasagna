import { NEW_GOAL_PREFIX } from './financial-plan.js';
import { asScenarioDocument, type EndsWhen, type GoalLine, type PlanPhase, type Risk, type ScenarioDocumentV3 } from './plan-document.js';
import { monthsBetween } from './plan-computed.js';
import { documentParts, monthName, moneyLines, newGoalLines, retirementLines } from './scenario.js';

/**
 * "What changed" between a version and the one it was written from, schema 3
 * (content design §5), pure and code-ordered, at most 8 lines: a new goal's
 * date and target, goal order moves, on-track flips, reach-date moves, phase
 * end moves, the first phase's money moves, the retirement age, odds and how
 * long the money lasts, then risks new and resolved. The goal and risk lines
 * read each version's `computed` part (stored at the write), so a version
 * healed from schema 2 simply has none of them. Deep dive lines join in 7d.
 */

const MAX_CHANGES = 8;
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];

type Computed = { goals: GoalLine[]; risks: Risk[] };

function v3Of(raw: unknown): ScenarioDocumentV3 | null {
  return raw && typeof raw === 'object' && (raw as { schema?: unknown }).schema === 3 ? (raw as ScenarioDocumentV3) : null;
}

function computedOf(doc: ScenarioDocumentV3 | null): Computed | null {
  const c = doc?.computed as Partial<Computed> | null | undefined;
  return c ? { goals: Array.isArray(c.goals) ? c.goals : [], risks: Array.isArray(c.risks) ? c.risks : [] } : null;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** "on track", "5 months late", or null when the date cannot be judged. */
function standing(g: GoalLine): string | null {
  if (g.onTrack === true) return 'on track';
  if (g.onTrack === false && g.wantedBy && g.reachMonth) {
    const late = monthsBetween(g.wantedBy, g.reachMonth);
    return late > 0 ? `${plural(late, 'month')} late` : null;
  }
  return null;
}

function priorityLines(prev: readonly string[], next: readonly string[], name: (key: string) => string | null): string[] {
  const lines: string[] = [];
  next.forEach((key, i) => {
    const was = prev.indexOf(key);
    const label = name(key);
    // Only a goal moved up: the ones it passed moving down say nothing new.
    if (was < 0 || i >= was || !label || was >= ORDINALS.length) return;
    lines.push(`${label}: now ${ORDINALS[i]} in line, was ${ORDINALS[was]}`);
  });
  return lines;
}

function goalLinesChanged(prev: readonly GoalLine[], next: readonly GoalLine[]): string[] {
  const flips: string[] = [];
  const moves: string[] = [];
  for (const n of next) {
    const p = prev.find((g) => g.key === n.key);
    if (!p) continue;
    const was = standing(p);
    const now = standing(n);
    if (was && now && (p.onTrack !== n.onTrack)) {
      flips.push(n.onTrack && n.reachMonth ? `${n.name}: on track by ${monthName(n.reachMonth)}, was ${was}` : `${n.name}: ${now}, was ${was}`);
      continue;
    }
    if (p.reachMonth && n.reachMonth && p.reachMonth !== n.reachMonth) moves.push(`${n.name} reached: ${monthName(n.reachMonth)}, was ${monthName(p.reachMonth)}`);
  }
  return [...flips, ...moves];
}

/** What a phase ends on, as a key two versions can share. Null for "ongoing". */
function endKey(e: EndsWhen): string | null {
  if (e.kind === 'stage-done') return `stage:${e.stage}`;
  if (e.kind === 'goal-reached') return `goal:${e.goal}`;
  if (e.kind === 'debt-paid') return `debt:${e.debt}`;
  return null;
}

function phaseEndLines(prev: readonly PlanPhase[], next: readonly PlanPhase[], titles: (purpose: string) => string | null): string[] {
  const lines: string[] = [];
  for (const n of next) {
    const key = endKey(n.endsWhen);
    const p = key ? prev.find((x) => endKey(x.endsWhen) === key) : undefined;
    if (!p || !p.endsMonth || !n.endsMonth || p.endsMonth === n.endsMonth) continue;
    const title = n.title.trim() || (n.endsWhen.kind === 'stage-done' ? titles(n.endsWhen.stage) : null);
    if (title) lines.push(`${title} ends: ${monthName(n.endsMonth)}, was ${monthName(p.endsMonth)}`);
  }
  return lines;
}

function riskLines(prev: readonly Risk[], next: readonly Risk[]): string[] {
  const had = new Set(prev.map((r) => r.key));
  const has = new Set(next.map((r) => r.key));
  return [
    ...next.filter((r) => !had.has(r.key)).map((r) => `New risk: ${r.title}`),
    ...prev.filter((r) => !has.has(r.key)).map((r) => `Risk resolved: ${r.title}`),
  ];
}

export function planChanges(prevStored: unknown, next: ScenarioDocumentV3, titles: (purpose: string) => string | null): string[] {
  if (prevStored == null) return [];
  const prev2 = asScenarioDocument(prevStored);
  const next2 = asScenarioDocument(next);
  const prev3 = v3Of(prevStored);
  const allOf = (phases: readonly PlanPhase[] | undefined, fallback: typeof next2.monthly) => (phases ? phases.flatMap((p) => p.allocations) : fallback?.allocations ?? []);
  const prevAll = allOf(prev3?.plan?.phases, prev2.monthly);
  const nextAll = allOf(next.plan?.phases, next2.monthly);
  const pc = computedOf(prev3);
  const nc = computedOf(next);
  // A goal as the page names it: a live goal by its computed name, a new one by its allocation's.
  const name = (key: string): string | null =>
    nc?.goals.find((g) => g.key === key)?.name ??
    (key.startsWith(NEW_GOAL_PREFIX) ? nextAll.find((x) => x.purpose === key)?.name ?? null : titles(key));
  return [
    ...newGoalLines(prevAll, nextAll),
    ...priorityLines((prev3?.plan?.goalPriority ?? []).map((g) => g.key), (next.plan?.goalPriority ?? []).map((g) => g.key), name),
    ...(pc && nc ? goalLinesChanged(pc.goals, nc.goals) : []),
    ...phaseEndLines(prev3?.plan?.phases ?? [], next.plan?.phases ?? [], titles),
    ...moneyLines(prev2.monthly?.allocations ?? [], next2.monthly?.allocations ?? [], titles),
    ...retirementLines(documentParts(prev2, null).retirement, next.retirement),
    ...(pc && nc ? riskLines(pc.risks, nc.risks) : []),
  ].slice(0, MAX_CHANGES);
}
