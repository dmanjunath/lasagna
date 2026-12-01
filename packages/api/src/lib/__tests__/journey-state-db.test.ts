/**
 * Requires a running Postgres reachable via DATABASE_URL. Run from the repo root:
 *   DATABASE_URL=postgresql://lasagna:lasagna@localhost:5439/lasagna \
 *     pnpm -F @lasagna/api test journey-state-db
 *
 * If the DB is unreachable the DB tests self-skip (they do not fail).
 * Throwaway tenant, deleted in afterAll. Its journey_state row is cleared before
 * every test, so each test seeds what it needs. The simulation and its solver
 * are stubbed: what is under test is the cache, not the Monte Carlo.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import type { SimInputs } from "../../services/retirement-sim.js";

const sim = vi.hoisted(() => ({
  inputs: { monthlySpend: 4000 } as unknown as SimInputs,
  solve: vi.fn((..._args: unknown[]) => ({ pct: 17 as number | null, runs: 9 })),
  resolve: vi.fn(),
}));
vi.mock("../../services/resolve-sim-inputs.js", () => ({
  resolveSimInputs: async (...args: unknown[]) => {
    sim.resolve(...args);
    return sim.inputs;
  },
}));
vi.mock("../../services/retirement-readiness.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/retirement-readiness.js")>()),
  solveSavingsRatePct: (...args: unknown[]) => sim.solve(...args),
}));

import { eq, tenants, journeyState } from "@lasagna/core";
import { db } from "../db.js";
import { buildPathContextDefaults } from "../path-context.js";
import { readJourneyState, resolveInvestRate, setStageMark } from "../journey-state.js";

let tenantId: string | null = null;
let dbAvailable = false;

beforeAll(async () => {
  try {
    const [t] = await db.insert(tenants).values({ name: "journey-state.test" }).returning({ id: tenants.id });
    tenantId = t.id;
    dbAvailable = true;
  } catch {
    dbAvailable = false;
  }
});

afterAll(async () => {
  if (tenantId) await db.delete(tenants).where(eq(tenants.id, tenantId));
});

const INPUTS = { monthlySpend: 4000 } as unknown as SimInputs;

beforeEach(async () => {
  sim.inputs = INPUTS;
  sim.solve.mockClear();
  sim.resolve.mockClear();
  if (dbAvailable) await db.delete(journeyState).where(eq(journeyState.tenantId, tenantId!));
});

const canSimulate = buildPathContextDefaults({
  dateOfBirth: new Date("1985-01-01T00:00:00Z"),
  retirementAge: 60,
  retirementAgeSet: true,
  annualIncome: 96_000,
  monthlyIncome: 8_000,
});

describe("marks", () => {
  it("is empty for a household that never marked anything", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect((await readJourneyState(tenantId!)).marks).toEqual({});
  });

  it("adds and removes marks per stage key", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await setStageMark(tenantId!, "starter-fund", true);
    await setStageMark(tenantId!, "employer-match", true);
    expect(Object.keys((await readJourneyState(tenantId!)).marks).sort()).toEqual(["employer-match", "starter-fund"]);
    await setStageMark(tenantId!, "starter-fund", false);
    expect(Object.keys((await readJourneyState(tenantId!)).marks)).toEqual(["employer-match"]);
  });
});

describe("resolveInvestRate", () => {
  it("is 25% without running anything when the simulation cannot run", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    const state = await readJourneyState(tenantId!);
    expect(await resolveInvestRate(tenantId!, "user-1", buildPathContextDefaults(), state)).toBe(25);
    expect(sim.resolve).not.toHaveBeenCalled();
    expect(sim.solve).not.toHaveBeenCalled();
  });

  it("solves once, stores the answer, and reuses it while the inputs hold", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    expect(await resolveInvestRate(tenantId!, "user-1", canSimulate, await readJourneyState(tenantId!))).toBe(17);
    expect(sim.solve).toHaveBeenCalledTimes(1);
    const row = await db.query.journeyState.findFirst({ where: eq(journeyState.tenantId, tenantId!) });
    expect(row?.investRatePct).toBe(17);
    expect(row?.investRateFingerprint).toHaveLength(64);

    expect(await resolveInvestRate(tenantId!, "user-1", canSimulate, await readJourneyState(tenantId!))).toBe(17);
    expect(sim.solve).toHaveBeenCalledTimes(1);
  });

  it("solves again when the simulation inputs change", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await resolveInvestRate(tenantId!, "user-1", canSimulate, await readJourneyState(tenantId!));
    sim.solve.mockClear();
    sim.inputs = { monthlySpend: 5200 } as unknown as SimInputs;
    sim.solve.mockReturnValueOnce({ pct: 21, runs: 9 });
    expect(await resolveInvestRate(tenantId!, "user-1", canSimulate, await readJourneyState(tenantId!))).toBe(21);
    expect(sim.solve).toHaveBeenCalledTimes(1);
  });

  it("falls back to 25% when no percent puts them on track", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    sim.inputs = { monthlySpend: 90_000 } as unknown as SimInputs;
    sim.solve.mockReturnValueOnce({ pct: null, runs: 1 });
    expect(await resolveInvestRate(tenantId!, "user-1", canSimulate, await readJourneyState(tenantId!))).toBe(25);
  });

  it("solves for their own share, with the employer match on top, and again when the match changes", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await resolveInvestRate(tenantId!, "user-1", canSimulate, await readJourneyState(tenantId!));
    expect(sim.solve).toHaveBeenLastCalledWith(INPUTS, 8_000, 0);
    const matched = { ...canSimulate, employerMatchPct: 4 };
    await resolveInvestRate(tenantId!, "user-1", matched, await readJourneyState(tenantId!));
    expect(sim.solve).toHaveBeenCalledTimes(2);
    expect(sim.solve).toHaveBeenLastCalledWith(INPUTS, 8_000, 4);
  });

  it("keeps the marks when it stores a rate", async () => {
    if (!dbAvailable) return console.warn("SKIP: no DB at DATABASE_URL");
    await setStageMark(tenantId!, "employer-match", true);
    await resolveInvestRate(tenantId!, "user-1", canSimulate, await readJourneyState(tenantId!));
    expect(sim.solve).toHaveBeenCalledTimes(1);
    expect(Object.keys((await readJourneyState(tenantId!)).marks)).toEqual(["employer-match"]);
  });
});
