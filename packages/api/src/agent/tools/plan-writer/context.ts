import type { PathContext } from '../../../lib/path-context.js';
import type { JourneyView } from '../../../lib/journey-stages.js';
import type { PathReadiness } from '../../../services/retirement-readiness.js';
import { TYPICAL_MONTHS } from '../../../lib/monthly-spend.js';

/** What the plan writer's tools read from besides the database: the figures the writer already built its payload from. */
export interface PlanToolsContext {
  tenantId: string;
  userId: string;
  ctx: PathContext;
  view: JourneyView;
  readiness: PathReadiness | null;
  now: Date;
}

/** The typical-month window (monthly-spend.ts): the last 6 full calendar months, oldest first, as YYYY-MM with bounds. */
export function windowMonths(now: Date): Array<{ key: string; start: Date; end: Date }> {
  const out: Array<{ key: string; start: Date; end: Date }> = [];
  for (let back = TYPICAL_MONTHS; back >= 1; back--) {
    const start = new Date(now.getFullYear(), now.getMonth() - back, 1);
    const end = new Date(new Date(now.getFullYear(), now.getMonth() - back + 1, 1).getTime() - 1);
    out.push({ key: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`, start, end });
  }
  return out;
}

export const cents = (n: number) => Math.round(n * 100) / 100;
export const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
