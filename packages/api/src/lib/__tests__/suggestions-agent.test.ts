import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

/** The suggestions job's loop with a scripted model: nothing bills. */

const llmGenerateText = vi.fn();
vi.mock('../llm.js', () => ({ llmGenerateText: (...a: unknown[]) => llmGenerateText(...a) }));
vi.mock('../../agent/index.js', () => ({
  getModel: (level: string) => ({ modelId: `model-for-${level}` }) as never,
  getModelSlug: (level: string) => `slug-for-${level}`,
}));

import { runSuggestionAgent, SUGGESTION_LEVEL } from '../suggestions-agent.js';
import type { AgentTools } from '../plan-agent.js';
import type { AliasMap } from '../pii-scrubber.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const ALIASES: AliasMap = { forward: new Map([['Maple Street Rental', 'Account 1']]), reverse: new Map([['Account 1', 'Maple Street Rental']]) };

type Step = { text?: string; toolCalls?: Array<{ toolCallId: string; toolName: string; input: unknown }>; costUsd?: number };
function script(...steps: Step[]) {
  llmGenerateText.mockReset();
  for (const s of steps) llmGenerateText.mockResolvedValueOnce({ text: s.text ?? '', toolCalls: s.toolCalls ?? [], usage: { inputTokens: 1000, outputTokens: 100 }, costUsd: s.costUsd ?? 0.01 });
}
const tools: AgentTools = {
  list_holdings: {
    description: 'holdings',
    inputSchema: z.object({}),
    execute: async (_i, run) => ({ holdings: [{ ref: run.ref('holding', U1), name: 'Maple Street Rental', value: 4200, id: U1 }] }),
  },
};
const read = async (text: string) => {
  try {
    return { answer: JSON.parse(text) as { suggestions: unknown[] } };
  } catch {
    return { error: 'Answer again with one JSON object.' };
  }
};
const base = { tenantId: 't', system: 'sys', payload: { today: '2026-11-30' }, tools, read, aliasMap: ALIASES, prefetch: ['list_holdings'] };

describe('runSuggestionAgent', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sends tools schema-only on the medium tier, base reads scrubbed and with refs, and reads the answer', async () => {
    script({ text: '{"suggestions":[]}' });
    const out = await runSuggestionAgent(base);
    expect(out.answer).toEqual({ suggestions: [] });
    const [anon, opts] = llmGenerateText.mock.calls[0]!;
    expect(anon).toMatchObject({ source: 'suggestions', descrubOutput: false });
    expect(opts.model).toEqual({ modelId: `model-for-${SUGGESTION_LEVEL}` });
    expect(opts.tools.list_holdings).not.toHaveProperty('execute');
    const sent = JSON.stringify(opts.messages);
    expect(sent).toContain('h1');
    expect(sent).toContain('Account 1');
    expect(sent).not.toContain('Maple Street Rental');
    expect(sent).not.toContain(U1);
  });

  it('scrubs names from the first message too (what is waiting, denied, approved)', async () => {
    script({ text: '{"suggestions":[]}' });
    await runSuggestionAgent({ ...base, payload: { today: '2026-11-30', theyDeniedThese: [{ subject: 'Maple Street Rental', change: 'Rent: $1,950 a month' }] } });
    const sent = JSON.stringify(llmGenerateText.mock.calls[0]![1].messages);
    expect(sent).not.toContain('Maple Street Rental');
    expect(sent).toContain('Account 1');
    expect(sent).toContain('$1,950');
  });

  it('runs a tool step, then asks once more after an unreadable answer', async () => {
    script({ toolCalls: [{ toolCallId: 'a', toolName: 'list_holdings', input: {} }] }, { text: 'not json' }, { text: '{"suggestions":[1]}' });
    const out = await runSuggestionAgent(base);
    expect(out.answer).toEqual({ suggestions: [1] });
    expect(out.run.steps).toBe(1);
    expect(JSON.stringify(llmGenerateText.mock.calls[2]![1].messages)).toContain('Answer again with one JSON object.');
  });

  it('stops tools at the cost cap and asks for the answer with tool choice none', async () => {
    script({ toolCalls: [{ toolCallId: 'a', toolName: 'list_holdings', input: {} }], costUsd: 0.2 }, { text: '{"suggestions":[]}' });
    const out = await runSuggestionAgent(base);
    expect(out.answer).toEqual({ suggestions: [] });
    expect(llmGenerateText.mock.calls[1]![1].toolChoice).toBe('none');
  });

  it('a failed call returns no answer', async () => {
    llmGenerateText.mockReset();
    llmGenerateText.mockRejectedValueOnce(new Error('provider down'));
    expect((await runSuggestionAgent(base)).answer).toBeNull();
  });
});
