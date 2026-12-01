import type { ScenarioListResponse } from "@web/lib/api";
import { defaultFiguresLine, rowStatus, scheduleChips, sourceLine } from "@web/lib/scenarios";
import { limitBanner, startLabel, startOptions } from "../scenarios";

// The shared rules as the iOS list uses them, through the @web alias, so a broken alias fails here.
test("a row's status: writing, failed, or when it was updated", () => {
  expect(rowStatus({ versionCount: 0, latest: { version: 1, status: "writing" }, updatedAt: "2026-11-26T12:00:00Z" })).toEqual({ text: "Writing", tone: "muted", busy: true });
  expect(rowStatus({ versionCount: 3, latest: { version: 4, status: "writing" }, updatedAt: "2026-11-26T12:00:00Z" })).toEqual({ text: "Writing version 4", tone: "muted", busy: true });
  expect(rowStatus({ versionCount: 3, latest: { version: 3, status: "failed" }, updatedAt: "2026-11-26T12:00:00Z" })).toEqual({ text: "Couldn't write version 3", tone: "negative", busy: false });
  expect(rowStatus({ versionCount: 3, latest: { version: 3, status: "ready" }, updatedAt: "2026-11-26T12:00:00Z" }).text).toBe("Updated Nov 26, 2026");
});

test("a row's source names the Default plainly, any other scenario with its version", () => {
  expect(sourceLine({ title: "Default scenario", version: 6, isDefault: true })).toBe("From Default scenario");
  expect(sourceLine({ title: "What if we buy a house", version: 2, isDefault: false })).toBe("From What if we buy a house, version 2");
});

test("the Default card's figures", () => {
  expect(defaultFiguresLine({ allocatedMonthly: 2645, monthlyFreeCash: 2900 })).toBe("$2,645 of $2,900 put to work each month");
  expect(defaultFiguresLine({ allocatedMonthly: 2900, monthlyFreeCash: 2900 })).toBe("All $2,900 put to work each month");
  expect(defaultFiguresLine({ allocatedMonthly: null, monthlyFreeCash: 2900 })).toBeNull();
});

const list: Pick<ScenarioListResponse, "default" | "scenarios"> = {
  default: { status: "ready", id: "d1", version: 7, writtenAt: "2026-11-26T12:00:00Z", summary: "", allocatedMonthly: 2645, monthlyFreeCash: 2900, successRate: 86 },
  scenarios: [
    { id: "a", title: "House", scenario: null, source: null, updatedAt: "2026-11-26T12:00:00Z", versionCount: 3, readyVersions: [3, 2, 1], latest: { version: 3, status: "ready" } },
    { id: "b", title: "Writing its second", scenario: null, source: null, updatedAt: "2026-11-26T12:00:00Z", versionCount: 1, readyVersions: [1], latest: { version: 2, status: "writing" } },
    { id: "c", title: "First still writing", scenario: null, source: null, updatedAt: "2026-11-26T12:00:00Z", versionCount: 0, readyVersions: [], latest: { version: 1, status: "writing" } },
  ],
};

test("the write sheet starts from the Default or a scenario with a ready version, at its newest", () => {
  expect(startOptions(list)).toEqual([
    { planId: "d1", title: "Default scenario", version: 7 },
    { planId: "a", title: "House", version: 3 },
    { planId: "b", title: "Writing its second", version: 1 },
  ]);
  expect(startOptions({ ...list, default: { status: "pending" } })[0].planId).toBe("a");
  expect(startOptions(undefined)).toEqual([]);
});

test("Start from names a version only when it is not the newest", () => {
  expect(startLabel({ title: "Default scenario", version: 7 }, 7)).toBe("Default scenario");
  expect(startLabel({ title: "Default scenario", version: 7 }, 6)).toBe("Default scenario, version 6");
  expect(startLabel(undefined, undefined)).toBe("Default scenario");
});

test("the limit banner leads with when the household can write again", () => {
  const b = limitBanner("2026-11-28T14:05:00Z");
  expect(b.title).toMatch(/^You can write again after Nov 28 at /);
  expect(b.body).toBe("Your household can write scenarios twice every 24 hours, and both have been used. A write that fails still counts.");
});

test("the drawdown's key figures, as the web table's chips say them", () => {
  const flags = { bridge: { fromAge: 58, toAge: 59, covered: true, shortfallTotal: 0 }, firstShortfallAge: null, coastFi: { deferredPlusRothAt59: 0, deferredPlusRothAtEnd: 0 }, taxFreeCapacityAtRetirement: 96000, realEstateEquityAtRetirement: 0, rmd: { firstAge: 75, firstAmount: 61000 }, endingPortfolio: 0, endingNetWorth: 0, depleted: false };
  expect(scheduleChips(flags).map((c) => [c.label, c.value])).toEqual([
    ["Bridge to 59½", "Covered"],
    ["Tax-free withdrawals", "$96,000/yr"],
    ["First required withdrawal", "$61,000 at 75"],
  ]);
  expect(scheduleChips({ ...flags, bridge: { ...flags.bridge, covered: false, shortfallTotal: 12000 } })[0]).toMatchObject({ value: "$12,000 short", caution: true });
});

test("Fork always offers the scenario it was opened on, by its own title, even before the list has it", () => {
  const here = { planId: "z", title: "Just forked", version: 2 };
  expect(startOptions(list, here).map((o) => o.planId)).toEqual(["d1", "a", "b", "z"]);
  expect(startOptions(undefined, here)).toEqual([here]);
  // Already listed: not twice.
  expect(startOptions(list, { planId: "a", title: "House", version: 3 }).filter((o) => o.planId === "a")).toHaveLength(1);
});
