import type { FinancialPath } from "@web/lib/api";
import { currentStage, journeySummary, needsNumbers, stageMarkControl, stageMarkedLine, stageProgress, withProtectionItem } from "../journey";

type Stage = FinancialPath["stages"][number];
const stage = (key: string, status: Stage["status"], over: Partial<Stage> = {}): Stage => ({
  key,
  order: 1,
  title: key,
  subtitle: null,
  unit: null,
  target: null,
  current: null,
  progress: null,
  status,
  markedByUser: false,
  ...over,
});
const path = (stages: Stage[], currentStageKey: string) => ({ stages, currentStageKey }) as unknown as FinancialPath;

test("summary counts the stages by state and knows whether one is current", () => {
  const p = path([stage("a", "done"), stage("b", "current"), stage("c", "upcoming"), stage("d", "upcoming")], "b");
  expect(journeySummary(p)).toEqual({ states: ["done", "current", "future", "future"], total: 4, done: 1, ongoing: 0, future: 2, hasCurrent: true });
  const reached8 = path([stage("a", "done"), stage("financial-independence", "ongoing")], "financial-independence");
  expect(journeySummary(reached8)).toMatchObject({ ongoing: 1, hasCurrent: false });
});

test("the current stage is the server's, else the first, else none", () => {
  expect(currentStage(path([stage("a", "done"), stage("b", "current")], "b"))?.key).toBe("b");
  expect(currentStage(path([stage("a", "current")], "zzz"))?.key).toBe("a");
  expect(currentStage(undefined)).toBeNull();
  expect(currentStage(path([], ""))).toBeNull();
});

test("needs numbers only when there is no income, cash or investments", () => {
  expect(needsNumbers({ monthlyIncome: 0, totalCash: 0, totalInvested: 0 })).toBe(true);
  expect(needsNumbers({ monthlyIncome: 0, totalCash: 1, totalInvested: 0 })).toBe(false);
});

test("uses the web's stage rules: a tick on the current stage, no bar ahead", () => {
  expect(stageMarkControl(stage("a", "current"))).toBe("mark");
  expect(stageMarkControl(stage("a", "upcoming"))).toBeNull();
  expect(stageProgress(stage("a", "upcoming", { unit: "usd", target: 10, current: 5, progress: 50 }))).toBeNull();
});

test("toasts a tick as the web does, by step number", () => {
  expect(stageMarkedLine(stage("a", "current", { order: 2 }), "done")).toBe("Step 2 is done");
  expect(stageMarkedLine(stage("a", "done", { order: 2 }), "pending")).toBe("Step 2 is not done");
});

test("a protection reply sets only its own item", () => {
  const entry = (item: string, done: boolean) => ({ key: `protection:${item}`, item, title: item, detail: "", done });
  const shown = { protection: [entry("will", true), entry("trust", true)] } as unknown as FinancialPath;
  const late = { protection: [entry("will", true), entry("trust", false)] } as unknown as FinancialPath;
  expect(withProtectionItem(shown, "will", late)?.protection?.map((p) => p.done)).toEqual([true, true]);
});
