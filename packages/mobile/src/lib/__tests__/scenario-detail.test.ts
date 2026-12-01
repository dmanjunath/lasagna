import type { ScheduleRow } from "@web/lib/types";
import { selectScheduleRows } from "@web/lib/scenarios";
import { ApiError } from "@/api/client";
import { START_FAILED_RETRY } from "@web/lib/scenarios";
import { contentsOptions, detailActions, drawdownCardRows, goalDatesGeometry, loadFailure, renameValue, retryOutcome } from "../scenarios";

const flow = { start: 0, growth: 0, contribution: 0, withdrawal: 0, end: 0 };
function row(age: number, year: number, phase: ScheduleRow["phase"], over: Partial<ScheduleRow> = {}): ScheduleRow {
  return {
    age,
    year,
    phase,
    buckets: { taxable: flow, deferred: flow, roth: flow, hsa: flow },
    realEstate: null,
    spendTarget: 0,
    guaranteedIncome: { socialSecurity: 0, rental: 0, other: 0 },
    portfolioWithdrawal: 0,
    ordinaryIncome: 0,
    ltcgRealized: 0,
    estimatedTax: 0,
    taxFreeWithdrawal: 0,
    totalPortfolio: 100,
    netWorth: 100,
    shortfall: 0,
    ...over,
  };
}

test("drawdownCardRows picks the web table's years, in calendar years, with the retirement year and Social Security marked", () => {
  const rows = [
    row(38, 0, "accumulation", { totalPortfolio: 230600 }),
    row(39, 1, "accumulation"),
    row(62, 24, "retirement", { portfolioWithdrawal: 78000, estimatedTax: 4100, totalPortfolio: 2398000 }),
    row(63, 25, "retirement", {
      portfolioWithdrawal: 79600,
      totalPortfolio: 2380000,
      accounts: [
        { id: "t", name: "Taxable brokerage", bucket: "taxable", kind: "investment", start: 0, growth: 0, contribution: 0, withdrawal: 79600, end: 236000 },
        { id: "e", name: "Empty", bucket: "hsa", kind: "investment", start: 0, growth: 0, contribution: 0, withdrawal: 0, end: 0 },
      ],
    }),
    row(68, 30, "retirement", { guaranteedIncome: { socialSecurity: 32400, rental: 0, other: 0 }, shortfall: 10 }),
  ];
  const cards = drawdownCardRows({ rows, generatedAt: "2026-11-26T12:00:00Z" });
  expect(cards.map((c) => c.age)).toEqual(selectScheduleRows(rows).map((r) => r.age));
  expect(cards[0]).toEqual({ year: 2026, age: 38, withdrawal: 0, tax: 0, left: 230600, retire: false, note: null, flows: [], short: false });
  expect(cards[1]).toMatchObject({ year: 2050, age: 62, withdrawal: 78000, tax: 4100, left: 2398000, retire: true });
  expect(cards[2].flows).toEqual([{ id: "t", name: "Taxable brokerage", bucket: "taxable", earmarked: false, withdrawal: 79600, contribution: 0, end: 236000 }]);
  expect(cards[3]).toMatchObject({ year: 2056, note: { socialSecurity: 32400 }, short: true });
});

test("detailActions: the Default forks, and has no More menu", () => {
  expect(detailActions({ isDefault: true, isDemo: false, viewingOld: false, writing: false })).toEqual({ toolbar: "Fork", primary: null, more: [] });
});

test("detailActions: a scenario of the household's latest version", () => {
  expect(detailActions({ isDefault: false, isDemo: false, viewingOld: false, writing: false })).toEqual({
    toolbar: "Fork",
    primary: "Update with feedback",
    more: ["Rename", "Delete"],
  });
});

test("detailActions: an older version forks from its banner instead", () => {
  expect(detailActions({ isDefault: false, isDemo: false, viewingOld: true, writing: false })).toMatchObject({
    toolbar: null,
    primary: null,
    banner: ["Back to latest", "Fork this version"],
  });
});

test("detailActions: a demo user can only ask (the Ask button)", () => {
  expect(detailActions({ isDefault: false, isDemo: true, viewingOld: false, writing: false })).toEqual({ toolbar: null, primary: null, more: [] });
  expect(detailActions({ isDefault: false, isDemo: true, viewingOld: true, writing: false }).banner).toEqual(["Back to latest"]);
});

test("detailActions: no feedback while a version writes", () => {
  expect(detailActions({ isDefault: false, isDemo: false, viewingOld: false, writing: true }).primary).toBeNull();
});

test("loadFailure: a missing version, no Default yet, a scenario gone, or an error", () => {
  expect(loadFailure(new ApiError("Version not found", 404, "missing-version"), "abc")).toBe("missing-version");
  expect(loadFailure(new ApiError("Not found", 404), "default")).toBe("check-default");
  expect(loadFailure(new ApiError("Not found", 404), "abc")).toBe("not-found");
  expect(loadFailure(new ApiError("Boom", 500), "abc")).toBe("error");
});

test("retryOutcome: the limit, another write running (the server's words), or anything else", () => {
  expect(retryOutcome(new ApiError("Too many", 429))).toBe("limit");
  expect(retryOutcome(new ApiError("A version is already being written.", 409))).toEqual({ tone: "caution", title: "A version is already being written." });
  expect(retryOutcome(new ApiError("Boom", 500))).toEqual({ tone: "negative", title: START_FAILED_RETRY });
});

test("the Default asks, but its More menu is empty once Ask is a button", () => {
  expect(detailActions({ isDefault: true, isDemo: false, viewingOld: false, writing: false }).more).toEqual([]);
});

test("rename: at most 120 characters, and nothing when unchanged or blank", () => {
  expect(renameValue("  New name  ", "Old")).toBe("New name");
  expect(renameValue("x".repeat(150), "Old")).toHaveLength(120);
  expect(renameValue("Old", "Old")).toBeNull();
  expect(renameValue("   ", "Old")).toBeNull();
});

test("contentsOptions lists the sections, numbered, with Cancel last", () => {
  const sections = [{ key: "summary", id: "summary", number: 1, title: "Summary", subs: [] }, { key: "now", id: "now", number: 2, title: "What to do now", subs: [] }];
  expect(contentsOptions(sections as never)).toEqual({ options: ["1 Summary", "2 What to do now", "Cancel"], cancelButtonIndex: 2 });
});

test("goalDatesGeometry places a goal's wanted ring and projected dot on one axis from now, and skips a goal with no date", () => {
  const g = goalDatesGeometry(
    [
      { key: "goal:g1", name: "Kitchen redo", wantedBy: "2028-06", reachMonth: "2028-11", onTrack: false },
      { key: "goal:g2", name: "Trip", wantedBy: "2027-06", reachMonth: null, onTrack: null },
    ],
    "2026-11",
    330,
  );
  expect(g.rows).toHaveLength(1);
  const r = g.rows[0]!;
  expect(r.late).toBe(true);
  expect(r.wantX).not.toBeNull();
  expect(r.reachX).toBeGreaterThan(r.wantX!);
  // Narrow: the axis spans the goals' own dates, names above their lines, so today (well before) is off it.
  expect(g.labelsAbove).toBe(true);
  expect(g.nowX).toBeNull();
  expect(r.wantX).toBeGreaterThanOrEqual(g.left);
  expect(r.reachX).toBeLessThanOrEqual(330);
  expect(g.years.map((y) => y.label)).toEqual(["2029"]);
  expect(g.height).toBeGreaterThan(0);
});

test("goalDatesGeometry draws nothing with no dated goal", () => {
  expect(goalDatesGeometry([{ key: "g", name: "x", wantedBy: null, reachMonth: null, onTrack: null }], "2026-11", 330).rows).toEqual([]);
});

test("goalDatesGeometry keeps a long horizon to about six year labels", () => {
  const g = goalDatesGeometry([{ key: "r", name: "Retire", wantedBy: "2030-01", reachMonth: "2049-11", onTrack: false }], "2026-11", 330);
  expect(g.years.length).toBeLessThanOrEqual(7);
});

test("goalDatesGeometry leaves out a goal with no wanted-by date", () => {
  expect(goalDatesGeometry([{ key: "r", name: "Retire", wantedBy: null, reachMonth: "2049-11", onTrack: null }], "2026-11", 330).rows).toEqual([]);
});
