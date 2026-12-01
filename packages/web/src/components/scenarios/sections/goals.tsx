import { useState } from 'react';
import { Link } from 'wouter';
import { ChevronRight, Plus } from 'lucide-react';
import type { PlanGoalLine, ScenarioDetailResponse, ScenarioGroup, ScenarioVersionView } from '../../../lib/api';
import { GOALS_EMPTY, SAVE_AS_GOAL, SECTION_ID, VERDICT_LABEL, goalCompareRows, goalStatus, goalsFinding, groupHref, lastsToLabel, monthLabel, usd, type GoalCompareRow } from '../../../lib/scenarios';
import { cn } from '../../../lib/utils';
import { Badge, button, MaskedText, TextLink, vizVar } from '../../uikit';
import { Track } from '../../common/track';
import { Figure, PlanSection } from '../plan-section';
import { GoalDates } from '../goal-dates';
import { goToSection } from '../plan-contents';
import { AsOfToday, isLatest } from './stand';

const ADD_GOAL_HREF = '/goals/new';
const VERDICT_TONE = { on_track: 'positive', needs_attention: 'caution', at_risk: 'negative' } as const;
const ROW = 'grid w-full grid-cols-[22px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-ui-sm px-1 py-3 text-left sm:grid-cols-[22px_minmax(0,1fr)_auto]';

function GoalRow({ g, group, lit, onLit }: { g: PlanGoalLine; group: ScenarioGroup | undefined; lit: boolean; onLit: (k: string | null) => void }) {
  const s = goalStatus(g);
  const isNew = g.kind === 'new-goal';
  const body = (
    <>
      <span className="ui-tnum text-[13px] font-bold text-content-muted">{g.priority}</span>
      <span className="flex min-w-0 flex-col gap-[3px]">
        <span className="font-editorial text-[15px] font-bold leading-[1.3] text-content"><MaskedText text={g.name} /></span>
        <span className="text-[12.5px] text-content-muted ui-tnum">
          <MaskedText text={g.wantedBy ? `${usd(g.target)} by ${monthLabel(g.wantedBy)}` : usd(g.target)} />
        </span>
        <span className="mt-0.5 max-w-[240px] [&>div]:h-[5px]">
          <Track pct={g.target > 0 ? (g.saved / g.target) * 100 : 0} color={vizVar(g.priority)} />
        </span>
        {g.why && <span className="text-[12.5px] leading-[1.4] text-content-secondary"><MaskedText text={g.why} /></span>}
      </span>
      <span className="flex flex-wrap items-center justify-end gap-2 text-content-faint max-sm:col-start-2 max-sm:justify-start">
        {isNew && <Badge tone="brand">New</Badge>}
        <Badge tone={s.tone}>{s.text}</Badge>
        {isNew ? null : <ChevronRight className="h-4 w-4" aria-hidden />}
      </span>
    </>
  );
  return (
    <li
      data-goal-row
      onPointerEnter={(e) => { if (e.pointerType !== 'touch') onLit(g.key); }}
      onPointerLeave={() => onLit(null)}
      className={cn('border-t border-line first:border-t-0', lit && 'bg-brand-softer')}
    >
      {g.kind === 'goal' ? (
        <Link href={`/plans/savings/${g.key.slice('goal:'.length)}`} className={cn(ROW, 'ui-focus [@media(hover:hover)]:hover:bg-brand-softer')}>{body}</Link>
      ) : (
        <div className={ROW}>
          {body}
        </div>
      )}
      {isNew && group && (
        <div className="-mt-2 flex justify-end pb-3 pr-1">
          <TextLink href={groupHref(group)}>{SAVE_AS_GOAL}</TextLink>
        </div>
      )}
    </li>
  );
}

const CHANGE_INK: Record<GoalCompareRow['tone'], string> = { positive: 'text-positive', negative: 'text-negative', neutral: 'text-content-muted' };

/** Compare with (slice 7e): when this plan and the comparison reach each goal, and the difference. */
function GoalCompare({ rows, name }: { rows: GoalCompareRow[]; name: string }) {
  const cols = 'grid grid-cols-[minmax(0,1fr)_76px_76px] items-baseline gap-x-3 sm:grid-cols-[minmax(0,1fr)_92px_92px_132px]';
  return (
    <Figure title={`Reach dates against ${name}`}>
      <ul data-goal-compare className="text-[13.5px]">
        <li aria-hidden className={cn(cols, 'pb-1.5 text-[12px] font-semibold text-content-muted')}>
          <span>Goal</span><span>This plan</span><span><MaskedText text={name} /></span><span className="hidden sm:block" />
        </li>
        {rows.map((r) => (
          <li key={r.key} className={cn(cols, 'border-t border-line py-2 max-sm:gap-y-0.5')}>
            <span className="truncate font-semibold text-content"><MaskedText text={r.name} /></span>
            <span className="ui-tnum text-content">{r.now ? monthLabel(r.now) : '-'}</span>
            <span className="ui-tnum text-content-secondary">{r.was ? monthLabel(r.was) : '-'}</span>
            <span className={cn('text-[12.5px] font-semibold max-sm:col-span-3', CHANGE_INK[r.tone])}><MaskedText text={r.change} /></span>
          </li>
        ))}
      </ul>
    </Figure>
  );
}

/**
 * Section 4 (UX design §3.2): the goals in the plan's order, each with the
 * date the plan reaches it against the date it is wanted by, then retirement.
 * Every status is code's. Hovering a row lights its line in the figure.
 */
export function GoalsSection({ number, detail, shown }: { number: number; detail: ScenarioDetailResponse; shown: ScenarioVersionView }) {
  const [lit, setLit] = useState<string | null>(null);
  const plan = shown.plan;
  if (!plan) return null;
  const goals = plan.goals;
  const groups = plan.phases[plan.currentPhase]?.groups ?? [];
  const r = shown.retirement && !shown.retirement.notComputable ? shown.retirement.readiness : null;
  // The goal dates are computed live, from this month.
  const now = new Date().toISOString().slice(0, 7);
  const base = detail.baseline?.view.plan ? { name: detail.baseline.label, goals: detail.baseline.view.plan.goals } : null;
  const ghost = base ? { name: base.name, months: new Map(base.goals.filter((g) => g.reachMonth).map((g) => [g.key, g.reachMonth!])) } : null;
  // Only when some goal has a date on either side: a list of dashes says nothing the rows below do not.
  const compareRows = base ? goalCompareRows(goals, base.goals, base.name) : [];
  const showCompare = compareRows.some((r) => r.now || r.was);
  return (
    <PlanSection id={SECTION_ID.goals} number={number} title="Goals" finding={goals.length === 0 ? GOALS_EMPTY : goalsFinding(goals)}>
      {!isLatest(detail, shown) && <AsOfToday />}
      {goals.some((g) => g.reachMonth && g.wantedBy) && (
        <Figure title="Goal dates">
          <div className="hidden sm:block"><GoalDates goals={goals} now={now} lit={lit} onLit={setLit} narrow={false} ghost={ghost} /></div>
          <div className="sm:hidden"><GoalDates goals={goals} now={now} lit={lit} onLit={setLit} narrow ghost={ghost} /></div>
        </Figure>
      )}
      {showCompare && <GoalCompare rows={compareRows} name={base!.name} />}
      {(goals.length > 0 || r) && (
        <ul className="mt-3.5 rounded-ui-md border border-line bg-panel px-3.5 py-1">
          {goals.map((g) => <GoalRow key={g.key} g={g} group={groups.find((x) => x.purpose === g.key)} lit={lit === g.key} onLit={setLit} />)}
          {r && (
            <li data-goal-row className="border-t border-line first:border-t-0">
              <button type="button" data-print-keep="grid" onClick={() => goToSection(SECTION_ID.readiness)} className={cn(ROW, 'ui-focus [@media(hover:hover)]:hover:bg-brand-softer')}>
                <span className="ui-tnum text-[13px] font-bold text-content-muted">{goals.length + 1}</span>
                <span className="flex min-w-0 flex-col gap-[3px]">
                  <span className="font-editorial text-[15px] font-bold leading-[1.3] text-content">Retire at {r.retirementAge}</span>
                  <span className="text-[12.5px] text-content-muted ui-tnum">Money lasts to {lastsToLabel(shown.headline.cautiousLastsToAge, r.planThroughAge)}</span>
                </span>
                <span className="flex items-center gap-2 text-content-faint max-sm:col-start-2">
                  <Badge tone={VERDICT_TONE[r.verdict]}>{r.successRate}% {VERDICT_LABEL[r.verdict]}</Badge>
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </span>
              </button>
            </li>
          )}
        </ul>
      )}
      <div className="plan-print-hide mt-3.5 flex justify-end">
        <Link href={ADD_GOAL_HREF} className={button({ variant: 'neutral', size: 'sm' })}>
          <Plus className="h-3.5 w-3.5" aria-hidden />
          Add goal
        </Link>
      </div>
    </PlanSection>
  );
}
