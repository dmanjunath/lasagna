import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ScenarioDetailResponse, ScenarioVersionView } from '../../../lib/api';
import { ArrowRight } from 'lucide-react';
import { SECTION_ID, changeBar, shortToken, takeaways, usd, whatChangedLead, type Takeaway } from '../../../lib/scenarios';
import { cn } from '../../../lib/utils';
import { MaskedText } from '../../uikit';
import { OddsMeter } from '../../common/odds-meter';
import { PlanSection } from '../plan-section';
import { goToSection } from '../plan-contents';
import { PhaseGlance } from '../phase-glance';

const TONE: Record<Takeaway['tone'], string> = {
  positive: 'text-positive',
  negative: 'text-negative',
  caution: 'text-caution',
  brand: 'text-[rgb(var(--ui-brand-ink))]',
  neutral: 'text-content',
};

/** "Label: value, was old" with the label bold and the old value muted. */
export function ChangeLine({ line }: { line: string }) {
  const m = /^([^:]+):\s(.+?)(,\swas\s.+)?$/.exec(line);
  if (!m) return <MaskedText text={line} />;
  return (
    <>
      <span className="font-semibold text-content"><MaskedText text={`${m[1]}:`} /></span>{' '}
      <MaskedText text={m[2]} />
      {m[3] && <span className="text-content-muted"><MaskedText text={m[3]} /></span>}
    </>
  );
}

/**
 * The change list behind "See changes" (mockup `changeBars`, slice 7e): a
 * money line as was-to-now bars on one scale (the old amount dashed, the
 * ghost encoding), a date as was-to-now, anything else as its words.
 */
export function ChangeBars({ changes }: { changes: readonly string[] }) {
  const bars = changes.map(changeBar);
  const max = Math.max(1, ...bars.flatMap((b) => (b.kind === 'money' ? [b.now, b.was ?? 0] : [])));
  const w = (v: number) => `${Math.max(2, (v / max) * 100)}%`;
  return (
    <ul data-change-bars className="mt-2.5 divide-y divide-line rounded-ui-md border border-line bg-panel px-3.5">
      {bars.map((b, i) => (
        <li key={i} className="grid gap-1.5 py-2.5 text-[13.5px] sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] sm:items-center sm:gap-4">
          {b.kind === 'text' ? (
            <span className="text-content-secondary ui-tnum sm:col-span-2"><ChangeLine line={b.line} /></span>
          ) : (
            <>
              <span className="font-semibold text-content"><MaskedText text={b.label} /></span>
              {b.kind === 'date' ? (
                <span className="inline-flex items-center gap-1.5 ui-tnum">
                  <span className="text-content-muted">{b.was}</span>
                  <ArrowRight className="h-3 w-3 text-content-faint" aria-label="to" />
                  <b className="text-content">{b.now}</b>
                </span>
              ) : (
                <span className="flex flex-col gap-1">
                  {b.was === null ? (
                    <span className="text-[12px] font-semibold text-[rgb(var(--ui-brand-ink))]">New</span>
                  ) : (
                    <span className="flex items-center gap-2"><span className="h-2 rounded-[3px] border-[1.5px] border-dashed border-line-strong" style={{ width: w(b.was) }} aria-hidden /><span className="shrink-0 text-[12px] text-content-muted ui-tnum"><MaskedText text={`was ${usd(b.was)}`} /></span></span>
                  )}
                  <span className="flex items-center gap-2"><span className="h-2 rounded-[3px] bg-content-secondary" style={{ width: w(b.now) }} aria-hidden /><span className="shrink-0 text-[12px] font-semibold text-content ui-tnum"><MaskedText text={b.now === 0 ? 'none' : `${usd(b.now)} a month`} /></span></span>
                </span>
              )}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Section 1 (UX design §3.1): where they are on the journey, then the "since" line with the change list behind
 * "See changes", the plan's own summary as the lede, and three numbered
 * takeaways from code, each a jump to the section that proves it. With two
 * phases or more, the plan at a glance under them jumps to section 5.
 */
export function SummarySection({ number, detail, shown }: { number: number; detail: ScenarioDetailResponse; shown: ScenarioVersionView }) {
  const [open, setOpen] = useState(false);
  const lead = detail.isDefault ? null : whatChangedLead(shown, detail.source);
  const rows = takeaways(shown, detail.defaultHeadline, detail.isDefault);
  const r = shown.retirement && !shown.retirement.notComputable ? shown.retirement.readiness : null;
  const position = shown.plan?.positionLine ?? null;
  return (
    <PlanSection id={SECTION_ID.summary} number={number} title="Summary">
      {position && <p data-position className="mt-2 max-w-[62ch] text-[15px] font-semibold leading-[1.5] text-content">{position}</p>}
      {(lead || shown.changes.length > 0) && (
        <p className="mt-2 text-[13.5px] leading-[1.5] text-content-muted">
          {lead && <ChangeLine line={lead} />}
          {shown.changes.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              className="plan-print-hide ui-focus ml-1 inline-flex items-center rounded-ui-xs font-semibold max-sm:min-h-touch text-[rgb(var(--ui-brand-ink))] [@media(hover:hover)]:hover:underline"
            >
              {open ? 'Hide changes' : 'See changes'}
            </button>
          )}
        </p>
      )}
      {open && <ChangeBars changes={shown.changes} />}
      {shown.plan?.summary && (
        <p className="mt-2.5 max-w-[62ch] text-[17px] leading-[1.6] text-content">
          <MaskedText text={shown.plan.summary} />
        </p>
      )}
      {rows.length > 0 && (
        <ol className="mt-[18px] border-t border-line">
          {rows.map((t) => (
            <li key={`${t.section}-${t.token}`} data-takeaway className="border-b border-line">
              <button
                type="button"
                data-print-keep="grid"
                onClick={() => goToSection(SECTION_ID[t.section])}
                className="ui-focus grid w-full grid-cols-[70px_minmax(0,1fr)_16px] items-center gap-3.5 rounded-ui-sm px-1.5 py-3 text-left transition-colors sm:grid-cols-[88px_minmax(0,1fr)_16px] [@media(hover:hover)]:hover:bg-brand-softer"
              >
                <span className="flex flex-col gap-[5px]">
                  <b className={cn('whitespace-nowrap font-editorial text-[20px] font-bold leading-none ui-tnum', TONE[t.tone])}>
                    <MaskedText text={shortToken(t.token)} />
                  </b>
                  {t.meter !== null && r && <OddsMeter value={t.meter} target={r.targetSuccess} verdict={r.verdict} compact />}
                </span>
                <span className="text-[14.5px] leading-[1.45] text-content"><MaskedText text={t.text} /></span>
                <ChevronRight className="h-4 w-4 text-content-faint" aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      )}
      {shown.plan && shown.plan.phases.length > 1 && (
        <button
          type="button"
          data-glance
          onClick={() => goToSection(SECTION_ID.phases)}
          className="plan-print-hide ui-focus mt-3.5 block w-full rounded-ui-sm px-1.5 py-1.5 text-left transition-colors [@media(hover:hover)]:hover:bg-brand-softer"
        >
          <PhaseGlance phases={shown.plan.phases} current={shown.plan.currentPhase} />
        </button>
      )}
    </PlanSection>
  );
}
