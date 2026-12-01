import { llmGenerateText } from './llm.js';
import { getModel, getModelSlug } from '../agent/index.js';
import { scrubPersonWords, type AliasMap } from './pii-scrubber.js';
import { estimateLlmCostUsd } from './activity.js';
import { RunState } from './plan-agent-refs.js';
import { payloadForModel, request, runAgentTool, shapeToolResult, type AgentTools } from './plan-agent.js';
import { env } from './env.js';

/**
 * The suggestions job's agent loop (spec §2.4): the plan agent's shape with
 * its own model tier and caps. The model gets a payload and the base reads,
 * read-only tools sent schema-only (this loop runs them), and ends with one
 * JSON answer read by the caller. Every tool result is scrubbed of names,
 * stripped of uuids, capped and its figures recorded (shapeToolResult). The
 * call sends with an empty alias map: the payload is bare figures and the
 * results are already scrubbed.
 */

export const SUGGESTION_AGENT_LIMITS = {
  maxSteps: 5,
  maxCalls: 12,
  /** Per household run, actual or estimated. */
  costCapUsd: 0.15,
  resultChars: 12_000,
};

/** Sonnet: one tool-using pass over merchants, holdings and accounts. Haiku misses cross-row patterns, Opus costs about 2.5 times as much for no gain here. */
export const SUGGESTION_LEVEL = 'medium' as const;

const NO_ALIASES: AliasMap = { forward: new Map(), reverse: new Map() };
const WRITE_NOW = 'Write the answer now, as one JSON object. No more tools.';
const NO_MORE_CALLS = 'No more tool calls this run. Write the answer now.';

type Messages = NonNullable<Parameters<typeof llmGenerateText>[1]['messages']>;
type Message = Messages[number];

export type ReadResult<T> = { answer: T } | { error: string };

export interface RunSuggestionAgentInput<T> {
  tenantId: string;
  system: string;
  payload: unknown;
  tools: AgentTools;
  /** Reads the answer: a usable one, or why not. `retry` true when the error is worth one more try. */
  read: (text: string, run: RunState) => Promise<ReadResult<T>>;
  aliasMap: AliasMap;
  run?: RunState;
  prefetch?: readonly string[];
  limits?: Partial<typeof SUGGESTION_AGENT_LIMITS>;
  trace?: (messages: Messages) => void;
}

export interface SuggestionAgentResult<T> {
  answer: T | null;
  model: string;
  run: RunState;
}

/** The base reads, run by code, as the first message's second part. */
export async function baseReads(tools: AgentTools, names: readonly string[], run: RunState, aliasMap: AliasMap, maxChars: number): Promise<string | undefined> {
  if (names.length === 0) return undefined;
  const tag = '[suggestions-agent]';
  const done = await Promise.all(names.map(async (name) => [name, shapeToolResult(await runAgentTool(tools, name, {}, run, tag), aliasMap, run, maxChars)] as const));
  return `What these tools returned before you started (call them again only if you need more): ${JSON.stringify(Object.fromEntries(done))}`;
}

export async function runSuggestionAgent<T>(i: RunSuggestionAgentInput<T>): Promise<SuggestionAgentResult<T>> {
  if (env.PLAN_LLM_PROVIDER === 'claude-cli') {
    const { runSuggestionAgentClaudeCli } = await import('./dev/suggestions-agent-claude-cli.js');
    return runSuggestionAgentClaudeCli(i);
  }
  const run = i.run ?? new RunState();
  const limits = { ...SUGGESTION_AGENT_LIMITS, ...i.limits };
  // The first message names rows the household knows (what is waiting, denied, approved): scrubbed as tool results are.
  const payload = payloadForModel(scrubPersonWords(i.payload, i.aliasMap), run);
  const schemaOnly = Object.fromEntries(Object.entries(i.tools).map(([name, t]) => [name, { description: t.description, inputSchema: t.inputSchema }]));
  const tag = '[suggestions-agent]';
  const shape = (result: unknown) => shapeToolResult(result, i.aliasMap, run, limits.resultChars);
  const reads = await baseReads(i.tools, i.prefetch ?? [], run, i.aliasMap, limits.resultChars);
  const turns: Message[] = [];
  let retried = false;
  let forced = false;
  let lastCost = 0;
  let maxSteps = limits.maxSteps;
  const model = getModelSlug(SUGGESTION_LEVEL);

  for (let turn = 0; turn < limits.maxSteps + 6; turn++) {
    const final = forced || run.steps >= maxSteps || run.calls >= limits.maxCalls || run.costUsd + lastCost >= limits.costCapUsd;
    if (final && !forced) {
      turns.push({ role: 'user', content: WRITE_NOW });
      forced = true;
    }
    const messages = request(i.system, payload, turns, reads);
    i.trace?.(messages);
    let r: Awaited<ReturnType<typeof llmGenerateText>>;
    try {
      r = await llmGenerateText(
        { tenantId: i.tenantId, source: 'suggestions', aliasMap: NO_ALIASES, descrubOutput: false },
        { model: getModel(SUGGESTION_LEVEL), messages, tools: schemaOnly as never, toolChoice: final ? ('none' as const) : ('auto' as const), temperature: 0, maxOutputTokens: 4000 },
      );
    } catch (e) {
      console.error(`${tag} call failed for ${i.tenantId}:`, e instanceof Error ? e.message : e);
      return { answer: null, model, run };
    }
    lastCost = r.costUsd ?? estimateLlmCostUsd(model, r.usage?.inputTokens ?? 0, r.usage?.outputTokens ?? 0);
    run.costUsd += lastCost;
    const calls = r.toolCalls ?? [];
    if (calls.length === 0 || final) {
      const result = await i.read(r.text, run);
      if ('answer' in result) {
        console.log(`${tag} steps=${run.steps} calls=${run.calls} cost=$${run.costUsd.toFixed(3)}`);
        return { answer: result.answer, model, run };
      }
      console.warn(`${tag} answer for ${i.tenantId}: ${result.error}`);
      if (retried) return { answer: null, model, run };
      retried = true;
      turns.push({ role: 'assistant', content: r.text }, { role: 'user', content: result.error });
      maxSteps = run.steps + 1;
      continue;
    }
    run.steps++;
    const results = await Promise.all(calls.map(async (tc) => {
      run.calls++;
      if (run.calls > limits.maxCalls) return { error: NO_MORE_CALLS };
      return runAgentTool(i.tools, tc.toolName, (tc as { input?: unknown }).input, run, tag);
    }));
    turns.push(
      {
        role: 'assistant',
        content: [
          ...(r.text ? [{ type: 'text' as const, text: r.text }] : []),
          ...calls.map((tc) => ({ type: 'tool-call' as const, toolCallId: tc.toolCallId, toolName: tc.toolName, input: (tc as { input?: unknown }).input ?? {} })),
        ],
      },
      { role: 'tool', content: calls.map((tc, k) => ({ type: 'tool-result' as const, toolCallId: tc.toolCallId, toolName: tc.toolName, output: { type: 'text' as const, value: JSON.stringify(shape(results[k])) } })) },
    );
  }
  return { answer: null, model, run };
}
