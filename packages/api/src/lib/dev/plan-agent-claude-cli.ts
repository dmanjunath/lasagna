import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { llmClaudeCli } from '../llm.js';
import { cliModel } from './claude-cli.js';
import { AGENT_LIMITS, answerFromModel, payloadForModel, runAgentTool, shapeToolResult, type AgentTools, type RunPlanAgentInput } from '../plan-agent.js';
import { RunState, collectFigures } from '../plan-agent-refs.js';
import { planAnswerSchemaV3 } from '../financial-plan.js';
import { scenarioAnswerSchema } from '../scenario-prompt.js';
import type { ClaudeCliCall, ClaudeCliResult } from './claude-cli.js';

/**
 * Development only: lib/plan-agent.ts `runPlanAgent` run by the developer's
 * Claude Code CLI on their subscription (env PLAN_LLM_PROVIDER=claude-cli,
 * which env.ts never reports in production). For the plan eval harness
 * (src/evals/plan-writer) and local iteration.
 *
 * Same as production: the payload as the model sees it (`payloadForModel`),
 * the same tools, the base reads run by code first, every tool result shaped
 * by `shapeToolResult` (names scrubbed, no uuid, capped, figures recorded in
 * the run), the answer read by the caller's own reader (the v3 checks), and
 * one retry with the check's message, in the same session.
 *
 * Different from production: the CLI runs its own tool loop, so the tools are
 * served to it by an MCP server on 127.0.0.1 in this process (so they share
 * the run's refs and figures). The final answer comes through the CLI's
 * structured output (--json-schema) instead of free text. The step cap is the
 * CLI's own, only the call cap (16) is enforced here. Prompt caching is the
 * CLI's.
 */

const SERVER = 'plan';
const NO_MORE_CALLS = 'No more tool calls this write. Write the answer now.';
const CLI_NOTE = `The tools are served as ${'mcp__' + SERVER + '__'}<name>: list_categories is ${'mcp__' + SERVER + '__'}list_categories. Give your final answer as the structured output: the one JSON object.`;

export interface CliToolCall {
  name: string;
  input: unknown;
  ms: number;
  resultChars: number;
  error: string | null;
}

export interface CliAttempt {
  attempt: number;
  ms: number;
  numTurns: number;
  notionalCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  /** The check's message when the answer failed it. */
  checkError: string | null;
  answerText: string;
}

/** One write, as the eval harness records it. */
export interface CliTranscript {
  source: string;
  tenantId: string;
  model: string;
  prefetch: string[];
  toolCalls: CliToolCall[];
  attempts: CliAttempt[];
  outcome: 'passed-first' | 'passed-retry' | 'failed-check' | 'error';
  error: string | null;
  totalMs: number;
  /** Every figure the tools returned (the grounding a dollar figure may come from). */
  figures: number[];
  /** The CLI asked the MCP server for its tools (false: the model never saw them). */
  toolsListed: boolean;
  /** Every number in the payload as sent (with the tool figures, what a suggestion's reason may state). */
  payloadFigures: number[];
}

/** The listener gets the transcript and the run itself (its refs, so a harness can re-read the answer's suggestions). */
export type TranscriptListener = (t: CliTranscript, run: RunState) => void;
let recorder: TranscriptListener | null = null;

/** The harness listens here for each write's transcript. Null stops it. */
export function onPlanAgentTranscript(fn: TranscriptListener | null): void {
  recorder = fn;
}

/** A tool's input as JSON Schema, for tools/list. */
export function toolJsonSchema(schema: unknown): Record<string, unknown> {
  try {
    const { $schema: _drop, ...rest } = z.toJSONSchema(schema as z.ZodType, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    return rest.type === 'object' ? rest : { type: 'object', properties: {} };
  } catch {
    return { type: 'object', properties: {} };
  }
}

/** The answer's JSON Schema: the writer's v3 shape plus the agent's observations. */
export function answerJsonSchema(scenario: boolean): Record<string, unknown> {
  const observation = z.object({ type: z.string(), text: z.string(), refs: z.array(z.string()).optional() });
  const base = scenario ? scenarioAnswerSchema : planAnswerSchemaV3;
  const schema = base.extend({ observations: z.array(observation).optional() });
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  return rest;
}

type RpcMessage = { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown> };

/** A minimal MCP server (streamable HTTP, JSON responses) for these tools on 127.0.0.1. */
export async function startToolServer(
  tools: AgentTools,
  call: (name: string, input: unknown) => Promise<unknown>,
  onList?: () => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const list = Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: toolJsonSchema(t.inputSchema) }));
  const answer = async (msg: RpcMessage): Promise<Record<string, unknown> | null> => {
    if (msg.id === undefined) return null;
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize':
        return ok({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'lasagna-plan-writer', version: '1' } });
      case 'ping':
        return ok({});
      case 'tools/list':
        onList?.();
        return ok({ tools: list });
      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        const result = await call(name, msg.params?.arguments ?? {});
        const isError = !!result && typeof result === 'object' && 'error' in (result as object);
        return ok({ content: [{ type: 'text', text: JSON.stringify(result) }], isError });
      }
      default:
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  };
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += String(chunk);
    try {
      const parsed = JSON.parse(body) as RpcMessage | RpcMessage[];
      const replies = (await Promise.all((Array.isArray(parsed) ? parsed : [parsed]).map(answer))).filter((r) => r !== null);
      if (replies.length === 0) {
        res.writeHead(202).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(Array.isArray(parsed) ? replies : replies[0]));
    } catch (e) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: e instanceof Error ? e.message : 'parse error' } }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export async function runPlanAgentClaudeCli<T>(i: RunPlanAgentInput<T>): Promise<{ answer: T; model: string; run: RunState } | null> {
  const started = Date.now();
  const run = i.run ?? new RunState();
  const payload = payloadForModel(i.payload, run);
  const payloadFigures = new Set<number>();
  collectFigures(payload, payloadFigures);
  const limits = { ...AGENT_LIMITS, ...i.limits };
  const tag = `[plan-agent-cli ${i.source}]`;
  const transcript: CliTranscript = {
    source: i.source, tenantId: i.tenantId, model: cliModel(), prefetch: [...(i.prefetch ?? [])],
    toolCalls: [], attempts: [], outcome: 'error', error: null, totalMs: 0, figures: [], toolsListed: false, payloadFigures: [],
  };
  const shape = (result: unknown) => shapeToolResult(result, i.aliasMap, run, limits.resultChars);
  const prefetched = await Promise.all((i.prefetch ?? []).map(async (name) => [name, shape(await runAgentTool(i.tools, name, {}, run, tag))] as const));
  const baseReads = prefetched.length > 0
    ? `What these tools returned before you started (call them again only if you need more): ${JSON.stringify(Object.fromEntries(prefetched))}`
    : undefined;

  const server = await startToolServer(i.tools, async (name, input) => {
    const t0 = Date.now();
    run.calls++;
    const raw = run.calls > limits.maxCalls ? { error: NO_MORE_CALLS } : await runAgentTool(i.tools, name, input, run, tag);
    const sent = shape(raw);
    const error = raw && typeof raw === 'object' && 'error' in raw ? String((raw as { error: unknown }).error) : null;
    transcript.toolCalls.push({ name, input, ms: Date.now() - t0, resultChars: JSON.stringify(sent).length, error });
    return sent;
  }, () => (transcript.toolsListed = true));
  const common: Omit<ClaudeCliCall, 'prompt'> = {
    model: cliModel(),
    system: `${i.system}\n\n${CLI_NOTE}`,
    jsonSchema: answerJsonSchema('get_financial_scenario' in i.tools),
    mcpConfig: { mcpServers: { [SERVER]: { type: 'http', url: server.url } } },
    allowedTools: Object.keys(i.tools).map((n) => `mcp__${SERVER}__${n}`),
  };
  // The same empty alias map as production: the payload is bare figures and the results are already scrubbed.
  const anon = { tenantId: i.tenantId, source: i.source, aliasMap: { forward: new Map<string, string>(), reverse: new Map<string, string>() }, descrubOutput: false };
  try {
    let res: ClaudeCliResult = await llmClaudeCli(anon, { ...common, prompt: [JSON.stringify(payload), baseReads].filter(Boolean).join('\n\n'), sessionId: randomUUID() });
    for (let attempt = 1; ; attempt++) {
      run.steps += res.numTurns;
      const read = await i.read(answerFromModel(res.text, run), run);
      const checkError = 'error' in read ? read.error : null;
      transcript.attempts.push({
        attempt, ms: res.durationMs, numTurns: res.numTurns, notionalCostUsd: res.notionalCostUsd,
        inputTokens: res.inputTokens, outputTokens: res.outputTokens, checkError, answerText: res.text,
      });
      transcript.model = res.model;
      if ('answer' in read) {
        transcript.outcome = attempt === 1 ? 'passed-first' : 'passed-retry';
        console.log(`${tag} turns=${run.steps} calls=${run.calls} attempts=${attempt}`);
        return { answer: read.answer, model: `claude-cli/${res.model}`, run };
      }
      console.warn(`${tag} answer for ${i.tenantId} failed the check: ${read.error}`);
      if (attempt === 2) {
        transcript.outcome = 'failed-check';
        return null;
      }
      res = await llmClaudeCli(anon, {
        ...common,
        prompt: `That answer cannot be used. ${read.error} Answer again with the whole plan as one JSON object, every piece of text at most 4 sentences.`,
        resume: res.sessionId,
      });
    }
  } catch (e) {
    transcript.error = e instanceof Error ? e.message : String(e);
    console.error(`${tag} call failed for ${i.tenantId}:`, transcript.error);
    return null;
  } finally {
    await server.close();
    transcript.totalMs = Date.now() - started;
    transcript.figures = [...run.figures];
    transcript.payloadFigures = [...payloadFigures];
    recorder?.(transcript, run);
  }
}
