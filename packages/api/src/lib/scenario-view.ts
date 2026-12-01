import { planView, type FinancialPlanView } from './financial-plan.js';
import { documentParts, scenarioHeadline, type ScenarioHeadline, type RetirementPart } from './scenario.js';
import type { VersionRow, VersionReason } from './scenario-store.js';
import type { JourneyView } from './journey-stages.js';
import type { PlanAssumptions } from '../services/plan-assumptions-overrides.js';
import { GOAL_PREFIX } from './action-keys.js';
import { asScenarioDocument, readPlanDocument } from './plan-document.js';
import { planDocumentView, type PlanDocumentView, type PlanInputsLive } from './plan-view.js';

/**
 * One scenario version as the API serves it (spec §12), pure: the monthly part
 * through planView, the retirement part with its things to watch, the headline
 * figures, and a migrated freeform report's html.
 */

/** "In retirement" as the page draws it. */
export interface RetirementView {
  notComputable: boolean;
  readiness: RetirementPart['readiness'];
  schedule: RetirementPart['schedule'];
  assumes: RetirementPart['assumes'];
  /** The strategy's watchouts, then its strategies: one list (UX plan, "Things to watch"). */
  thingsToWatch: Array<{ title: string; detail: string }>;
  /** A caption under the projection, or null. Said when the scenario has a one-time purchase, which the simulation is not told about. */
  note: string | null;
  /** "What moves your odds" (slice 7e). Empty before the part had them, or when the projection was not computed. */
  levers: NonNullable<RetirementPart['levers']>;
}

/** The caption, said once here so web and iOS show the same words. */
export const ONE_TIME_PURCHASES_NOTE = 'This projection does not include one-time purchases.';

/** How the Default and a scenario name a purpose: the stage as the journey titles it, a live goal by its name. */
export function purposeTitles(goalNames: ReadonlyMap<string, string>, journey: Pick<JourneyView, 'stages'>): (purpose: string) => string | null {
  const stages = new Map<string, string>(journey.stages.map((s) => [s.key, s.title]));
  return (purpose) => stages.get(purpose) ?? (purpose.startsWith(GOAL_PREFIX) ? goalNames.get(purpose.slice(GOAL_PREFIX.length)) ?? null : null);
}

export interface VersionView {
  version: number;
  writtenAt: string;
  reason: VersionReason;
  feedback: string | null;
  changes: string[];
  headline: ScenarioHeadline;
  monthly: FinancialPlanView | null;
  retirement: RetirementView | null;
  /** A migrated freeform report, shown as it is (web: sandboxed iframe, iOS: the web page). */
  legacyHtml: string | null;
  /** The plan document (slice 7a). Null when the read had no live inputs (the list), or for a freeform report. */
  plan: PlanDocumentView | null;
}

/**
 * A schedule built before the rows took required minimum distributions still
 * carries the first one as a flag. Its rows draw none, so the flag is dropped
 * there: the page never shows a withdrawal its table leaves out.
 */
function withRmdAsTaken(schedule: RetirementPart['schedule']): RetirementPart['schedule'] {
  if (!schedule?.flags.rmd || schedule.rows.some((row) => row.requiredDistribution !== undefined)) return schedule;
  return { ...schedule, flags: { ...schedule.flags, rmd: null } };
}

export function versionView(
  row: Omit<VersionRow, 'stored'> & { stored?: unknown },
  ctx: { goalNames: ReadonlyMap<string, string>; journey: Pick<JourneyView, 'stages'>; legacyAssumptions: PlanAssumptions | null; live?: PlanInputsLive },
): VersionView {
  const written = row.document ?? { schema: 2 as const, monthly: null, retirement: null };
  const stored = row.stored !== undefined ? row.stored : row.document;
  // The money lasts to the same age in every phase: only the retirement part decides it.
  const plan = ctx.live
    ? planDocumentView(readPlanDocument(stored, ctx.live.journey, ctx.legacyAssumptions), ctx.live, scenarioHeadline(written, ctx.legacyAssumptions).cautiousLastsToAge)
    : null;
  // With live inputs, the monthly part and the headline are the phase they are in (content design §2), as on the page.
  const doc = plan && plan.currentPhase > 0 ? asScenarioDocument(stored, plan.currentPhase) : written;
  const parts = documentParts(doc, ctx.legacyAssumptions);
  const headline = scenarioHeadline(doc, ctx.legacyAssumptions);
  const r = parts.retirement;
  return {
    version: row.version,
    writtenAt: row.writtenAt.toISOString(),
    reason: row.reason,
    feedback: row.feedback,
    changes: row.changes,
    headline,
    monthly: parts.monthly ? planView(parts.monthly, ctx.goalNames, ctx.journey) : null,
    retirement: r
      ? {
          notComputable: !r.readiness.computed,
          readiness: r.readiness,
          schedule: r.readiness.computed ? withRmdAsTaken(r.schedule) : null,
          assumes: r.assumes,
          thingsToWatch: [
            ...(r.strategy?.watchouts ?? []),
            ...(r.strategy?.strategies ?? []).map((s) => ({
              title: s.title,
              detail: s.quantifiedImpact ? `${s.detail} ${s.quantifiedImpact}` : s.detail,
            })),
          ],
          note: r.leavesOutOneTimePurchases ? ONE_TIME_PURCHASES_NOTE : null,
          levers: r.readiness.computed ? r.levers ?? [] : [],
        }
      : null,
    legacyHtml: parts.legacyHtml,
    plan,
  };
}
