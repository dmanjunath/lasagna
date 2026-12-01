import { describe, it, expect, vi, afterEach } from 'vitest';
import { tool } from 'ai';
import { z } from 'zod';

// No usage row is written to a database from a unit test.
vi.mock('../../activity.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../activity.js')>()), logLlmUsage: vi.fn(() => 0) }));

import { setClaudeCliSpawner, type ClaudeCliSpawner } from '../claude-cli.js';
import { renderChatPrompt, runChatTurnClaudeCli } from '../chat-claude-cli.js';
import { logLlmUsage } from '../../activity.js';

// Synthetic names only.
const ALIASES = {
  forward: new Map([['Harbor Point Checking', 'Account 1'], ['Delphine Arkwright', 'Person A']]),
  reverse: new Map([['Account 1', 'Harbor Point Checking'], ['Person A', 'Delphine Arkwright']]),
};

const executed: unknown[] = [];
const tools = {
  get_accounts: tool({
    description: 'Accounts.',
    inputSchema: z.object({ limit: z.number().optional().default(5) }),
    execute: async (input: { limit: number }) => {
      executed.push(input);
      return { accounts: [{ name: 'Harbor Point Checking', owner: 'Delphine Arkwright', mask: '9013', balance: 4242 }] };
    },
  }),
  get_broken: tool({ description: 'Throws.', inputSchema: z.object({}), execute: async (): Promise<{ ok: boolean }> => { throw new Error('boom'); } }),
};

type Seen = { args: string[]; stdin: string; env: NodeJS.ProcessEnv; mcp: Array<{ result?: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean } } | null> };

/** A fake `claude -p` that uses the MCP server the way the CLI does, then answers in alias form. */
function fakeCli(seen: Seen[], answer: string): ClaudeCliSpawner {
  return async (_bin, args, opts) => {
    const call: Seen = { args, stdin: opts.stdin, env: opts.env, mcp: [] };
    seen.push(call);
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]!) as { mcpServers: { chat: { url: string } } };
    const rpc = async (method: string, params: unknown, id: number | undefined = 1) => {
      const r = await fetch(config.mcpServers.chat.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', ...(id !== undefined ? { id } : {}), method, params }) });
      return r.status === 202 ? null : ((await r.json()) as Seen['mcp'][number]);
    };
    call.mcp.push(await rpc('initialize', { protocolVersion: '2025-11-25' }));
    call.mcp.push(await rpc('tools/list', {}));
    call.mcp.push(await rpc('tools/call', { name: 'get_accounts', arguments: {} }));
    call.mcp.push(await rpc('tools/call', { name: 'get_accounts', arguments: { limit: 'many' } }));
    call.mcp.push(await rpc('tools/call', { name: 'get_broken', arguments: {} }));
    return {
      code: 0,
      stderr: '',
      stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 's', num_turns: 4, duration_ms: 9, total_cost_usd: 0.1, usage: { input_tokens: 10, output_tokens: 5 }, modelUsage: { 'claude-test': {} }, result: answer }),
    };
  };
}

describe('the claude-cli chat provider (mocked CLI)', () => {
  afterEach(() => {
    setClaudeCliSpawner(null);
    executed.length = 0;
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('serves the chat tools over MCP, sends results as chat does (scrubbed), and descrubs the answer', async () => {
    process.env.ANTHROPIC_API_KEY = 'must-not-reach-the-cli';
    const seen: Seen[] = [];
    setClaudeCliSpawner(fakeCli(seen, 'Account 1 holds **$4,242**, Person A.'));
    const t = await runChatTurnClaudeCli({
      tenantId: 't', aliasMap: ALIASES, tools, system: 'You are the assistant.', model: 'sonnet',
      messages: [
        { role: 'user', content: 'How much is in Harbor Point Checking?' },
        { role: 'assistant', content: 'About $4,000.' },
        { role: 'user', content: '[User is viewing the Accounts page.]\n\nAnd exactly?' },
      ],
    });

    const call = seen[0]!;
    // Subscription only: no API key, no built-in tools, the chat tools allowed by their MCP names.
    expect(call.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(call.args).toEqual(expect.arrayContaining(['-p', '--tools', '', '--strict-mcp-config', '--model', 'sonnet']));
    expect(call.args[call.args.indexOf('--allowedTools') + 1]).toBe('mcp__chat__get_accounts,mcp__chat__get_broken');
    expect(call.args[call.args.indexOf('--system-prompt') + 1]).toContain('mcp__chat__get_debts');
    // The prompt as sent: the earlier turns as a transcript, the newest with its context, every real name aliased.
    expect(call.stdin).toContain('User: How much is in Account 1?');
    expect(call.stdin).toContain("The user's new message:\n[User is viewing the Accounts page.]\n\nAnd exactly?");
    expect(call.stdin).not.toContain('Harbor Point');
    expect(t.prompt).toBe(call.stdin);

    // tools/list carries each tool's JSON schema.
    expect(call.mcp[1]?.result?.tools?.map((x) => x.name)).toEqual(['get_accounts', 'get_broken']);
    // The input read by the tool's schema (its default applied), the result scrubbed: alias, no mask.
    expect(executed).toEqual([{ limit: 5 }]);
    const sent = JSON.parse(call.mcp[2]!.result!.content![0]!.text) as { accounts: Array<Record<string, unknown>> };
    expect(sent.accounts[0]).toEqual({ name: 'Account 1', owner: 'Person A', mask: null, balance: 4242 });
    expect(t.toolCalls[0]!.sent).toBe(call.mcp[2]!.result!.content![0]!.text);
    // A bad input and a throwing tool come back to the model as errors.
    expect(call.mcp[3]?.result?.isError).toBe(true);
    expect(t.toolCalls[1]!.error).toMatch(/did not match/);
    expect(t.toolCalls[2]!.error).toBe('boom');

    // The raw answer stays in alias form, the user's copy is descrubbed.
    expect(t.rawText).toBe('Account 1 holds **$4,242**, Person A.');
    expect(t.text).toBe('Harbor Point Checking holds **$4,242**, Delphine Arkwright.');
    expect(t.toolsListed).toBe(true);
    expect(t.error).toBeNull();
    expect(t.numTurns).toBe(4);
    expect(vi.mocked(logLlmUsage)).toHaveBeenCalledWith(expect.objectContaining({ source: 'chat', costUsd: 0 }));
  });

  it('returns a failed turn instead of throwing', async () => {
    setClaudeCliSpawner(async () => ({ code: 1, stdout: '', stderr: 'not logged in' }));
    const t = await runChatTurnClaudeCli({ tenantId: 't', aliasMap: ALIASES, tools, system: 's', model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] });
    expect(t.error).toMatch(/not logged in/);
    expect(t.text).toBe('');
  });

  it('refuses to run in production', async () => {
    process.env.K_SERVICE = 'api';
    try {
      const t = await runChatTurnClaudeCli({ tenantId: 't', aliasMap: ALIASES, tools, system: 's', model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] });
      expect(t.error).toMatch(/local development only/);
    } finally {
      delete process.env.K_SERVICE;
    }
  });

  it('renders a single message as itself', () => {
    expect(renderChatPrompt([{ role: 'user', content: 'hello' }])).toBe('hello');
  });
});
