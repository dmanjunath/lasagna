import { describe, it, expect } from 'vitest';
import { simulatePayoff } from '@lasagna/core/debt-payoff';
import { addMonth, projectPhases, type AnswerPhase, type ProjectionInputs } from '../phase-projector.js';
import { STAGE_KEYS, type StageKey } from '../journey-stages.js';

// Synthetic figures only.
function inputs(over: Partial<ProjectionInputs> = {}, current: StageKey = 'high-interest-debt'): ProjectionInputs {
  const at = STAGE_KEYS.indexOf(current);
  return {
    today: '2026-11',
    freeCash: 1500,
    grossMonthly: 8000,
    // The journey's own measure of stage 5: what they save of gross pay now, against its target.
    investRate: { ratePct: 10, targetPct: 15 },
    cash: 4000,
    stages: STAGE_KEYS.map((key, i) => ({
      key,
      status: i < at ? 'done' : i === at ? 'current' : 'upcoming',
      target: key === 'starter-fund' ? 1000 : key === 'emergency-fund' ? 20000 : key === 'invest-multiple' ? 1_000_000 : null,
    })),
    debts: [{ balance: 3000, apr: 24.99, minimumPayment: 90, stage: 'high-interest-debt', freesMinimum: false }],
    goals: [{ key: 'goal:g1', target: 10000, saved: 2000, wantedBy: null }],
    median: null,
    matchApplies: true,
    ...over,
  };
}
const alloc = (purpose: string, amountMonthly: number) => ({ purpose, amountMonthly });
const phase = (title: string, endsWhen: AnswerPhase['endsWhen'], allocations: AnswerPhase['allocations']): AnswerPhase => ({ title, endsWhen, allocations });
const ok = (r: ReturnType<typeof projectPhases>) => {
  if ('error' in r) throw new Error(r.error);
  return r.phases;
};

describe('projectPhases', () => {
  it("ends a card phase in the month the Debt page's payoff math clears it", () => {
    const months = simulatePayoff([{ id: 'c', balance: 3000, apr: 24.99, minPayment: 90 }], 'avalanche', 1500).months;
    const [p1] = ok(projectPhases([phase('Pay the card', { kind: 'stage-done', stage: 'high-interest-debt' }, [alloc('high-interest-debt', 1500)]), phase('Then', { kind: 'ongoing' }, [])], inputs()));
    expect(p1!.startsMonth).toBe('2026-11');
    expect(p1!.endsMonth).toBe(addMonth('2026-11', months));
  });

  it("starts the next phase in that month, with no money freed by a card (its payment was never in spending)", () => {
    const [p1, p2] = ok(projectPhases([phase('Pay the card', { kind: 'stage-done', stage: 'high-interest-debt' }, [alloc('high-interest-debt', 1500)]), phase('Then', { kind: 'ongoing' }, [])], inputs()));
    expect(p2!.startsMonth).toBe(p1!.endsMonth);
    expect(p2!.freeCash).toBe(1500);
    expect(p2!.endsMonth).toBeNull();
    expect(p2!.stageAtStart).toBe('emergency-fund');
  });

  it("frees a loan's minimum once it is paid off, since its payment was counted in spending", () => {
    const loan = { balance: 2000, apr: 9, minimumPayment: 120, stage: 'high-interest-debt' as const, freesMinimum: true };
    const [, p2] = ok(projectPhases([phase('Pay the loan', { kind: 'stage-done', stage: 'high-interest-debt' }, [alloc('high-interest-debt', 800)]), phase('Then', { kind: 'ongoing' }, [])], inputs({ debts: [loan] })));
    expect(p2!.freeCash).toBe(1620);
  });

  it('refuses money to a debt stage whose debts are already paid off when the phase starts', () => {
    const car = { balance: 300, apr: 7.5, minimumPayment: 100, stage: 'low-interest-debt' as const, freesMinimum: true };
    const r = projectPhases(
      [phase('Pay the card', { kind: 'stage-done', stage: 'high-interest-debt' }, [alloc('high-interest-debt', 300)]), phase('Car', { kind: 'ongoing' }, [alloc('low-interest-debt', 200)])],
      inputs({ debts: [{ balance: 3000, apr: 24.99, minimumPayment: 90, stage: 'high-interest-debt', freesMinimum: false }, car] }),
    );
    expect(r).toEqual({ error: 'Phase 2 ("Car") puts money toward low-interest-debt, but its debts are paid off by then on their minimums. Put that money elsewhere.' });
  });

  it('fills an emergency fund from cash on hand', () => {
    const [p1] = ok(projectPhases([phase('Cushion', { kind: 'stage-done', stage: 'emergency-fund' }, [alloc('emergency-fund', 2000)]), phase('Then', { kind: 'ongoing' }, [])], inputs({ debts: [] }, 'emergency-fund')));
    expect(p1!.endsMonth).toBe('2027-07'); // $4,000 + 8 x $2,000
  });

  it('reaches a goal from what is saved', () => {
    const [p1] = ok(projectPhases([phase('Goal', { kind: 'goal-reached', goal: 'goal:g1' }, [alloc('goal:g1', 1000)]), phase('Then', { kind: 'ongoing' }, [])], inputs()));
    expect(p1!.endsMonth).toBe('2027-07');
  });

  it('reaches a new goal from its own target', () => {
    const [p1] = ok(projectPhases([phase('House', { kind: 'goal-reached', goal: 'new-goal:home_purchase' }, [{ purpose: 'new-goal:home_purchase', amountMonthly: 1000, targetAmount: 6000 }]), phase('Then', { kind: 'ongoing' }, [])], inputs()));
    expect(p1!.endsMonth).toBe('2027-05');
  });

  it('finishes the employer match in the first month a phase funds it', () => {
    const [p1] = ok(projectPhases([phase('Match', { kind: 'stage-done', stage: 'employer-match' }, [alloc('employer-match', 300)]), phase('Then', { kind: 'ongoing' }, [])], inputs({}, 'employer-match')));
    expect(p1!.endsMonth).toBe('2026-12');
  });

  it('passes the match stage at once for a household with no match to get', () => {
    const [p1] = ok(projectPhases([phase('Cushion', { kind: 'stage-done', stage: 'emergency-fund' }, [alloc('emergency-fund', 2000)]), phase('Then', { kind: 'ongoing' }, [])], inputs({ debts: [], matchApplies: false }, 'employer-match')));
    expect(p1!.endsMonth).toBe('2027-07');
  });

  it('dates invest-multiple where the median path crosses its target, and refuses it with no simulation', () => {
    const byAge = Array.from({ length: 40 }, (_, i) => 500_000 + i * 100_000); // crosses $1,000,000 at index 5
    const phases = [phase('Grow', { kind: 'stage-done', stage: 'invest-multiple' }, [alloc('invest-multiple', 1000)]), phase('Then', { kind: 'ongoing' }, [])];
    const [p1] = ok(projectPhases(phases, inputs({ debts: [], median: { currentAge: 40, byAge } }, 'invest-multiple')));
    expect(p1!.endsMonth).toBe(addMonth('2026-11', 60));
    const r = projectPhases(phases, inputs({ debts: [] }, 'invest-multiple'));
    expect(r).toEqual({ error: 'Phase 1 ("Grow") never ends within 40 years: invest-multiple cannot be dated without the retirement projection.' });
  });

  it('never finishes a later stage before the ones ahead of it in the journey', () => {
    // The match is current and gets nothing, so the emergency fund can never finish.
    const r = projectPhases([phase('Cushion', { kind: 'stage-done', stage: 'emergency-fund' }, [alloc('emergency-fund', 2000)]), phase('Then', { kind: 'ongoing' }, [])], inputs({ debts: [], cash: 0 }, 'employer-match'));
    expect(r).toEqual({ error: 'Phase 1 ("Cushion") never ends within 40 years: it puts nothing toward employer-match, which comes before emergency-fund in the journey.' });
  });

  it('says why a phase never ends', () => {
    expect(projectPhases([phase('Pay the card', { kind: 'stage-done', stage: 'high-interest-debt' }, [alloc('emergency-fund', 100)])], inputs({ debts: [{ balance: 3000, apr: 24.99, minimumPayment: 50, stage: 'high-interest-debt', freesMinimum: false }] }))).toEqual({
      error: 'Phase 1 ("Pay the card") never ends within 40 years: it puts nothing toward high-interest-debt.',
    });
    expect(projectPhases([phase('Goal', { kind: 'goal-reached', goal: 'goal:g1' }, [])], inputs())).toEqual({
      error: 'Phase 1 ("Goal") never ends within 40 years: it puts nothing toward goal:g1.',
    });
    expect(projectPhases([phase('Big card', { kind: 'stage-done', stage: 'high-interest-debt' }, [alloc('high-interest-debt', 10)])], inputs({ debts: [{ balance: 50000, apr: 29, minimumPayment: 100, stage: 'high-interest-debt', freesMinimum: false }] }))).toEqual({
      error: 'Phase 1 ("Big card") never ends within 40 years: its debt payments do not cover the interest.',
    });
  });
});

describe('invest-rate by the journey\'s own measure', () => {
  const p = (ends: AnswerPhase['endsWhen']) => [phase('Invest', ends, [alloc('invest-rate', 1000)]), phase('Then', { kind: 'ongoing' }, [])];
  it('passes at once when what they save already meets the target, as the journey counts it', () => {
    const [p1] = ok(projectPhases(p({ kind: 'stage-done', stage: 'invest-rate' }), inputs({ debts: [], investRate: { ratePct: 18, targetPct: 15 } }, 'invest-rate')));
    expect(p1!.endsMonth).toBe('2026-12');
  });
  it('never ends a phase on it when they save less, since moving money does not change that measure', () => {
    expect(projectPhases(p({ kind: 'stage-done', stage: 'invest-rate' }), inputs({ debts: [] }, 'invest-rate'))).toEqual({
      error: 'Phase 1 ("Invest") never ends within 40 years: invest-rate is what they save of their gross pay, 10% now against 15%, and moving money in the plan does not change it ($400 a month more would have to be saved out of spending). Do not end a phase on invest-rate.',
    });
  });
  it('says so plainly when there is no income to measure it against', () => {
    expect(projectPhases(p({ kind: 'stage-done', stage: 'invest-rate' }), inputs({ debts: [], grossMonthly: 0, investRate: { ratePct: null, targetPct: 15 } }, 'invest-rate'))).toEqual({
      error: 'Phase 1 ("Invest") never ends within 40 years: invest-rate cannot be measured without their income on file. Do not end a phase on invest-rate.',
    });
  });
});

describe('the projector against the Debt page, over many cards', () => {
  it('ends a card phase in the month simulatePayoff gives, every time', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let mismatches = 0;
    for (let n = 0; n < 300; n++) {
      const cards = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => ({ balance: Math.round(200 + rand() * 15000) + Math.round(rand() * 100) / 100, apr: 8 + rand() * 22, minimumPayment: 25 + rand() * 300 }));
      const extra = Math.round(rand() * 2000);
      const months = simulatePayoff(cards.map((c, i) => ({ id: String(i), balance: c.balance, apr: c.apr, minPayment: c.minimumPayment })), 'avalanche', extra).months;
      const r = projectPhases(
        [phase('Cards', { kind: 'stage-done', stage: 'high-interest-debt' }, [alloc('high-interest-debt', extra)]), phase('Then', { kind: 'ongoing' }, [])],
        inputs({ debts: cards.map((c) => ({ ...c, stage: 'high-interest-debt' as const, freesMinimum: false })) }),
      );
      const got = 'error' in r ? Infinity : r.phases[0]!.endIndex!;
      if ((months > 480 ? Infinity : months) !== got) mismatches++;
    }
    expect(mismatches).toBe(0);
  });
});
