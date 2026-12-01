import { useState } from 'react';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import type { PlanPhaseView, ScenarioDetailResponse, ScenarioGroup, ScenarioPlanView, ScenarioVersionView } from '../../../lib/api';
import {
  NO_MONTHLY, SECTION_ID, phaseTimeline, purposeDrillLabel, repeatsFocus, seeStepsLine, shortReason, groupHref, monthlyLine, phaseEndsText, phaseMoneyLine, phaseSpanLine, phaseTitle, purposeColors, usd,
} from '../../../lib/scenarios';
import { cn } from '../../../lib/utils';
import { Button, MaskedText, TextLink, vizVar } from '../../uikit';
import { AllocationBar } from '../../common/allocation-bar';
import { Figure, PlanSection } from '../plan-section';
import { goToSection } from '../plan-contents';


/** One funded purpose (mockup `.mrow`): swatch, step, title, the reason, the amount. Opens to its accounts and the page it is done on. */
function PurposeRow({ g, color, lit, onLit }: { g: ScenarioGroup; color: string; lit: boolean; onLit: (k: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const why = g.allocations[0]?.why ?? '';
  return (
    <li onPointerEnter={(e) => { if (e.pointerType !== 'touch') onLit(g.purpose); }} onPointerLeave={() => onLit(null)}>
      <button
        type="button"
        aria-expanded={open}
        data-print-keep="grid"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'ui-focus grid w-full grid-cols-[12px_minmax(0,1fr)_auto_16px] items-start gap-3 rounded-ui-sm px-0 py-3 sm:px-2 text-left transition-colors [@media(hover:hover)]:hover:bg-brand-softer',
          lit && 'bg-brand-softer',
        )}
      >
        <span className={cn('h-3 w-3 rounded', g.kind === 'stage' ? 'mt-[3px]' : 'mt-[18px]')} style={{ background: color }} aria-hidden />
        <span className="min-w-0">
          {g.kind !== 'stage' && <span className="block text-[12px] font-semibold leading-[1.2] text-content-muted">{g.kind === 'protection' ? 'Protection' : 'Goal'}</span>}
          {/* Under the phase's own title, so it reads as a detail of it, not a second heading. */}
          <span className="block text-[14px] font-semibold leading-[1.3] text-content-secondary"><MaskedText text={g.title} /></span>
          {why && (
            <span className="mt-0.5 block text-[12.5px] leading-[1.35] text-content-muted">
              <span className="sm:hidden"><MaskedText text={open ? why : shortReason(why, 60)} /></span>
              <span className="hidden sm:inline"><MaskedText text={open ? why : shortReason(why)} /></span>
            </span>
          )}
        </span>
        <span className="ui-tnum self-center text-[14.5px] font-bold text-content"><MaskedText text={usd(g.totalMonthly)} /></span>
        {open ? <ChevronDown className="h-4 w-4 self-center text-content-faint" aria-hidden /> : <ChevronRight className="h-4 w-4 self-center text-content-faint" aria-hidden />}
      </button>
      {open && (
        <div className="flex flex-col gap-2 pb-4 pl-8 pr-2 pt-0.5">
          {g.allocations.map((a, i) => (
            <div key={i} className="flex max-w-[380px] justify-between gap-3 text-[13.5px] font-semibold text-content">
              <span className="min-w-0"><MaskedText text={a.account} /></span>
              <span className="ui-tnum shrink-0"><MaskedText text={usd(a.amountMonthly)} /></span>
            </div>
          ))}
          <div className="plan-print-hide"><TextLink href={groupHref(g)}>{purposeDrillLabel(g)}</TextLink></div>
        </div>
      )}
    </li>
  );
}

/** "Why this order: …", the phase's reason for its place in the plan. */
function WhyOrder({ focus, labelled }: { focus: string; labelled: boolean }) {
  return (
    <p className="max-w-[64ch] text-[13.5px] text-content-secondary">
      {/* "Order" only means something with more than one phase. With one, the reason still explains the split. */}
      {labelled && <><b className="font-semibold text-content">Why this order:</b>{' '}</>}<MaskedText text={focus} />
    </p>
  );
}

/**
 * A phase that funds one thing: the row already says its amount and where it
 * goes, so its reason, accounts and link show directly. Its reason is left out
 * when "Why this order" already says it, so the phase explains itself once.
 */
function OnePurpose({ g, focus, labelled }: { g: ScenarioGroup; focus: string | null; labelled: boolean }) {
  const why = g.allocations[0]?.why ?? '';
  return (
    <div className="flex flex-col gap-2 pt-0.5">
      {why && !(focus && repeatsFocus(why, focus)) && <p className="max-w-[64ch] text-[13.5px] text-content-secondary"><MaskedText text={why} /></p>}
      {g.allocations.length > 1 && g.allocations.map((a, i) => (
        <div key={i} className="flex max-w-[380px] justify-between gap-3 text-[13.5px] font-semibold text-content">
          <span className="min-w-0"><MaskedText text={a.account} /></span>
          <span className="ui-tnum shrink-0"><MaskedText text={usd(a.amountMonthly)} /></span>
        </div>
      ))}
      {focus && <WhyOrder focus={focus} labelled={labelled} />}
      <div className="plan-print-hide"><TextLink href={groupHref(g)}>{purposeDrillLabel(g)}</TextLink></div>
    </div>
  );
}

function PhaseBody({ phase, index, plan, live }: { phase: PlanPhaseView; index: number; plan: ScenarioPlanView; live: boolean }) {
  const [lit, setLit] = useState<string | null>(null);
  // One colour per purpose across the plan, so a purpose wears the same colour in every phase.
  const order = purposeColors(plan.phases);
  const colors = new Map(phase.groups.map((g, i) => [g.purpose, vizVar(order.get(g.purpose) ?? i + 1)]));
  const current = index === plan.currentPhase;
  // A split of one is the whole bar, so it says nothing the row does not.
  const funded = phase.groups.filter((g) => g.totalMonthly > 0);
  const split = funded.length > 1;
  const many = plan.phases.length > 1;
  // With one phase and two purposes or more, a purpose reason that already says it keeps the phase's reason out.
  const focus = phase.focus && (many || !split || !funded.some((g) => repeatsFocus(g.allocations[0]?.why ?? '', phase.focus))) ? phase.focus : null;
  return (
    <div className="flex flex-col gap-2 pb-3">
      {split && (
        // Lines up with the purpose rows' swatches below it.
        <div className="pl-9 pr-0 sm:pl-12 sm:pr-2">
          <AllocationBar
            slices={phase.groups.map((g) => ({ key: g.purpose, label: g.title, value: g.totalMonthly, color: colors.get(g.purpose)! }))}
            unassigned={phase.freeCash - phase.allocatedMonthly}
            hovered={lit}
            onHover={setLit}
          />
        </div>
      )}
      {split ? (
        <>
          {/* The rows take a little more width on a phone, where their titles and amounts are squeezed. */}
          <ul className="pl-9 pr-0 sm:pl-12 sm:pr-2">
            {phase.groups.map((g) => <PurposeRow key={g.purpose} g={g} color={colors.get(g.purpose)!} lit={lit === g.purpose} onLit={setLit} />)}
          </ul>
          {focus && <div className="pl-12 pr-2"><WhyOrder focus={focus} labelled={many} /></div>}
        </>
      ) : funded[0] ? (
        <div className="pl-12 pr-2"><OnePurpose g={funded[0]} focus={focus} labelled={many} /></div>
      ) : phase.focus ? (
        // Nothing funded: the phase's reason is all there is to say, and it says why.
        <p className="max-w-[64ch] pl-12 pr-2 text-[13.5px] text-content-secondary"><MaskedText text={phase.focus} /></p>
      ) : null}
      {current && plan.nowSteps.length > 0 && (
        <div className="plan-print-hide mt-1 pl-12 pr-2">
          <TextLink onClick={() => goToSection(SECTION_ID.now)}>{seeStepsLine(plan.nowSteps.length, live)}</TextLink>
        </div>
      )}
    </div>
  );
}

/** A phase's marker on the timeline: the current one filled, a past one muted with a check, a later one hollow. */
function PhaseMarker({ n, state }: { n: number; state: 'past' | 'now' | 'next' }) {
  return (
    <span
      aria-hidden
      data-marker={state}
      className={cn(
        'ui-tnum relative z-[1] flex h-7 w-7 items-center justify-center rounded-full text-[13px] font-bold',
        state === 'now' && 'bg-brand text-brand-fg',
        state === 'past' && 'bg-canvas-sunken text-content-muted',
        state === 'next' && 'border-[1.5px] border-line-heavy bg-panel text-content-secondary',
      )}
    >
      {state === 'past' ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : n}
    </span>
  );
}

/**
 * Section 5: the plan as one timeline, a row per phase in date order. Each
 * row says when, what it is and where the money goes. The line to the next
 * row says what ends it. A row opens in place (one at a time, the current one
 * at first) to its split, the purposes it funds and why this order.
 */
/**
 * Compare with (slice 7e): this plan's phases and the comparison's on one
 * month axis. The current phase is ringed, the comparison's phases are dashed
 * (the ghost encoding, never a color), each segment carries its phase number,
 * and the key under it names every phase in full.
 */
function PhaseTimeline({ rows }: { rows: ReturnType<typeof phaseTimeline> }) {
  return (
    <div data-phase-timeline>
      {rows.rows.map((r, ri) => (
        <div key={r.label} className="mt-2 grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3 first:mt-0 sm:grid-cols-[96px_minmax(0,1fr)]">
          <span className="truncate text-[12.5px] font-semibold text-content-secondary"><MaskedText text={r.label} /></span>
          <div className="relative h-8">
            {r.segments.map((seg, i) => (
              <div
                key={i}
                title={seg.title}
                className={cn(
                  'absolute inset-y-0 flex items-center justify-center overflow-hidden rounded-ui-xs border px-1 text-[12px] font-bold',
                  ri === 0 ? 'border-line bg-panel text-content-secondary' : 'border-dashed border-line-strong text-content-muted',
                  ri === 0 && seg.current && 'border-brand bg-brand-soft text-[rgb(var(--ui-brand-ink))]',
                )}
                style={{ left: `calc(${seg.left}% + 1px)`, width: `calc(${seg.width}% - 2px)` }}
              >
                <span className="ui-tnum">{i + 1}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="relative ml-[88px] mt-1.5 h-4 sm:ml-[108px]" aria-hidden>
        {rows.ticks.map((t) => (
          <span key={t.label} className="absolute -translate-x-1/2 text-[11px] text-content-muted ui-tnum" style={{ left: `${t.left}%` }}>{t.label}</span>
        ))}
      </div>
      {/* The key: each phase by number, its whole name, so no name is cut short in the bar. */}
      <dl data-phase-key className="mt-3 grid gap-1.5 border-t border-line pt-2.5 text-[12.5px]">
        {rows.rows.map((r) => (
          <div key={r.label} className="grid gap-x-3 sm:grid-cols-[96px_minmax(0,1fr)]">
            <dt className="font-semibold text-content-secondary"><MaskedText text={r.label} /></dt>
            <dd className="text-content-muted">
              <ol className="flex flex-wrap gap-x-3 gap-y-0.5">
                {r.segments.map((seg, i) => (
                  <li key={i}><span className="ui-tnum font-semibold text-content-secondary">{i + 1}</span> <MaskedText text={seg.title} /></li>
                ))}
              </ol>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function PhasesSection({ number, detail, shown, onFeedback, canFeedback = true }: {
  number: number;
  detail: ScenarioDetailResponse;
  shown: ScenarioVersionView;
  onFeedback: () => void;
  canFeedback?: boolean;
}) {
  const plan = shown.plan;
  const [open, setOpen] = useState<number | null>(plan?.currentPhase ?? 0);
  if (!plan) return null;
  const latest = detail.versions.find((v) => v.status === 'ready')?.version ?? shown.version;
  const live = detail.isDefault && shown.version === latest;
  const last = plan.phases.length - 1;
  const base = detail.baseline?.view.plan;
  const timeline = base && plan.phases.length > 0 && base.phases.length > 0
    ? phaseTimeline([
        { label: 'This plan', phases: plan.phases, current: plan.currentPhase },
        { label: detail.baseline!.label, phases: base.phases, current: base.currentPhase },
      ])
    : null;
  return (
    <PlanSection id={SECTION_ID.phases} number={number} title="The plan, phase by phase">
      {timeline && (
        <Figure title={`Phases against ${detail.baseline!.label}`}>
          <PhaseTimeline rows={timeline} />
        </Figure>
      )}
      {plan.phases.length === 0 ? (
        <>
          <p className="mt-2.5 text-[15px] leading-[1.55] text-content-secondary">{NO_MONTHLY}</p>
          {!detail.isDefault && canFeedback && (
            <Button variant="secondary" size="sm" className="plan-print-hide mt-3" onClick={onFeedback}>Update with feedback</Button>
          )}
        </>
      ) : (
        <ol className="mt-3.5">
          {plan.phases.map((p, i) => {
            const isOpen = open === i;
            const state = i < plan.currentPhase ? 'past' : i === plan.currentPhase ? 'now' : 'next';
            const money = phaseMoneyLine({ title: phaseTitle(p), endsWhen: p.endsWhen, groups: p.groups });
            const funded = p.groups.filter((g) => g.totalMonthly > 0).length;
            // With one purpose the line already says the total.
            const total = funded > 1 ? monthlyLine(p.allocatedMonthly) : null;
            const ends = phaseEndsText(p, state === 'past');
            return (
              <li key={p.key} className="relative">
                {i < last && <span aria-hidden className="absolute bottom-[-8px] left-[21.25px] top-[48px] w-[1.5px] rounded-full bg-line-heavy" />}
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={`phase-body-${i}`}
                  data-print-keep="grid"
                  onClick={() => setOpen(isOpen ? null : i)}
                  className="ui-focus grid min-h-[44px] w-full grid-cols-[28px_minmax(0,1fr)_auto] items-start gap-x-3 rounded-ui-sm px-2 py-3 text-left transition-colors [@media(hover:hover)]:hover:bg-brand-softer"
                >
                  <PhaseMarker n={i + 1} state={state} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    {state === 'past' && <span className="sr-only">Done. </span>}
                    <span className={cn('ui-tnum text-[13px] leading-[1.35]', state === 'now' ? 'font-semibold text-[rgb(var(--ui-brand-ink))]' : 'text-content-muted')}>
                      {phaseSpanLine(p, i, plan.currentPhase)}
                    </span>
                    <span className={cn('font-editorial text-[15.5px] font-bold leading-[1.3]', state === 'past' ? 'text-content-secondary' : 'text-content')}><MaskedText text={phaseTitle(p)} /></span>
                    {money && <span className="ui-tnum text-[13.5px] leading-[1.4] text-content-secondary"><MaskedText text={money} /></span>}
                    {total && <span className="ui-tnum text-[13.5px] font-semibold text-content sm:hidden"><MaskedText text={total} /></span>}
                  </span>
                  <span className="flex items-center gap-2 self-center">
                    {total && <span className="ui-tnum hidden shrink-0 text-[14.5px] font-bold text-content sm:inline"><MaskedText text={total} /></span>}
                    {isOpen ? <ChevronDown className="h-4 w-4 shrink-0 text-content-faint" aria-hidden /> : <ChevronRight className="h-4 w-4 shrink-0 text-content-faint" aria-hidden />}
                  </span>
                </button>
                {isOpen && <div id={`phase-body-${i}`}><PhaseBody phase={p} index={i} plan={plan} live={live} /></div>}
                {ends && <p className="pb-3 pl-12 pr-2 text-[13px] leading-[1.4] text-content-muted"><MaskedText text={ends} /></p>}
              </li>
            );
          })}
        </ol>
      )}
    </PlanSection>
  );
}
