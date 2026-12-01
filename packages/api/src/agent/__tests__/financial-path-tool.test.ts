import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * What chat is told about somebody's journey: the page's own stages, figures
 * and statuses, and the stage they are on. Never a model call, never a key a
 * model could print as a citation beyond the fixed stage keys.
 */

const generateObject = vi.fn();
const generateText = vi.fn();
vi.mock('ai', () => ({
  generateObject: (...args: unknown[]) => generateObject(...args),
  generateText: (...args: unknown[]) => generateText(...args),
  // The real `tool()` is an identity function that exists for type inference.
  tool: (definition: unknown) => definition,
}));
vi.mock('../../lib/activity.js', () => ({ logLlmUsage: vi.fn(), actualLlmCostUsd: () => undefined }));
vi.mock('../../agent/index.js', () => ({
  getModel: () => ({}) as never,
  getModelSlug: () => '~anthropic/claude-sonnet-latest',
}));
vi.mock('../../lib/pii-scrubber.js', () => ({
  buildAliasMap: async () => ({ forward: new Map(), reverse: new Map() }),
  scrub: (x: unknown) => x,
  descrub: (x: unknown) => x,
  descrubObject: (x: unknown) => x,
}));
vi.mock('../../lib/db.js', () => ({ db: {} }));

const journey = vi.hoisted(() => ({ view: null as unknown }));
vi.mock('../../lib/journey-state.js', () => ({
  readFixedJourney: async () => ({ ctx: {}, view: journey.view, updatedAt: new Date('2026-11-01T00:00:00Z') }),
}));

import { buildPathContextDefaults } from '../../lib/path-context.js';
import { evaluateJourney, type JourneyView } from '../../lib/journey-stages.js';
import { createFinancialTools } from '../tools/financial.js';

const TENANT = '00000000-0000-4000-8000-0000000000aa';
const USER = '00000000-0000-4000-8000-0000000000bb';

async function askTheAgent() {
  const tools = createFinancialTools(TENANT, USER);
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return (await tools.get_financial_path.execute!({}, { messages: [], toolCallId: 'test' })) as Pick<
    JourneyView,
    'stages' | 'currentStageKey' | 'rateSource'
  >;
}

beforeEach(() => {
  generateObject.mockReset();
  generateText.mockReset();
  journey.view = evaluateJourney({
    ctx: buildPathContextDefaults({ accountCount: 2, cashTotal: 4000, stableMonthlyExpenses: 3000, savingsRate: 12 }),
    marks: { 'employer-match': { markedAt: '2026-11-01T00:00:00.000Z' } },
    investRatePct: 19,
  });
});

describe('get_financial_path', () => {
  it("answers with the page's own stages and the stage they are on", async () => {
    const view = journey.view as JourneyView;
    expect(await askTheAgent()).toEqual({
      stages: view.stages,
      currentStageKey: view.currentStageKey,
      rateSource: view.rateSource,
    });
    expect(view.currentStageKey).toBe('emergency-fund');
  });

  it('asks no model anything', async () => {
    await askTheAgent();
    expect(generateObject).not.toHaveBeenCalled();
    expect(generateText).not.toHaveBeenCalled();
  });

  it('carries no uuid a reader could print as a citation', async () => {
    const text = JSON.stringify(await askTheAgent());
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it('tells the model what the fields are, and none it no longer gets', () => {
    const description = createFinancialTools(TENANT, USER).get_financial_path.description ?? '';
    expect(description).toContain('8 fixed stages');
    expect(description).toContain('currentStageKey');
    expect(description).not.toMatch(/notApplicable|leftOut|rebuildPending/);
  });
});

describe('the chat system prompt', () => {
  it('reads the journey by the fields the tool now returns', async () => {
    const { systemPrompt } = await import('../agent.js');
    expect(systemPrompt).toContain('currentStageKey');
    expect(systemPrompt).not.toMatch(/notApplicable|leftOut|rebuildPending|numbered currentStep/);
  });
});
