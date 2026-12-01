import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { llmClaudeCli } from '../llm.js';
import { scrubPersonWords } from '../pii-scrubber.js';
import { payloadForModel, runAgentTool, shapeToolResult } from '../plan-agent.js';
import { RunState, collectFigures } from '../plan-agent-refs.js';
import { baseReads, SUGGESTION_AGENT_LIMITS, type RunSuggestionAgentInput, type SuggestionAgentResult } from '../suggestions-agent.js';
import { startToolServer } from './plan-agent-claude-cli.js';
import type { ClaudeCliCall, ClaudeCliResult } from './claude-cli.js';

/**
 * Development only: the suggestions job's agent run by the developer's Claude
 * Code CLI on their subscription (PLAN_LLM_PROVIDER=claude-cli, never in
 * production). For the suggestions eval harness (src/evals/suggestions).
 *
 * Same as production: the payload as the model sees it, the same tools served
 * by an MCP server in this process (sharing the run's refs and figures), the
 * base reads run by code first, every result shaped by `shapeToolResult`, the
 * answer read by the caller's reader, one retry in the same session. The model
 * is Sonnet unless SUGGESTIONS_CLI_MODEL says otherwise.
 */

const SERVER = 'sugg';
const NO_MORE_CALLS = 'No more tool calls this run. Write the answer now.';
const CLI_NOTE = `The tools are served as mcp__${SERVER}__<name>: merchant_categories is mcp__${SERVER}__merchant_categories. Give your final answer as the structured output: the one JSON object.`;

export interface SuggestionCliTranscript {
  tenantId: string;
  model: string;
  toolCalls: Array<{ name: string; input: unknown; ms: number; resultChars: number; error: string | null }>;
  attempts: Array<{ attempt: number; ms: number; numTurns: number; notionalCostUsd: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; readError: string | null; answerText: string }>;
  error: string | null;
  totalMs: number;
  /** The first message's size, for the cost estimate. */
  firstMessageChars: number;
}

let recorder: ((t: SuggestionCliTranscript, run: RunState) => void) | null = null;
export function onSuggestionAgentTranscript(fn: ((t: SuggestionCliTranscript, run: RunState) => void) | null): void {
  recorder = fn;
}

export const SUGGESTION_ANSWER_SCHEMA = z.object({
  suggestions: z.array(z.object({
    entity: z.string(),
    field: z.string(),
    ref: z.string().optional(),
    filter: z.object({ merchant: z.string().optional(), category: z.string().optional(), account: z.string().optional() }).optional(),
    count: z.number().int().optional(),
    value: z.unknown(),
    reason: z.string(),
    evidence: z.array(z.string()).optional(),
    confidence: z.number().optional(),
    rule: z.boolean().optional(),
  })),
});

export const cliSuggestionModel = () => process.env.SUGGESTIONS_CLI_MODEL || 'sonnet';

export async function runSuggestionAgentClaudeCli<T>(i: RunSuggestionAgentInput<T>): Promise<SuggestionAgentResult<T>> {
  const started = Date.now();
  const run = i.run ?? new RunState();
  const limits = { ...SUGGESTION_AGENT_LIMITS, ...i.limits };
  const payload = payloadForModel(scrubPersonWords(i.payload, i.aliasMap), run);
  collectFigures(payload, run.figures);
  const tag = '[suggestions-agent-cli]';
  const model = cliSuggestionModel();
  const reads = await baseReads(i.tools, i.prefetch ?? [], run, i.aliasMap, limits.resultChars);
  const prompt = [JSON.stringify(payload), reads].filter(Boolean).join('\n\n');
  const transcript: SuggestionCliTranscript = { tenantId: i.tenantId, model, toolCalls: [], attempts: [], error: null, totalMs: 0, firstMessageChars: prompt.length + i.system.length };
  const server = await startToolServer(i.tools, async (name, input) => {
    const t0 = Date.now();
    run.calls++;
    const raw = run.calls > limits.maxCalls ? { error: NO_MORE_CALLS } : await runAgentTool(i.tools, name, input, run, tag);
    const sent = shapeToolResult(raw, i.aliasMap, run, limits.resultChars);
    const error = raw && typeof raw === 'object' && 'error' in raw ? String((raw as { error: unknown }).error) : null;
    transcript.toolCalls.push({ name, input, ms: Date.now() - t0, resultChars: JSON.stringify(sent).length, error });
    return sent;
  });
  const { $schema: _drop, ...jsonSchema } = z.toJSONSchema(SUGGESTION_ANSWER_SCHEMA, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  const common: Omit<ClaudeCliCall, 'prompt'> = {
    model,
    system: `${i.system}\n\n${CLI_NOTE}`,
    jsonSchema,
    mcpConfig: { mcpServers: { [SERVER]: { type: 'http', url: server.url } } },
    allowedTools: Object.keys(i.tools).map((n) => `mcp__${SERVER}__${n}`),
  };
  const anon = { tenantId: i.tenantId, source: 'suggestions' as const, aliasMap: { forward: new Map<string, string>(), reverse: new Map<string, string>() }, descrubOutput: false };
  try {
    let res: ClaudeCliResult = await llmClaudeCli(anon, { ...common, prompt, sessionId: randomUUID() });
    for (let attempt = 1; ; attempt++) {
      run.steps += res.numTurns;
      const read = await i.read(res.text, run);
      transcript.attempts.push({
        attempt, ms: res.durationMs, numTurns: res.numTurns, notionalCostUsd: res.notionalCostUsd, inputTokens: res.inputTokens,
        outputTokens: res.outputTokens, cacheReadTokens: res.cacheReadTokens, readError: 'error' in read ? read.error : null, answerText: res.text,
      });
      transcript.model = res.model;
      if ('answer' in read) return { answer: read.answer, model: `claude-cli/${res.model}`, run };
      if (attempt === 2) return { answer: null, model: `claude-cli/${res.model}`, run };
      res = await llmClaudeCli(anon, { ...common, prompt: read.error, resume: res.sessionId });
    }
  } catch (e) {
    transcript.error = e instanceof Error ? e.message : String(e);
    console.error(`${tag} call failed for ${i.tenantId}:`, transcript.error);
    return { answer: null, model: `claude-cli/${model}`, run };
  } finally {
    await server.close();
    transcript.totalMs = Date.now() - started;
    recorder?.(transcript, run);
  }
}
