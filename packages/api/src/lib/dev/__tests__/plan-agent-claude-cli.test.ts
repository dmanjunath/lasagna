import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';

// No usage row is written to a database from a unit test.
vi.mock('../../activity.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../activity.js')>()), logLlmUsage: vi.fn(() => 0) }));

import { setClaudeCliSpawner, runClaudeCli, buildArgs, type ClaudeCliSpawner } from '../claude-cli.js';
import { onPlanAgentTranscript, runPlanAgentClaudeCli, answerJsonSchema, type CliTranscript } from '../plan-agent-claude-cli.js';
import { runPlanAgent, type AgentTools } from '../../plan-agent.js';
import { env } from '../../env.js';
import { logLlmUsage } from '../../activity.js';

const ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';
const GOAL_ID = '00000000-0000-0000-0000-000000000002';
const ALIASES = { forward: new Map([['Jordan Rivera', 'Person A']]), reverse: new Map([['Person A', 'Jordan Rivera']]) };

const tools: AgentTools = {
  list_categories: { description: 'Categories.', inputSchema: z.object({}), execute: async () => ({ categories: [{ name: 'Rental expenses', typical: 1310 }] }) },
  get_secret: {
    description: 'An account by kind.',
    inputSchema: z.object({ which: z.string() }),
    execute: async (input: { which: string }, run) => ({ ref: run.ref('account', ACCOUNT_ID), which: input.which, owner: 'Jordan Rivera', id: ACCOUNT_ID, balance: 4242 }),
  },
};

const result = (over: Record<string, unknown>) => ({
  code: 0,
  stderr: '',
  stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-1', num_turns: 3, duration_ms: 12, total_cost_usd: 0.42, usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 20 }, modelUsage: { 'claude-test-model': {} }, ...over }),
});

/** A fake `claude -p`: on the first call it uses the MCP server the way the CLI does, then answers. */
function fakeCli(answers: unknown[], seen: Array<{ args: string[]; stdin: string; env: NodeJS.ProcessEnv; mcp: unknown[] }>): ClaudeCliSpawner {
  return async (_bin, args, opts) => {
    const call = { args, stdin: opts.stdin, env: opts.env, mcp: [] as unknown[] };
    seen.push(call);
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]!) as { mcpServers: { plan: { url: string } } };
    const rpc = async (method: string, params: unknown, id: number | undefined = 1) => {
      const r = await fetch(config.mcpServers.plan.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', ...(id !== undefined ? { id } : {}), method, params }) });
      return r.status === 202 ? null : ((await r.json()) as { result?: unknown });
    };
    if (seen.length === 1) {
      call.mcp.push(await rpc('initialize', { protocolVersion: '2025-11-25' }));
      call.mcp.push(await rpc('notifications/initialized', {}, undefined));
      call.mcp.push(await rpc('tools/list', {}));
      call.mcp.push(await rpc('tools/call', { name: 'get_secret', arguments: { which: 'card' } }));
      call.mcp.push(await rpc('tools/call', { name: 'get_secret', arguments: {} }));
    }
    return result({ structured_output: answers[seen.length - 1] });
  };
}

describe('the claude-cli plan agent provider (mocked CLI)', () => {
  let transcript: CliTranscript | null = null;
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = 'must-not-reach-the-cli';
    onPlanAgentTranscript((t) => (transcript = t));
  });
  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.PLAN_LLM_PROVIDER;
    delete process.env.K_SERVICE;
    setClaudeCliSpawner(null);
    onPlanAgentTranscript(null);
    transcript = null;
  });

  it('serves the tools over MCP, shapes their results, reads the answer with the caller\'s check, and retries once in the same session', async () => {
    const seen: Parameters<typeof fakeCli>[1] = [];
    setClaudeCliSpawner(fakeCli([{ summary: 'first' }, { summary: `second goal:g1` }], seen));
    const read = vi.fn(async (text: string) =>
      read.mock.calls.length === 1 ? { error: 'Phase 1 puts nothing toward high-interest-debt.' } : { answer: JSON.parse(text) as { summary: string } },
    );
    const out = await runPlanAgentClaudeCli({
      tenantId: 't', source: 'financial-plan', system: 'You write plans.', payload: { goals: [{ key: `goal:${GOAL_ID}` }], note: `id ${ACCOUNT_ID}` },
      tools, read, aliasMap: ALIASES, prefetch: ['list_categories'],
    });

    // The answer passed the second time, with the goal ref mapped back to its key.
    expect(out?.answer).toEqual({ summary: `second goal:${GOAL_ID}` });
    expect(out?.model).toBe('claude-cli/claude-test-model');
    expect(read).toHaveBeenCalledTimes(2);

    // First call: the payload as the model sees it (goal refs, no uuid), the base reads, schema and tools.
    const [first, second] = seen;
    expect(first!.stdin).toContain('"goal:g1"');
    expect(first!.stdin).not.toContain(ACCOUNT_ID);
    expect(first!.stdin).toContain('What these tools returned before you started');
    expect(first!.stdin).toContain('Rental expenses');
    expect(first!.args).toContain('--session-id');
    expect(first!.args[first!.args.indexOf('--tools') + 1]).toBe('');
    expect(first!.args).toContain('--strict-mcp-config');
    expect(first!.args[first!.args.indexOf('--allowedTools') + 1]).toBe('mcp__plan__list_categories,mcp__plan__get_secret');
    // The writer proposes no suggestions (they are the suggestions job's): its answer schema has observations only.
    expect(JSON.parse(first!.args[first!.args.indexOf('--json-schema') + 1]!).properties).not.toHaveProperty('suggestions');
    expect(JSON.parse(first!.args[first!.args.indexOf('--json-schema') + 1]!).properties).toHaveProperty('observations');
    expect(first!.env.ANTHROPIC_API_KEY).toBeUndefined();

    // The MCP server: the tool list with JSON Schema inputs, and results shaped as production shapes them.
    const list = first!.mcp[2] as { result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> } };
    expect(list.result.tools.find((t) => t.name === 'get_secret')!.inputSchema.properties).toHaveProperty('which');
    const called = (first!.mcp[3] as { result: { content: Array<{ text: string }>; isError: boolean } }).result;
    expect(called.isError).toBe(false);
    expect(called.content[0]!.text).toContain('Person A');
    expect(called.content[0]!.text).not.toContain('Jordan');
    expect(called.content[0]!.text).not.toContain(ACCOUNT_ID);
    expect(called.content[0]!.text).toContain('"ref":"a1"');
    expect(out?.run.figures.has(4242)).toBe(true);
    // A bad input reaches the model as an error, not a crash.
    expect((first!.mcp[4] as { result: { isError: boolean } }).result.isError).toBe(true);

    // The retry: the same session, told why.
    expect(second!.args).toContain('--resume');
    expect(second!.args[second!.args.indexOf('--resume') + 1]).toBe('sess-1');
    expect(second!.stdin).toBe('That answer cannot be used. Phase 1 puts nothing toward high-interest-debt. Answer again with the whole plan as one JSON object, every piece of text at most 4 sentences.');

    // Metered through the boundary at $0, and the transcript recorded.
    expect(logLlmUsage).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 't', source: 'financial-plan', model: 'claude-cli/claude-test-model', costUsd: 0 }));
    expect(transcript).toMatchObject({ outcome: 'passed-retry', prefetch: ['list_categories'], toolsListed: true });
    expect(transcript!.payloadFigures).toEqual([]);
    expect(transcript!.toolCalls.map((c) => c.name)).toEqual(['get_secret', 'get_secret']);
    expect(transcript!.toolCalls[1]!.error).toMatch(/did not match/);
    expect(transcript!.attempts).toHaveLength(2);
  });

  it('gives up after a second failed check, as production does', async () => {
    const seen: Parameters<typeof fakeCli>[1] = [];
    setClaudeCliSpawner(fakeCli([{ summary: 'a' }, { summary: 'b' }], seen));
    const out = await runPlanAgentClaudeCli({ tenantId: 't', source: 'scenario', system: 's', payload: {}, tools, read: async () => ({ error: 'no' }), aliasMap: ALIASES });
    expect(out).toBeNull();
    expect(seen).toHaveLength(2);
    expect(transcript?.outcome).toBe('failed-check');
  });

  it('returns null when the CLI reports an error', async () => {
    setClaudeCliSpawner(async () => result({ is_error: true, subtype: 'error_during_execution', result: 'Not logged in' }));
    const out = await runPlanAgentClaudeCli({ tenantId: 't', source: 'scenario', system: 's', payload: {}, tools, read: async () => ({ answer: 1 }), aliasMap: ALIASES });
    expect(out).toBeNull();
    expect(transcript?.outcome).toBe('error');
    expect(transcript?.error).toMatch(/Not logged in/);
  });

  it('runPlanAgent goes through the CLI only when the provider is claude-cli outside production', async () => {
    const seen: Parameters<typeof fakeCli>[1] = [];
    setClaudeCliSpawner(fakeCli([{ summary: 'ok' }], seen));
    process.env.PLAN_LLM_PROVIDER = 'claude-cli';
    expect(env.PLAN_LLM_PROVIDER).toBe('claude-cli');
    const out = await runPlanAgent({ tenantId: 't', source: 'financial-plan', system: 's', payload: {}, tools, read: async (text) => ({ answer: JSON.parse(text) as unknown }), aliasMap: ALIASES });
    expect(out?.answer).toEqual({ summary: 'ok' });
    expect(seen).toHaveLength(1);
    process.env.K_SERVICE = 'api';
    expect(env.PLAN_LLM_PROVIDER).toBe('openrouter');
  });

  it('refuses to start the CLI in production', async () => {
    setClaudeCliSpawner(async () => result({}));
    process.env.K_SERVICE = 'api';
    await expect(runClaudeCli({ prompt: 'x' })).rejects.toThrow(/local development only/);
  });

  it('builds a locked-down command line', () => {
    const args = buildArgs({ prompt: 'x', model: 'sonnet' });
    expect(args).toEqual(expect.arrayContaining(['-p', '--output-format', 'json', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']));
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet');
    expect(answerJsonSchema(true).properties).toHaveProperty('retirement');
    expect(answerJsonSchema(false).properties).not.toHaveProperty('retirement');
  });
});
