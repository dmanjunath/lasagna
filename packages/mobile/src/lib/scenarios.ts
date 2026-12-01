import type { ScenarioListResponse } from "@web/lib/api";
import type { ScheduleBucketKey, ScheduleSection } from "@web/lib/types";
import { DEFAULT_SCENARIO_TITLE, START_FAILED_RETRY, limitLine, selectScheduleRows, type PlanSectionEntry } from "@web/lib/scenarios";

// The Financial scenarios screens' pure rules on iOS. Copy and the shared
// rules come from @web/lib/scenarios, so the two platforms say the same thing.

/** One year of "Year by year" as a row (a card at large text sizes): the same years the web table shows. */
export interface DrawdownCardRow {
  year: number;
  age: number;
  withdrawal: number;
  tax: number;
  left: number;
  retire: boolean;
  /** "Social Security begins, $32,400" in the year it starts, else null. */
  note: { socialSecurity: number } | null;
  /** The accounts that fund the year (tap to open), in draw order. */
  flows: Array<{ id: string; name: string; bucket: ScheduleBucketKey; earmarked: boolean; withdrawal: number; contribution: number; end: number }>;
  short: boolean;
}

export function drawdownCardRows(schedule: Pick<ScheduleSection, "rows" | "generatedAt">): DrawdownCardRow[] {
  const shown = selectScheduleRows(schedule.rows);
  const retireAge = schedule.rows.find((r) => r.phase === "retirement")?.age ?? null;
  // A row's `year` counts from the year the schedule was built (0 is this year).
  const baseYear = new Date(schedule.generatedAt).getUTCFullYear();
  return shown.map((row, i) => {
    const prev = i > 0 ? shown[i - 1] : null;
    const ssStarts = row.guaranteedIncome.socialSecurity > 0 && !!prev && prev.guaranteedIncome.socialSecurity === 0;
    return {
      year: baseYear + row.year,
      age: row.age,
      withdrawal: row.portfolioWithdrawal,
      tax: row.estimatedTax,
      left: row.totalPortfolio,
      retire: row.age === retireAge,
      note: ssStarts ? { socialSecurity: row.guaranteedIncome.socialSecurity } : null,
      flows: (row.accounts ?? [])
        .filter((f) => f.withdrawal > 0 || f.contribution > 0 || f.end > 0)
        .map((f) => ({ id: f.id, name: f.name, bucket: f.bucket, earmarked: !!f.earmarked, withdrawal: f.withdrawal, contribution: f.contribution, end: f.end })),
      short: row.shortfall > 0,
    };
  });
}

export type DetailAction = "Rename" | "Delete";

export interface DetailActions {
  /** The bar's button. */
  toolbar: "Fork" | null;
  /** The in-content primary button. */
  primary: "Update with feedback" | null;
  /** The More menu (empty: no More button). Ask Lasagna is a button on every scenario. */
  more: DetailAction[];
  /** The old-version banner's actions (Back to latest is the banner's own, Fork this version a button under it). */
  banner?: Array<"Back to latest" | "Fork this version">;
}

/**
 * Which actions a scenario's page offers. Fork is the household's, on the
 * latest version (an older one forks from its banner). Feedback, Rename and
 * Delete are on the household's own scenarios only, and feedback waits while a
 * version writes. Anyone can ask (its own button), so a demo user only asks.
 */
export function detailActions(s: { isDefault: boolean; isDemo: boolean; viewingOld: boolean; writing: boolean }): DetailActions {
  const own = !s.isDefault && !s.isDemo;
  const more: DetailAction[] = own ? ["Rename", "Delete"] : [];
  if (s.viewingOld) {
    return { toolbar: null, primary: null, more, banner: s.isDemo ? ["Back to latest"] : ["Back to latest", "Fork this version"] };
  }
  return {
    toolbar: s.isDemo ? null : "Fork",
    primary: own && !s.writing ? "Update with feedback" : null,
    more,
  };
}

/** A scenario the write sheet can start from, at its newest ready version. */
export interface StartOption {
  planId: string;
  title: string;
  version: number;
}

/** The Default (when written), each of the household's scenarios with a ready version (the web's startFromList, at each newest), and the one a Fork was opened on. */
export function startOptions(list: Pick<ScenarioListResponse, "default" | "scenarios"> | undefined, current?: StartOption): StartOption[] {
  const out: StartOption[] = [];
  if (!list) return current ? [current] : [];
  if (list.default.status === "ready") out.push({ planId: list.default.id, title: DEFAULT_SCENARIO_TITLE, version: list.default.version });
  for (const s of list.scenarios) {
    const version = s.readyVersions[0];
    if (version) out.push({ planId: s.id, title: s.title, version });
  }
  // A Fork names what it was opened on, even before the list carries it (a scenario just written).
  if (current && !out.some((o) => o.planId === current.planId)) out.push(current);
  return out;
}

/** "Default scenario", or "Default scenario, version 7" when starting from a version other than its newest. */
export function startLabel(option: Pick<StartOption, "title" | "version"> | undefined, version: number | undefined): string {
  if (!option) return DEFAULT_SCENARIO_TITLE;
  return version && version !== option.version ? `${option.title}, version ${version}` : option.title;
}

/** The limit as a banner: when they can write again leads, the reason under it (as the mockup sets it). */
export function limitBanner(nextWriteAt: string): { title: string; body: string } {
  const line = limitLine(nextWriteAt);
  const at = line.indexOf("You can write again");
  return at < 0 ? { title: line, body: "" } : { title: line.slice(at), body: line.slice(0, at).trim() };
}

/** What a failed read of a scenario means: a version that is not there, no Default yet (checked against the list), the scenario gone, or an error. */
export function loadFailure(err: unknown, id: string): "missing-version" | "check-default" | "not-found" | "error" {
  const e = err as { status?: number; code?: string } | null;
  if (e?.status === 404 && e.code === "missing-version") return "missing-version";
  if (e?.status === 404) return id === "default" ? "check-default" : "not-found";
  return "error";
}

/** Why Try again did not start (the web's retryOutcome): the limit (said inline), another write running (the server says which), or anything else. */
export function retryOutcome(err: unknown): "limit" | { tone: "caution" | "negative"; title: string } {
  const e = err as { status?: number; message?: string } | null;
  if (e?.status === 429) return "limit";
  if (e?.status === 409 && e.message) return { tone: "caution", title: e.message };
  return { tone: "negative", title: START_FAILED_RETRY };
}

/** The longest name a rename keeps. */
export const RENAME_MAX = 120;

/** A rename's new title: trimmed and capped, or null when there is nothing to save. */
export function renameValue(typed: string | undefined, current: string): string | null {
  const title = (typed ?? "").trim().slice(0, RENAME_MAX).trim();
  return title && title !== current ? title : null;
}

/** The header's Contents menu (an action sheet): "1 Summary", "2 What to do now", then Cancel. */
export function contentsOptions(sections: readonly PlanSectionEntry[]): { options: string[]; cancelButtonIndex: number } {
  const options = [...sections.map((s) => `${s.number} ${s.title}`), "Cancel"];
  return { options, cancelButtonIndex: options.length - 1 };
}

/** Goal dates geometry is shared with the web (lib/scenarios.ts), so the two draw the same chart. */
export { goalDatesGeometry, type GoalDatesGeometry } from "@web/lib/scenarios";
