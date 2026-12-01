/**
 * THE single sanctioned entry point for LLM calls.
 *
 * INVARIANT: no LLM ever sees raw user data. Every call through this module is
 * anonymized at the boundary — the full outbound payload (system, prompt,
 * messages, embedded tool results) is deep-scrubbed with the tenant's alias map
 * (real account/goal names → aliases), and the model's output is descrubbed on
 * the way back so only the USER ever sees real names.
 *
 * Enforced by `__tests__/llm-boundary.test.ts`, which fails the suite if any
 * other file imports the model-call functions from "ai" (or hits a provider URL
 * directly). Do NOT add direct calls elsewhere; if a feature genuinely must see
 * raw input (e.g. parsing a user-pasted document), add it to that test's
 * documented exception list so the decision is visible in review.
 *
 * Scrubbing is idempotent (aliases never match real names), so callers that
 * additionally pre-scrub (chat's tool-result loop) stay correct.
 */

import { generateText, generateObject } from "ai";
import type { z } from "zod";
import {
  buildAliasMap,
  scrub,
  descrub,
  descrubObject,
  type AliasMap,
} from "./pii-scrubber.js";
import { actualLlmCostUsd, logLlmUsage, type LlmSource } from "./activity.js";
import { assertLlmSpendUnderCap, recordLlmSpend } from "./llm-spend.js";
import { runClaudeCli, type ClaudeCliCall, type ClaudeCliResult } from "./dev/claude-cli.js";

/** Who the call is for; pass a prebuilt aliasMap to avoid a per-call DB read. */
export interface LlmAnonContext {
  tenantId: string;
  /**
   * What the call is for. Required, because this is also the metering boundary:
   * every call through here writes one activity_events row, so a call with no
   * source would be spend nobody can see. Hand-rolled logging at the call sites
   * left real holes — the strategy verifier billed two model calls per section
   * and logged neither, so "strategy" stopped appearing in activity_events
   * altogether while it was still running daily.
   */
  source: LlmSource;
  aliasMap?: AliasMap;
  /**
   * Default true. Two reasons to set it false:
   *
   *  - The caller JSON.parses the returned text. Descrubbing first would splice
   *    real names (which may contain quotes or backslashes) into the JSON and
   *    corrupt it. The caller must then descrub the parsed fields itself.
   *  - The model was told not to name anything, so the response should carry no
   *    alias at all. Descrubbing it can only do damage: a debt alias IS a common
   *    noun ("auto", "credit card"), so restoring one splices an account name
   *    into ordinary prose and doubles the noun ("your Auto Loan loan").
   */
  descrubOutput?: boolean;
  /** False: no activity_events row (a script run with no database). The spend is still metered. Default true. */
  logUsage?: boolean;
}

type GenerateTextOpts = Parameters<typeof generateText>[0];

export interface LlmTextResult {
  /** Assistant text with real names restored (alias-form when descrubOutput is false). */
  text: string;
  toolCalls: Awaited<ReturnType<typeof generateText>>["toolCalls"];
  finishReason: Awaited<ReturnType<typeof generateText>>["finishReason"];
  usage: Awaited<ReturnType<typeof generateText>>["usage"];
  /** OpenRouter's actual USD cost for the call, when reported. */
  costUsd?: number;
}

async function resolveMap(anon: LlmAnonContext): Promise<AliasMap> {
  return anon.aliasMap ?? buildAliasMap(anon.tenantId);
}

/** Deep-scrub the outbound fields of a call's options. */
function scrubOpts<T extends { system?: unknown; prompt?: unknown; messages?: unknown }>(
  opts: T,
  map: AliasMap,
): T {
  const out = { ...opts };
  if (typeof out.system === "string") out.system = scrub(out.system, map);
  if (out.prompt !== undefined) out.prompt = scrub(out.prompt, map);
  if (out.messages !== undefined) out.messages = scrub(out.messages, map);
  return out;
}

/**
 * Tools as the model sees them: schema only, no `execute`.
 *
 * The SDK runs every tool that carries `execute` inside its own step, and the
 * callers (chat, freeform) run their own loop that executes each call again
 * and scrubs the result before sending it. With `execute` attached every tool
 * ran twice, and the SDK's run was never scrubbed. Stripping it here leaves the
 * caller's loop as the only place a tool runs.
 */
function schemaOnly(tools: GenerateTextOpts["tools"]): GenerateTextOpts["tools"] {
  if (!tools) return tools;
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => {
      const { execute: _execute, ...rest } = t as typeof t & { execute?: unknown };
      return [name, rest];
    }),
  ) as GenerateTextOpts["tools"];
}

/**
 * The provider slug actually used, for the usage row.
 *
 * Read off the model the caller built rather than re-derived from a tier name,
 * so an admin override is metered as the model it really ran.
 */
function modelSlug(model: GenerateTextOpts["model"]): string {
  if (typeof model === "string") return model;
  const id = (model as { modelId?: unknown } | null | undefined)?.modelId;
  return typeof id === "string" && id.length > 0 ? id : "unknown";
}

/** Anonymized generateText: scrubbed outbound, text descrubbed inbound. */
export async function llmGenerateText(
  anon: LlmAnonContext,
  opts: GenerateTextOpts,
): Promise<LlmTextResult> {
  // Before anything else: refuse to start a call once this process has already
  // spent past the development cap. No-op in production.
  assertLlmSpendUnderCap();
  // Outside the try: a failure here means no model was reached, so there is no
  // call to meter.
  const map = await resolveMap(anon);
  let usage: Awaited<ReturnType<typeof generateText>>["usage"] | undefined;
  let costUsd: number | undefined;
  try {
    const result = await generateText({ ...scrubOpts(opts, map), tools: schemaOnly(opts.tools) } as GenerateTextOpts);
    usage = result.usage;
    costUsd = actualLlmCostUsd(result.providerMetadata);
    return {
      text: anon.descrubOutput === false ? result.text : descrub(result.text, map),
      toolCalls: result.toolCalls,
      finishReason: result.finishReason,
      usage: result.usage,
      costUsd,
    };
  } finally {
    // In a `finally` so a call that THREW is still recorded. A provider error
    // arrives after the tokens are billed, so the ones that throw are exactly
    // the spend an operator most needs to see; logging only on success is how
    // whole features went missing from the activity table.
    const slug = modelSlug(opts.model);
    const billed = logLlmUsage({
      tenantId: anon.tenantId,
      source: anon.source,
      model: slug,
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      costUsd,
      persist: anon.logUsage !== false,
    });
    recordLlmSpend({
      source: anon.source,
      model: slug,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      costUsd: billed,
    });
  }
}

/** Anonymized generateObject: scrubbed outbound, object strings descrubbed inbound. */
export async function llmGenerateObject<T>(
  anon: LlmAnonContext,
  opts: {
    model: GenerateTextOpts["model"];
    schema: z.Schema<T>;
    system?: string;
    prompt?: string;
    messages?: GenerateTextOpts["messages"];
    temperature?: number;
    maxOutputTokens?: number;
    /** Passed through to the SDK: a caller that must answer in time aborts here. */
    abortSignal?: AbortSignal;
    maxRetries?: number;
  },
): Promise<{ object: T; usage?: { inputTokens?: number; outputTokens?: number }; costUsd?: number }> {
  assertLlmSpendUnderCap();
  const map = await resolveMap(anon);
  let usage: { inputTokens?: number; outputTokens?: number } | undefined;
  let costUsd: number | undefined;
  try {
    const call = scrubOpts(opts, map);
    const result = await generateObject(call as never);
    const object: unknown = result.object;
    usage = result.usage as { inputTokens?: number; outputTokens?: number } | undefined;
    costUsd = actualLlmCostUsd(result.providerMetadata);
    return {
      object: (anon.descrubOutput === false ? object : descrubObject(object, map)) as T,
      usage,
      costUsd,
    };
  } finally {
    // See llmGenerateText: recorded even when the call throws.
    const slug = modelSlug(opts.model);
    const billed = logLlmUsage({
      tenantId: anon.tenantId,
      source: anon.source,
      model: slug,
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      costUsd,
      persist: anon.logUsage !== false,
    });
    recordLlmSpend({
      source: anon.source,
      model: slug,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      costUsd: billed,
    });
  }
}

/**
 * Development only: one call through the developer's own Claude Code CLI
 * (lib/dev/claude-cli.ts, which refuses to run in production). The same
 * boundary as the calls above: the prompt and system are scrubbed outbound,
 * the answer descrubbed inbound unless the caller parses it, and one
 * activity_events row is written, at $0 since a subscription bills nothing
 * per call (the CLI's list-price figure is returned as `notionalCostUsd`).
 * Tool results reach this model through an MCP server, which must shape
 * them as lib/plan-agent.ts `shapeToolResult` does.
 */
export async function llmClaudeCli(anon: LlmAnonContext, call: ClaudeCliCall): Promise<ClaudeCliResult> {
  const map = await resolveMap(anon);
  let result: ClaudeCliResult | undefined;
  try {
    result = await runClaudeCli({
      ...call,
      prompt: String(scrub(call.prompt, map)),
      ...(call.system !== undefined ? { system: String(scrub(call.system, map)) } : {}),
    });
    if (anon.descrubOutput === false) return result;
    return { ...result, text: descrub(result.text, map), structured: descrubObject(result.structured, map) };
  } finally {
    logLlmUsage({
      tenantId: anon.tenantId,
      source: anon.source,
      model: `claude-cli/${result?.model ?? call.model ?? "default"}`,
      inputTokens: result?.inputTokens,
      outputTokens: result?.outputTokens,
      costUsd: 0,
    });
  }
}
