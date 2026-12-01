import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";

process.env.PLAID_CLIENT_ID ??= "test-plaid-client";
process.env.PLAID_SECRET ??= "test-plaid-secret";
process.env.ENCRYPTION_KEY ??= "test-encryption-key-0123456789ab";

const runSuggestionsJob = vi.fn(async () => ({ households: 2, stored: 1, unchanged: 1, none: 0, failed: 0, notDue: 0, spentUsd: 0.04, stoppedEarly: false }));
vi.mock("../../lib/suggestions-job.js", () => ({ runSuggestionsJob: () => runSuggestionsJob() }));
vi.mock("../../lib/cron.js", () => ({ runSyncAll: vi.fn(), runDailyInsights: vi.fn(), runMonthlySpendCuts: vi.fn(), runMonthlyValueEstimates: vi.fn(), startCronJobs: vi.fn() }));
vi.mock("../../lib/db.js", () => ({ db: { query: {} } }));

let app: typeof import("../../server.js").app;
beforeAll(async () => {
  ({ app } = await import("../../server.js"));
});
const ORIGINAL = process.env.CRON_SECRET;
afterEach(() => {
  vi.clearAllMocks();
  if (ORIGINAL === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIGINAL;
});

describe("POST /cron/suggestions", () => {
  it("is behind the shared secret", async () => {
    process.env.CRON_SECRET = "s3cret-value";
    const res = await app.request("/cron/suggestions", { method: "POST", headers: { "X-Cron-Secret": "wrong-value!" } });
    expect(res.status).toBe(401);
    expect(runSuggestionsJob).not.toHaveBeenCalled();
  });
  it("runs the job and returns its counts", async () => {
    process.env.CRON_SECRET = "s3cret-value";
    const res = await app.request("/cron/suggestions", { method: "POST", headers: { "X-Cron-Secret": "s3cret-value" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, households: 2, stored: 1, spentUsd: 0.04 });
    expect(runSuggestionsJob).toHaveBeenCalledTimes(1);
  });
});
