import { createHash } from 'node:crypto';
import { and, asc, eq, gte, sql, accounts, categories, holdings, planSuggestionItems, suggestionRuns, tenants, transactions, users } from '@lasagna/core';
import { db } from './db.js';
import { env } from './env.js';
import { isTenantDisabled } from './billing.js';
import { readFixedJourney } from './journey-state.js';
import { buildAliasMap, descrub } from './pii-scrubber.js';
import { UNDO_DAYS, decidedSince, listPending, readExtras, storeSuggestions, validateSuggestions, type ResolvedSuggestion, type SuggestionItem } from './plan-suggestions.js';
import { SUGGESTIONS_SYSTEM_PROMPT } from './suggestions-prompt.js';
import { createSuggestionTools, SUGGESTION_BASE_READS } from './suggestions-tools.js';
import { runSuggestionAgent, type RunSuggestionAgentInput } from './suggestions-agent.js';
import { describeItems } from './suggestion-display.js';
import type { RunState } from './plan-agent-refs.js';

/**
 * The suggestions job (spec §2): per household, every 2 days, a tool-using
 * agent looks for data filed wrong and proposes fixes the household approves
 * or denies. Claimed per household (two runs never take one), backed off
 * after failures, skipped without a model call when nothing moved since the
 * last run, capped in spend per household and per run.
 */

const HOUR = 60 * 60 * 1000;
/** A household is due again 44 hours after its last run landed, so a daily schedule reaches it every 2 days. */
export const DUE_AFTER_MS = 44 * HOUR;
/** A claim older than this is a run that died: it may be taken again. */
const CLAIM_STALE_MS = 2 * HOUR;
/** After this many failures in a row, wait a week. */
const BACKOFF_AFTER = 3;
const BACKOFF_MS = 7 * 24 * HOUR;
/** A suggestion the model is less sure of than this is never shown. */
export const MIN_CONFIDENCE = 0.6;
/** Drops the model can fix in a second answer: the words of a reason, or a count. */
const FIXABLE = /its reason|matches \d+ transactions|changes \d+ transactions|is not a field a suggestion may change|is not a [a-z_]+ ref from this write|not in the suggestion shape|its value \S+ is not a ref/;

export type HouseholdRunResult = 'stored' | 'none' | 'unchanged' | 'not-due' | 'skipped' | 'failed';

export interface HouseholdRun {
  result: HouseholdRunResult;
  stored: number;
  dropped: string[];
  costUsd: number;
}

/** Take this household for a run if it is due and no run holds it. One conditional upsert. */
export async function claimSuggestionRun(tenantId: string, now: Date, force = false): Promise<boolean> {
  const dueBefore = new Date(now.getTime() - DUE_AFTER_MS).toISOString();
  const staleClaim = new Date(now.getTime() - CLAIM_STALE_MS).toISOString();
  const backoffBefore = new Date(now.getTime() - BACKOFF_MS).toISOString();
  const rows = await db
    .insert(suggestionRuns)
    .values({ tenantId, claimedAt: now, lastRunAt: now })
    .onConflictDoUpdate({
      target: suggestionRuns.tenantId,
      set: { claimedAt: now, lastRunAt: now },
      setWhere: force
        ? sql`(${suggestionRuns.claimedAt} IS NULL OR ${suggestionRuns.claimedAt} < ${staleClaim}::timestamptz)`
        : sql`(${suggestionRuns.claimedAt} IS NULL OR ${suggestionRuns.claimedAt} < ${staleClaim}::timestamptz)
          AND (${suggestionRuns.lastSuccessAt} IS NULL OR ${suggestionRuns.lastSuccessAt} < ${dueBefore}::timestamptz)
          AND (${suggestionRuns.failures} < ${BACKOFF_AFTER} OR ${suggestionRuns.lastRunAt} < ${backoffBefore}::timestamptz)`,
    })
    .returning({ tenantId: suggestionRuns.tenantId });
  return rows.length > 0;
}

async function finishRun(tenantId: string, ok: boolean, costUsd: number, dataKey: string | null, now: Date) {
  await db
    .update(suggestionRuns)
    .set(ok
      ? { claimedAt: null, lastSuccessAt: now, failures: 0, lastCostUsd: costUsd, ...(dataKey ? { dataKey } : {}) }
      : { claimedAt: null, failures: sql`${suggestionRuns.failures} + 1`, lastCostUsd: costUsd })
    .where(eq(suggestionRuns.tenantId, tenantId));
}

/**
 * What the job reads, as one key: transactions (count, newest, last category
 * change), holdings, accounts, categories, and the items open or answered. A
 * run on the same key as the last landed one finds nothing new.
 */
export async function suggestionDataKey(tenantId: string): Promise<string> {
  const [[t], [h], [a], [c], [i]] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int`, latest: sql<string>`coalesce(max(${transactions.createdAt})::text, '')`, cats: sql<string>`coalesce(sum(hashtext(${transactions.id}::text || ${transactions.categoryId}::text || ${transactions.categorySource}::text))::text, '')` }).from(transactions).where(eq(transactions.tenantId, tenantId)),
    db.select({ n: sql<number>`count(*)::int`, cls: sql<string>`coalesce(string_agg(coalesce(${holdings.assetClass}, '-'), ',' order by ${holdings.id}), '')` }).from(holdings).where(eq(holdings.tenantId, tenantId)),
    db.select({ n: sql<number>`count(*)::int`, links: sql<string>`coalesce(string_agg(coalesce(${accounts.propertyAccountId}::text, '-') || coalesce(${accounts.metadata}, ''), ',' order by ${accounts.id}), '')` }).from(accounts).where(eq(accounts.tenantId, tenantId)),
    db.select({ n: sql<number>`count(*)::int`, groups: sql<string>`coalesce(string_agg(${categories.groupId}::text, ',' order by ${categories.id}), '')` }).from(categories).where(eq(categories.tenantId, tenantId)),
    db.select({ s: sql<string>`coalesce(string_agg(${planSuggestionItems.status}, ',' order by ${planSuggestionItems.id}), '')` }).from(planSuggestionItems).where(eq(planSuggestionItems.tenantId, tenantId)),
  ]);
  return createHash('sha256').update(JSON.stringify([t, h, a, c, i])).digest('hex');
}

/** One line per suggestion (its rows together), as the household read it, at most 40. */
async function asLines(tenantId: string, items: readonly SuggestionItem[]) {
  const lead = new Map<string, SuggestionItem & { n: number }>();
  for (const i of items) {
    const seen = lead.get(i.suggestionId);
    if (seen) seen.n++;
    else lead.set(i.suggestionId, { ...i, n: 1 });
  }
  const leads = [...lead.values()].slice(0, 40);
  const shown = await describeItems(tenantId, leads);
  return leads.map((l) => ({ subject: l.n > 1 ? `${l.n} rows like ${shown.get(l.id)?.subject}` : shown.get(l.id)?.subject, change: shown.get(l.id)?.change }));
}

/**
 * The first message: today, and what the household already has an answer
 * for or is still deciding, so the model spends nothing proposing it again:
 * what is waiting, every fix they denied (code never shows those again while
 * the data is unchanged), and what they approved within the undo window.
 */
export async function payloadFor(tenantId: string, now: Date) {
  const pending = await listPending(tenantId);
  const decided = await decidedSince(tenantId, new Date(0));
  const undoSince = now.getTime() - UNDO_DAYS * 24 * HOUR;
  return {
    today: now.toISOString().slice(0, 10),
    alreadyWaitingForTheirAnswer: await asLines(tenantId, pending),
    theyDeniedThese: await asLines(tenantId, decided.filter((d) => d.status === 'dismissed')),
    theyApprovedTheseRecently: await asLines(tenantId, decided.filter((d) => d.status === 'approved' && (d.decidedAt?.getTime() ?? 0) >= undoSince)),
  };
}

export interface RunOptions {
  now?: Date;
  /** Run even if not due (the eval harness, an admin). Never past a live claim. */
  force?: boolean;
  /** Replaces the agent (tests). */
  agent?: <T>(i: RunSuggestionAgentInput<T>) => Promise<{ answer: T | null; model: string; run: RunState }>;
}

/** One household's run. Never throws: a failure is recorded and returned. */
export async function runSuggestionsForHousehold(tenantId: string, opts: RunOptions = {}): Promise<HouseholdRun> {
  const now = opts.now ?? new Date();
  const out: HouseholdRun = { result: 'skipped', stored: 0, dropped: [], costUsd: 0 };
  if (await isTenantDisabled(tenantId)) return out;
  const owner = await db.query.users.findFirst({ where: and(eq(users.tenantId, tenantId), eq(users.role, 'owner')), orderBy: [asc(users.createdAt)], columns: { id: true } });
  if (!owner) return out;
  if (!(await claimSuggestionRun(tenantId, now, opts.force))) return { ...out, result: 'not-due' };
  let ok = false;
  let key: string | null = null;
  try {
    // Pending items whose field moved underneath turn stale here, before anything is compared.
    await listPending(tenantId);
    const [before, last] = await Promise.all([suggestionDataKey(tenantId), db.select({ key: suggestionRuns.dataKey, at: suggestionRuns.lastSuccessAt }).from(suggestionRuns).where(eq(suggestionRuns.tenantId, tenantId))]);
    if (!opts.force && last[0]?.at && last[0].key === before) {
      ok = true;
      key = before;
      out.result = 'unchanged';
      return out;
    }
    const { ctx, view } = await readFixedJourney(tenantId, owner.id);
    const tools = createSuggestionTools({ tenantId, userId: owner.id, ctx, view, readiness: null, now });
    const aliasMap = await buildAliasMap(tenantId);
    const payload = await payloadFor(tenantId, now);
    // One fix pass: suggestions dropped for something the model can fix (a reason too long, a count off) go back once with why.
    let fixAsked = false;
    const read = async (text: string, run: RunState): Promise<{ answer: { accepted: ResolvedSuggestion[]; dropped: string[] } } | { error: string }> => {
      const body = text.trim();
      if (!body.includes('{')) return { error: 'That answer cannot be used: it was not one JSON object. Answer again with { "suggestions": [...] } and nothing else.' };
      const raw = readExtras(body).suggestions;
      const parsed = (() => { try { return JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1)) as { suggestions?: unknown }; } catch { return null; } })();
      if (!parsed || !Array.isArray(parsed.suggestions)) return { error: 'That answer cannot be used: it has no "suggestions" list. Answer again with { "suggestions": [...] } and nothing else (an empty list is fine).' };
      // Not sure enough (the prompt asks for 0.7 and up): left out before any check.
      const sure = raw.filter((x) => !(x && typeof x === 'object' && typeof (x as { confidence?: unknown }).confidence === 'number' && (x as { confidence: number }).confidence < MIN_CONFIDENCE));
      const v = await validateSuggestions(tenantId, owner.id, sure, run, run.figures);
      const unsure = raw.length - sure.length;
      const fixable = v.dropped.filter((d) => FIXABLE.test(d));
      if (fixable.length > 0 && !fixAsked) {
        fixAsked = true;
        return { error: `Some suggestions cannot be used as written: ${fixable.join(' ')} Send the whole list again as one JSON object, with these fixed and the others as they were.` };
      }
      return { answer: { accepted: v.accepted, dropped: [...v.dropped, ...(unsure > 0 ? [`${unsure} suggestion${unsure === 1 ? ' was' : 's were'} not used: below ${MIN_CONFIDENCE} confidence.`] : [])] } };
    };
    const agent = opts.agent ?? runSuggestionAgent;
    const res = await agent({ tenantId, system: SUGGESTIONS_SYSTEM_PROMPT, payload, tools, read, aliasMap, prefetch: SUGGESTION_BASE_READS });
    out.costUsd = res.run.costUsd;
    if (!res.answer) {
      out.result = 'failed';
      return out;
    }
    out.dropped = res.answer.dropped;
    for (const why of res.answer.dropped) console.warn(`[suggestions] ${tenantId}: ${why}`);
    const accepted = res.answer.accepted.map((s) => ({ ...s, reason: descrub(s.reason, aliasMap) }));
    const ids = await storeSuggestions(tenantId, accepted, { planId: null, version: null, from: 'job' });
    out.stored = ids.length;
    out.result = ids.length > 0 ? 'stored' : 'none';
    ok = true;
    key = await suggestionDataKey(tenantId);
    console.log(`[suggestions] ${tenantId}: steps=${res.run.steps} calls=${res.run.calls} cost=$${res.run.costUsd.toFixed(3)} stored=${ids.length} dropped=${res.answer.dropped.length}`);
    return out;
  } catch (e) {
    console.error(`[suggestions] ${tenantId} failed:`, e instanceof Error ? e.message : e);
    out.result = 'failed';
    return out;
  } finally {
    await finishRun(tenantId, ok, out.costUsd, key, now).catch((e: unknown) => console.error(`[suggestions] could not record the run for ${tenantId}:`, e instanceof Error ? e.message : e));
  }
}

/** Households worth a run: someone signed in within 30 days, with accounts, not paused. */
export async function householdsForSuggestions(now: Date = new Date()): Promise<string[]> {
  const since = new Date(now.getTime() - 30 * 24 * HOUR);
  const rows = await db
    .selectDistinct({ id: tenants.id })
    .from(tenants)
    .innerJoin(accounts, eq(accounts.tenantId, tenants.id))
    .innerJoin(users, eq(users.tenantId, tenants.id))
    .where(and(gte(users.lastLoginAt, since), sql`${tenants.disabledAt} is null`));
  return rows.map((r) => r.id);
}

export interface JobResult {
  off?: boolean;
  households: number;
  stored: number;
  unchanged: number;
  none: number;
  failed: number;
  notDue: number;
  spentUsd: number;
  stoppedEarly: boolean;
}

export const JOB_LIMITS = {
  /** Households claimed in one run (the rest are due tomorrow). */
  batch: 40,
  /** Two at a time. */
  concurrency: 2,
  /** No household is claimed after this much of the run. */
  budgetMs: 20 * 60 * 1000,
};

/** The scheduled run: every due household, 2 at a time, until the batch, the time budget or the run's spend cap. */
export async function runSuggestionsJob(opts: { now?: Date; households?: string[]; runOne?: typeof runSuggestionsForHousehold } = {}): Promise<JobResult> {
  const out: JobResult = { households: 0, stored: 0, unchanged: 0, none: 0, failed: 0, notDue: 0, spentUsd: 0, stoppedEarly: false };
  if (!env.SUGGESTIONS_JOB) return { ...out, off: true };
  const started = Date.now();
  const runOne = opts.runOne ?? runSuggestionsForHousehold;
  const queue = [...(opts.households ?? (await householdsForSuggestions(opts.now)))].slice(0, JOB_LIMITS.batch);
  out.households = queue.length;
  const cap = env.SUGGESTIONS_RUN_CAP_USD;
  const worker = async () => {
    for (;;) {
      if (Date.now() - started > JOB_LIMITS.budgetMs || out.spentUsd >= cap) {
        if (queue.length > 0) out.stoppedEarly = true;
        return;
      }
      const id = queue.shift();
      if (!id) return;
      const r = await runOne(id, { now: opts.now });
      out.spentUsd += r.costUsd;
      if (r.result === 'stored') out.stored++;
      else if (r.result === 'unchanged') out.unchanged++;
      else if (r.result === 'none') out.none++;
      else if (r.result === 'failed') out.failed++;
      else if (r.result === 'not-due') out.notDue++;
    }
  };
  await Promise.all(Array.from({ length: JOB_LIMITS.concurrency }, worker));
  console.log(`[Cron] Suggestions: ${out.households} households, ${out.stored} with new suggestions, ${out.none} none, ${out.unchanged} unchanged, ${out.notDue} not due, ${out.failed} failed, $${out.spentUsd.toFixed(2)}${out.stoppedEarly ? ' (stopped at the budget)' : ''}`);
  return out;
}
