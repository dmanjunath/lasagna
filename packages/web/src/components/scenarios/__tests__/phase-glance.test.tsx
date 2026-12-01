import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PhaseGlance } from '../phase-glance';
import type { PlanPhaseView, ScenarioGroup } from '../../../lib/api';

// Synthetic figures only.
const g = (purpose: string, totalMonthly: number): ScenarioGroup => ({
  purpose, kind: 'stage', title: purpose, step: 3, totalMonthly, allocations: [{ amountMonthly: totalMonthly, account: 'A', why: 'W.' }], newGoal: null,
});
const ph = (key: string, title: string, startsMonth: string, endsMonth: string | null, groups: ScenarioGroup[]): PlanPhaseView => ({
  key, title, focus: '', endsWhen: endsMonth ? { kind: 'stage-done', stage: 'high-interest-debt' } : { kind: 'ongoing' }, startsMonth, endsMonth, freeCash: 3000, endsLine: null,
  allocatedMonthly: groups.reduce((s, x) => s + x.totalMonthly, 0), groups,
});
const phases = [
  ph('p1', 'Pay off the card', '2026-11', '2028-01', [g('high-interest-debt', 1500), g('invest-rate', 300)]),
  ph('p2', 'Save the down payment', '2028-01', '2029-03', [g('goal:g1', 1800), g('invest-rate', 300)]),
  ph('p3', 'Invest', '2029-03', null, [g('invest-rate', 2100)]),
];

describe('PhaseGlance', () => {
  it('rails the phases by length with the current one marked, and says where they are', () => {
    const html = renderToStaticMarkup(<PhaseGlance phases={phases} current={0} />);
    expect([...html.matchAll(/data-seg="(cur|seg)"/g)].map((m) => m[1])).toEqual(['cur', 'seg', 'seg']);
    expect(html).toContain('Now: Pay off the card, until Jan 2028');
  });
});
