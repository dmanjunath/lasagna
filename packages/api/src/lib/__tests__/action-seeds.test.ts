import { describe, it, expect } from "vitest";
import { actionSeeds, type SeedInputs } from "../action-seeds.js";
import { readPlanDocument } from "../plan-document.js";

/**
 * The plan's actions come from code seeds (content design §2): the current
 * phase's steps, today's data gaps, and dive recommendations for now. Pure.
 * Synthetic figures and copy only.
 */

const stage = (key: string, status: string) => ({ key, title: `Title of ${key}`, status, order: 0 });
const inputs = (over: Partial<SeedInputs> = {}): SeedInputs => ({
  goals: [{ id: "g1", name: "Kitchen redo", category: "home_repair", targetAmount: 25000, currentAmount: 5000, deadline: null, details: null }],
  goalNames: new Map([["g1", "Kitchen redo"]]),
  journey: { currentStageKey: "emergency-fund", stages: [stage("starter-fund", "done"), stage("emergency-fund", "current"), stage("invest-rate", "upcoming")] as never },
  protection: [],
  matchMissing: false,
  notSureCards: [],
  now: new Date("2026-11-28T10:00:00Z"),
  ...over,
});
const onInvestRate = (over: Partial<SeedInputs> = {}) =>
  inputs({ journey: { currentStageKey: "invest-rate", stages: [stage("starter-fund", "done"), stage("emergency-fund", "done"), stage("invest-rate", "current")] as never }, ...over });

const v3 = (over: Record<string, unknown> = {}) => ({
  schema: 3,
  plan: {
    summary: "S.", goalPriority: [], monthlyFreeCash: 2400, fingerprint: "f", model: "m", writtenAt: "2026-11-28T12:00:00.000Z",
    phases: [
      { key: "p1", title: "Cushion", focus: "First.", endsWhen: { kind: "stage-done", stage: "emergency-fund" }, startsMonth: "2026-11", endsMonth: "2027-09", freeCash: 2400,
        allocations: [
          { amountMonthly: 900, purpose: "emergency-fund", account: "a high yield savings account", why: "w." },
          { amountMonthly: 300, purpose: "starter-fund", account: "a high yield savings account", why: "w." },
          { amountMonthly: 200, purpose: "goal:g1", account: "Kitchen savings", why: "w." },
        ] },
      { key: "p2", title: "Invest", focus: "Then.", endsWhen: { kind: "ongoing" }, startsMonth: "2027-09", endsMonth: null, freeCash: 2400,
        allocations: [{ amountMonthly: 1500, purpose: "invest-rate", account: "a Roth IRA", why: "w." }] },
    ],
    nowSteps: [
      { key: "emergency-fund", purpose: "emergency-fund", title: "Set up a monthly transfer to savings", detail: "Have it go out after payday.", amountMonthly: 900, source: "allocation" },
      { key: "starter-fund", purpose: "starter-fund", title: "Top up the starter fund", detail: "d.", amountMonthly: 300, source: "allocation" },
      { key: "goal:g1", purpose: "goal:g1", title: "Save for the kitchen", detail: "d.", amountMonthly: 200, source: "allocation" },
      { key: "protection:will", purpose: "protection:will", title: "Write a will", detail: "d.", amountMonthly: null, source: "protection" },
    ],
  },
  retirement: null, dives: null, computed: null,
  ...over,
});
const seedsOf = (raw: unknown, live: SeedInputs) => actionSeeds(readPlanDocument(raw, live.journey, null), live);

describe("actionSeeds", () => {
  it("seeds phase 1's own steps, then today's data gaps, each keyed to the step it serves", () => {
    const seeds = seedsOf(v3(), inputs({ matchMissing: true }));
    expect(seeds.map((s) => [s.id, s.key])).toEqual([
      ["emergency-fund", "emergency-fund"],
      ["goal:g1", "goal:g1"],
      ["protection:will", "protection:will"],
      ["gap:employer-match", "employer-match"],
    ]);
    expect(seeds[0]).toMatchObject({ title: "Set up a monthly transfer to savings", detail: "Have it go out after payday.", amountMonthly: 900, account: "a high yield savings account" });
    expect(seeds[3]).toMatchObject({ amountMonthly: null, account: null });
  });

  it("leaves out a step for a stage now done, a protection item now ticked, and a goal that is gone", () => {
    const ids = (live: SeedInputs) => seedsOf(v3(), live).map((s) => s.id);
    // starter-fund is done in every fixture, so its step never seeds.
    expect(ids(inputs())).not.toContain("starter-fund");
    expect(ids(inputs({ protection: [{ key: "protection:will", item: "will", title: "Write a will", detail: "d", done: true }] }))).not.toContain("protection:will");
    expect(ids(inputs({ goalNames: new Map() }))).not.toContain("goal:g1");
  });

  it("seeds the current phase once phase 1's stage is done, templated from its split, never phase 1's stored steps", () => {
    const seeds = seedsOf(v3(), onInvestRate());
    expect(seeds.map((s) => [s.id, s.title, s.amountMonthly])).toEqual([["invest-rate", "Send $1,500 a month to a Roth IRA", 1500]]);
  });

  it("templates a healed schema 2 plan's steps, with the protection items that apply and are not done", () => {
    const raw = {
      schema: 2,
      monthly: {
        version: 1, summary: "s", monthlyFreeCash: 2400, fingerprint: "f", model: "m", writtenAt: "2026-11-26T12:00:00.000Z", timeline: [],
        allocations: [{ amountMonthly: 900, purpose: "emergency-fund", account: "Joint savings", why: "Six months." }],
      },
      retirement: null,
    };
    const seeds = seedsOf(raw, inputs({ protection: [
      { key: "protection:will", item: "will", title: "Write a will", detail: "Name a guardian", done: false },
      { key: "protection:term-life", item: "term-life", title: "Get term life", detail: "d", done: true },
    ] }));
    expect(seeds.map((s) => [s.id, s.title])).toEqual([["emergency-fund", "Send $900 a month to Joint savings"], ["protection:will", "Write a will"]]);
  });

  it("seeds a dive recommendation for now or the current phase, and not one for later or with no time", () => {
    const rec = (title: string, when: string | null) => ({ title, detail: "d.", purpose: "invest-rate", when });
    const dives = { headline: "h", builtAt: "x", fingerprint: "", items: [
      { kind: "bridge", severity: 2, facts: {}, analysis: "a", ideas: [], factsHash: "", recommendations: [rec("Now", "now"), rec("This phase", "p1"), rec("Later", "p2"), rec("Whenever", null)] },
    ] };
    expect(seedsOf(v3({ dives }), inputs()).filter((s) => s.key === "dive:bridge").map((s) => [s.id, s.title])).toEqual([
      ["dive:bridge:0", "Now"],
      ["dive:bridge:1", "This phase"],
    ]);
  });

  it("leaves out a closed seed: its action was done or set aside", () => {
    expect(seedsOf(v3(), inputs({ closedSeeds: new Set(["emergency-fund"]) })).map((s) => s.id)).not.toContain("emergency-fund");
  });

  it("ranks the seeds in the phase's order, before every stage", () => {
    const seeds = seedsOf(v3(), inputs({ matchMissing: true }));
    const ranks = seeds.map((s) => s.rank);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks.slice().sort((a, b) => a - b));
    expect(ranks[0]).toBeLessThan(ranks[1]!);
    expect(Math.max(...ranks)).toBeLessThan(1);
  });

  it("seeds nothing with no plan, or for a freeform report", () => {
    expect(seedsOf({ schema: 2, monthly: null, retirement: null }, inputs())).toEqual([]);
    expect(seedsOf({ schema: 2, monthly: null, retirement: null, legacy: { freeform: { html: "<p/>" } } }, inputs())).toEqual([]);
  });
});
