import { useState } from 'react';
import { ChevronDown, ChevronUp, TrendingUp } from 'lucide-react';
import type { ScenarioDetailResponse, ScenarioVersionView } from '../../../lib/api';
import { NOT_COMPUTABLE, RETIREMENT_AGE_HREF, SECTION_ID, VERDICT_LABEL, balanceDiff, lastsToLabel, noRetirementToCompare, readinessFinding } from '../../../lib/scenarios';
import { formatMoney, cn } from '../../../lib/utils';
import { MaskedText, TextLink } from '../../uikit';
import { InfoPopover } from '../../common/InfoPopover';
import { OddsMeter } from '../../common/odds-meter';
import { DrawdownTable } from '../drawdown-table';
import { Figure, NextLink, PlanSection } from '../plan-section';
import { FanChart, FanLegend } from '../fan-chart';
import { PayingEachYear } from '../year-bars';
import { LeversPlot } from '../levers-plot';
import { fanFinding, leverFigure, pointsDelta, shortMoney, yearRows, yearsCaption } from '../../../lib/retirement-figures';

const VERDICT_INK = { on_track: 'text-[rgb(var(--ui-brand-ink))]', needs_attention: 'text-caution', at_risk: 'text-negative' } as const;
const LABEL = 'text-[12.5px] font-semibold text-content-muted';
const FIGURE = 'font-editorial text-[26px] font-bold leading-none tracking-[-0.02em] ui-tnum';

/**
 * Section 6 (UX design §3.4, slice 7e): the readiness strip (odds, how long
 * the money lasts in weak markets, the balance at retirement, each with its
 * difference from the comparison), the projected balance fan, paying for each
 * year (bars, markers, the year card, every year behind a disclosure) and what
 * moves the odds. `#in-retirement` stays as an alias anchor so old links land.
 */
/** A delta line under a strip figure, against the comparison: muted when the same, plain ink otherwise. */
function Delta({ text }: { text: string | null }) {
  if (!text) return null;
  return <div data-delta className={cn('mt-2 text-[12.5px] font-semibold', text.startsWith('Same as') ? 'text-content-muted' : 'text-content-secondary')}><MaskedText text={text} /></div>;
}

/** How long the money lasts against the comparison, honest when one of them lasts past the plan's end. */
function lastsDelta(now: number | null, was: number | null, through: number, name: string): string {
  if (now === was) return `Same as ${name}`;
  if (now === null) return `${name} runs out at ${was}`;
  if (was === null) return `${name} lasts past ${through}`;
  const d = Math.abs(now - was);
  return `${d} ${d === 1 ? 'year' : 'years'} ${now > was ? 'longer' : 'shorter'} than ${name}`;
}

export function ReadinessSection({ number, detail, shown }: { number: number; detail: ScenarioDetailResponse; shown: ScenarioVersionView }) {
  const [every, setEvery] = useState(false);
  const r = shown.retirement;
  if (!r) return null;
  const alias = <span id="in-retirement" className="block scroll-mt-[calc(env(safe-area-inset-top)+4rem)] md:scroll-mt-4" aria-hidden />;
  if (r.notComputable) {
    return (
      <PlanSection id={SECTION_ID.readiness} number={number} title="In retirement" finding={NOT_COMPUTABLE.body}>
        {alias}
        <div className="mt-[22px] flex h-[200px] flex-col items-center justify-center gap-2.5 rounded-ui-md border border-dashed border-line-strong text-content-muted">
          <TrendingUp className="h-7 w-7" aria-hidden />
          <TextLink href={RETIREMENT_AGE_HREF}>{NOT_COMPUTABLE.action}</TextLink>
        </div>
      </PlanSection>
    );
  }
  const rd = r.readiness;
  // The comparison (Compare with). An API before it: a what-if shows the Default's odds as before.
  const cmp = detail.baseline ?? null;
  const cmpR = cmp?.view.retirement && !cmp.view.retirement.notComputable ? cmp.view.retirement : null;
  const baseline = cmp ? cmpR?.readiness.successRate ?? null : detail.compare ? null : detail.isDefault ? null : detail.defaultHeadline?.successRate ?? null;
  const baselineName = cmp ? cmp.label : 'Default';
  // Money lasts to is the more cautious age. The fan marks weak markets alone (an older API: the same age).
  const lasts = shown.headline.cautiousLastsToAge;
  const weak = shown.headline.weakMarketsLastsToAge !== undefined ? shown.headline.weakMarketsLastsToAge : lasts;
  const atRetirement = shown.headline.balanceAtRetirement;
  const schedule = r.schedule?.computed && r.schedule.rows.length > 0 ? r.schedule : null;
  const levers = leverFigure(rd.successRate, r.levers);
  const year0 = new Date(rd.generatedAt).getUTCFullYear();
  const cmpAt = cmp?.view.headline.balanceAtRetirement ?? null;
  return (
    <PlanSection id={SECTION_ID.readiness} number={number} title="In retirement" finding={readinessFinding(rd)}>
      {alias}
      {cmp && !cmpR && <p data-no-compare className="mt-3 text-[13.5px] text-content-muted"><MaskedText text={noRetirementToCompare(cmp.label)} /></p>}
      <div className="mt-[18px] grid gap-6 border-y border-line py-[18px] sm:grid-cols-3 sm:gap-5">
        <div>
          <div className={LABEL}>Retirement odds</div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
            <b className={FIGURE}>{rd.successRate}%</b>
            <span className={cn('text-[13px] font-bold', VERDICT_INK[rd.verdict])}>{VERDICT_LABEL[rd.verdict]}</span>
          </div>
          <div className="mt-3.5">
            <OddsMeter value={rd.successRate} target={rd.targetSuccess} verdict={rd.verdict} baseline={baseline} baselineName={baselineName} />
          </div>
          <Delta text={cmpR ? pointsDelta(rd.successRate, cmpR.readiness.successRate, cmp!.label) : null} />
        </div>
        <div>
          <div className={cn(LABEL, 'flex items-center gap-1')}>
            Money lasts to
            <InfoPopover label="About money lasts to" triggerClassName="max-sm:-my-3 max-sm:min-h-touch max-sm:min-w-touch">The earlier of two ages: weak markets (the path a quarter of outcomes do worse than), or the year by year plan once tax is counted.</InfoPopover>
          </div>
          <div className="mt-1.5">
            <b className={cn(FIGURE, lasts !== null && 'text-negative')}>{lastsToLabel(lasts, rd.planThroughAge)}</b>
          </div>
          <Delta text={cmpR ? lastsDelta(lasts, cmp!.view.headline.cautiousLastsToAge, rd.planThroughAge, cmp!.label) : null} />
        </div>
        {atRetirement !== null && (
          <div>
            <div className={LABEL}>At retirement</div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
              <b className={FIGURE}><MaskedText text={shortMoney(atRetirement)} /></b>
              <span className="text-[12.5px] font-semibold text-content-muted">median</span>
            </div>
            <Delta text={cmpR && cmpAt !== null ? ((d) => (d ? `${d.less ? '-' : '+'}${d.amount} against ${cmp!.label}` : `Same as ${cmp!.label}`))(balanceDiff(atRetirement, cmpAt)) : null} />
          </div>
        )}
      </div>

      <Figure
        title="Projected balance"
        caption={[fanFinding(rd.growth, weak, rd.planThroughAge), r.note].filter(Boolean).join(' ') || null}
        info={
          <InfoPopover label="About this chart" triggerClassName="max-sm:-my-3 max-sm:min-h-touch max-sm:min-w-touch">
            The line is the middle of 1,000 market paths, and the band holds the middle half. Drag across it, or focus it and use the arrow keys, to read an age.
            {rd.blendedExpectedReturn > 0 && <> {(rd.blendedExpectedReturn * 100).toFixed(1)}% blended expected return.</>}
          </InfoPopover>
        }
      >
        <FanChart
          growth={rd.growth}
          currentAge={rd.currentAge}
          retirementAge={rd.retirementAge}
          runsOutAge={weak}
          year0={year0}
          baseline={cmpR ? { name: cmp!.label, growth: cmpR.readiness.growth } : null}
        />
        <FanLegend baselineName={cmpR ? cmp!.label : null} />
      </Figure>

      {schedule ? (
        <Figure
          title="Paying for each year"
          caption={yearsCaption(yearRows(schedule), weak)}
          info={
            <InfoPopover label="About paying for each year" triggerClassName="max-sm:-my-3 max-sm:min-h-touch max-sm:min-w-touch">
              Each bar is one year of retirement, stacked by what pays for it: Social Security, then your accounts in the numbered order, most tax-efficient first. The hatched part is tax. The line is what you spend. Legend balances are today's.
            </InfoPopover>
          }
        >
          <PayingEachYear schedule={schedule} drawdownOrder={rd.drawdownOrder} baseline={cmpR ? { name: cmp!.label, schedule: cmpR.schedule?.computed ? cmpR.schedule : null } : null} />
          <button
            type="button"
            aria-expanded={every}
            onClick={() => setEvery((v) => !v)}
            className="plan-print-hide ui-focus mt-3 inline-flex items-center gap-1 rounded-ui-xs text-[13.5px] font-semibold text-[rgb(var(--ui-brand-ink))] max-sm:min-h-touch [@media(hover:hover)]:hover:underline"
          >
            {every ? 'Hide every year' : 'See every year'}
            {every ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
          </button>
          {every && <div className="mt-3"><DrawdownTable schedule={schedule} expectedReturn={rd.blendedExpectedReturn} /></div>}
        </Figure>
      ) : rd.drawdownOrder.length > 0 ? (
        <Figure title="Paying for each year">
          <p className="text-[12.5px] leading-[1.5] text-content-muted">Which accounts to spend first, most tax-efficient first. Balances today.</p>
          <ol className="mt-1 divide-y divide-line">
            {rd.drawdownOrder.map((u, i) => (
              <li key={u.bucket} className="flex items-center justify-between gap-3 py-2.5">
                <span className="inline-flex min-w-0 items-center gap-3">
                  <span className="ui-tnum inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-panel text-[12px] font-bold text-content-secondary">{i + 1}</span>
                  <span className="truncate text-[14px] font-semibold text-content">{u.label}</span>
                </span>
                <span className="ui-tnum shrink-0 text-[14px] font-bold text-content"><MaskedText text={formatMoney(u.balance, true)} /></span>
              </li>
            ))}
          </ol>
        </Figure>
      ) : null}

      {levers && (
        <Figure title="What moves your odds" caption={levers.same ?? 'Each row reruns the plan with one change.'}>
          <LeversPlot rows={levers.rows} notes={levers.notes} target={rd.targetSuccess} />
        </Figure>
      )}

      <NextLink href="/retirement">Try other retirement ages</NextLink>
    </PlanSection>
  );
}
