import { describe, it, expect } from 'vitest';
import { buildPathContextDefaults } from '../path-context.js';
import { evaluateJourney } from '../journey-stages.js';
import { protectionChecklist } from '../protection.js';
import type { DebtAccount } from '../debt-accounts.js';
import { buildPlanPayload, planCheckContext, readPlanAnswerV3 } from '../financial-plan-prompt.js';
import { checkPlanV3, type PlanAnswerV3 } from '../financial-plan.js';
import { currentPhaseIndex } from '../plan-document.js';
import { endsWhenText } from '../plan-computed.js';
import { RunState } from '../plan-agent-refs.js';
import { answerFromModel, payloadForModel } from '../plan-agent.js';

/**
 * A phase that ends when one loan is paid off (owner decision 2026-11-30):
 * the next phase starts that month with its minimum freed, instead of the
 * payment sitting idle until a later phase (loop 3: a $420 car payment idle
 * from 2029 to 2041). Synthetic household.
 */

const NOW = new Date('2026-11-26T17:30:00.000Z');
const CAR = '00000000-0000-4000-8000-0000000000c1';
const car: DebtAccount = {
  id: CAR, name: 'Synthetic car loan', mask: null, type: 'loan', subtype: 'auto', balance: 4000, apr: 4.9, minimumPayment: 420,
  minimumPaymentEstimated: false, minimumPaymentAssumedApr: null, termMonths: null, originationDate: null, payoffDate: null, propertyAccountId: null,
  liabilitySource: 'manual', liabilityLastSyncedAt: null, lastUpdated: null, lastStatementBalance: null, lastPaymentAmount: null, paidInFullMonthly: false, carryByUser: false,
};
const ctx = buildPathContextDefaults({
  accountCount: 3, annualIncome: 96_000, monthlyIncome: 8_000, stableMonthlyExpenses: 6_000, monthlyExpenses: 6_000, takeHomeMonthlyIncome: 6_900,
  takeHomeSource: 'deposits', netMonthlySavings: 900, netSavingsRate: 11, cashTotal: 60_000, employerMatchPct: 4, dependentCount: 0, debtAccounts: [car], goals: [],
});
const view = evaluateJourney({ ctx, marks: { 'employer-match': { markedAt: '2026-11-01T00:00:00.000Z' } }, investRatePct: 18 });
const protection = protectionChecklist({ dependentCount: 0, netWorth: 50_000, hasInvestmentAccount: true }, new Set(['will', 'beneficiaries', 'disability-insurance', 'health-insurance']));
const payload = buildPlanPayload({ ctx, view, readiness: null, protection, now: NOW });
const check = planCheckContext(payload, null, ctx);
const stage = payload.journey.currentStageKey;

const plan = (endsWhen: PlanAnswerV3['phases'][number]['endsWhen']): PlanAnswerV3 => ({
  summary: 'Invest now. When the car loan is paid off, its payment goes to investing too.',
  goalPriority: [],
  phases: [
    { title: 'Invest', focus: 'Invest while the car loan runs.', endsWhen, allocations: [{ amountMonthly: 900, purpose: stage, account: 'Your workplace retirement plan', why: 'Builds retirement savings.' }] },
    { title: 'Invest more', focus: 'The car payment joins investing.', endsWhen: { kind: 'ongoing' }, allocations: [{ amountMonthly: 1320, purpose: stage, account: 'Your workplace retirement plan', why: 'Builds retirement savings.' }] },
  ],
  nowSteps: [{ purpose: stage, title: 'Keep investing', detail: 'In your benefits portal.' }, ...protection.filter((p) => !p.done).map((p) => ({ purpose: p.key, title: 'Do it', detail: 'd.' }))],
});

describe('a phase that ends when a loan is paid off', () => {
  it('names each debt on the payoff plan by a key, and the model sees it by its ref', () => {
    expect(payload.debts[0]).toMatchObject({ key: `debt:${CAR}`, kind: 'auto' });
    const run = new RunState();
    const seen = JSON.stringify(payloadForModel(payload, run));
    expect(seen).not.toContain(CAR);
    expect(seen).toContain('"key":"debt:a1"');
    expect(answerFromModel('{"kind":"debt-paid","debt":"debt:a1"}', run)).toBe(`{"kind":"debt-paid","debt":"debt:${CAR}"}`);
  });

  it('ends the phase in the month the loan is paid off, and the next phase has its minimum', () => {
    const r = checkPlanV3(plan({ kind: 'debt-paid', debt: `debt:${CAR}` }), check);
    if ('error' in r) throw new Error(r.error);
    // $4,000 at 4.9% on $420 a month: 10 months.
    expect(r.phases[0]!.endIndex).toBe(10);
    expect(r.phases[1]!.freeCash).toBe(1320);
    // Code names the debt in words for the page.
    const read = readPlanAnswerV3(JSON.stringify(plan({ kind: 'debt-paid', debt: `debt:${CAR}` })), check);
    if ('error' in read) throw new Error(read.error);
    expect(read.answer.phases[0]!.endsWhen).toEqual({ kind: 'debt-paid', debt: `debt:${CAR}`, label: 'car loan' });
  });

  it('refuses a debt that is not on the payoff plan', () => {
    const r = checkPlanV3(plan({ kind: 'debt-paid', debt: 'debt:nope' }), check);
    expect('error' in r && r.error).toBe('Phase 1 ends when debt:nope is paid off, which is not a key in debts. Use a debt key from debts.');
  });

  it('reads as the debt is paid off, and is over once the loan is gone (or its month has passed)', () => {
    expect(endsWhenText({ kind: 'debt-paid', debt: `debt:${CAR}`, label: 'auto loan' }, [], [], null)).toBe('your auto loan is paid off');
    const phases = [{ endsWhen: { kind: 'debt-paid' as const, debt: `debt:${CAR}` }, endsMonth: '2027-09' }, { endsWhen: { kind: 'ongoing' as const }, endsMonth: null }];
    const state = (paid: boolean) => ({ stageDone: () => false, goalReached: () => false, debtPaid: () => paid });
    expect(currentPhaseIndex(phases, state(false))).toBe(0);
    expect(currentPhaseIndex(phases, state(true))).toBe(1);
    // With no debts to read, the phase is over once its month has passed.
    expect(currentPhaseIndex(phases, { stageDone: () => false, goalReached: () => false }, '2027-08')).toBe(0);
    expect(currentPhaseIndex(phases, { stageDone: () => false, goalReached: () => false }, '2027-10')).toBe(1);
  });
});
