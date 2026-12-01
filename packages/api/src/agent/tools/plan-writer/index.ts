import { z } from 'zod';
import { createSpendingTools } from '../spending.js';
import { createFinancialTools } from '../financial.js';
import { createScenarioTools } from '../plans.js';
import type { AgentTool, AgentTools } from '../../../lib/plan-agent.js';
import type { RunState } from '../../../lib/plan-agent-refs.js';
import { moneyTools } from './money.js';
import { accountTools } from './accounts.js';
import { planTools } from './plan.js';
import { GET_RULES_DESCRIPTION, getRules, getRulesInput } from '../rules.js';
import { GET_INFLATION_DESCRIPTION, GET_INTEREST_RATES_DESCRIPTION, getInflation, getInflationInput, getInterestRates, getInterestRatesInput } from '../market.js';
import type { PlanToolsContext } from './context.js';

export type { PlanToolsContext } from './context.js';

/**
 * The plan writer's tools (spec §3.1), an explicit allowlist of reads. Nothing
 * here writes: `READ_ONLY_PLAN_TOOLS` names every one, and the DB test calls
 * each and diffs the row counts. The chat tools reused here are wrapped so
 * their ids become refs.
 */

type ChatTool = { description?: string; inputSchema: unknown; execute?: (input: never, options: never) => unknown };

function reuse(t: ChatTool, map?: (result: any, run: RunState) => unknown): AgentTool {
  return {
    description: t.description ?? '',
    inputSchema: t.inputSchema as z.ZodTypeAny,
    execute: async (input, run) => {
      const result = await t.execute!(input as never, {} as never);
      return map ? map(result, run) : result;
    },
  };
}

export function createPlanWriterTools(t: PlanToolsContext, opts: { scenario?: boolean } = {}): AgentTools {
  const spending = createSpendingTools(t.tenantId);
  const financial = createFinancialTools(t.tenantId, t.userId);
  const scenarios = createScenarioTools(t.tenantId, t.userId);
  return {
    ...moneyTools(t),
    ...accountTools(t),
    ...planTools(t),
    get_spending_summary: reuse(spending.get_spending_summary as ChatTool),
    get_recurring: reuse(financial.get_recurring as ChatTool, (r: { recurring: Array<{ accountId: string | null }> }, run) => ({
      recurring: r.recurring.map(({ accountId, ...rest }) => ({ ...rest, account: accountId ? run.ref('account', accountId) : null })),
    })),
    get_financial_profile: reuse(financial.get_financial_profile as ChatTool),
    get_rules: { description: GET_RULES_DESCRIPTION, inputSchema: getRulesInput, execute: (input) => getRules(input) },
    get_interest_rates: { description: GET_INTEREST_RATES_DESCRIPTION, inputSchema: getInterestRatesInput, execute: (input) => getInterestRates(input) },
    get_inflation: { description: GET_INFLATION_DESCRIPTION, inputSchema: getInflationInput, execute: (input) => getInflation(input) },
    // Feedback and fork writes read the Default and the scenario they build on (spec §4). Ids become refs both ways.
    ...(opts.scenario
      ? {
          get_financial_scenario: {
            description: 'Read the household\'s financial scenarios. With no id, lists them (the Default is "default", the others by ref). With an id ("default" or a ref) and an optional version, returns that version\'s figures.',
            inputSchema: z.object({ id: z.string().max(12).optional(), version: z.number().int().optional() }),
            execute: async (input: { id?: string; version?: number }, run: RunState) => {
              const tool = scenarios.get_financial_scenario as ChatTool;
              const id = input.id && input.id !== 'default' ? run.resolveAs(input.id, ['scenario']) : input.id;
              if (input.id && !id) return { error: `${input.id} is not a scenario ref from this run.` };
              const out = (await tool.execute!({ id, version: input.version } as never, {} as never)) as { scenarios?: Array<{ id: string }> };
              return out.scenarios
                ? { scenarios: out.scenarios.map((s) => ({ ...s, id: s.id === 'default' ? 'default' : run.ref('scenario', s.id) })) }
                : out;
            },
          } satisfies AgentTool,
        }
      : {}),
  };
}

/** Every tool the writer may be given. A test fails if the set grows without a read-only check. */
export const READ_ONLY_PLAN_TOOLS = [
  'list_categories',
  'find_transactions',
  'transactions_worth_a_look',
  'spending_by_month',
  'income_deposits',
  'get_properties',
  'get_debts_with_payoff',
  'get_accounts_basis',
  'get_goals',
  'get_journey',
  'retirement_whatif',
  'preview_money_basis',
  'get_spending_summary',
  'get_recurring',
  'get_financial_profile',
  'get_rules',
  'get_interest_rates',
  'get_inflation',
  'get_financial_scenario',
] as const;
