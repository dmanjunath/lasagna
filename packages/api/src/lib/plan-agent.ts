import type { z } from 'zod';
import { llmGenerateText } from './llm.js';
import { getModel, getModelSlug } from '../agent/index.js';
import { scrubPersonWords, type AliasMap } from './pii-scrubber.js';
import { estimateLlmCostUsd, type LlmSource } from './activity.js';
import { RunState, capResult, collectFigures, stripUuids } from './plan-agent-refs.js';
import { env } from './env.js';

/**
 * The plan writer as a tool-using agent (spec §2.2). The model gets the same
 * payload the one-shot writer sends as its first message, plus read-only tools
 * to look deeper, and ends with the same JSON answer, read by the caller's
 * reader (the v3 check). This loop runs the tools itself: they reach the model
 * schema-only, so the SDK never runs them (chat passes `execute` and so runs
 * every tool twice, spec §2.1).
 *
 * Every tool result is scrubbed of names (scrubPersonWords, so a date or an
 * amount whose digits match an account mask stays), stripped of any uuid,
 * capped in size, and its figures are added to the run's, which the reader's
 * figure gate accepts. The call itself sends with an empty alias map: the
 * payload is bare figures (financial-plan-writer.ts says why scrubbing it can
 * corrupt it) and the results are already scrubbed.
 */

export const AGENT_LIMITS = {
  /** Tool steps before the answer is asked for (decision 9: 4 if caching fails). */
  maxSteps: 6,
  /** Tool calls in one write. */
  maxCalls: 16,
  /** Spend in one write, actual or estimated. */
  costCapUsd: 0.6,
  /** About 2,500 tokens of JSON per result. */
  resultChars: 10_000,
};

const LEVEL = 'frontier' as const;
const CACHE = { openrouter: { cacheControl: { type: 'ephemeral' } } } as const;
const NO_ALIASES: AliasMap = { forward: new Map(), reverse: new Map() };
const WRITE_NOW = 'Write the answer now, as one JSON object. No more tools.';
const NO_MORE_CALLS = 'No more tool calls this write. Write the answer now.';

export interface AgentTool {
  description: string;
  inputSchema: z.ZodTypeAny;
  /** Reads only. Issues refs for the rows it returns through `run`. */
  execute: (input: any, run: RunState) => Promise<unknown>;
}
export type AgentTools = Record<string, AgentTool>;

type Messages = NonNullable<Parameters<typeof llmGenerateText>[1]['messages']>;
type Message = Messages[number];

export interface RunPlanAgentInput<T> {
  tenantId: string;
  source: LlmSource;
  system: string;
  payload: unknown;
  tools: AgentTools;
  read: (text: string, run: RunState) => { answer: T } | { error: string } | Promise<{ answer: T } | { error: string }>;
  /** The tenant's names, for scrubbing tool results. */
  aliasMap: AliasMap;
  /** Pass one to share refs with the tools built before the run. */
  run?: RunState;
  limits?: Partial<typeof AGENT_LIMITS>;
  /** Tools code runs before the first step, their results sent in the first message (the data every plan checks), so the model never writes without them. */
  prefetch?: readonly string[];
  /** Sees each request's messages before it is sent (a live check that no uuid leaves). */
  trace?: (messages: Messages) => void;
}

/**
 * The messages one call sends: the cached system and payload, then the turns,
 * with the newest tool result as the third cache breakpoint. On that result
 * only: a mark on the tool message is copied onto every result in it, and
 * Anthropic takes at most 4 marks a request (live run L3 sent 6 and was refused).
 */
export function request(system: string, payload: unknown, turns: Message[], baseReads?: string): Messages {
  const lastTool = turns.map((m) => m.role).lastIndexOf('tool');
  const marked = (m: Message): Message => {
    const parts = m.content as Array<Record<string, unknown>>;
    return { ...m, content: parts.map((p, k) => (k === parts.length - 1 ? { ...p, providerOptions: CACHE } : p)) } as Message;
  };
  return [
    { role: 'system', content: system, providerOptions: CACHE },
    { role: 'user', content: [{ type: 'text', text: JSON.stringify(payload) }, ...(baseReads ? [{ type: 'text' as const, text: baseReads }] : [])], providerOptions: CACHE },
    ...turns.map((m, i) => (i === lastTool ? marked(m) : m)),
  ];
}

const GOAL_KEY = /goal:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const GOAL_REF_KEY = /goal:(g\d+)\b/g;
const DEBT_KEY = /debt:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const DEBT_REF_KEY = /debt:(a\d+)\b/g;

/** The payload as the model sees it: a goal's purpose key `goal:<id>` as `goal:<ref>` (the ref get_goals gives it), and no other uuid. */
export function payloadForModel(payload: unknown, run: RunState): unknown {
  const text = JSON.stringify(payload)
    .replace(GOAL_KEY, (_m, id: string) => `goal:${run.ref('goal', id)}`)
    .replace(DEBT_KEY, (_m, id: string) => `debt:${run.ref('account', id)}`);
  return stripUuids(JSON.parse(text) as unknown);
}

/** The model's answer text with each `goal:<ref>` back to the key code checks it against. A ref never issued stays, and fails the check. */
export function answerFromModel(text: string, run: RunState): string {
  return text
    .replace(GOAL_REF_KEY, (m, ref: string) => {
      const id = run.resolveAs(ref, ['goal']);
      return id ? `goal:${id}` : m;
    })
    .replace(DEBT_REF_KEY, (m, ref: string) => {
      const id = run.resolveAs(ref, ['account']);
      return id ? `debt:${id}` : m;
    });
}

/** One shared shaping for every tool result the model sees: scrubbed of names, no uuid, capped, its figures recorded in the run. */
export function shapeToolResult(result: unknown, aliasMap: AliasMap, run: RunState, maxChars: number = AGENT_LIMITS.resultChars): unknown {
  const sent = capResult(stripUuids(scrubPersonWords(result, aliasMap)), maxChars);
  collectFigures(sent, run.figures);
  return sent;
}

/** One tool call: its input checked against the tool's schema, a failure returned to the model as an error. */
export async function runAgentTool(tools: AgentTools, name: string, rawInput: unknown, run: RunState, tag: string): Promise<unknown> {
  const t = tools[name];
  if (!t) return { error: `There is no tool named ${name}.` };
  const input = t.inputSchema.safeParse(rawInput ?? {});
  if (!input.success) return { error: `The input did not match: ${input.error.issues[0]?.message ?? 'invalid'}.` };
  try {
    return await t.execute(input.data, run);
  } catch (e) {
    console.warn(`${tag} tool ${name} failed:`, e instanceof Error ? e.message : e);
    return { error: e instanceof Error ? e.message : 'The tool failed.' };
  }
}

export async function runPlanAgent<T>(i: RunPlanAgentInput<T>): Promise<{ answer: T; model: string; run: RunState } | null> {
  // Development only (env.ts refuses it in production): the same tools, refs, scrubbing and checks, run by the developer's Claude Code CLI.
  if (env.PLAN_LLM_PROVIDER === 'claude-cli') {
    const { runPlanAgentClaudeCli } = await import('./dev/plan-agent-claude-cli.js');
    return runPlanAgentClaudeCli(i);
  }
  const run = i.run ?? new RunState();
  const payload = payloadForModel(i.payload, run);
  const limits = { ...AGENT_LIMITS, ...i.limits };
  const schemaOnly = Object.fromEntries(Object.entries(i.tools).map(([name, t]) => [name, { description: t.description, inputSchema: t.inputSchema }]));
  const turns: Message[] = [];
  let maxSteps = limits.maxSteps;
  let retried = false;
  let forced = false;
  let lastCost = 0;
  const tag = `[plan-agent ${i.source}]`;
  const shape = (result: unknown) => shapeToolResult(result, i.aliasMap, run, limits.resultChars);
  const runTool = (name: string, rawInput: unknown) => runAgentTool(i.tools, name, rawInput, run, tag);
  // The base reads, run by code (a model may skip a tool it is told to call: live runs L1 and the owner's).
  const prefetched = await Promise.all((i.prefetch ?? []).map(async (name) => [name, shape(await runTool(name, {}))] as const));
  const baseReads = prefetched.length > 0
    ? `What these tools returned before you started (call them again only if you need more): ${JSON.stringify(Object.fromEntries(prefetched))}`
    : undefined;

  // Bounded twice over: each turn either runs a step (capped), or reads an answer (one retry).
  for (let turn = 0; turn < limits.maxSteps + 6; turn++) {
    // The cap is a ceiling: tools stop once one more call like the last would pass it, leaving room for the answer.
    const final = forced || run.steps >= maxSteps || run.calls >= limits.maxCalls || run.costUsd + lastCost >= limits.costCapUsd;
    if (final && !forced) {
      turns.push({ role: 'user', content: WRITE_NOW });
      forced = true;
    }
    let r: Awaited<ReturnType<typeof llmGenerateText>>;
    const messages = request(i.system, payload, turns, baseReads);
    i.trace?.(messages);
    try {
      r = await llmGenerateText(
        { tenantId: i.tenantId, source: i.source, aliasMap: NO_ALIASES, descrubOutput: false },
        {
          model: getModel(LEVEL),
          messages,
          // The final call keeps the tools with choice "none": a transcript with tool calls and no tools is refused by Anthropic.
          tools: schemaOnly as never,
          toolChoice: final ? ('none' as const) : ('auto' as const),
          temperature: 0,
          // A summary, up to 5 phases, 8 steps and 5 notes.
          maxOutputTokens: 8000,
        },
      );
    } catch (e) {
      console.error(`${tag} call failed for ${i.tenantId}:`, e instanceof Error ? e.message : e);
      return null;
    }
    lastCost = r.costUsd ?? estimateLlmCostUsd(getModelSlug(LEVEL), r.usage?.inputTokens ?? 0, r.usage?.outputTokens ?? 0);
    run.costUsd += lastCost;
    const usage = r.usage as { inputTokenDetails?: { cacheReadTokens?: number }; cachedInputTokens?: number } | undefined;
    run.cachedInputTokens += usage?.inputTokenDetails?.cacheReadTokens ?? usage?.cachedInputTokens ?? 0;

    const calls = r.toolCalls ?? [];
    if (calls.length === 0 || final) {
      const result = await i.read(answerFromModel(r.text, run), run);
      if ('answer' in result) {
        console.log(`${tag} steps=${run.steps} calls=${run.calls} cost=$${run.costUsd.toFixed(3)} cachedIn=${run.cachedInputTokens}`);
        return { answer: result.answer, model: getModelSlug(LEVEL), run };
      }
      console.warn(`${tag} answer for ${i.tenantId} failed the check: ${result.error}`);
      if (retried) return null;
      retried = true;
      turns.push(
        { role: 'assistant', content: r.text },
        { role: 'user', content: `That answer cannot be used. ${result.error} Answer again with the whole plan as one JSON object, every piece of text at most 4 sentences.` },
      );
      // The retry may look again, for at most 2 more steps.
      maxSteps = run.steps + 2;
      continue;
    }

    run.steps++;
    console.log(`${tag} step ${run.steps}: ${calls.map((tc) => `${tc.toolName}(${JSON.stringify((tc as { input?: unknown }).input ?? {})})`).join(' ')}`);
    const results = await Promise.all(
      calls.map(async (tc) => {
        run.calls++;
        if (run.calls > limits.maxCalls) return { error: NO_MORE_CALLS };
        return runTool(tc.toolName, (tc as { input?: unknown }).input);
      }),
    );
    const parts = calls.map((tc, k) => ({
      type: 'tool-result' as const, toolCallId: tc.toolCallId, toolName: tc.toolName, output: { type: 'text' as const, value: JSON.stringify(shape(results[k])) },
    }));
    turns.push(
      {
        role: 'assistant',
        content: [
          ...(r.text ? [{ type: 'text' as const, text: r.text }] : []),
          // `input`, never `args` (AI SDK v6, see routes/chat.ts).
          ...calls.map((tc) => ({ type: 'tool-call' as const, toolCallId: tc.toolCallId, toolName: tc.toolName, input: (tc as { input?: unknown }).input ?? {} })),
        ],
      },
      { role: 'tool', content: parts },
    );
  }
  return null;
}
