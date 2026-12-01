import { useMemo, useState } from 'react';
import { Link } from 'wouter';
import { ChevronDown } from 'lucide-react';
import type { PlanNowStep, ScenarioDetailResponse, ScenarioGroup, ScenarioVersionView } from '../../../lib/api';
import { actionItemProps, toActionRow } from '../../../lib/action-rows';
import {
  NOT_RIGHT, NOW_TITLE, NOW_TITLE_WHATIF, OLD_ACTIONS_LINE, OPEN_ACTIONS, SECTION_ID, WHATIF_ACTIONS_LINE, monthlyLine, nowFinding, nowStepLink, phaseTitle, nowStepTag, rowsForSteps,
} from '../../../lib/scenarios';
import { cn } from '../../../lib/utils';
import { useInsights } from '../../../hooks/useInsights';
import { useActionLifecycle } from '../../../hooks/useActionLifecycle';
import { button, MaskedText, TextLink } from '../../uikit';
import { ActionItem } from '../../common/action-item';
import { UndoToast } from '../../common/undo-toast';
import { PlanSection } from '../plan-section';

/**
 * A step the plan sets that no action on the Actions page carries yet (mockup
 * `.arow`): a number, the step, its monthly figure, and when opened its detail
 * and, where the step can be acted on, the page it is done on.
 */
function StepRow({ step, index, group, linked }: { step: PlanNowStep; index: number | null; group: ScenarioGroup | undefined; linked: boolean }) {
  const [open, setOpen] = useState(false);
  const go = linked ? nowStepLink(step, group) : null;
  const tag = nowStepTag(step, group);
  return (
    <li className="border-t border-line first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        data-print-keep="flex"
        onClick={() => setOpen((v) => !v)}
        className="ui-focus flex w-full items-center gap-3 rounded-ui-sm px-3.5 py-3 text-left transition-colors [@media(hover:hover)]:hover:bg-brand-softer"
      >
        {index !== null && <span className="ui-tnum grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full bg-canvas-sunken text-[12px] font-bold text-content-secondary">{index + 1}</span>}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-[14.5px] font-semibold leading-[1.35] text-content"><MaskedText text={step.title} /></span>
          {(step.amountMonthly !== null || tag) && (
            <span className="flex flex-wrap items-center gap-2">
              {step.amountMonthly !== null && (
                <span className="ui-tnum rounded-full bg-brand-soft px-2 py-0.5 text-[12px] font-bold text-[rgb(var(--ui-brand-ink))]">
                  <MaskedText text={monthlyLine(step.amountMonthly)} />
                </span>
              )}
              {tag && <span className="text-[12px] font-semibold text-content-muted">{tag}</span>}
            </span>
          )}
        </span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-content-faint transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className={cn('px-3.5 pb-3.5 text-[13.5px] leading-[1.5] text-content-secondary', index !== null && 'pl-12')}>
          <p className="max-w-[62ch]"><MaskedText text={step.detail} /></p>
          {go && <div className="mt-2"><TextLink href={go.href}>{go.label}</TextLink></div>}
        </div>
      )}
    </li>
  );
}

const LIST = 'mt-4 overflow-hidden rounded-ui-md border border-line bg-panel';

/** The steps with no live actions: a what-if's numbered preview, or an old version's list. */
function StepList({ steps, groups, linked, numbered }: { steps: readonly PlanNowStep[]; groups: readonly ScenarioGroup[]; linked: boolean; numbered: boolean }) {
  return (
    <ul className={LIST}>
      {steps.map((s, i) => <StepRow key={s.key} step={s} index={numbered ? i : null} group={groups.find((g) => g.purpose === s.purpose)} linked={linked} />)}
    </ul>
  );
}

/**
 * The Default's live list: each step the Actions page already carries renders
 * as that page's own row (`ActionItem`, with Done and Snooze), the one written
 * for its seed (`rowsForSteps`). A step with no action, and a data gap with no
 * row, is a templated row. A step whose row was just done shows nothing.
 */
function LiveSteps({ steps, groups }: { steps: readonly PlanNowStep[]; groups: readonly ScenarioGroup[] }) {
  const { insights } = useInsights();
  // Taken apart here: the refs it carries are only handed to elements, never read in render.
  const { hidden, act, undo, undoRef, rootRef, message, failure } = useActionLifecycle();
  const byStep = useMemo(() => rowsForSteps(steps, insights), [insights, steps]);
  return (
    <div ref={rootRef}>
      <ul className="mt-4 flex flex-col gap-2">
        {steps.map((s) => {
          const row = byStep.get(s.key);
          if (row && hidden.has(row.id)) return null;
          if (row) return <li key={row.id}><ActionItem {...actionItemProps(toActionRow(row), { act }, { showAreaLabel: true })} /></li>;
          return (
            <li key={s.key} className="overflow-hidden rounded-ui-md border border-line bg-panel">
              <ul><StepRow step={s} index={null} group={groups.find((g) => g.purpose === s.purpose)} linked /></ul>
            </li>
          );
        })}
      </ul>
      <UndoToast ref={undoRef} message={message} failure={failure} onUndo={undo} />
    </div>
  );
}

/**
 * Section 2 (UX design §3.7, owner decision: second, under the Summary). On the
 * Default's latest version, the Actions page's rows. On an old version, the
 * steps it set. On a what-if, a preview only, since actions follow the Default.
 */
export function NowSection({ number, detail, shown, onFeedback, canFeedback = true }: {
  number: number;
  detail: ScenarioDetailResponse;
  shown: ScenarioVersionView;
  onFeedback: () => void;
  canFeedback?: boolean;
}) {
  const plan = shown.plan;
  const latest = detail.versions.find((v) => v.status === 'ready')?.version ?? shown.version;
  const onLatest = shown.version === latest;
  const live = detail.isDefault && onLatest;
  const steps = plan?.nowSteps ?? [];
  const phase = plan?.phases[plan.currentPhase];
  const nextPhase = plan?.phases[plan.currentPhase + 1];
  const groups = phase?.groups ?? [];
  return (
    <PlanSection
      id={SECTION_ID.now}
      number={number}
      title={detail.isDefault ? NOW_TITLE : NOW_TITLE_WHATIF}
      finding={phase ? nowFinding(steps, phase, nextPhase ? phaseTitle(nextPhase) : null, live) : null}
    >
      {steps.length > 0 && (live ? <LiveSteps steps={steps} groups={groups} /> : <StepList steps={steps} groups={groups} linked={detail.isDefault} numbered={!detail.isDefault} />)}
      {detail.isDefault ? (
        <div className="plan-print-hide mt-4 flex flex-wrap items-center gap-4">
          <Link href="/insights" className={button({ variant: 'primary' })}>{OPEN_ACTIONS}</Link>
          {!onLatest && <span className="text-[13.5px] text-content-muted">{OLD_ACTIONS_LINE}</span>}
        </div>
      ) : (
        <p className="mt-3.5 text-[13.5px] leading-[1.5] text-content-muted">
          {!onLatest && <>{OLD_ACTIONS_LINE} </>}
          {WHATIF_ACTIONS_LINE}
          {onLatest && canFeedback && (
            <span className="plan-print-hide">
              {' '}{NOT_RIGHT}{' '}
              <button type="button" onClick={onFeedback} className="ui-focus rounded-ui-xs font-semibold text-[rgb(var(--ui-brand-ink))] [@media(hover:hover)]:hover:underline">
                Update with feedback
              </button>
            </span>
          )}
        </p>
      )}
    </PlanSection>
  );
}
