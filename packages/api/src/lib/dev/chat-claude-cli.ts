import { z } from 'zod';
import { llmClaudeCli } from '../llm.js';
import { descrub, scrub, type AliasMap } from '../pii-scrubber.js';
import { chatToolResultText } from '../chat-context.js';
import { startToolServer } from './plan-agent-claude-cli.js';
import type { AgentTools } from '../plan-agent.js';

/**
 * Development only: one chat turn (routes/chat.ts) run by the developer's
 * Claude Code CLI on their subscription, for the chat eval harness
 * (src/evals/chat). Never reached in production (lib/dev/claude-cli.ts refuses it).
 *
 * Same as production: the caller passes the system prompt, the tools from
 * createAgentTools and the messages chat builds (prior turns as text, the
 * context prefix on the newest one). Every tool's input is read by its own
 * schema, as the SDK does, and every result reaches the model as chat sends it
 * (chatToolResultText: scrubbed with the tenant's aliases). The prompt and
 * system are scrubbed the same way, and the answer descrubbed with the same map.
 *
 * Different from production, because the CLI is not the AI SDK:
 * - one `claude -p` call per turn, so the prior turns are written into the one
 *   user message as a transcript instead of separate user/assistant messages
 * - the tools are served by an MCP server on 127.0.0.1 in this process and
 *   named mcp__chat__<name>, which a note added to the system prompt explains
 * - the CLI runs its own tool loop: production's 5-round cap, its forced
 *   synthesis and its one continuation are not reproduced (the turn count is
 *   recorded so the report can flag a turn production would have cut short)
 * - no web search (production enables OpenRouter's web plugin), no output cap,
 *   and the model is the CLI's (sonnet or opus), not the OpenRouter slug.
 */

const SERVER = 'chat';
const CLI_NOTE = `The tools are served as ${'mcp__' + SERVER + '__'}<name>: get_debts is ${'mcp__' + SERVER + '__'}get_debts.`;
export const WRITE_TOOLS = ['update_plan_content', 'create_plan'] as const;

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatTurnInput {
  tenantId: string;
  aliasMap: AliasMap;
  /** createAgentTools's result. */
  tools: Record<string, unknown>;
  system: string;
  /** As chat builds them: the prior turns' text, the newest user message with the context prefix. */
  messages: ChatMessage[];
  model: string;
  timeoutMs?: number;
}

export interface ChatToolCall {
  name: string;
  input: unknown;
  ms: number;
  error: string | null;
  /** The result as the model got it (scrubbed JSON). */
  sent: string;
}

export interface ChatTurnTranscript {
  model: string;
  toolsListed: boolean;
  toolCalls: ChatToolCall[];
  /** The system prompt and the prompt exactly as sent (scrubbed). */
  system: string;
  prompt: string;
  /** The model's answer before descrub (alias form), and as the user reads it. */
  rawText: string;
  text: string;
  numTurns: number;
  durationMs: number;
  totalMs: number;
  notionalCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  error: string | null;
}

type ChatTool = { description?: string; inputSchema?: z.ZodTypeAny; parameters?: z.ZodTypeAny; execute?: (input: unknown) => Promise<unknown> };

/** The conversation as one CLI prompt: the newest message alone, or after the earlier turns as a transcript. */
export function renderChatPrompt(messages: readonly ChatMessage[]): string {
  const last = messages[messages.length - 1];
  if (!last) throw new Error('No message to answer.');
  if (messages.length === 1) return last.content;
  const earlier = messages.slice(0, -1).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n\n');
  return `The conversation so far (your earlier replies are marked Assistant):\n\n${earlier}\n\nThe user's new message:\n${last.content}`;
}

/** One chat turn through the CLI. Never throws: a failed call comes back with `error` set. */
export async function runChatTurnClaudeCli(i: ChatTurnInput): Promise<ChatTurnTranscript> {
  const started = Date.now();
  const tools = i.tools as Record<string, ChatTool>;
  const schemaOf = (t: ChatTool) => t.inputSchema ?? t.parameters ?? z.object({});
  const listed: AgentTools = Object.fromEntries(
    Object.entries(tools).map(([name, t]) => [name, { description: t.description ?? '', inputSchema: schemaOf(t), execute: async () => null }]),
  );
  const system = String(scrub(`${i.system}\n\n${CLI_NOTE}`, i.aliasMap));
  const prompt = String(scrub(renderChatPrompt(i.messages), i.aliasMap));
  const t: ChatTurnTranscript = {
    model: i.model, toolsListed: false, toolCalls: [], system, prompt, rawText: '', text: '',
    numTurns: 0, durationMs: 0, totalMs: 0, notionalCostUsd: 0, inputTokens: 0, outputTokens: 0, error: null,
  };

  const server = await startToolServer(listed, async (name, rawInput) => {
    const t0 = Date.now();
    const tool = tools[name];
    let sent: string;
    let error: string | null = null;
    if (!tool?.execute) {
      error = `There is no tool named ${name}.`;
      sent = JSON.stringify({ error });
    } else {
      const input = schemaOf(tool).safeParse(rawInput ?? {});
      if (!input.success) {
        error = `The input did not match: ${input.error.issues[0]?.message ?? 'invalid'}.`;
        sent = JSON.stringify({ error });
      } else {
        try {
          const result = await tool.execute(input.data);
          if (result && typeof result === 'object' && 'error' in result) error = String((result as { error: unknown }).error);
          sent = chatToolResultText(result, i.aliasMap);
        } catch (e) {
          // As chat.ts: the error message goes back to the model as is.
          error = e instanceof Error ? e.message : String(e);
          sent = JSON.stringify({ error });
        }
      }
    }
    t.toolCalls.push({ name, input: rawInput, ms: Date.now() - t0, error, sent });
    // The MCP server sends JSON.stringify(result): hand it the parsed shape so the text is chat's own.
    return JSON.parse(sent) as unknown;
  }, () => (t.toolsListed = true));

  try {
    const res = await llmClaudeCli(
      // descrubOutput false: the raw answer is kept for the PII check, then descrubbed here with the same map chat uses.
      { tenantId: i.tenantId, source: 'chat', aliasMap: i.aliasMap, descrubOutput: false },
      {
        model: i.model,
        system,
        prompt,
        mcpConfig: { mcpServers: { [SERVER]: { type: 'http', url: server.url } } },
        allowedTools: Object.keys(tools).map((n) => `mcp__${SERVER}__${n}`),
        timeoutMs: i.timeoutMs ?? 10 * 60 * 1000,
      },
    );
    t.rawText = res.text;
    t.text = descrub(res.text, i.aliasMap);
    t.model = res.model;
    t.numTurns = res.numTurns;
    t.durationMs = res.durationMs;
    t.notionalCostUsd = res.notionalCostUsd;
    t.inputTokens = res.inputTokens;
    t.outputTokens = res.outputTokens;
    if (!t.text.trim()) t.error = 'The model returned no text';
  } catch (e) {
    t.error = e instanceof Error ? e.message : String(e);
  } finally {
    await server.close();
    t.totalMs = Date.now() - started;
  }
  return t;
}
