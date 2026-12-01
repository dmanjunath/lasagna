import { z } from 'zod';
import { llmClaudeCli, llmGenerateObject } from './llm.js';
import { getModel } from '../agent/index.js';
import { env } from './env.js';
import type { LlmSource } from './activity.js';

/**
 * The single clarity pass (owner decision 2026-11-30: "a single pass for
 * clarity", never unbounded review and fix passes). After a plan answer passes
 * every check, one mid-tier call may rephrase the model-written text for an
 * average reader. It may not add a fact or change any number or date: a field
 * whose figures differ keeps its original. The whole answer is then read again
 * by the same reader (every check). Any doubt, a failed call or a failed
 * check keeps the original. It runs at most once per write.
 */

export const CLARITY_SYSTEM = `You make one household's financial plan easier to read. You get its texts as a JSON object of keys to strings. Return the same keys, each text rewritten so a reader with no finance background understands it on the first read: short everyday sentences, a money term explained in a few words the first time, the specific thing named.
Never add a fact, a reason or advice. Keep every number, dollar figure, percent, date, year, name and key exactly as written, and keep every text at most 4 sentences. Never use em dashes, en dashes, middots or semicolons. Never write "stage" or "step" followed by a number. When a text is already clear, return it unchanged.`;

type Answer = { summary: string; goalPriority: Array<{ why: string }>; phases: Array<{ title: string; focus: string; allocations: Array<{ why: string }> }>; nowSteps: Array<{ title: string; detail: string }> };

/** The model-written texts, by path. Amounts, keys, accounts and suggestions are never among them. */
export function textFields(a: Answer): Record<string, string> {
  return {
    summary: a.summary,
    ...Object.fromEntries(a.goalPriority.map((g, i) => [`goalPriority.${i}.why`, g.why])),
    ...Object.fromEntries(a.phases.flatMap((p, i) => [
      [`phases.${i}.title`, p.title],
      [`phases.${i}.focus`, p.focus],
      ...p.allocations.map((x, j) => [`phases.${i}.allocations.${j}.why`, x.why]),
    ])),
    ...Object.fromEntries(a.nowSteps.flatMap((n, i) => [[`nowSteps.${i}.title`, n.title], [`nowSteps.${i}.detail`, n.detail]])),
  };
}

/** The answer with these texts put back at their paths. */
export function applyFields<T extends Answer>(a: T, fields: Record<string, string>): T {
  const copy = JSON.parse(JSON.stringify(a)) as Record<string, unknown>;
  for (const [path, value] of Object.entries(fields)) {
    const keys = path.split('.');
    let at: Record<string, unknown> = copy;
    for (const k of keys.slice(0, -1)) at = at[k] as Record<string, unknown>;
    const last = keys[keys.length - 1]!;
    if (at && typeof at[last] === 'string') at[last] = value;
  }
  return copy as T;
}

/** Every number in a text (dollars, percents, years, counts), as written, sorted. */
function figures(t: string): string[] {
  return [...t.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => m[0].replace(/,/g, '')).sort();
}

/** True when the rewrite states exactly the numbers and dates the original does. */
export function sameFacts(original: string, rewrite: string): boolean {
  return JSON.stringify(figures(original)) === JSON.stringify(figures(rewrite));
}

let listener: ((r: { tenantId: string; source: LlmSource; outcome: ClarityOutcome; changed: number }) => void) | null = null;

/** The eval harness listens here for each write's clarity outcome. Null stops it. */
export function onClarityOutcome(fn: typeof listener): void {
  listener = fn;
}

/** Report a write's outcome to the listener (and the log). */
export function reportClarity(tenantId: string, source: LlmSource, r: { outcome: ClarityOutcome; changed: number }): void {
  console.log(`[plan-clarity ${source}] ${r.outcome}${r.changed ? ` (${r.changed} texts)` : ''}`);
  listener?.({ tenantId, source, ...r });
}

export type ClarityOutcome = 'applied' | 'unchanged' | 'kept-number-changed' | 'kept-check-failed' | 'kept-call-failed';

/** The one rewrite call: the developer's CLI in development with PLAN_LLM_PROVIDER=claude-cli, the medium tier otherwise. */
export function clarityRewriter(tenantId: string, source: LlmSource) {
  return async (fields: Record<string, string>): Promise<Record<string, string> | null> => {
    const anon = { tenantId, source, aliasMap: { forward: new Map<string, string>(), reverse: new Map<string, string>() }, descrubOutput: false };
    const prompt = JSON.stringify(fields);
    if (env.PLAN_LLM_PROVIDER === 'claude-cli') {
      const jsonSchema = { type: 'object', properties: Object.fromEntries(Object.keys(fields).map((k) => [k, { type: 'string' }])), required: Object.keys(fields) };
      const res = await llmClaudeCli(anon, { system: CLARITY_SYSTEM, prompt, jsonSchema, model: 'sonnet', timeoutMs: 5 * 60 * 1000 });
      return (res.structured ?? null) as Record<string, string> | null;
    }
    const schema = z.object(Object.fromEntries(Object.keys(fields).map((k) => [k, z.string()])));
    const { object } = await llmGenerateObject(anon, { model: getModel('medium'), schema, system: CLARITY_SYSTEM, prompt, temperature: 0, maxOutputTokens: 6000 });
    return object as Record<string, string>;
  };
}

/**
 * A reader with the clarity pass after it: the first answer that passes gets
 * one rewrite, the rewrite is read again by `read`, and the original stands
 * on any doubt. Later calls (there are none after a pass) read as before.
 */
export function withClarity<A extends { answer: unknown }, R extends unknown[]>(
  read: (text: string, ...rest: R) => Promise<A | { error: string }> | A | { error: string },
  opts: { rewrite: (fields: Record<string, string>) => Promise<Record<string, string> | null>; onDone?: (r: { outcome: ClarityOutcome; changed: number }) => void },
) {
  let used = false;
  return async (text: string, ...rest: R): Promise<A | { error: string }> => {
    const first = await read(text, ...rest);
    if ('error' in first || used) return first;
    used = true;
    const done = (outcome: ClarityOutcome, changed = 0) => {
      opts.onDone?.({ outcome, changed });
      return first;
    };
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
    } catch {
      return done('kept-call-failed');
    }
    const fields = textFields(parsed as unknown as Answer);
    let rewritten: Record<string, string> | null;
    try {
      rewritten = await opts.rewrite(fields);
    } catch (e) {
      console.warn('[plan-clarity] the rewrite failed, keeping the original:', e instanceof Error ? e.message : e);
      return done('kept-call-failed');
    }
    if (!rewritten) return done('kept-call-failed');
    const changed = Object.keys(fields).filter((k) => typeof rewritten![k] === 'string' && rewritten![k]!.trim() !== fields[k]);
    if (changed.length === 0) return done('unchanged');
    if (changed.some((k) => !sameFacts(fields[k]!, rewritten![k]!))) return done('kept-number-changed');
    const next = applyFields(parsed as unknown as Answer, Object.fromEntries(changed.map((k) => [k, rewritten![k]!.trim()])));
    const again = await read(JSON.stringify(next), ...rest);
    if ('error' in again) return done('kept-check-failed');
    opts.onDone?.({ outcome: 'applied', changed: changed.length });
    return again;
  };
}
