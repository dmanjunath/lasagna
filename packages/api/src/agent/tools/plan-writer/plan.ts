import { z } from 'zod';
import { unlockedGoals } from '../../../lib/journey-stages.js';
import { resolveSimInputs } from '../../../services/resolve-sim-inputs.js';
import { runRetirementSim } from '../../../services/retirement-sim.js';
import type { AgentTools } from '../../../lib/plan-agent.js';
import type { RunState } from '../../../lib/plan-agent-refs.js';
import type { PlanToolsContext } from './context.js';
import { basisFigures } from '../../../lib/plan-agent-answer.js';

/** The writer's plan tools: goals, the journey's evidence, a retirement what-if and the money basis. */

const WHATIFS_PER_WRITE = 3;

export function planTools(t: PlanToolsContext): AgentTools {
  let whatifs = 0;
  return {
    get_goals: {
      description: 'Each goal (a ref): kind, target, saved, the month wanted by, the planned monthly amount, and whether it has unlocked on the journey (a goal due within 3 years unlocks once 3 stages are done, any other once 4 are).',
      inputSchema: z.object({}),
      execute: async (_input, run: RunState) => {
        const unlocked = new Set(unlockedGoals(t.view, t.ctx.goals, t.now).map((g) => g.id));
        return {
          goals: t.ctx.goals.map((g) => ({
            ref: run.ref('goal', g.id),
            kind: g.category.replace(/_/g, ' '),
            target: Math.round(g.targetAmount),
            saved: Math.round(g.currentAmount),
            wantedBy: g.deadline ? g.deadline.toISOString().slice(0, 7) : null,
            plannedMonthly: g.monthlyContribution ?? null,
            unlocked: unlocked.has(g.id),
          })),
        };
      },
    },

    get_journey: {
      description: 'The 8 journey stages with status, target and current, and what each figure is measured from: the cash that counts toward the starter and emergency funds, the invest rate and its source, and the take-home, spending and free cash the plan splits.',
      inputSchema: z.object({}),
      execute: async () => ({
        currentStageKey: t.view.currentStageKey,
        stages: t.view.stages.map((s) => ({ key: s.key, step: s.order, title: s.title, status: s.status, unit: s.unit, target: s.target, current: s.current, markedByUser: s.markedByUser })),
        evidence: {
          cashOnHand: Math.round(t.ctx.cashTotal),
          cashIs: 'checking, savings and money market accounts that count toward net worth',
          investRatePercent: t.view.investRatePct,
          investRateMeasuredFrom: t.view.rateSource,
          takeHomeMonthly: Math.round(t.ctx.takeHomeMonthlyIncome),
          spendingMonthly: t.ctx.stableMonthlyExpenses != null ? Math.round(t.ctx.stableMonthlyExpenses) : null,
          freeCashMonthly: Math.max(0, Math.round(t.ctx.netMonthlySavings ?? 0)),
          rentalNetMonthly: Math.round(t.ctx.rentalMonthlyIncome),
        },
      }),
    },

    retirement_whatif: {
      description: `Retirement odds on the app's engine if one thing changes: monthlySaving (dollars a month going into investments), retirementAge, or annualSpending in retirement (today's dollars). Gives the odds (0 to 100), the age the median path lasts to (null: past the plan), and the median balance at retirement. At most ${WHATIFS_PER_WRITE} calls a write.`,
      inputSchema: z.object({
        monthlySaving: z.number().min(0).max(100000).optional(),
        retirementAge: z.number().int().min(30).max(80).optional(),
        annualSpending: z.number().min(0).max(2000000).optional(),
      }),
      execute: async (input: { monthlySaving?: number; retirementAge?: number; annualSpending?: number }) => {
        if (++whatifs > WHATIFS_PER_WRITE) return { error: `At most ${WHATIFS_PER_WRITE} what-ifs a write.` };
        if (t.ctx.dateOfBirth === null) return { error: 'No date of birth on file, so retirement cannot be projected.' };
        const overrides = {
          ...(input.monthlySaving != null ? { monthlySavings: input.monthlySaving } : {}),
          ...(input.retirementAge != null ? { retirementAge: input.retirementAge } : {}),
          ...(input.annualSpending != null ? { monthlySpend: input.annualSpending / 12 } : {}),
        };
        const inputs = await resolveSimInputs(t.tenantId, t.userId, overrides);
        const res = runRetirementSim(inputs);
        const at = Math.max(0, inputs.retirementAge - inputs.currentAge);
        return {
          odds: Math.round(res.successRate * 100),
          medianLastsToAge: res.medianLastsToAge,
          medianAtRetirement: Math.round(res.percentiles.p50[at] ?? 0),
          ranWith: { monthlySaving: Math.round(inputs.monthlySavings), retirementAge: inputs.retirementAge, annualSpending: Math.round(inputs.monthlySpend * 12) },
        };
      },
    },

    preview_money_basis: {
      description: 'The money basis the plan is checked against (take-home, spending, free cash, rental net, cash on hand, the stage targets), with the corrections waiting for the household\'s answer already counted. Computes only, saves nothing.',
      inputSchema: z.object({}),
      execute: async () => ({ before: basisFigures(t.ctx, t.view) }),
    },
  };
}
