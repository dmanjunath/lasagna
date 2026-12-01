import { useState } from 'react';
import { Link } from 'wouter';
import { Check, ChevronRight } from 'lucide-react';
import type { PlanProgressRow, ScenarioDetailResponse, ScenarioVersionView } from '../../../lib/api';
import {
  AS_OF_TODAY, JOURNEY_HREF, TYPICAL_MONTH, WHERE_YOU_ARE, MONEY_TODAY, PROGRESS_STATUS, SECTION_ID, YOUR_PROGRESS, aheadLine, monthlyFigures, phaseHandlesLine, phaseTitle, standFinding, usd, worthFigures,
  type MoneyFigure,
} from '../../../lib/scenarios';
import { cn } from '../../../lib/utils';
import { Badge, Legend, MaskedText, vizVar } from '../../uikit';
import { AllocationBar } from '../../common/allocation-bar';
import { Track } from '../../common/track';
import { SUBSECTION_TITLE } from '../layout';
import { Figure, PlanSection } from '../plan-section';

/** Whether the shown version is the latest ready one. Older versions read today's figures, and say so. */
export function isLatest(detail: Pick<ScenarioDetailResponse, 'versions'>, shown: Pick<ScenarioVersionView, 'version'>): boolean {
  return (detail.versions.find((v) => v.status === 'ready')?.version ?? shown.version) === shown.version;
}

/** "Figures as of today." under a finding, on a version older than the latest. */
export function AsOfToday() {
  return <p className="mt-1.5 text-[13px] text-content-muted">{AS_OF_TODAY}</p>;
}

const FIGURE_TONE: Record<MoneyFigure['tone'], string> = {
  neutral: 'text-content',
  brand: 'text-[rgb(var(--ui-brand-ink))]',
  negative: 'text-negative',
};

/** Labelled totals over a bar. Side by side from sm up, label and value on one line below it. */
function Figures({ items }: { items: MoneyFigure[] }) {
  return (
    <dl className="grid gap-2.5 sm:grid-cols-3 sm:gap-4">
      {items.map((f) => (
        <div key={f.key} data-money={f.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 sm:grid-cols-1">
          <dt className="text-[12.5px] font-semibold text-content-muted">{f.label}</dt>
          <dd className={cn('ui-tnum text-[18px] font-bold leading-[1.3]', FIGURE_TONE[f.tone])}><MaskedText text={f.value} /></dd>
          {f.sub && <dd className="col-span-2 text-[12.5px] text-content-muted ui-tnum sm:col-span-1"><MaskedText text={f.sub} /></dd>}
        </div>
      ))}
    </dl>
  );
}

/** The journey's state pill (financial-level.tsx StatePill), in this section's words. */
function StatusPill({ status }: { status: PlanProgressRow['status'] }) {
  const label = PROGRESS_STATUS[status];
  if (status === 'now') {
    return <Badge tone="brand" size="sm" dot className="gap-1" style={{ boxShadow: 'inset 0 0 0 1.5px var(--ui-brand-ring)' }}>{label}</Badge>;
  }
  if (status === 'done') return <Badge tone="brand" size="sm" className="gap-1"><Check className="h-3 w-3" strokeWidth={3} aria-hidden />{label}</Badge>;
  return <Badge size="sm" className="gap-1">{label}</Badge>;
}

const ROW = 'grid w-full grid-cols-[22px_minmax(0,1fr)] items-start gap-x-3 gap-y-2 rounded-ui-sm px-1 py-3 text-left sm:grid-cols-[22px_minmax(0,1fr)_auto]';

function ProgressRow({ r, phaseName }: { r: PlanProgressRow; phaseName: string | null }) {
  const body = (
    <>
      <span className="ui-tnum pt-[2px] text-[13px] font-bold text-content-muted">{r.order}</span>
      <span className="flex min-w-0 flex-col gap-[3px]">
        <span className="font-editorial text-[15px] font-bold leading-[1.3] text-content"><MaskedText text={r.title} /></span>
        <span className="text-[12.5px] text-content-muted ui-tnum"><MaskedText text={r.evidence} /></span>
        {r.bar !== null && (
          <span role="progressbar" aria-label={`Step ${r.order}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={r.bar} className="mt-0.5 block max-w-[240px] [&>div]:h-[5px]">
            <Track pct={r.bar} color="rgb(var(--ui-brand))" />
          </span>
        )}
        {phaseName && <span className="text-[12.5px] text-content-secondary">{phaseHandlesLine(phaseName)}</span>}
      </span>
      <span className="flex items-center gap-2 pt-[1px] text-content-faint max-sm:col-start-2">
        <StatusPill status={r.status} />
        {r.status === 'now' && <ChevronRight className="h-4 w-4" aria-hidden />}
      </span>
    </>
  );
  return (
    <li data-progress-row className="border-t border-line first:border-t-0">
      {r.status === 'now' ? (
        <Link href={JOURNEY_HREF} className={cn(ROW, 'ui-focus [@media(hover:hover)]:hover:bg-brand-softer')}>{body}</Link>
      ) : (
        <div className={ROW}>{body}</div>
      )}
    </li>
  );
}

/**
 * Section 3, Where you are: all computed, all live. The money today (income
 * with its rent, spending and what is left, then what they own and owe by
 * account type), then every journey step from the journey page's own view,
 * each with its own measure and the phase that funds it.
 */
export function StandSection({ number, detail, shown }: { number: number; detail: ScenarioDetailResponse; shown: ScenarioVersionView }) {
  const [hovered, setHovered] = useState<string | null>(null);
  const s = shown.plan?.stand;
  if (!s) return null;
  const progress = shown.plan?.progress ?? [];
  const free = Math.max(0, s.freeCashMonthly);
  const spending = Math.max(0, s.spendingMonthly ?? s.takeHomeMonthly - s.freeCashMonthly);
  // From slot 2: slot 1 is the brand green in some designs (Noodle), and green here means progress and what is left.
  const slices = s.assets.map((a, i) => ({ key: a.key, label: a.label, value: a.value, color: vizVar(i + 2) }));
  const ahead = aheadLine(progress);
  return (
    <PlanSection id={SECTION_ID.stand} number={number} title={WHERE_YOU_ARE} finding={standFinding(s)}>
      {!isLatest(detail, shown) && <AsOfToday />}
      <h3 className={cn(SUBSECTION_TITLE, 'mt-6')}>{MONEY_TODAY}</h3>
      {s.takeHomeMonthly > 0 && (
        <Figure title={TYPICAL_MONTH} className="mt-3">
          <Figures items={monthlyFigures(s)} />
          <div className="mt-3.5 flex h-9 gap-0.5 overflow-hidden rounded-ui-sm text-[12.5px] font-bold" aria-hidden>
            {spending > 0 && (
              <span className="flex items-center overflow-hidden whitespace-nowrap px-2.5 text-content-secondary" style={{ flexGrow: spending, background: 'rgb(var(--ui-content) / 0.14)' }}>
                Spending
              </span>
            )}
            {free > 0 && (
              <span className="flex items-center overflow-hidden whitespace-nowrap bg-brand px-2.5 text-brand-fg" style={{ flexGrow: free }}>
                Left
              </span>
            )}
          </div>
        </Figure>
      )}
      {slices.length > 0 && (
        <Figure title="What you own and owe">
          <Figures items={worthFigures(s)} />
          <div className="mt-3.5"><AllocationBar slices={slices} hovered={hovered} onHover={setHovered} /></div>
          <Legend
            className="mt-2.5"
            items={[
              ...slices.map((a) => ({ key: a.key, label: <><span>{a.label}</span> <MaskedText text={usd(a.value)} /></>, color: a.color })),
              ...s.debts.map((d) => ({
                key: `debt-${d.key}`,
                label: <><span>{d.label}</span> <MaskedText text={`-${usd(d.value)}`} /></>,
                color: 'transparent',
                swatchStyle: { border: '1.5px dashed rgb(var(--ui-negative))' },
              })),
            ]}
          />
        </Figure>
      )}
      {progress.length > 0 && (
        <>
          <h3 className={SUBSECTION_TITLE}>{YOUR_PROGRESS}</h3>
          {ahead && <p className="mt-2 max-w-[62ch] text-[14.5px] leading-[1.5] text-content-secondary">{ahead}</p>}
          <ol className="mt-3 rounded-ui-md border border-line bg-panel px-3.5 py-1">
            {progress.map((r) => {
              const p = r.phase !== null ? shown.plan?.phases[r.phase - 1] : undefined;
              return <ProgressRow key={r.key} r={r} phaseName={p ? phaseTitle(p) : null} />;
            })}
          </ol>
        </>
      )}
    </PlanSection>
  );
}
