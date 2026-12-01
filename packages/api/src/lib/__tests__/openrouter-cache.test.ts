import { describe, expect, it } from 'vitest';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { request } from '../plan-agent.js';

/**
 * Prompt caching through @openrouter/ai-sdk-provider (spec open question 2,
 * plan-agent.ts): a message's providerOptions.openrouter.cacheControl must
 * reach the request body as Anthropic's cache_control. Checked on the body the
 * provider builds, with a fetch that never leaves the process.
 */
describe('OpenRouter cache_control', () => {
  it('sends cache_control on the system message, a user part and a tool message', async () => {
    let body: any = null;
    const provider = createOpenRouter({
      apiKey: 'test',
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ id: 'x', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    const cache = { openrouter: { cacheControl: { type: 'ephemeral' } } };
    await provider('anthropic/claude-opus-latest').doGenerate({
      prompt: [
        { role: 'system', content: 'SYSTEM', providerOptions: cache },
        { role: 'user', content: [{ type: 'text', text: 'PAYLOAD' }], providerOptions: cache },
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'x', input: {} }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'x', output: { type: 'text', value: '{}' } }], providerOptions: cache },
      ],
    } as never);
    const [system, user, , tool] = body.messages;
    expect(system.content[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(JSON.stringify(user)).toContain('"cache_control":{"type":"ephemeral"}');
    expect(tool.cache_control ?? tool.content?.[0]?.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('the loop\'s own request carries at most 4 marks however many results a step has (live run L3)', async () => {
    let body: any = null;
    const provider = createOpenRouter({
      apiKey: 'test',
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ id: 'x', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const step = (n: number) => [
      { role: 'assistant', content: Array.from({ length: n }, (_, k) => ({ type: 'tool-call', toolCallId: `c${n}-${k}`, toolName: 'x', input: {} })) },
      { role: 'tool', content: Array.from({ length: n }, (_, k) => ({ type: 'tool-result', toolCallId: `c${n}-${k}`, toolName: 'x', output: { type: 'text', value: '{}' } })) },
    ];
    const messages = request('SYSTEM', { a: 1 }, [...step(4), ...step(3)] as never);
    await provider('anthropic/claude-opus-latest').doGenerate({ prompt: messages } as never);
    const marks = (JSON.stringify(body).match(/"cache_control"/g) ?? []).length;
    expect(marks).toBe(3);
  });
});
