import { runScenarioWrite, type ScenarioWriteJob } from './scenario-writer.js';
import { failVersion } from './scenario-store.js';

/**
 * Start one scenario write (spec §12) so that it runs inside a request. Cloud
 * Run gives this service CPU only while a request is in flight, so work left
 * running after a response is throttled and may never finish
 * (lib/actions-refresh.ts). So the write is posted to this service's own
 * worker request, POST /cron/scenario-write (routes/cron.ts, behind the
 * CRON_SECRET guard), which runs it and answers 202 at once. This waits only
 * for that 202 (at most WORKER_ANSWER_MS), then leaves the body to finish.
 *
 * SCENARIO_WORKER_URL is the service's own base URL, the one Cloud Scheduler
 * calls (not a proxied domain, whose catch-all page would answer for /cron).
 * Without it (local dev, where CPU is never throttled) the write runs in this
 * process, and so it does when the request provably never reached the worker.
 * Any other outcome fails the version (Try again offers it), so one write
 * never runs twice.
 */

const WORKER_PATH = '/cron/scenario-write';
const WORKER_ANSWER_MS = 30_000;

/** Errors that come before a connection, so the worker cannot have the job. */
const NEVER_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

type Env = Record<string, string | undefined>;

/** Running on Cloud Run (it sets K_SERVICE), where CPU is throttled between requests. */
function inProduction(env: Env): boolean {
  return !!env.K_SERVICE || env.NODE_ENV === 'production';
}

/** What is wrong with the worker setup in production, or null. index.ts logs it at startup. */
export function scenarioWorkerProblem(env: Env = process.env): string | null {
  if (!inProduction(env)) return null;
  if (!env.SCENARIO_WORKER_URL) {
    return 'SCENARIO_WORKER_URL is not set: scenario writes will run after their response, where Cloud Run throttles them. Set it to this service\'s run.app URL.';
  }
  if (!env.SCENARIO_WORKER_URL.startsWith('https://')) return 'SCENARIO_WORKER_URL is not https: scenario writes will not be posted to it.';
  if (!env.CRON_SECRET) return 'CRON_SECRET is not set: scenario writes cannot reach their worker request.';
  return null;
}

function inProcess(job: ScenarioWriteJob): void {
  void runScenarioWrite(job).catch((e: unknown) => console.error(`[scenario] write ${job.planId} v${job.version} did not run:`, e instanceof Error ? e.message : e));
}

function errorCode(e: unknown): string | undefined {
  const cause = (e as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === 'string' ? cause.code : undefined;
}

async function fail(job: ScenarioWriteJob, error: string): Promise<void> {
  await failVersion(job.planId, job.version, error, new Date(job.startedAt)).catch((e: unknown) =>
    console.error(`[scenario] could not fail ${job.planId} v${job.version}:`, e instanceof Error ? e.message : e),
  );
}

export async function launchScenarioWrite(job: ScenarioWriteJob, env: Env = process.env): Promise<void> {
  const base = env.SCENARIO_WORKER_URL;
  const secret = env.CRON_SECRET;
  if (!base || !secret || (inProduction(env) && !base.startsWith('https://'))) {
    if (base && secret) console.error(`[scenario] ${scenarioWorkerProblem(env)} Writing ${job.planId} v${job.version} in process.`);
    inProcess(job);
    return;
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), WORKER_ANSWER_MS);
  try {
    const res = await fetch(`${base.replace(/\/+$/, '')}${WORKER_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cron-Secret': secret },
      body: JSON.stringify(job),
      signal: abort.signal,
    });
    // The worker answered: from here the body must never be cut off.
    clearTimeout(timer);
    if (res.status === 202) {
      // Read to the end, never cancel: closing the connection would end the worker's request.
      void res.text().catch(() => {});
      return;
    }
    void res.body?.cancel().catch(() => {});
    console.error(`[scenario] worker answered ${res.status} for ${job.planId} v${job.version}`);
    await fail(job, `worker-${res.status}`);
  } catch (e) {
    clearTimeout(timer);
    const code = errorCode(e);
    if (code && NEVER_CONNECTED.has(code)) {
      console.error(`[scenario] worker unreachable (${code}) for ${job.planId} v${job.version}, writing in process`);
      inProcess(job);
      return;
    }
    // It may have reached the worker: running it here too could write it twice.
    console.error(`[scenario] worker request failed for ${job.planId} v${job.version}:`, e instanceof Error ? e.message : e);
    await fail(job, 'worker-unreachable');
  }
}
