import type { PlanNowStep, PlanPhaseView, PlanProgressRow, ScenarioGroup } from "@web/lib/api";
import * as copy from "../plan-copy";

// Owner (2026-11-29): the plan never names stages or step numbers, since people
// won't remember what they are. Each line says the thing itself.

const BANNED = /\bstages?\b|\bstep \d/i;

const stage = { kind: "stage", step: 4, purpose: "emergency-fund", title: "Build an emergency fund", totalMonthly: 500 } as unknown as ScenarioGroup;
const goal = { kind: "goal", step: null, purpose: "goal:car", title: "New car", totalMonthly: 200 } as unknown as ScenarioGroup;
const row = (over: Partial<PlanProgressRow>): PlanProgressRow => ({ key: "k", order: 5, title: "Invest 15% of your income", status: "upcoming", evidence: "", bar: null, met: true, phase: 2, ...over });
const phase = (over: Partial<PlanPhaseView>): PlanPhaseView =>
  ({ key: "p", title: "Pay off your card", focus: "", endsWhen: { kind: "runs-on" }, startsMonth: "2026-12", endsMonth: "2027-06", freeCash: 0, allocatedMonthly: 0, groups: [], endsLine: null, ...over }) as PlanPhaseView;
const step = { key: "s1", purpose: "emergency-fund", title: "Move $500 to savings", detail: "", amountMonthly: 500, source: "allocation" } as PlanNowStep;

test("the Summary's first line is the server's plain sentence", () => {
  expect(copy.positionLine({ positionLine: "You have a cash cushion. Next: invest 15% of your income." })).toBe("You have a cash cushion. Next: invest 15% of your income.");
  expect(copy.positionLine({})).toBeNull();
  expect(copy.positionLine(null)).toBeNull();
});

test("a row a later phase funds names that phase by what it does", () => {
  expect(copy.handledLine("Pay off your card")).toBe("Handled while you pay off your card");
});

test("rows ahead of the plan are named by their titles", () => {
  expect(copy.aheadLine([row({ title: "Build an emergency fund" })])).toBe("Build an emergency fund already meets its target, so it is done once you reach it.");
  expect(copy.aheadLine([row({ title: "Build an emergency fund" }), row({ title: "Get your full employer match" })])).toBe(
    "Build an emergency fund and Get your full employer match already meet their targets, so they are done once you reach them.",
  );
  expect(copy.aheadLine([row({ met: false })])).toBeNull();
  expect(copy.aheadLine([row({ status: "done" })])).toBeNull();
});

test("a journey item has no number above its name, and its link says where it goes", () => {
  expect(copy.groupTag(stage)).toBeNull();
  expect(copy.groupTag(goal)).toBe("Goal");
  expect(copy.drillLabel(stage)).toBe("See it in your journey");
  expect(copy.drillLabel(goal)).toBe("Open goal");
  expect(copy.stepTag(step, stage)).toBeNull();
  expect(copy.stepLink(step, stage)?.label).toBe("See it in your journey");
});

test("this month's finding names what comes next, not a phase number", () => {
  expect(copy.nowFinding([step], phase({}), phase({ title: "Invest 15% of your income" }), true)).toBe("1 step this month. It carries you to Jun 2027. After that: invest 15% of your income.");
  expect(copy.nowFinding([step, step], phase({ endsMonth: null }), undefined, false)).toBe("2 moves this month would start this plan.");
});

test("no copy helper names a stage or a step number", () => {
  const out = [
    copy.positionLine({ positionLine: "You have a cash cushion." }),
    copy.handledLine("Build an emergency fund"),
    copy.aheadLine([row({}), row({ title: "Get your full employer match" })]),
    copy.aheadLine([row({})]),
    copy.groupTag(stage),
    copy.groupTag(goal),
    copy.drillLabel(stage),
    copy.stepTag(step, stage),
    copy.stepLink(step, stage)?.label,
    copy.nowFinding([step], phase({}), phase({}), true),
    copy.nowFinding([step], phase({}), phase({}), false),
  ];
  for (const s of out) if (s) expect(s).not.toMatch(BANNED);
});
