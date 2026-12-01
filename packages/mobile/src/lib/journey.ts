import type { FinancialPath } from "@web/lib/api";
import { stageState, type JourneyStage, type StageState } from "@web/lib/journey";

// The journey's rules live in packages/web/src/lib/journey.ts, shared with the
// web page and web Home. This file adds only what the iOS screens need on top.

export {
  goalMonthlyLine,
  goalsWithoutActions,
  protectionCountLine,
  stageHelpPrompt,
  stageMarkControl,
  stageMarkedLine,
  stagePillLabel,
  stageProgress,
  stageRows,
  stageState,
  withProtectionItem,
  type DoneAction,
  type JourneyStage,
  type ProtectionEntry,
  type StageState,
  type UnlockedGoal,
} from "@web/lib/journey";

/** The rail's state type, under the name the Home card's Rail and Legend take. */
export type LevelState = StageState;

/** The stage the household stands on: the server's, else the first. */
export function currentStage(path: FinancialPath | undefined): JourneyStage | null {
  if (!path) return null;
  return path.stages.find((s) => s.key === path.currentStageKey) ?? path.stages[0] ?? null;
}

export function journeySummary(path: Pick<FinancialPath, "stages">) {
  const states = path.stages.map(stageState);
  const count = (st: StageState) => states.filter((s) => s === st).length;
  return {
    states,
    total: path.stages.length,
    done: count("done"),
    ongoing: count("ongoing"),
    future: count("future"),
    // False once stage 8 is reached: it is `ongoing`, never `current`.
    hasCurrent: states.includes("current"),
  };
}

/** Nothing to place a household on yet: no income, cash or investments. */
export function needsNumbers(summary: Pick<FinancialPath["summary"], "monthlyIncome" | "totalCash" | "totalInvested">): boolean {
  return summary.monthlyIncome === 0 && summary.totalCash === 0 && summary.totalInvested === 0;
}
