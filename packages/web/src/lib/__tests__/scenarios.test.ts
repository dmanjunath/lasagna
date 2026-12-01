import { describe, it, expect, vi } from 'vitest';
import type { FinancialPlanView } from '../api';
import {
  WAITING_COPY, allCopyForTest, allocatedLine, amountLine, askPrompt, assumesLine, defaultFiguresLine, deleteConfirm, groupHref,
  lastsToLabel, limitLine, monthlyLine, oddsLine, oldVersionLine, opensNewScenario, pickerLabel, reasonLine, rowStatus,
  scenarioRedirect, sourceLine, updatedLine, verdictLine, versionsLine, waitingAction, whatChangedLead, writeCopy, writeFailedLine,
  writingAlert, titleFromText, scenarioQuote, aheadLine, monthlyFigures, worthFigures, phaseHandlesLine, PROGRESS_STATUS, TYPICAL_MONTH, type PlanGroup,
} from '../scenarios';
import {
  NOW_EMPTY, WHATIF_ACTIONS_LINE, balanceDiff, changeBar, goalCompareRows, phaseTimeline, sectionDiffers, goalStatus, goalsFinding, monthLabel, nowFinding, phaseSpanLine, planSections, readinessFinding, risksFinding, shortToken, standFinding, takeaways, stepsThisMonth, seeStepsLine, goalDatesGeometry, risksTakeaway, purposeDrillLabel, stepsCount, nowStepLink, nowStepTag,
} from '../scenarios';
import type { ScenarioPlanView, ScenarioVersionView } from '../api';

// The limit and date lines are in the viewer's zone. Pin one for the test.
vi.stubEnv('TZ', 'America/New_York');

const group = (over: Partial<PlanGroup>): PlanGroup => ({
  purpose: 'emergency-fund', kind: 'stage', title: 'Build a full emergency fund', step: 4, totalMonthly: 900,
  allocations: [{ amountMonthly: 900, account: 'a high yield savings account', why: 'Six months by autumn.' }],
  newGoal: null,
  ...over,
});

describe('the scenario page copy', () => {
  it('says a monthly amount in words, and bare under a heading that says it', () => {
    expect(monthlyLine(1240)).toBe('$1,240 a month');
    expect(amountLine(1240)).toBe('$1,240');
  });

  it('says how much of what is left the plan puts to work, and nothing when nothing is left', () => {
    const plan = { allocatedMonthly: 1240, monthlyFreeCash: 1500 } as FinancialPlanView;
    expect(allocatedLine(plan)).toBe('$1,240 of the $1,500 you have left each month');
    expect(allocatedLine({ ...plan, allocatedMonthly: 1500 })).toBe('All $1,500 you have left each month');
    expect(allocatedLine({ ...plan, monthlyFreeCash: 0, allocatedMonthly: 0 })).toBeNull();
  });

  it('dates the plan', () => {
    expect(updatedLine('2026-11-26T17:31:00.000Z')).toBe('Updated Nov 26, 2026');
  });

  it('tags a now-step by its kind in plain words, never a step number', () => {
    expect(nowStepTag({ source: 'allocation' }, group({}))).toBeNull();
    expect(nowStepTag({ source: 'allocation' }, group({ kind: 'goal', step: null, purpose: 'goal:g1' }))).toBe('Goal');
    expect(nowStepTag({ source: 'protection' }, undefined)).toBe('Protection');
    expect(nowStepLink({ key: 'k', source: 'allocation' }, group({}))!.label).toBe('See it in your journey');
  });

  it('links each group to where its work is', () => {
    expect(groupHref(group({}))).toBe('/financial-level?step=emergency-fund');
    expect(groupHref(group({ kind: 'goal', purpose: 'goal:g1', step: null }))).toBe('/plans/savings/g1');
    expect(groupHref(group({ kind: 'protection', purpose: 'protection:term-life', step: null }))).toBe('/financial-level?section=protection');
    expect(groupHref({ kind: 'new-goal', purpose: 'new-goal:home_purchase', title: 'House down payment', totalMonthly: 1500, newGoal: { category: 'home_purchase', targetAmount: 120000, wantedBy: '2029-03' } }))
      .toBe('/goals/new?kind=home_purchase&name=House+down+payment&monthly=1500&target=120000&by=2029-03');
    // A target or a date the writer left out is left out of the link.
    expect(groupHref({ kind: 'new-goal', purpose: 'new-goal:vacation', title: 'Trip', totalMonthly: 200, newGoal: { category: 'vacation', targetAmount: null, wantedBy: null } }))
      .toBe('/goals/new?kind=vacation&name=Trip&monthly=200');
  });

  it('shows the scenario text only when it says more than the title', () => {
    expect(scenarioQuote('What if we buy a house', 'We buy a house.')).toBeNull();
    expect(scenarioQuote('What if we buy a house?', 'what if  we buy a HOUSE')).toBeNull();
    expect(scenarioQuote('Retire at 58', 'Retire at 58')).toBeNull();
    expect(scenarioQuote('What if we buy a house', 'We buy a house near the office.')).toBe('We buy a house near the office.');
    expect(scenarioQuote('Retire at 58', null)).toBeNull();
  });

  it('has copy for every waiting state', () => {
    for (const k of ['needs-accounts', 'needs-spending', 'pending', 'delayed'] as const) {
      expect(WAITING_COPY[k].title).toBe('No Default scenario yet');
    }
    expect(WAITING_COPY.pending.body).toBe('Your Default scenario is written within a day.');
    expect(WAITING_COPY['needs-spending']).toEqual({
      title: 'No Default scenario yet',
      body: 'Your Default scenario splits what you have left after your spending each month. Connect the checking or card account you spend from and it is written within a day.',
    });
  });

  it('sends a household missing accounts or spending to connect one, and the others nowhere', () => {
    expect(waitingAction('needs-accounts')).toEqual({ label: 'Connect an account', href: '/accounts' });
    expect(waitingAction('needs-spending')).toEqual({ label: 'Connect an account', href: '/accounts' });
    expect(waitingAction('pending')).toBeNull();
    expect(waitingAction('delayed')).toBeNull();
  });

  it('promises no day once a write has failed', () => {
    expect(WAITING_COPY.delayed.body).toBe('Your Default scenario is on its way.');
    expect(WAITING_COPY.delayed.body).not.toMatch(/day|hour|week/i);
  });

  it('says the Default card figures', () => {
    expect(defaultFiguresLine({ allocatedMonthly: 2645, monthlyFreeCash: 2900 })).toBe('$2,645 of $2,900 put to work each month');
    expect(defaultFiguresLine({ allocatedMonthly: 2900, monthlyFreeCash: 2900 })).toBe('All $2,900 put to work each month');
    expect(defaultFiguresLine({ allocatedMonthly: 0, monthlyFreeCash: 0 })).toBeNull();
    expect(oddsLine(86)).toBe('86% retirement odds');
  });

  it('says the list row meta', () => {
    expect(versionsLine(1)).toBe('1 version');
    expect(versionsLine(3)).toBe('3 versions');
    expect(sourceLine({ title: 'Default scenario', version: 6, isDefault: true })).toBe('From Default scenario');
    expect(sourceLine({ title: 'What if we buy a $600,000 house in 2028', version: 2, isDefault: false })).toBe('From What if we buy a $600,000 house in 2028, version 2');
    expect(rowStatus({ versionCount: 0, latest: { version: 1, status: 'writing' }, updatedAt: '2026-11-26T15:00:00Z' })).toEqual({ text: 'Writing', tone: 'muted', busy: true });
    expect(rowStatus({ versionCount: 3, latest: { version: 4, status: 'writing' }, updatedAt: '2026-11-26T15:00:00Z' })).toEqual({ text: 'Writing version 4', tone: 'muted', busy: true });
    expect(rowStatus({ versionCount: 2, latest: { version: 3, status: 'failed' }, updatedAt: '2026-11-26T15:00:00Z' })).toEqual({ text: "Couldn't write version 3", tone: 'negative', busy: false });
    expect(rowStatus({ versionCount: 3, latest: { version: 3, status: 'ready' }, updatedAt: '2026-11-26T15:00:00Z' })).toEqual({ text: 'Updated Nov 26, 2026', tone: 'muted', busy: false });
  });

  it('labels versions and their reasons', () => {
    expect(pickerLabel({ shown: 3, latestReady: 3, writing: null })).toBe('Version 3 of 3');
    expect(pickerLabel({ shown: 3, latestReady: 3, writing: 4 })).toBe('Version 4 (writing)');
    expect(pickerLabel({ shown: 2, latestReady: 3, writing: null })).toBe('Version 2 of 3');
    expect(reasonLine({ reason: 'feedback', feedback: 'Push the purchase to spring 2029.', baseVersion: 2 }, null)).toBe('Your feedback: Push the purchase to spring 2029.');
    expect(reasonLine({ reason: 'fork', feedback: null, baseVersion: 7 }, 'Default scenario')).toBe('Forked from Default scenario, version 7');
    expect(reasonLine({ reason: 'migrated', feedback: null, baseVersion: null }, null)).toBe('First version');
    expect(reasonLine({ reason: 'monthly', feedback: null, baseVersion: null }, null)).toBe('Monthly update');
    expect(reasonLine({ reason: 'changed', feedback: null, baseVersion: null }, null)).toBe('Updated after your accounts changed');
    expect(whatChangedLead({ version: 1, reason: 'first', feedback: null }, { title: 'Default scenario', version: 6, isDefault: true })).toBe('From Default scenario, version 6.');
    expect(whatChangedLead({ version: 3, reason: 'feedback', feedback: 'Push the purchase to spring 2029.' }, null)).toBe('Your feedback: Push the purchase to spring 2029.');
    expect(oldVersionLine({ version: 2, writtenAt: '2026-11-22T15:00:00Z' })).toBe("You're viewing version 2 from Nov 22.");
  });

  it('says the writing, failure and limit states', () => {
    expect(writingAlert(1)).toEqual({ title: 'Writing your scenario.', body: 'This usually takes under a minute, and you can leave this page.' });
    expect(writingAlert(4).title).toBe('Writing version 4.');
    expect(writeFailedLine(4, 3)).toBe("Version 4 couldn't be written. Version 3 is unchanged.");
    // A failed version between them: the one left unchanged is the latest ready one.
    expect(writeFailedLine(5, 3)).toBe("Version 5 couldn't be written. Version 3 is unchanged.");
    expect(writeFailedLine(1, null)).toBe("This scenario couldn't be written.");
    expect(limitLine('2026-11-28T14:05:00Z')).toBe('Your household can write scenarios twice every 24 hours, and both have been used. A write that fails still counts. You can write again after Nov 28 at 9:05 AM.');
  });

  it('says how long the money lasts, or that it lasts through the plan', () => {
    expect(lastsToLabel(null, 95)).toBe('95+');
    expect(lastsToLabel(84, 95)).toBe('84');
  });

  it('says the confirm, chat and sheet copy', () => {
    expect(deleteConfirm('What if we buy a house', 3)).toEqual({ title: 'Delete “What if we buy a house”?', body: "This deletes all 3 versions. You can't undo this.", confirm: 'Delete' });
    expect(deleteConfirm('Retire at 58', 1).body).toBe("You can't undo this.");
    expect(askPrompt({ isDefault: true, version: 7, title: 'Default scenario' })).toBe('Walk me through the Default scenario.');
    expect(askPrompt({ isDefault: false, version: 3, title: 'What if we buy a house' })).toBe('Walk me through version 3 of What if we buy a house.');
    expect(writeCopy('feedback', 5, 3).context).toBe('Version 5 builds on version 3.');
    expect(writeCopy('feedback', 4, 3)).toEqual({ title: 'Update with feedback', submit: 'Write version 4', label: 'What should change?', placeholder: 'Push the purchase to spring 2029', context: 'Version 4 builds on version 3.' });
    expect(writeCopy('new', 1, null)).toEqual({ title: 'New scenario', submit: 'Write scenario', label: 'What do you want to try?', placeholder: 'We buy a $600,000 house in 2028 with 20% down', context: null });
    expect(writeCopy('fork', 1, null).title).toBe('Fork scenario');
  });

  it('says the retirement lines', () => {
    expect(assumesLine({ retirementAge: 62, monthlySpend: 6500 })).toBe('Assumes retiring at 62, $6,500 a month spending.');
    expect(verdictLine({ medianLastsToAge: 91, planThroughAge: 95, retirementAge: 62, targetSuccess: 85 })).toBe('Odds your money lasts to age 91, retiring at 62. Target is 85%.');
    expect(verdictLine({ medianLastsToAge: null, planThroughAge: 95, retirementAge: 62, targetSuccess: 85 })).toBe('Odds your money lasts through age 95, retiring at 62. Target is 85%.');
  });

  it('follows the copy rule in every fixed string', () => {
    for (const s of allCopyForTest()) expect(s).not.toMatch(/[—–·;]/);
  });
});

describe('a scenario title from its text', () => {
  it('is the first line, cut at a word', () => {
    expect(titleFromText('We buy a house\nNear the office')).toBe('We buy a house');
    const long = 'We buy a $600,000 house in 2028 with 20% down and keep both 401(k) contributions exactly as they are today';
    const t = titleFromText(long);
    expect(t.length).toBeLessThanOrEqual(80);
    expect(t.endsWith('…')).toBe(true);
  });
});

describe('scenario links', () => {
  it('sends the old plan links to the scenarios', () => {
    expect(scenarioRedirect('/plans', '')).toBe('/scenarios');
    expect(scenarioRedirect('/financial-plans', '')).toBe('/scenarios');
    expect(scenarioRedirect('/financial-plans/abc', '')).toBe('/scenarios/abc');
    expect(scenarioRedirect('/retirement', '?tab=plans')).toBe('/scenarios');
    expect(scenarioRedirect('/retirement', '?tab=overview')).toBeNull();
  });

  it('opens the New scenario sheet from its link', () => {
    expect(opensNewScenario('?new=1')).toBe(true);
    expect(opensNewScenario('')).toBe(false);
  });
});

describe('the year by year rows', () => {
  it('keeps the current year, the retirement year and every year of retirement', async () => {
    const { selectScheduleRows } = await import('../scenarios');
    const { scheduleFixture } = await import('../../components/scenarios/__tests__/schedule-fixture');
    const rows = scheduleFixture().rows;
    expect(selectScheduleRows(rows).map((r) => r.age)).toEqual([38, ...Array.from({ length: 16 }, (_, i) => 62 + i)]);
    expect(selectScheduleRows([])).toEqual([]);
  });
});

const plan = (over: Partial<ScenarioPlanView> = {}): ScenarioPlanView => ({
  healedFrom: 2, summary: 'The house comes first.', currentPhase: 0, legacyTimeline: [],
  phases: [{ key: 'p1', title: '', focus: '', endsWhen: { kind: 'stage-done', stage: 'emergency-fund' }, startsMonth: '2026-11', endsMonth: null, freeCash: 2900, allocatedMonthly: 2645, groups: [], endsLine: null }],
  nowSteps: [{ key: 'emergency-fund', purpose: 'emergency-fund', title: 'Send $900 a month to Joint savings', detail: 'Six months.', amountMonthly: 900, source: 'allocation' }],
  stand: { takeHomeMonthly: 11800, spendingMonthly: 8900, freeCashMonthly: 2900, netWorth: 287600, assets: [], debts: [] },
  goals: [
    { key: 'goal:g1', kind: 'goal', name: 'Kitchen redo', priority: 1, why: null, target: 25000, saved: 5000, wantedBy: '2028-06', unlockPhase: 0, requiredMonthly: 1053, fundedMonthly: 1000, reachMonth: '2028-11', onTrack: false },
    { key: 'goal:g2', kind: 'goal', name: 'Trip', priority: 2, why: null, target: 4000, saved: 0, wantedBy: '2027-06', unlockPhase: 0, requiredMonthly: 600, fundedMonthly: 700, reachMonth: '2027-05', onTrack: true },
  ],
  risks: [{ key: 'depletion', severity: 'negative', title: 'Money may run out at 84', detail: 'x', covered: false, link: null }],
  assumptions: [{ key: 'one-time', label: 'One-time purchases', value: 'Left out', href: null, info: 'x' }],
  dives: [],
  ...over,
});

describe('the plan document rules', () => {
  it('says a month the way the page does', () => {
    expect(monthLabel('2029-03')).toBe('Mar 2029');
    expect(phaseSpanLine({ startsMonth: '2026-11', endsMonth: '2029-03' }, 0)).toBe('Now to Mar 2029');
    expect(phaseSpanLine({ startsMonth: '2029-03', endsMonth: null }, 1)).toBe('From Mar 2029');
    expect(phaseSpanLine({ startsMonth: '2026-11', endsMonth: null }, 0)).toBe('Now onward');
    // A phase already behind them names its months, and the current one says Now.
    expect(phaseSpanLine({ startsMonth: '2026-11', endsMonth: '2027-05' }, 0, 1)).toBe('Nov 2026 to May 2027');
    expect(phaseSpanLine({ startsMonth: '2027-05', endsMonth: '2030-10' }, 1, 1)).toBe('Now to Oct 2030');
    // An end reason with no month: until that, never "onward".
    expect(phaseSpanLine({ startsMonth: '2026-11', endsMonth: null, endsLine: 'your full 4% match is set up' }, 0)).toBe('Now, until your full 4% match is set up');
    expect(phaseSpanLine({ startsMonth: '2028-06', endsMonth: null, endsLine: 'your full 4% match is set up' }, 1)).toBe('From Jun 2028, until your full 4% match is set up');
    expect(phaseSpanLine({ startsMonth: '2028-06', endsMonth: null, endsLine: null }, 1)).toBe('From Jun 2028');
  });

  it('words a goal status from code, never from the model', () => {
    expect(goalStatus(plan().goals[0]!)).toEqual({ text: '5 months late', tone: 'negative' });
    expect(goalStatus(plan().goals[1]!)).toEqual({ text: 'On track', tone: 'positive' });
    expect(goalStatus({ ...plan().goals[0]!, fundedMonthly: 0, reachMonth: null, onTrack: null })).toEqual({ text: 'Not funded yet', tone: 'neutral' });
    expect(goalStatus({ ...plan().goals[0]!, kind: 'new-goal' }).text).toBe('5 months late');
  });

  it('writes each section finding in one or two sentences', () => {
    expect(standFinding(plan().stand!)).toBe('You have $2,900 of $11,800 left each month.');
    expect(goalsFinding(plan().goals)).toBe('1 of 2 goals lands on time. Kitchen redo is 5 months late.');
    expect(risksFinding(plan().risks)).toBe('1 risk the plan does not cover yet.');
    expect(risksFinding([])).toBe('Nothing major the plan does not cover.');
    // A note (a model watchout tied to no step) is not a risk the plan leaves uncovered.
    const r = plan().risks[0]!;
    expect(risksFinding([{ ...r, covered: null }, { ...r, covered: null }])).toBe('2 to watch.');
    expect(risksFinding([{ ...r, covered: true }, { ...r, covered: true }, { ...r, covered: null }, { ...r, covered: null }])).toBe('The plan covers 2 risks. 2 more to watch.');
    expect(risksFinding([{ ...r, covered: true }, r])).toBe('The plan covers 1 risk. 1 more it does not cover yet.');
    // The Summary brings the risks back whenever one is uncovered or a note exists.
    const t2 = takeaways({ plan: plan({ goals: [], risks: [{ ...r, covered: true }, { ...r, covered: null }] }), headline: { cautiousLastsToAge: null }, retirement: null } as never, null, true);
    expect(t2.map((x) => [x.token, x.section, x.text])).toEqual([['1', 'risks', '1 risk to watch. The plan covers 1.']]);
    // The big number is the counted item: uncovered first, then notes.
    expect(risksTakeaway([r, r, { ...r, covered: true }, { ...r, covered: null }])).toEqual({ token: '2', text: '2 risks the plan does not cover yet. The plan covers 1. 1 more to watch.' });
    expect(risksTakeaway([{ ...r, covered: true }])).toBeNull();
    expect(purposeDrillLabel({ kind: 'stage', step: 4 })).toBe('See it in your journey');
    expect(purposeDrillLabel({ kind: 'goal', step: null })).toBe('Open goal');
    expect(purposeDrillLabel({ kind: 'new-goal', step: null })).toBe('Save as a goal');
    expect(purposeDrillLabel({ kind: 'protection', step: null })).toBe('Open Protection');
    expect(nowFinding(plan().nowSteps, plan().phases[0]!, null, true)).toBe('1 step this month.');
    expect(nowFinding(plan().nowSteps, { ...plan().phases[0]!, endsMonth: '2029-03' }, 'Save the down payment', true)).toBe('1 step this month. Around Mar 2029 the plan moves on to save the down payment.');
    expect(nowFinding(plan().nowSteps, { ...plan().phases[0]!, endsMonth: '2029-03' }, null, true)).toBe('1 step this month, until about Mar 2029.');
    expect(nowFinding([], plan().phases[0]!, null, true)).toBe(NOW_EMPTY);
    expect(readinessFinding({ verdict: 'needs_attention', successRate: 79, planThroughAge: 95, retirementAge: 65, targetSuccess: 85 } as never))
      .toBe('Needs attention. 79% odds your money lasts to 95, retiring at 65. The target is 85%.');
  });

  it('lists the sections present, numbered, with the what-if title for section 2', () => {
    const shown = { plan: plan(), retirement: null, legacyHtml: null } as unknown as ScenarioVersionView;
    expect(planSections(shown, true).map((s) => `${s.number} ${s.title}`)).toEqual([
      '1 Summary', '2 What to do now', '3 Where you are', '4 Goals', '5 The plan, phase by phase', '6 Risks', '7 Assumptions',
    ]);
    expect(planSections({ ...shown, plan: plan({ risks: [] }) } as never, true).map((s) => s.title)).toContain('Risks');
    expect(planSections(shown, false)[1]!.title).toBe('What this plan would have you do');
    expect(planSections({ ...shown, legacyHtml: '<p/>', plan: null } as never, false)).toEqual([]);
  });

  it('picks up to three takeaways, each linking to its section', () => {
    const shown = {
      plan: plan(), legacyHtml: null,
      headline: { successRate: 79, cautiousLastsToAge: 84, planThroughAge: 95 },
      retirement: { notComputable: false, readiness: { successRate: 79, targetSuccess: 85, verdict: 'needs_attention' } },
    } as unknown as ScenarioVersionView;
    const t = takeaways(shown, { successRate: 86 } as never, false);
    // A what-if leads with its own goal's date.
    expect(t.map((x) => [x.token, x.section])).toEqual([['Nov 2028', 'goals'], ['79%', 'readiness'], ['84', 'readiness']]);
    expect(t[0]!.text).toBe('Kitchen redo lands 5 months late.');
    expect(t[1]!.text).toBe('Retirement odds drop 7 points against the Default.');
    expect(t[2]!.text).toBe('Money runs out at 84 in weak markets.');
    // With the odds the same, the balance at retirement against the Default takes their place.
    const same = takeaways({ ...shown, headline: { ...shown.headline, balanceAtRetirement: 2_700_000 } } as never, { successRate: 79, balanceAtRetirement: 5_500_000 } as never, false);
    expect(same.map((x) => x.token)).toEqual(['Nov 2028', '$2.7M', '84']);
    expect(same[1]!.text).toBe('At retirement, $2.8M less than the Default.');
    // The Default leads with its odds.
    expect(takeaways(shown, null, true)[0]!.section).toBe('readiness');
    expect(shortToken('Nov 2028')).toBe('Nov ’28');
    expect(stepsThisMonth(7)).toBe('7 steps this month');
    expect(stepsThisMonth(1)).toBe('1 step this month');
    expect(stepsCount(7)).toBe('7 steps');
    expect(seeStepsLine(7, true)).toBe('See the 7 steps in What to do now');
    expect(seeStepsLine(1, false)).toBe('See the 1 step in What this plan would have you do');
    expect(goalStatus({ ...plan().goals[0]!, wantedBy: null, reachMonth: null, onTrack: null, fundedMonthly: 2500 })).toEqual({ text: 'Not reached in the plan', tone: 'neutral' });
    expect(shortToken('79%')).toBe('79%');
    expect(goalsFinding([plan().goals[0]!])).toBe('Kitchen redo is 5 months late.');
    expect(goalsFinding([plan().goals[1]!])).toBe('Trip lands on time.');
  });

  it('keeps every new string to the copy rule', () => {
    for (const s of allCopyForTest()) expect(s).not.toMatch(/[—–·;]/);
    expect(allCopyForTest()).toContain(WHATIF_ACTIONS_LINE);
  });
});

describe('goal dates geometry', () => {
  it('ends the axis on the final year of the last date', () => {
    const g = goalDatesGeometry([{ key: 'a', name: 'A', wantedBy: '2027-06', reachMonth: '2029-05', onTrack: false }], '2026-11', 680);
    expect(g.years.at(-1)!.label).toBe('2029');
    const n = goalDatesGeometry([{ key: 'a', name: 'A', wantedBy: '2028-12', reachMonth: '2030-04', onTrack: false }], '2026-11', 330);
    expect(n.years.at(-1)!.label).toBe('2030');
  });
});

// ── Phases (slice 7b) ───────────────────────────────────────────────────────
import { phaseGlance, purposeColors, stageStartLine, phaseMoneyLine, phaseEndsText, shortReason, repeatsFocus } from '../scenarios';
import type { PlanPhaseView } from '../api';

describe('the plan in phases', () => {
  const ph = (key: string, title: string, startsMonth: string, endsMonth: string | null, groups: Array<[string, number]>): PlanPhaseView => ({
    key, title, focus: '', endsWhen: endsMonth ? { kind: 'stage-done', stage: 'high-interest-debt' } : { kind: 'ongoing' }, startsMonth, endsMonth, freeCash: 3000, endsLine: null,
    allocatedMonthly: groups.reduce((s, [, a]) => s + a, 0),
    groups: groups.map(([purpose, totalMonthly]) => group({ purpose, title: purpose, totalMonthly })),
  });
  const phases = [
    ph('p1', 'Pay off the card', '2026-11', '2028-01', [['high-interest-debt', 1500], ['invest-rate', 300]]),
    ph('p2', 'Save the down payment', '2028-01', '2029-03', [['goal:g1', 1800], ['invest-rate', 300]]),
    ph('p3', 'Invest', '2029-03', null, [['invest-rate', 2100]]),
  ];

  it('colours each purpose once across the plan, in the order it is first funded', () => {
    expect([...purposeColors(phases)]).toEqual([['high-interest-debt', 1], ['invest-rate', 2], ['goal:g1', 3]]);
  });

  it('says where they are now in one line, with the rail of phases', () => {
    expect(phaseGlance(phases, 0)).toEqual({ segments: [{ flex: 14, current: true }, { flex: 14, current: false }, { flex: 24, current: false }], label: 'Now: Pay off the card, until Jan 2028' });
    expect(phaseGlance(phases, 2).label).toBe('Now: Invest');
  });

  it("says when a stage starts on its stage screen", () => {
    expect(stageStartLine({ month: '2027-06', monthly: 600 })).toBe('Starts about Jun 2027, $600 a month');
  });
});

describe('the phase timeline lines', () => {
  const acct = (purpose: string, title: string, allocs: Array<[number, string]>, kind: PlanGroup['kind'] = 'stage') =>
    group({ purpose, kind, title, totalMonthly: allocs.reduce((t, [a]) => t + a, 0), allocations: allocs.map(([amountMonthly, account]) => ({ amountMonthly, account, why: 'W.' })) });
  const card = acct('high-interest-debt', 'Pay off high-interest debt', [[390, 'Extra principal on the 26.24% credit card']]);
  const car = acct('high-interest-debt', 'Pay off high-interest debt', [[1206, 'Extra principal payment on the auto loan']]);
  const mortgage = acct('low-interest-debt', 'Pay off low-interest debt', [[4455, 'Extra principal on the 4.25% mortgage']]);
  const fund = acct('emergency-fund', 'Build a full emergency fund', [[600, 'High-yield savings account']]);
  const invest = acct('invest-rate', 'Save and invest 15% of your income', [[500, 'Workplace 401(k) plan, by raising your contribution'], [400, 'Roth IRA, one for each of you']]);
  const roth = acct('invest-multiple', 'Invest until you have 25 times your annual spending', [[625, 'Roth IRA']]);
  const kitchen = acct('goal:g1', 'Kitchen redo', [[120, 'a savings account'], [80, 'a CD']], 'goal');
  const debtEnds = (label: string) => ({ kind: 'debt-paid' as const, debt: 'debt:x', label });

  it('names where one purpose sends its money in plain lower-case words', () => {
    expect(phaseMoneyLine({ title: 'Build a full emergency fund', groups: [fund] })).toBe('$600 a month to a high-yield savings account');
    expect(phaseMoneyLine({ title: 'x', groups: [acct('emergency-fund', 'Fund', [[600, 'a high yield savings account']])] })).toBe('$600 a month to a high-yield savings account');
    expect(phaseMoneyLine({ title: 'Invest for retirement', groups: [roth] })).toBe('$625 a month to a Roth IRA');
    // Order words the plan writer left on the account are dropped.
    for (const w of ['first', 'then', 'next', 'after that']) {
      expect(phaseMoneyLine({ title: 'x', groups: [acct('invest-rate', 'Invest', [[625, `Roth IRA ${w}`]])] })).toBe('$625 a month to a Roth IRA');
    }
    expect(phaseMoneyLine({ title: 'Invest', groups: [invest] })).toBe('$900 a month to investing');
    expect(phaseMoneyLine({ title: 'Save up', groups: [kitchen] })).toBe('$200 a month to Kitchen redo');
  });

  it('names a debt by its short name, and does not repeat a debt the title already names', () => {
    expect(phaseMoneyLine({ title: 'Clear the debt', groups: [card] })).toBe('$390 a month to the 26.24% credit card');
    // Without a rate in the account words, the phase's own name for the debt is used.
    expect(phaseMoneyLine({ title: 'Clear it', endsWhen: debtEnds('car loan'), groups: [car] })).toBe('$1,206 a month to the car loan');
    expect(phaseMoneyLine({ title: 'Pay off the car loan', endsWhen: debtEnds('car loan'), groups: [car] })).toBe('$1,206 a month in extra payments');
    expect(phaseMoneyLine({ title: 'Clear it', groups: [car] })).toBe('$1,206 a month to the auto loan');
    expect(phaseMoneyLine({ title: 'Pay off the 4.25% mortgage', groups: [mortgage] })).toBe('$4,455 a month in extra payments');
    expect(phaseMoneyLine({ title: 'Pay off the 4.25% mortgage', groups: [mortgage, invest] })).toBe('$4,455 a month in extra payments and $900 to investing');
  });

  it('names the two biggest purposes, then counts the rest', () => {
    // "and 1 more" never breaks across lines.
    expect(phaseMoneyLine({ title: 'x', groups: [card, fund, invest] })).toBe('$900 a month to investing, $600 to a high-yield savings account\u00a0and\u00a01\u00a0more');
    expect(phaseMoneyLine({ title: 'x', groups: [card, fund, invest, kitchen] })).toMatch(/and\u00a02\u00a0more$/);
  });

  it('says nothing for a phase that funds nothing', () => {
    expect(phaseMoneyLine({ title: 'x', groups: [] })).toBeNull();
    expect(phaseMoneyLine({ title: 'x', groups: [{ ...card, totalMonthly: 0 }] })).toBeNull();
  });

  it('says what ends a phase, naming the debt, and when', () => {
    const base = { endsWhen: { kind: 'ongoing' as const }, groups: [] as PlanGroup[] };
    expect(phaseEndsText({ ...base, endsWhen: debtEnds('mortgage'), groups: [mortgage], endsLine: 'your mortgage is paid off', endsMonth: '2031-09' })).toBe('Ends when your 4.25% mortgage is paid off, about Sep 2031');
    expect(phaseEndsText({ ...base, endsWhen: debtEnds('car loan'), groups: [car], endsLine: 'your car loan is paid off', endsMonth: null })).toBe('Ends when your car loan is paid off');
    expect(phaseEndsText({ ...base, endsLine: 'your emergency fund holds $20,991', endsMonth: '2028-06' })).toBe('Ends when your emergency fund holds $20,991, about Jun 2028');
    expect(phaseEndsText({ ...base, endsLine: null, endsMonth: '2027-05' })).toBe('Ends about May 2027');
    expect(phaseEndsText({ ...base, endsLine: null, endsMonth: null })).toBeNull();
    expect(phaseEndsText({ ...base, endsLine: 'your full 4% match is set up', endsMonth: null })).toBe('Ends when your full 4% match is set up');
  });

  it('says a past phase ended, in the past tense', () => {
    const base = { endsWhen: { kind: 'ongoing' as const }, groups: [] as PlanGroup[] };
    expect(phaseEndsText({ ...base, endsWhen: debtEnds('car loan'), groups: [car], endsLine: 'your car loan is paid off', endsMonth: '2027-07' }, true)).toBe('Ended when your car loan was paid off, in Jul 2027');
    expect(phaseEndsText({ ...base, endsLine: 'your emergency fund holds $20,991', endsMonth: '2028-06' }, true)).toBe('Ended when your emergency fund held $20,991, in Jun 2028');
    expect(phaseEndsText({ ...base, endsLine: null, endsMonth: '2027-05' }, true)).toBe('Ended in May 2027');
  });

  it('shortens a reason at a word, never mid-word', () => {
    expect(shortReason('Short reason.')).toBe('Short reason.');
    const long = 'Your card charges 24.99%, so this extra one pays it down well before the interest grows any further.';
    const short = shortReason(long);
    expect(short).toBe('Your card charges 24.99%, so this extra one pays it down well before the interest grows…');
    expect(long.startsWith(short.slice(0, -1))).toBe(true);
  });

  it('shortens harder on a phone', () => {
    const long = 'Your card charges 24.99%, so this extra one pays it down well before the interest grows any further.';
    expect(shortReason(long, 60)).toBe('Your card charges 24.99%, so this extra one pays it down…');
  });

  it("knows when a purpose's reason says what the phase's reason already says", () => {
    const focus = 'Your car loan charges 9.9% interest, so paying it off early saves you that cost for certain.';
    expect(repeatsFocus('Your car loan charges 9.9% interest, so paying it off early saves you that cost.', focus)).toBe(true);
    expect(repeatsFocus('Paying it off early saves you that cost for certain.', focus)).toBe(true);
    expect(repeatsFocus('This comes on top of your $330 monthly payment and clears the $11,800 balance much sooner.', focus)).toBe(false);
    expect(repeatsFocus('Anything.', '')).toBe(false);
  });

  it('keeps the copy rules', () => {
    for (const s of [phaseMoneyLine({ title: 'x', groups: [card, fund, invest] })!, phaseEndsText({ endsWhen: { kind: 'ongoing' }, groups: [], endsLine: 'x', endsMonth: '2027-05' })!]) {
      expect(s).not.toMatch(/[—–·;]|\bstage\b|\bstep \d/i);
    }
  });
});

describe('Where you are', () => {
  const stand = { takeHomeMonthly: 11800, rentalMonthly: 1500, spendingMonthly: 8900, freeCashMonthly: 2900, netWorth: 287600,
    assets: [{ key: 'investment', label: 'Investments', value: 230000 }, { key: 'depository', label: 'Cash', value: 70000 }], debts: [{ key: 'loan', label: 'Loans', value: 12400 }] };

  it('splits take-home into paychecks and rent, and says what is left with its sign and share of take-home', () => {
    expect(TYPICAL_MONTH).toBe('A typical month');
    expect(monthlyFigures(stand)).toEqual([
      { key: 'income', label: 'Take-home', value: '$11,800', sub: 'Paychecks $10,300 and rent $1,500', tone: 'neutral' },
      { key: 'spending', label: 'Spending', value: '$8,900', sub: null, tone: 'neutral' },
      { key: 'left', label: 'Left', value: '+$2,900', sub: '25% of take-home', tone: 'brand' },
    ]);
    const over = monthlyFigures({ ...stand, rentalMonthly: 0, spendingMonthly: 17250, freeCashMonthly: -5450 });
    expect(over[0]!.sub).toBeNull();
    expect(over[2]).toEqual({ key: 'left', label: 'Left', value: '-$5,450', sub: '46% over take-home', tone: 'negative' });
    // An older API with no rent figure.
    expect(monthlyFigures({ ...stand, rentalMonthly: undefined })[0]!.sub).toBeNull();
  });

  it('weighs what they own against what they owe', () => {
    // Home's own totals when the API sends them, never a sum of rounded parts.
    expect(worthFigures({ ...stand, assetsTotal: 300001, debtsTotal: 12401 }).map((f) => f.value)).toEqual(['$287,600', '$300,001', '-$12,401']);
    expect(worthFigures(stand)).toEqual([
      { key: 'net-worth', label: 'Net worth', value: '$287,600', sub: null, tone: 'neutral' },
      { key: 'own', label: 'You own', value: '$300,000', sub: null, tone: 'neutral' },
      { key: 'owe', label: 'You owe', value: '-$12,400', sub: null, tone: 'negative' },
    ]);
    expect(worthFigures({ ...stand, debts: [] }).map((f) => f.key)).toEqual(['net-worth', 'own']);
  });

  it('says spending over income in the finding instead of a negative amount left', () => {
    expect(standFinding({ takeHomeMonthly: 11800, freeCashMonthly: -5450 })).toBe('You spend $5,450 a month more than you bring in.');
  });

  it('names the later steps that already meet their targets', () => {
    const T: Record<number, string> = { 4: 'Build a full emergency fund', 5: 'Keep saving at your current rate', 7: 'Pay off low-interest debt' };
    const row = (order: number, status: 'done' | 'now' | 'upcoming', met: boolean) => ({ key: `k${order}`, order, title: T[order] ?? 't', status, evidence: 'e', bar: null, met, phase: null });
    expect(aheadLine([row(1, 'done', true), row(2, 'now', false), row(3, 'upcoming', false)])).toBeNull();
    expect(aheadLine([row(2, 'now', false), row(4, 'upcoming', true)])).toBe('Build a full emergency fund already meets its target, so it is done once you reach it.');
    expect(aheadLine([row(2, 'now', false), row(4, 'upcoming', true), row(5, 'upcoming', true)])).toBe('Build a full emergency fund and keep saving at your current rate already meet their targets, so they are done once you reach them.');
    expect(aheadLine([row(2, 'now', false), row(4, 'upcoming', true), row(5, 'upcoming', true), row(7, 'upcoming', true)])).toBe('Build a full emergency fund, keep saving at your current rate and pay off low-interest debt already meet their targets, so they are done once you reach them.');
  });

  it('labels each status and the phase that handles a step', () => {
    // The journey page's own words.
    expect(PROGRESS_STATUS).toEqual({ done: 'Done', now: 'You are here', upcoming: 'Ahead' });
    expect(phaseHandlesLine('Pay down the card')).toBe('Handled while you pay down the card');
  });
});

import { rowsForSteps } from '../scenarios';
import type { PlanNowStep } from '../api';

describe('rowsForSteps (slice 7c): section 2 matches the Actions rows by seed', () => {
  const step = (key: string, purpose: string, source: PlanNowStep['source'] = 'allocation'): PlanNowStep =>
    ({ key, purpose, title: key, detail: 'd', amountMonthly: null, source });
  const row = (id: string, pathStepKey: string | null, seedKey?: string | null) => ({ id, pathStepKey, seedKey });

  it("gives each step the row whose seedKey is its key, one at most", () => {
    const steps = [step('high-interest-debt', 'high-interest-debt'), step('gap:card:c1', 'high-interest-debt', 'data-gap')];
    const rows = [row('r1', 'high-interest-debt', 'gap:card:c1'), row('r2', 'high-interest-debt', 'high-interest-debt'), row('r3', 'high-interest-debt', 'high-interest-debt')];
    const out = rowsForSteps(steps, rows);
    expect(out.get('high-interest-debt')?.id).toBe('r2');
    expect(out.get('gap:card:c1')?.id).toBe('r1');
    expect(out.size).toBe(2);
  });

  it('falls back to the first unused row with the step\'s purpose for a row written before 7c, never for a data gap', () => {
    const steps = [step('emergency-fund', 'emergency-fund'), step('gap:spending', 'emergency-fund', 'data-gap'), step('invest-rate', 'invest-rate')];
    const rows = [row('old1', 'emergency-fund'), row('old2', 'emergency-fund', null), row('old3', 'invest-rate')];
    const out = rowsForSteps(steps, rows);
    expect(out.get('emergency-fund')?.id).toBe('old1');
    expect(out.has('gap:spending')).toBe(false);
    expect(out.get('invest-rate')?.id).toBe('old3');
  });

  it('never falls back on a row that carries a seed, and prefers the seeded row over an old one', () => {
    const steps = [step('emergency-fund', 'emergency-fund'), step('invest-rate', 'invest-rate')];
    const rows = [row('old', 'emergency-fund'), row('seeded', 'emergency-fund', 'emergency-fund'), row('gone', 'invest-rate', 'a-step-no-longer-set')];
    const out = rowsForSteps(steps, rows);
    expect(out.get('emergency-fund')?.id).toBe('seeded');
    expect(out.has('invest-rate')).toBe(false);
  });

  it('matches nothing with no rows', () => {
    expect(rowsForSteps([step('emergency-fund', 'emergency-fund')], []).size).toBe(0);
  });
});

describe('plain words (owner feedback 2026-11-29)', () => {
  it('no copy helper says stage, step N or Phase N', () => {
    const banned = /\bstages?\b|\bstep \d|\bphase \d/i;
    const T: Record<number, string> = { 4: 'Build a full emergency fund', 5: 'Keep saving at your current rate' };
    const row = (order: number, status: 'done' | 'now' | 'upcoming', met: boolean) => ({ key: `k${order}`, order, title: T[order] ?? 'Invest more', status, evidence: 'e', bar: null, met, phase: null });
    const kinds = ['stage', 'goal', 'new-goal', 'protection'] as const;
    const out: string[] = [
      ...allCopyForTest(),
      ...[[4], [4, 5]].map((o) => aheadLine([row(2, 'now', false), ...o.map((n) => row(n, 'upcoming', true))])!),
      ...['Build the cushion', 'Pay down the card'].map(phaseHandlesLine),
      ...kinds.map((kind) => purposeDrillLabel({ kind, step: kind === 'stage' ? 4 : null })),
      ...kinds.map((kind) => nowStepLink({ key: 'k', source: 'allocation' }, group({ kind, step: kind === 'stage' ? 4 : null }))?.label ?? ''),
      ...kinds.map((kind) => nowStepTag({ source: 'allocation' }, group({ kind, step: kind === 'stage' ? 4 : null })) ?? ''),
      ...[0, 1, 3].flatMap((n) => [null, 'Save the down payment'].map((next) => nowFinding(plan().nowSteps.slice(0, n), { ...plan().phases[0]!, endsMonth: '2029-03' }, next, n !== 3))),
    ];
    for (const line of out) expect(line).not.toMatch(banned);
  });
});

describe('Compare with (slice 7e)', () => {
  const g = (key: string, name: string, reachMonth: string | null) => ({ key, name, reachMonth } as unknown as import('../api').PlanGoalLine);
  it('lists every goal of either plan with the months between their dates', () => {
    expect(goalCompareRows([g('a', 'House', '2029-03'), g('b', 'Kitchen', '2031-10'), g('n', 'Boat', '2032-01')], [g('b', 'Kitchen', '2031-12'), g('a', 'House', '2028-06'), g('x', 'Car', '2030-01')], 'Default')).toEqual([
      { key: 'a', name: 'House', now: '2029-03', was: '2028-06', change: '9 months later', tone: 'negative' },
      { key: 'b', name: 'Kitchen', now: '2031-10', was: '2031-12', change: '2 months sooner', tone: 'positive' },
      { key: 'n', name: 'Boat', now: '2032-01', was: null, change: 'Not in Default', tone: 'neutral' },
      { key: 'x', name: 'Car', now: null, was: '2030-01', change: 'Not in this plan', tone: 'neutral' },
    ]);
  });
  it('lays both plans’ phases on one axis, the ongoing phase to its end', () => {
    const ph = (startsMonth: string, endsMonth: string | null, title: string) => ({ title, startsMonth, endsMonth, endsWhen: { kind: 'ongoing' as const }, groups: [] });
    const t = phaseTimeline([
      { label: 'This plan', phases: [ph('2026-11', '2028-11', 'Save the down payment'), ph('2028-11', null, 'Invest')], current: 0 },
      { label: 'Default', phases: [ph('2026-11', null, 'Invest')], current: 0 },
    ]);
    expect(t.rows[0]!.segments).toEqual([
      { title: 'Save the down payment', left: 0, width: 50, current: true },
      { title: 'Invest', left: 50, width: 50, current: false },
    ]);
    expect(t.rows[1]!.segments[0]).toMatchObject({ left: 0, width: 100 });
    expect(t.ticks.map((x) => x.label)).toEqual(['2027', '2028', '2029', '2030']);
  });
  it('reads a What changed line as bars, dates or words', () => {
    expect(changeBar('Roth IRAs: $400 a month, was $200')).toEqual({ kind: 'money', label: 'Roth IRAs', now: 400, was: 200 });
    expect(changeBar('Get term life insurance: $45 a month, new')).toEqual({ kind: 'money', label: 'Get term life insurance', now: 45, was: null });
    expect(changeBar('Brokerage: none, was $1,200 a month')).toEqual({ kind: 'money', label: 'Brokerage', now: 0, was: 1200 });
    expect(changeBar('Purchase date: March 2029, was June 2028')).toEqual({ kind: 'date', label: 'Purchase date', now: 'March 2029', was: 'June 2028' });
    expect(changeBar('Retirement odds: 79%, was 76%')).toEqual({ kind: 'text', line: 'Retirement odds: 79%, was 76%' });
  });
  it('marks each section that differs from the comparison, never Where you are', async () => {
    const { SHOWN, PLAN } = await import('../../components/scenarios/__tests__/plan-fixtures');
    expect([...sectionDiffers(SHOWN, SHOWN)]).toEqual([]);
    const base = { ...SHOWN, headline: { ...SHOWN.headline, cautiousLastsToAge: null }, plan: PLAN({ risks: [] }) };
    expect([...sectionDiffers(SHOWN, base)].sort()).toEqual(SHOWN.plan!.risks.length ? ['readiness', 'risks'] : ['readiness']);
  });
});

describe('balanceDiff (7e fix 1)', () => {
  it('works the difference out from the balances as shown, so $5.1M against $5.4M reads $300K', () => {
    expect(balanceDiff(5_128_000, 5_400_100)).toEqual({ amount: '$300K', less: true });
    expect(balanceDiff(640_400, 600_200)).toEqual({ amount: '$40K', less: false });
    expect(balanceDiff(5_140_000, 5_120_000)).toBeNull();
  });
});
