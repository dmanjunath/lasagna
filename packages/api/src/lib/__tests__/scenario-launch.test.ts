import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Where a scenario write runs. In production it is posted to the service's own
 * worker request (Cloud Run gives CPU only while a request is in flight). It
 * runs in this process only when no worker is configured (local dev) or the
 * request provably never reached the worker. Anything else fails the version,
 * so a write never runs twice. fetch, the write and the store are stubbed.
 */

const runScenarioWrite = vi.fn(async (_job: unknown) => "ready" as const);
vi.mock("../scenario-writer.js", () => ({ runScenarioWrite: (job: unknown) => runScenarioWrite(job) }));
const failVersion = vi.fn(async (..._a: unknown[]) => {});
vi.mock("../scenario-store.js", () => ({ failVersion: (...a: unknown[]) => failVersion(...a) }));

import { launchScenarioWrite, scenarioWorkerProblem } from "../scenario-launch.js";

const START = "2026-11-27T10:00:00.000Z";
const job = { tenantId: "t", userId: "u", planId: "p", version: 1, startedAt: START };
const fetchMock = vi.fn();
const saved = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  process.env.SCENARIO_WORKER_URL = "https://api.example.test/";
  process.env.CRON_SECRET = "s3cret";
  delete process.env.K_SERVICE;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const k of ["SCENARIO_WORKER_URL", "CRON_SECRET", "K_SERVICE"]) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const flush = () => new Promise((r) => setTimeout(r, 0));
const netError = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });

describe("launchScenarioWrite", () => {
  it("posts the job to the worker request with the shared secret, and keeps reading its body", async () => {
    const text = vi.fn(async () => "started\nready\n");
    fetchMock.mockResolvedValueOnce({ status: 202, text });
    await launchScenarioWrite(job);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.test/cron/scenario-write");
    expect(init).toMatchObject({ method: "POST", headers: { "X-Cron-Secret": "s3cret" }, body: JSON.stringify(job) });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal.aborted).toBe(false);
    expect(text).toHaveBeenCalled();
    await flush();
    expect(runScenarioWrite).not.toHaveBeenCalled();
    expect(failVersion).not.toHaveBeenCalled();
  });

  it("stops waiting for the worker's answer after about 30 seconds, then fails the version", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))),
    );
    const done = launchScenarioWrite(job);
    await vi.advanceTimersByTimeAsync(30_000);
    await done;
    expect(failVersion).toHaveBeenCalledWith("p", 1, "worker-unreachable", new Date(START));
    expect(runScenarioWrite).not.toHaveBeenCalled();
  });

  it("runs the write in this process when no worker is configured", async () => {
    delete process.env.SCENARIO_WORKER_URL;
    await launchScenarioWrite(job);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(runScenarioWrite).toHaveBeenCalledWith(job));
  });

  it("runs the write in this process only when the request never reached the worker", async () => {
    fetchMock.mockRejectedValueOnce(netError("ECONNREFUSED"));
    await launchScenarioWrite(job);
    fetchMock.mockRejectedValueOnce(netError("ENOTFOUND"));
    await launchScenarioWrite(job);
    await vi.waitFor(() => expect(runScenarioWrite).toHaveBeenCalledTimes(2));
    expect(failVersion).not.toHaveBeenCalled();
  });

  it("fails the version, never running it twice, on any other answer or error", async () => {
    fetchMock.mockResolvedValueOnce({ status: 200, text: async () => "<html>", body: { cancel: async () => {} } });
    await launchScenarioWrite(job);
    fetchMock.mockRejectedValueOnce(netError("ECONNRESET"));
    await launchScenarioWrite(job);
    await flush();
    expect(runScenarioWrite).not.toHaveBeenCalled();
    expect(failVersion.mock.calls).toEqual([
      ["p", 1, "worker-200", new Date(START)],
      ["p", 1, "worker-unreachable", new Date(START)],
    ]);
  });

  it("never sends the secret to a worker URL that is not https in production", async () => {
    process.env.K_SERVICE = "synthetic-service";
    process.env.SCENARIO_WORKER_URL = "http://api.example.test";
    await launchScenarioWrite(job);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(runScenarioWrite).toHaveBeenCalledWith(job));
  });
});

describe("scenarioWorkerProblem (logged at startup)", () => {
  it("names a production service with no worker URL, or one that is not https", () => {
    expect(scenarioWorkerProblem({ K_SERVICE: "s" })).toContain("SCENARIO_WORKER_URL");
    expect(scenarioWorkerProblem({ K_SERVICE: "s", SCENARIO_WORKER_URL: "http://x.example.test" })).toContain("https");
    expect(scenarioWorkerProblem({ K_SERVICE: "s", SCENARIO_WORKER_URL: "https://x.example.test" })).toContain("CRON_SECRET");
    expect(scenarioWorkerProblem({ K_SERVICE: "s", SCENARIO_WORKER_URL: "https://x.example.test", CRON_SECRET: "c" })).toBeNull();
    expect(scenarioWorkerProblem({})).toBeNull();
  });
});
