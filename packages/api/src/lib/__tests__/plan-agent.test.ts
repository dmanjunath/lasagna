import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

/**
 * The plan writer agent's loop (spec §2.2) with a scripted model: nothing
 * bills. Each scripted step is what llmGenerateText would return.
 */

const llmGenerateText = vi.fn();
vi.mock('../llm.js', () => ({ llmGenerateText: (...a: unknown[]) => llmGenerateText(...a) }));
vi.mock('../../agent/index.js', () => ({
  getModel: (level: string) => ({ modelId: `model-for-${level}` }) as never,
  getModelSlug: (level: string) => `slug-for-${level}`,
}));

import { runPlanAgent, type AgentTools } from '../plan-agent.js';
import type { AliasMap } from '../pii-scrubber.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const ALIASES: AliasMap = { forward: new Map([['Chase Sapphire', 'credit card 1']]), reverse: new Map([['credit card 1', 'Chase Sapphire']]) };

type Step = { text?: string; toolCalls?: Array<{ toolCallId: string; toolName: string; input: unknown }>; costUsd?: number };
function script(...steps: Step[]) {
  llmGenerateText.mockReset();
  for (const s of steps) {
    llmGenerateText.mockResolvedValueOnce({
      text: s.text ?? '',
      toolCalls: s.toolCalls ?? [],
      finishReason: s.toolCalls?.length ? 'tool-calls' : 'stop',
      usage: { inputTokens: 1000, outputTokens: 100 },
      costUsd: s.costUsd ?? 0.01,
    });
  }
}
const call = (name: string, input: unknown = {}, id = `c-${Math.random()}`) => ({ toolCallId: id, toolName: name, input });

const tools: AgentTools = {
  list_accounts: {
    description: 'accounts',
    inputSchema: z.object({}),
    execute: async (_input, run) => ({ accounts: [{ ref: run.ref('account', U1), name: 'Chase Sapphire', balance: 1950, id: U1 }] }),
  },
  boom: {
    description: 'throws',
    inputSchema: z.object({}),
    execute: async () => {
      throw new Error('database went away');
    },
  },
};

// A reader that wants the JSON {"ok":true,"figure":N} and accepts N only when a tool returned it.
const read = (text: string, run: { figures: Set<number> }) => {
  try {
    const j = JSON.parse(text) as { ok?: boolean; figure?: number };
    if (!j.ok) return { error: 'Not ok.' };
    if (j.figure != null && !run.figures.has(j.figure)) return { error: `It states $${j.figure}, which is not in the facts.` };
    return { answer: j };
  } catch {
    return { error: 'The answer was not one JSON object.' };
  }
};

const base = { tenantId: 't', source: 'financial-plan' as const, system: 'SYSTEM', payload: { monthlyFreeCash: 1840 }, tools, read, aliasMap: ALIASES };

beforeEach(() => llmGenerateText.mockReset());

describe('runPlanAgent', () => {
  it('passes the tools schema-only and marks the system and payload for caching', async () => {
    script({ text: '{"ok":true}' });
    const out = await runPlanAgent(base);
    expect(out?.answer).toEqual({ ok: true });
    const opts = llmGenerateText.mock.calls[0]![1] as { tools: Record<string, object>; messages: Array<{ role: string; providerOptions?: unknown; content: unknown }> };
    expect(Object.keys(opts.tools)).toEqual(['list_accounts', 'boom']);
    for (const t of Object.values(opts.tools)) {
      expect(t).not.toHaveProperty('execute');
      expect(t).toHaveProperty('inputSchema');
    }
    expect(opts.messages[0]).toMatchObject({ role: 'system', content: 'SYSTEM', providerOptions: { openrouter: { cacheControl: { type: 'ephemeral' } } } });
    expect(opts.messages[1]).toMatchObject({ role: 'user', providerOptions: { openrouter: { cacheControl: { type: 'ephemeral' } } } });
    expect(JSON.stringify(opts.messages[1]!.content)).toContain('1840');
  });

  it('runs parallel calls and sends their results scrubbed, with refs and no uuid', async () => {
    script({ toolCalls: [call('list_accounts', {}, 'x1'), call('list_accounts', {}, 'x2')] }, { text: '{"ok":true}' });
    const out = await runPlanAgent(base);
    expect(out?.run.calls).toBe(2);
    const second = llmGenerateText.mock.calls[1]![1] as { messages: Array<{ role: string; content: unknown; providerOptions?: unknown }> };
    const toolMsg = second.messages.find((m) => m.role === 'tool')!;
    const parts = toolMsg.content as Array<{ toolCallId: string; output: { value: string } }>;
    expect(parts.map((p) => p.toolCallId)).toEqual(['x1', 'x2']);
    const sent = JSON.stringify(second.messages);
    expect(sent).not.toContain(U1);
    expect(sent).not.toContain('Chase Sapphire');
    expect(sent).toContain('credit card 1');
    expect(parts[0]!.output.value).toContain('"ref":"a1"');
    // The newest tool result is the cache breakpoint after the payload: its last part only.
    expect(toolMsg.providerOptions).toBeUndefined();
    const marks = (toolMsg.content as Array<{ providerOptions?: unknown }>).map((p) => p.providerOptions);
    expect(marks).toEqual([undefined, { openrouter: { cacheControl: { type: 'ephemeral' } } }]);
    // The assistant turn carries the calls with `input` (AI SDK v6).
    const asst = second.messages.find((m) => m.role === 'assistant')!;
    expect(asst.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'tool-call', toolCallId: 'x1', input: {} })]));
  });

  it('accepts a figure a tool returned and refuses one that appears nowhere', async () => {
    script({ toolCalls: [call('list_accounts')] }, { text: '{"ok":true,"figure":1950}' });
    expect((await runPlanAgent(base))?.answer).toEqual({ ok: true, figure: 1950 });
    script({ text: '{"ok":true,"figure":7777}' }, { text: '{"ok":true,"figure":7777}' });
    expect(await runPlanAgent(base)).toBeNull();
  });

  it('retries once with the check message, then gives up', async () => {
    script({ text: '{"ok":false}' }, { text: '{"ok":true}' });
    expect((await runPlanAgent(base))?.answer).toEqual({ ok: true });
    const retry = llmGenerateText.mock.calls[1]![1] as { messages: Array<{ role: string; content: unknown }> };
    expect(retry.messages.at(-1)).toEqual({ role: 'user', content: 'That answer cannot be used. Not ok. Answer again with the whole plan as one JSON object, every piece of text at most 4 sentences.' });
    script({ text: '{"ok":false}' }, { text: '{"ok":false}' });
    expect(await runPlanAgent(base)).toBeNull();
    expect(llmGenerateText).toHaveBeenCalledTimes(2);
  });

  it('a thrown tool is an error result and the loop goes on', async () => {
    script({ toolCalls: [call('boom')] }, { text: '{"ok":true}' });
    expect((await runPlanAgent(base))?.answer).toEqual({ ok: true });
    const second = llmGenerateText.mock.calls[1]![1] as { messages: Array<{ role: string; content: unknown }> };
    expect(JSON.stringify(second.messages)).toContain('database went away');
  });

  it('after 6 tool steps makes one tool-free call that asks for the answer', async () => {
    script(...Array.from({ length: 6 }, () => ({ toolCalls: [call('list_accounts')] })), { text: '{"ok":true}' });
    expect((await runPlanAgent(base))?.answer).toEqual({ ok: true });
    expect(llmGenerateText).toHaveBeenCalledTimes(7);
    const last = llmGenerateText.mock.calls[6]![1] as { toolChoice?: unknown; messages: Array<{ role: string; content: unknown }> };
    expect(last.toolChoice).toBe('none');
    expect(JSON.stringify(last.messages.at(-1))).toContain('Write the answer now');
  });

  it('answers calls past 16 with an error and forces the answer', async () => {
    const many = Array.from({ length: 17 }, (_, i) => call('list_accounts', {}, `m${i}`));
    script({ toolCalls: many }, { text: '{"ok":true}' });
    expect((await runPlanAgent(base))?.answer).toEqual({ ok: true });
    const second = llmGenerateText.mock.calls[1]![1] as { toolChoice?: unknown; messages: Array<{ role: string; content: unknown }> };
    expect(second.toolChoice).toBe('none');
    expect(JSON.stringify(second.messages)).toContain('No more tool calls');
  });

  it('stops calling tools once one more step like the last would pass the cap', async () => {
    script({ toolCalls: [call('list_accounts')], costUsd: 0.25 }, { toolCalls: [call('list_accounts')], costUsd: 0.25 }, { text: '{"ok":true}', costUsd: 0.05 });
    const out = await runPlanAgent(base);
    expect((llmGenerateText.mock.calls[1]![1] as { toolChoice?: unknown }).toolChoice).toBe('auto');
    expect((llmGenerateText.mock.calls[2]![1] as { toolChoice?: unknown }).toolChoice).toBe('none');
    expect(out?.run.costUsd).toBeCloseTo(0.55);
  });

  it('stops calling tools once the spend passes the cap', async () => {
    script({ toolCalls: [call('list_accounts')], costUsd: 0.7 }, { text: '{"ok":true}' });
    const out = await runPlanAgent(base);
    expect(out?.answer).toEqual({ ok: true });
    expect((llmGenerateText.mock.calls[1]![1] as { toolChoice?: unknown }).toolChoice).toBe('none');
    expect(out?.run.costUsd).toBeCloseTo(0.71);
  });

  it('sends goal keys as refs and reads them back as keys', async () => {
    const G = '33333333-3333-4333-8333-333333333333';
    script({ text: `{"ok":true,"key":"goal:g1"}` });
    let seen = '';
    const out = await runPlanAgent({ ...base, payload: { goals: [{ key: `goal:${G}` }], allowedPurposes: [`goal:${G}`] }, read: (text) => ((seen = text), { answer: JSON.parse(text) }) });
    const sent = JSON.stringify((llmGenerateText.mock.calls[0]![1] as { messages: unknown }).messages);
    expect(sent).not.toContain(G);
    expect(sent).toContain('goal:g1');
    expect(seen).toBe(`{"ok":true,"key":"goal:${G}"}`);
    expect(out?.run.resolve('g1')).toEqual({ entity: 'goal', id: G });
  });

  it('runs the base reads before the first step and sends their results in the first message', async () => {
    script({ text: '{"ok":true,"figure":1950}' });
    const out = await runPlanAgent({ ...base, prefetch: ['list_accounts', 'boom'] });
    // A figure only the base read returned passes, with no tool step taken.
    expect(out?.answer).toEqual({ ok: true, figure: 1950 });
    expect(out?.run.steps).toBe(0);
    const first = llmGenerateText.mock.calls[0]![1] as { messages: Array<{ role: string; content: Array<{ type: string; text: string }> }> };
    const user = first.messages[1]!;
    expect(user.content).toHaveLength(2);
    const reads = user.content[1]!.text;
    expect(reads).toContain('list_accounts');
    expect(reads).toContain('"ref":"a1"');
    expect(reads).toContain('credit card 1');
    expect(reads).not.toContain('Chase Sapphire');
    expect(reads).not.toContain(U1);
    // A base read that fails is sent as its error, and the write goes on.
    expect(reads).toContain('database went away');
  });

  it('a failed call returns null', async () => {
    llmGenerateText.mockRejectedValueOnce(new Error('402'));
    expect(await runPlanAgent(base)).toBeNull();
  });
});
