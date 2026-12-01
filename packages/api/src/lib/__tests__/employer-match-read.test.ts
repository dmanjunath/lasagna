import { describe, it, expect, vi, beforeEach } from "vitest";

// The model call is the only side effect. Mock the model and telemetry, and
// stub db/scrubber so importing the module opens no DB.
const generateObject = vi.fn();
vi.mock("ai", () => ({ generateObject: (...args: unknown[]) => generateObject(...args) }));
vi.mock("../db.js", () => ({ db: {} }));
vi.mock("../activity.js", () => ({ logLlmUsage: vi.fn(), actualLlmCostUsd: () => undefined }));
vi.mock("../../agent/index.js", () => ({ getModel: () => ({}) as never }));
vi.mock("../pii-scrubber.js", () => ({
  buildAliasMap: async () => ({ forward: new Map(), reverse: new Map() }),
  scrub: (x: unknown) => x,
  descrub: (x: unknown) => x,
  descrubObject: (x: unknown) => x,
}));

import { MATCH_READ_TIMEOUT_MS, normalizeMatchRead, readEmployerMatch } from "../employer-match-read.js";

beforeEach(() => {
  generateObject.mockReset();
});

describe("normalizeMatchRead", () => {
  it("keeps a rate and a limit", () => {
    expect(normalizeMatchRead({ ratePct: 50, limitPct: 6, noMatch: false, unreadable: false })).toEqual({ ratePct: 50, limitPct: 6 });
  });

  it("reads no match as rate 0 with no limit", () => {
    expect(normalizeMatchRead({ ratePct: null, limitPct: 4, noMatch: true, unreadable: false })).toEqual({ ratePct: 0, limitPct: null });
    expect(normalizeMatchRead({ ratePct: 0, limitPct: null, noMatch: false, unreadable: false })).toEqual({ ratePct: 0, limitPct: null });
  });

  it("reads nothing from unreadable text", () => {
    expect(normalizeMatchRead({ ratePct: 50, limitPct: 6, noMatch: false, unreadable: true })).toEqual({ ratePct: null, limitPct: null });
  });

  it("drops a number outside its range, and keeps the other one", () => {
    expect(normalizeMatchRead({ ratePct: 250, limitPct: 6, noMatch: false, unreadable: false })).toEqual({ ratePct: null, limitPct: 6 });
    expect(normalizeMatchRead({ ratePct: 50, limitPct: 0, noMatch: false, unreadable: false })).toEqual({ ratePct: 50, limitPct: null });
    expect(normalizeMatchRead({ ratePct: 50, limitPct: 101, noMatch: false, unreadable: false })).toEqual({ ratePct: 50, limitPct: null });
  });

  it("rounds to 2 places, as the columns store them", () => {
    expect(normalizeMatchRead({ ratePct: 33.3333, limitPct: 6.125, noMatch: false, unreadable: false })).toEqual({ ratePct: 33.33, limitPct: 6.13 });
  });
});

describe("readEmployerMatch", () => {
  it("sends the text to the fast model and returns what it read", async () => {
    generateObject.mockResolvedValue({ object: { ratePct: 50, limitPct: 6, noMatch: false, unreadable: false }, usage: {} });
    expect(await readEmployerMatch("t1", "Half of what I put in, up to 6% of pay")).toEqual({ ratePct: 50, limitPct: 6 });
    const call = generateObject.mock.calls[0][0];
    expect(call.prompt).toBe("Half of what I put in, up to 6% of pay");
    expect(call.temperature).toBe(0);
    expect(call.system).toMatch(/100% up to/);
    // Inside a save: no retries, and a timeout (review I1).
    expect(call.maxRetries).toBe(0);
    expect(call.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it("gives up after the timeout and returns null", async () => {
    vi.useFakeTimers();
    generateObject.mockImplementation(({ abortSignal }: { abortSignal: AbortSignal }) =>
      new Promise((_, reject) => abortSignal.addEventListener("abort", () => reject(new Error("aborted")))));
    const pending = readEmployerMatch("t1", "50% up to 6%");
    await vi.advanceTimersByTimeAsync(MATCH_READ_TIMEOUT_MS + 10);
    expect(await pending).toBeNull();
    vi.useRealTimers();
  });

  it("returns null when the call fails, and never throws", async () => {
    generateObject.mockRejectedValue(new Error("provider down"));
    expect(await readEmployerMatch("t1", "50% up to 6%")).toBeNull();
  });
});
