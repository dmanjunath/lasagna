import { isTypedGoalCategory } from '@lasagna/core/goal-target';

/**
 * What a link into the New goal form may fill in: the kind (which also picks
 * the form's step), the goal's name, its planned monthly contribution, its
 * target and the month it is wanted by. A scenario's "Add goal" row links with
 * all of them (lib/scenarios.ts groupHref). Pure, so the iOS goal form reads
 * the same query the same way.
 */
export interface GoalPrefill {
  kind?: string;
  name?: string;
  monthly?: string;
  target?: string;
  /** The last day of the month the link names, YYYY-MM-DD, as the form's date field takes it. */
  deadline?: string;
}

const NAME_MAX = 80;
const AMOUNT = /^\d+(\.\d+)?$/;

export function goalPrefill(search: string): GoalPrefill {
  const q = new URLSearchParams(search);
  const out: GoalPrefill = {};
  const kind = q.get('kind');
  if (kind) out.kind = kind;
  const name = q.get('name')?.trim();
  if (name) out.name = name.slice(0, NAME_MAX);
  const monthly = q.get('monthly');
  if (monthly && AMOUNT.test(monthly)) out.monthly = monthly;
  const target = q.get('target');
  if (target && AMOUNT.test(target) && Number(target) > 0) out.target = target;
  const by = /^(\d{4})-(\d{2})$/.exec(q.get('by') ?? '');
  const month = by ? Number(by[2]) : 0;
  if (by && month >= 1 && month <= 12) {
    const last = new Date(Date.UTC(Number(by[1]), month, 0)).getUTCDate();
    out.deadline = `${by[1]}-${by[2]}-${String(last).padStart(2, '0')}`;
  }
  return out;
}

/**
 * A kind that describes itself (a home's price, a car's) opens on a plain
 * target instead when the link names a target or a date: the scenario's own
 * figures go in as they are, and "Calculate from details" is one tap away.
 */
export function startsPlain(prefill: GoalPrefill): boolean {
  return !!prefill.kind && isTypedGoalCategory(prefill.kind) && !!(prefill.target || prefill.deadline);
}
