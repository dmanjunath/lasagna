import type { PlanNowStep, PlanPhaseView, PlanProgressRow, ScenarioGroup } from "@web/lib/api";
import { NOW_EMPTY, monthLabel, nowStepLink, nowStepTag, phaseTitle, purposeDrillLabel } from "@web/lib/scenarios";

// The plan document's lines on iOS that must not name a stage or a step number
// (owner, 2026-11-29: "people won't remember what they are"). Each says the
// thing itself: the row's own title, what a phase does, where a link goes.
// The rest of the plan's words still come from @web/lib/scenarios.

const JOURNEY_LINK = "See it in your journey";

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const join = (xs: readonly string[]) => (xs.length === 1 ? xs[0]! : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** The Summary's first line: the server's plain sentence of where they are and what is next. */
export function positionLine(plan: { positionLine?: string | null } | null | undefined): string | null {
  return plan?.positionLine || null;
}

/** Under a row a later phase funds: that phase by what it does ("Handled while you pay off your card"). */
export function handledLine(phaseName: string): string {
  return `Handled while you ${lowerFirst(phaseName)}`;
}

/** The later rows whose own figures already meet their targets, by name. */
export function aheadLine(rows: readonly PlanProgressRow[]): string | null {
  const ahead = rows.filter((r) => r.status === "upcoming" && r.met).map((r) => r.title);
  if (ahead.length === 0) return null;
  return ahead.length === 1
    ? `${ahead[0]} already meets its target, so it is done once you reach it.`
    : `${join(ahead)} already meet their targets, so they are done once you reach them.`;
}

/** The small label above a funded item's name: nothing for a journey item (its title says it), Goal or Protection for the rest. */
export function groupTag(g: Pick<ScenarioGroup, "kind">): string | null {
  if (g.kind === "stage") return null;
  return g.kind === "protection" ? "Protection" : "Goal";
}

/** A funded item's link. */
export function drillLabel(g: Pick<ScenarioGroup, "kind" | "step">): string {
  return g.kind === "stage" ? JOURNEY_LINK : purposeDrillLabel(g);
}

/** A step's small tag: none for a journey item. */
export function stepTag(step: Pick<PlanNowStep, "source">, group: ScenarioGroup | undefined): string | null {
  return group?.kind === "stage" ? null : nowStepTag(step, group);
}

/** Where a step with no live action leads. */
export function stepLink(step: Pick<PlanNowStep, "key" | "source">, group: ScenarioGroup | undefined): { label: string; href: string } | null {
  const link = nowStepLink(step, group);
  return link && group?.kind === "stage" ? { ...link, label: JOURNEY_LINK } : link;
}

/** What to do now's finding: how many, and what the plan turns to once this phase ends. */
export function nowFinding(steps: readonly PlanNowStep[], phase: Pick<PlanPhaseView, "endsMonth">, next: Pick<PlanPhaseView, "title" | "endsWhen" | "groups"> | undefined, live: boolean): string {
  if (steps.length === 0) return NOW_EMPTY;
  const then = phase.endsMonth
    ? ` ${steps.length === 1 ? "It carries" : "They carry"} you to ${monthLabel(phase.endsMonth)}.${next ? ` After that: ${lowerFirst(phaseTitle(next))}.` : ""}`
    : "";
  return live ? `${plural(steps.length, "step", "steps")} this month.${then}` : `${plural(steps.length, "move", "moves")} this month would start this plan.${then}`;
}
