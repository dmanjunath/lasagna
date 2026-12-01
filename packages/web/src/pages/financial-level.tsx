import { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Shield, Gift, Flame, Rocket, AlertCircle, Check, ChevronDown, ChevronRight, ArrowRight,
  PiggyBank, Layers, Percent, LineChart, Target, PencilLine,
} from 'lucide-react';
import { MATCH_DETAILS_HREF } from '../lib/employer-match';
import { stageStartLine } from '../lib/scenarios';
import type { LucideIcon } from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { api, type DoneAction, type FinancialPath } from '../lib/api';
import { actionArea } from '../lib/action-destination';
import { useInsights, type Insight } from '../hooks/useInsights';
import { useChatStore } from '../lib/chat-store';
import { useAuth } from '../lib/auth';
import { Badge, Button, button, EmptyState, MaskedText, Skeleton, useToast } from '../components/uikit';
import { PageTitle } from '../components/ds/PageTitle';
import { type LevelState, SegmentedRail, LegendSwatch } from '../components/common/level-rail';
import { Track } from '../components/common/track';
import { ActionItem } from '../components/common/action-item';
import {
  goalMonthlyLine,
  goalsWithoutActions,
  protectionCountLine,
  stageHelpPrompt,
  stageMarkControl,
  stageMarkedLine,
  stagePillLabel,
  stageProgress,
  stageRows,
  stageState,
  withProtectionItem,
  type JourneyStage,
  type ProtectionEntry,
  type UnlockedGoal,
} from '../lib/journey';

// ── constants ────────────────────────────────────────────────────────────────

// The mark each of the 8 stages has always worn on this page.
const STAGE_ICON: Record<string, LucideIcon> = {
  'starter-fund': Shield,
  'employer-match': Gift,
  'high-interest-debt': Flame,
  'emergency-fund': PiggyBank,
  'invest-rate': Percent,
  'invest-multiple': LineChart,
  'low-interest-debt': Flame,
  'financial-independence': Rocket,
};

type PathSummary = FinancialPath['summary'];

// ── StatePill — small status chip, never color-only ──────────────────────────

function StatePill({ state, className = '' }: { state: LevelState; className?: string }) {
  const cls = `gap-1 ${className}`;
  const label = stagePillLabel(state);
  // current: a brand ring + leading dot, so it stays distinct from "Done".
  if (state === 'current')
    return (
      <Badge tone="brand" size="sm" dot className={cls} style={{ boxShadow: 'inset 0 0 0 1.5px var(--ui-brand-ring)' }}>
        {label}
      </Badge>
    );
  if (state === 'done')
    return <Badge tone="brand" size="sm" className={cls}><Check className="h-3 w-3" strokeWidth={3} />{label}</Badge>;
  if (state === 'ongoing') return <Badge tone="brand" size="sm" className={cls}>{label}</Badge>;
  return <Badge size="sm" className={cls}>{label}</Badge>;
}

// ── RetirementVerdict — on track, or not, and the way to the run behind it ──
//
// Same pill idiom as StatePill above, in the caution tokens the rest of the app
// warns with. It links to /retirement, where the simulation behind it lives.
// Hover is an inset ring, matching the ring StatePill puts on the current step.

function RetirementVerdict({ retirement }: { retirement: NonNullable<PathSummary['retirement']> }) {
  const onTrack = retirement.verdict === 'on_track';
  return (
    <Link
      href="/retirement"
      className={`ui-focus touch-target group inline-flex items-center gap-1.5 h-9 pl-3 pr-2.5 rounded-full text-[12.5px] font-bold transition-shadow ${
        onTrack
          ? 'bg-brand-soft text-[rgb(var(--ui-brand-ink))] hover:shadow-[inset_0_0_0_1.5px_var(--ui-brand-ring)]'
          : 'bg-caution-soft text-caution hover:shadow-[inset_0_0_0_1.5px_rgb(var(--ui-caution)/0.45)]'
      }`}
    >
      {onTrack
        ? <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={3} />
        : <AlertCircle className="h-3.5 w-3.5 shrink-0" />}
      {onTrack
        ? `On track to retire at ${retirement.retirementAge}`
        : `Not on track to retire at ${retirement.retirementAge}`}
      <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60 transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

// ── StageRow — one stage, opening in place like an action row ────────────────
//
// The idiom is AccordionActionItem's (components/common/action-item.tsx): a
// down chevron that flips, aria-expanded, and a body that grows open under the
// row, aligned to the title. One stage is open at a time.

function StageRow({ stage, state, open, onToggle, children }: {
  stage: JourneyStage;
  state: LevelState;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const isCurrent = state === 'current';
  const isDone = state === 'done';
  const Icon = STAGE_ICON[stage.key] ?? Layers;
  // --ui-canvas-sunken is an RGB triplet, so it needs rgb(). --ui-brand-soft is already a color.
  const chipBg = isCurrent ? 'rgb(var(--ui-brand))' : isDone ? 'var(--ui-brand-soft)' : 'rgb(var(--ui-canvas-sunken))';
  const chipFg = isCurrent ? 'rgb(var(--ui-brand-fg))' : isDone ? 'rgb(var(--ui-brand-ink))' : 'rgb(var(--ui-content-muted))';

  return (
    <li id={`stage-${stage.key}`} className="relative border-t border-line first:border-t-0 scroll-mt-20">
      {(isCurrent || open) && (
        <span
          className="absolute left-0 top-0 bottom-0 w-1 rounded-full"
          style={{ background: isCurrent ? 'rgb(var(--ui-brand))' : 'var(--ui-line-strong)' }}
          aria-hidden
        />
      )}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={`ui-focus flex items-center gap-3.5 w-full text-left min-h-touch py-3.5 px-3.5 rounded-ui-md transition-colors group${isCurrent ? '' : ' hover:bg-brand-softer'}`}
        style={isCurrent ? { background: 'var(--ui-brand-soft)' } : undefined}
      >
        <span className="grid place-items-center h-[42px] w-[42px] shrink-0 rounded-[13px]" style={{ background: chipBg, color: chipFg }}>
          {isDone ? <Check className="h-[18px] w-[18px]" strokeWidth={2.6} /> : <Icon className="h-[18px] w-[18px]" />}
        </span>
        <span className="flex-1 min-w-0 flex flex-col gap-1.5">
          <span className="text-[12px] font-semibold text-content-muted">Step {stage.order}</span>
          <span className="font-editorial text-[15.5px] font-bold leading-[1.2] tracking-[-0.012em] line-clamp-2 text-content transition-colors group-hover:text-brand">
            <MaskedText text={stage.title} />
          </span>
          {/* Mobile: the pill lives on its own line so it never eats the name. */}
          <StatePill state={state} className="sm:hidden mt-0.5 self-start" />
        </span>
        <StatePill state={state} className="hidden sm:inline-flex" />
        <ChevronDown className={`h-4 w-4 shrink-0 text-content-faint transition-transform${open ? ' rotate-180' : ''}`} aria-hidden />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            style={{ overflow: 'hidden' }}
          >
            {/* Aligned to the title (14 + 42 + 14) from sm. Below it the body
                takes the row's own padding, or the action rows inside lose
                56px of a 390px screen. */}
            <div className="pl-3.5 pr-3.5 pb-4 pt-1 sm:pl-[70px]">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
}

// ── GoalRow — an unlocked goal, listed as one of the stage's actions ─────────
//
// In the action row's frame, because spec §5 makes it one. It opens the goal.

function GoalRow({ goal }: { goal: UnlockedGoal }) {
  const monthly = goalMonthlyLine(goal);
  return (
    <Link
      href={`/plans/savings/${goal.id}`}
      className="ui-focus group flex items-center gap-3 rounded-ui-md border border-line bg-panel shadow-ui-sm pl-4 pr-3 py-2.5 transition-[box-shadow,border-color] hover:border-line-strong hover:shadow-ui-md"
    >
      <span className="grid place-items-center h-6 w-6 shrink-0 rounded-ui-sm bg-canvas-sunken text-content-secondary" aria-hidden>
        <Target className="h-3.5 w-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-semibold leading-tight text-content">{goal.name}</span>
        {monthly && (
          <span className="mt-1 block text-[12.5px] text-content-secondary ui-tnum"><MaskedText text={monthly} /></span>
        )}
      </span>
      <ChevronRight size={16} className="shrink-0 text-content-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

// ── MatchDetailsRow — stage 2 asks for the employer match's numbers ─────────
//
// In the goal row's frame: one of the stage's actions, opening the Settings
// field where the match is described (spec §11).

function MatchDetailsRow() {
  return (
    <Link
      href={MATCH_DETAILS_HREF}
      className="ui-focus group flex items-center gap-3 rounded-ui-md border border-line bg-panel shadow-ui-sm pl-4 pr-3 py-2.5 transition-[box-shadow,border-color] hover:border-line-strong hover:shadow-ui-md"
    >
      <span className="grid place-items-center h-6 w-6 shrink-0 rounded-ui-sm bg-canvas-sunken text-content-secondary" aria-hidden>
        <PencilLine className="h-3.5 w-3.5" />
      </span>
      <span className="min-w-0 flex-1 text-[14px] font-semibold leading-tight text-content">Add your match details</span>
      <ChevronRight size={16} className="shrink-0 text-content-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

// ── DoneActionRow — an action marked done, the iOS DoneItem on the web ───────

function DoneActionRow({ title }: { title: string }) {
  return (
    <div className="flex items-center gap-3 rounded-ui-md border border-line bg-panel pl-4 pr-3 py-2.5">
      <span className="grid place-items-center h-6 w-6 shrink-0 rounded-full bg-brand text-brand-fg" aria-hidden>
        <Check className="h-3.5 w-3.5" strokeWidth={3} />
      </span>
      <span className="min-w-0 flex-1 text-[14px] font-semibold leading-tight text-content-muted line-through">
        <MaskedText text={title} />
      </span>
      <span className="shrink-0 text-[12.5px] font-bold text-[rgb(var(--ui-brand-ink))]">Done</span>
    </div>
  );
}

// ── StageBody — what an opened stage shows ───────────────────────────────────

export function StageBody({ stage, actions, done, goals, matchDetails = false, planStart = null, canMark, saving, onMark, onAsk, onComplete }: {
  stage: JourneyStage;
  /** A stage ahead that a later phase of the Default plan starts: when, and with how much a month. */
  planStart?: { month: string; monthly: number } | null;
  /** The open actions that serve this stage. */
  actions: Insight[];
  /** The actions marked done that serve this stage. */
  done: DoneAction[];
  /** Unlocked goals. Passed for the current stage only. */
  goals: UnlockedGoal[];
  /** Stage 2 only: the employer match's numbers are unknown, so it asks for them. */
  matchDetails?: boolean;
  /** False for a demo account, whose every write the API refuses. */
  canMark: boolean;
  /** The stage whose tick is in flight. */
  saving: string | null;
  onMark: (stage: JourneyStage, status: 'done' | 'pending') => void;
  onAsk: () => void;
  onComplete: (id: string) => void;
}) {
  const [, navigate] = useLocation();
  const progress = stageProgress(stage);
  const control = canMark ? stageMarkControl(stage) : null;
  const count = actions.length + goals.length + done.length + (matchDetails ? 1 : 0);
  // A loading Button is disabled, and a disabled button drops focus to the
  // page. When this stage's tick lands, focus goes back to the tick.
  const markRef = useRef<HTMLButtonElement>(null);
  const mine = saving === stage.key;
  const wasMine = useRef(false);
  useEffect(() => {
    if (wasMine.current && !mine && document.activeElement === document.body) markRef.current?.focus();
    wasMine.current = mine;
  }, [mine]);

  return (
    <>
      {stage.subtitle && (
        <p className="text-[13.5px] leading-[1.5] text-content-secondary max-w-[60ch]"><MaskedText text={stage.subtitle} /></p>
      )}
      {planStart && (
        <p className="mt-1 text-[13.5px] font-semibold leading-[1.5] text-content ui-tnum"><MaskedText text={stageStartLine(planStart)} /></p>
      )}
      {progress && (
        <div className="mt-3 max-w-[440px]">
          <Track pct={progress.pct} color="rgb(var(--ui-brand))" />
          {progress.label && (
            <div className="mt-2 text-[12px] font-semibold text-content-muted ui-tnum"><MaskedText text={progress.label} /></div>
          )}
        </div>
      )}

      {count > 0 && (
        <div className="mt-4">
          <h4 className="text-[13px] font-semibold text-content-muted mb-2">
            {count === 1 ? 'Action for this step' : 'Actions for this step'}
          </h4>
          <div className="flex flex-col gap-2">
            {actions.map((a) => {
              const link = actionArea(a.type, a.category).link;
              return (
              <ActionItem
                key={a.id}
                foundAt={a.createdAt}
                updatedAt={a.updatedAt}
                title={a.title}
                tag={(a.type ?? a.category ?? 'general').toUpperCase()}
                description={a.description}
                impact={a.impact ?? ''}
                impactColor={(a.impactColor as 'green' | 'amber' | 'red') ?? 'amber'}
                chatPrompt={a.chatPrompt ?? a.title}
                onComplete={canMark ? () => onComplete(a.id) : undefined}
                onContextClick={link ? () => navigate(link) : undefined}
              />
              );
            })}
            {matchDetails && <MatchDetailsRow />}
            {goals.map((g) => <GoalRow key={g.id} goal={g} />)}
            {done.map((d) => <DoneActionRow key={d.id} title={d.title} />)}
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 mt-4 flex-wrap">
        {/* Secondary, not the solid primary: every opened stage repeats it. */}
        <Button size="sm" variant="secondary" onClick={onAsk} trailingIcon={<ArrowRight className="h-3.5 w-3.5" />}>
          Walk me through this
        </Button>
        {/* One element whichever way it points, so focus stays on it after the tick flips it. */}
        {control && (
          <Button
            ref={markRef}
            size="sm"
            variant="ghost"
            loading={mine}
            disabled={saving !== null}
            leadingIcon={control === 'mark' ? <Check className="h-3.5 w-3.5" /> : undefined}
            onClick={() => onMark(stage, control === 'mark' ? 'done' : 'pending')}
          >
            {control === 'mark' ? 'Mark done' : 'Mark not done'}
          </Button>
        )}
      </div>
    </>
  );
}

// ── ProtectionSection — the checklist under the stages ───────────────────────

export function ProtectionSection({ items, canMark, onToggle }: {
  items: ProtectionEntry[];
  canMark: boolean;
  onToggle: (entry: ProtectionEntry) => void;
}) {
  // An older API sends no checklist. Will and health insurance always apply,
  // so a current one never sends an empty one.
  if (items.length === 0) return null;
  return (
    <section id={PROTECTION_SECTION_ID} className="mt-10 scroll-mt-20" aria-labelledby="protection-heading">
      <div className="flex items-baseline gap-2.5">
        <h2 id="protection-heading" className="font-editorial text-[19px] font-bold tracking-[-0.018em] text-content">
          Protection
        </h2>
        <span className="text-[13px] font-semibold text-content-muted ui-tnum">{protectionCountLine(items)}</span>
      </div>
      <ul className="mt-4 rounded-ui-xl border border-line bg-panel shadow-ui-sm px-2 sm:px-3.5 py-1">
        {items.map((it) => (
          <li key={it.key} className="border-t border-line first:border-t-0">
            <button
              type="button"
              role="checkbox"
              aria-checked={it.done}
              disabled={!canMark}
              onClick={() => onToggle(it)}
              className="ui-focus flex w-full items-center gap-3.5 rounded-ui-md px-3.5 py-3 min-h-touch text-left transition-colors enabled:[@media(hover:hover)]:hover:bg-brand-softer disabled:cursor-default"
            >
              <span
                className={`grid place-items-center h-6 w-6 shrink-0 rounded-full border-2 transition-colors ${
                  it.done ? 'border-transparent bg-brand text-brand-fg' : 'border-line-strong'
                }`}
                aria-hidden
              >
                {it.done && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block text-[14.5px] font-bold leading-tight ${it.done ? 'text-content-muted' : 'text-content'}`}>
                  {it.title}
                </span>
                <span className="mt-1 block text-[13px] leading-[1.45] text-content-muted">{it.detail}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Pure helpers for the page ────────────────────────────────────────────────

/**
 * The stage to open on arrival. `?step=` names one, and only then is it
 * scrolled to: the current stage sits near the top already.
 */
export function askedStage(
  stages: ReadonlyArray<Pick<JourneyStage, 'key'>>,
  asked: string | null,
  currentStageKey: string,
): { key: string; scroll: boolean } {
  return asked && stages.some((s) => s.key === asked)
    ? { key: asked, scroll: true }
    : { key: currentStageKey, scroll: false };
}

/** The Protection checklist's element id, which `?section=protection` scrolls to. */
const PROTECTION_SECTION_ID = 'protection';

/**
 * The element to scroll to on arrival: the Protection checklist when a link
 * asks for it (a protection row on the Plans page), else a stage `?step=` named.
 */
export function arrivalScrollId(section: string | null, open: { key: string; scroll: boolean }): string | null {
  if (section === 'protection') return PROTECTION_SECTION_ID;
  return open.scroll ? `stage-${open.key}` : null;
}

// ── The financial journey ────────────────────────────────────────────────────

export function FinancialLevel() {
  const [data, setData] = useState<FinancialPath | null>(null);
  const [loading, setLoading] = useState(true);
  // A flag, not the server's sentence: that one is written for an operator.
  const [failed, setFailed] = useState(false);
  // Which stage is open. One at a time, as action rows open one at a time.
  const [openKey, setOpenKey] = useState<string | null>(null);
  // The stage whose tick is in flight.
  const [saving, setSaving] = useState<string | null>(null);
  // The same, for the toast's Undo, whose closure would read a stale `saving`.
  const savingRef = useRef<string | null>(null);
  // The element a link asked for (a `?step=` stage or `?section=protection`), scrolled to once it has rendered.
  const scrollTo = useRef<string | null>(null);
  const [doneActions, setDoneActions] = useState<DoneAction[]>([]);
  // The open actions, one list for the page, filtered per stage.
  const { insights, complete } = useInsights();
  const { openChat } = useChatStore();
  const toast = useToast();
  // A demo account is refused every write, so the controls that write are not offered.
  const { user } = useAuth();
  const canMark = !user?.isDemo;

  // A failed read lists no done rows rather than an error: the open actions still show.
  const loadDone = useCallback(() => {
    api.getDoneInsights().then((r) => setDoneActions(r.insights)).catch(() => setDoneActions([]));
  }, []);

  // `?step=` names the stage to open. A key that is not a stage opens the current one.
  const loadPath = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    const asked = params.get('step');
    const section = params.get('section');
    setLoading(true);
    setFailed(false);
    api.getFinancialPath()
      .then((d) => {
        setData(d);
        const open = askedStage(d.stages, asked, d.currentStageKey);
        setOpenKey(open.key);
        scrollTo.current = arrivalScrollId(section, open);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadPath();
    loadDone();
  }, [loadPath, loadDone]);

  useEffect(() => {
    // The list renders only once loading ends, so the row is not there before.
    if (loading || !data || !scrollTo.current) return;
    document.getElementById(scrollTo.current)?.scrollIntoView({ block: 'start' });
    scrollTo.current = null;
  }, [data, loading]);

  // The answer IS the journey after the mark, so there is no second read.
  const writeMark = async (key: string, status: 'done' | 'pending') => {
    savingRef.current = key;
    setSaving(key);
    try {
      setData(await api.markPathStep(key, status));
    } finally {
      savingRef.current = null;
      setSaving(null);
    }
  };

  const markStage = async (stage: JourneyStage, status: 'done' | 'pending') => {
    if (savingRef.current) return;
    try {
      await writeMark(stage.key, status);
      const undo = status === 'done' ? 'pending' : 'done';
      toast({
        tone: 'positive',
        title: stageMarkedLine(stage, status),
        duration: 8000,
        action: {
          label: 'Undo',
          onClick: () => {
            // A tick already in flight wins. Undo is offered again by the next toast.
            if (savingRef.current) return;
            void writeMark(stage.key, undo)
              .catch(() => toast({ tone: 'negative', title: "Couldn't undo. Try again." }));
          },
        },
      });
    } catch {
      toast({ tone: 'negative', title: "Couldn't update this step. Try again." });
    }
  };

  // The box flips at once and the answer for that item replaces it. A failure flips it back.
  const toggleProtection = async (entry: ProtectionEntry) => {
    setData((d) => withProtectionItem(d, entry.item, !entry.done));
    try {
      const reply = await api.markProtectionItem(entry.item, !entry.done);
      setData((d) => withProtectionItem(d, entry.item, reply));
    } catch {
      setData((d) => withProtectionItem(d, entry.item, entry.done));
      toast({ tone: 'negative', title: "Couldn't update this item. Try again." });
    }
  };

  // Marked done here, the action leaves the open list and comes back as done.
  const completeAction = async (id: string) => {
    try {
      await complete(id);
      loadDone();
    } catch {
      toast({ tone: 'negative', title: "Couldn't update this action. Try again." });
    }
  };

  // ── Loading ──
  if (loading) return (
    <div className="mx-auto max-w-[1180px] px-3 sm:px-11 pt-4 md:pt-9 pb-6 sm:pb-28 text-content">
      {/* The bar carries the page name below 768px, so the title placeholder is desktop only. */}
      <Skeleton className="hidden md:block h-9 w-64" />
      <div className="mt-0 md:mt-7 rounded-ui-xl border border-line bg-panel shadow-ui-sm p-6 sm:p-7">
        <div className="grid gap-7 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] items-center">
          <div>
            <Skeleton className="h-12 w-40" />
            <Skeleton className="mt-4 h-3 w-56" />
          </div>
          <Skeleton className="h-[78px] w-full rounded-ui-lg" />
        </div>
      </div>
      <Skeleton className="mt-10 h-6 w-40" />
      <div className="mt-5 rounded-ui-xl border border-line bg-panel shadow-ui-sm p-3.5">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3.5 py-3.5 px-2 border-t border-line first:border-t-0">
            <Skeleton className="h-[42px] w-[42px] rounded-[13px]" />
            <Skeleton className={`h-4 ${['w-1/2', 'w-2/5', 'w-2/5', 'w-1/3', 'w-1/2', 'w-2/5', 'w-1/3', 'w-1/4'][i]}`} />
          </div>
        ))}
      </div>
    </div>
  );

  // ── Error ── our own words and a way out, never the server's message.
  if (failed) return (
    <div className="mx-auto max-w-[1180px] px-3 sm:px-11 pt-4 md:pt-9 pb-6 sm:pb-28 text-content">
      <header className="animate-fade-in">
        <PageTitle className="sm:text-[36px]">Financial journey</PageTitle>
      </header>
      <EmptyState
        className="mt-0 md:mt-8"
        tone="negative"
        icon={<AlertCircle className="h-7 w-7" />}
        title="We couldn't load your journey"
        description="Your steps and everything you have marked are safe. This is on our side, so trying again usually works."
        action={<Button onClick={loadPath}>Try again</Button>}
      />
    </div>
  );

  if (!data) return null;

  const { stages, currentStageKey, summary } = data;

  // ── No-data empty state ──
  const hasNoData = summary.monthlyIncome === 0 && summary.totalCash === 0 && summary.totalInvested === 0;
  if (hasNoData) return (
    <div className="mx-auto max-w-[1180px] px-3 sm:px-11 pt-4 md:pt-9 pb-6 sm:pb-28 text-content">
      <header className="animate-fade-in">
        <PageTitle className="sm:text-[36px]">Financial journey</PageTitle>
      </header>
      <EmptyState
        className="mt-0 md:mt-8"
        icon={<Rocket className="h-8 w-8" />}
        title="Let's build your plan"
        description="Add your income and accounts and we'll show where you stand on each step."
        action={
          <div className="flex flex-wrap justify-center gap-2.5">
            <Link href="/onboarding" className={button({ variant: 'primary' })}>Get started</Link>
            <Link href="/accounts" className={button({ variant: 'neutral' })}>Link account</Link>
          </div>
        }
      />
    </div>
  );

  const protection = data.protection ?? [];
  const goals = data.unlockedGoals ?? [];
  const states = stages.map(stageState);
  const current = stages.find((s) => s.key === currentStageKey) ?? stages[0];
  // Counted off the states the rail is painted from, so the legend can never
  // describe a segment differently from the segment or the row's own pill.
  const doneCount = states.filter((s) => s === 'done').length;
  const ongoingCount = states.filter((s) => s === 'ongoing').length;
  const futureCount = states.filter((s) => s === 'future').length;
  const hasCurrent = states.includes('current');

  return (
    <div className="mx-auto max-w-[1180px] px-3 sm:px-11 pt-4 md:pt-9 pb-6 sm:pb-28 text-content">
      {/* ════════ Header ════════ */}
      <header className="animate-fade-in">
        <PageTitle className="sm:text-[36px]">Financial journey</PageTitle>
      </header>

      {/* ════════ Hero — the climb ════════ */}
      <section data-hero="income" className="relative mt-0 md:mt-7 overflow-hidden rounded-ui-xl border border-line bg-panel shadow-ui-sm p-6 sm:p-7 animate-fade-in">
        <div
          className="pointer-events-none absolute inset-0"
          style={{ background: 'radial-gradient(95% 80% at 0% 8%, var(--ui-brand-softer), transparent 60%)' }}
        />
        <div className="relative grid gap-7 sm:gap-10 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] items-center">
          <div className="min-w-0">
            <div className="flex items-baseline gap-2.5">
              <span className="font-editorial text-[58px] sm:text-[68px] font-extrabold leading-[0.85] tracking-[-0.03em] text-[rgb(var(--ui-brand-ink))] ui-tnum">
                {current.order}
              </span>
              <span className="font-editorial text-[18px] font-bold text-content-muted ui-tnum">of {stages.length}</span>
            </div>
            <p className="mt-3 text-[14.5px] font-bold leading-[1.5] text-content max-w-[40ch]">
              <MaskedText text={current.title} />
            </p>
            {!summary.retirement && summary.retirementAgeSet && (
              <p className="mt-1 text-[13px] font-medium text-content-muted">FI target age {summary.retirementAge}</p>
            )}
          </div>

          {/* progress rail — one segment per stage, colored by state */}
          <div className="min-w-0 w-full">
            <SegmentedRail states={states} />
            <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2">
              <span className="inline-flex items-center gap-2 text-[12px] font-semibold text-content-muted">
                <LegendSwatch state="done" />
                {doneCount} done
              </span>
              {hasCurrent && (
                <span className="inline-flex items-center gap-2 text-[12px] font-semibold text-content-muted">
                  <LegendSwatch state="current" />
                  You are here
                </span>
              )}
              {ongoingCount > 0 && (
                <span className="inline-flex items-center gap-2 text-[12px] font-semibold text-content-muted">
                  <LegendSwatch state="ongoing" />
                  {ongoingCount} ongoing
                </span>
              )}
              {futureCount > 0 && (
                <span className="inline-flex items-center gap-2 text-[12px] font-semibold text-content-muted">
                  <LegendSwatch state="future" />
                  {futureCount} ahead
                </span>
              )}
            </div>
          </div>
        </div>

        {/* The retirement verdict closes the panel, below both columns. */}
        {summary.retirement && (
          <div className="relative mt-6 pt-5 border-t border-line">
            <RetirementVerdict retirement={summary.retirement} />
          </div>
        )}
      </section>

      {/* ════════ Stages ════════ */}
      <h2 className="mt-10 font-editorial text-[19px] font-bold tracking-[-0.018em] text-content">
        Your {stages.length} steps
      </h2>
      <motion.ul
        className="mt-4 rounded-ui-xl border border-line bg-panel shadow-ui-sm px-2 sm:px-3.5 py-1"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35 }}
      >
        {stages.map((stage, i) => (
          <StageRow
            key={stage.key}
            stage={stage}
            state={states[i]}
            open={openKey === stage.key}
            onToggle={() => setOpenKey((k) => (k === stage.key ? null : stage.key))}
          >
            <StageBody
              stage={stage}
              actions={stageRows(insights, stage, goals)}
              done={stageRows(doneActions, stage, goals)}
              goals={stage.key === currentStageKey ? goalsWithoutActions(goals, insights, doneActions) : []}
              matchDetails={stage.key === 'employer-match' && data.matchDetailsMissing === true}
              planStart={stage.status === 'upcoming' ? data.planStarts?.[stage.key] ?? null : null}
              canMark={canMark}
              saving={saving}
              onMark={(s, status) => { void markStage(s, status); }}
              onComplete={(id) => { void completeAction(id); }}
              onAsk={() => openChat(stageHelpPrompt(stage), stage.title)}
            />
          </StageRow>
        ))}
      </motion.ul>

      {/* ════════ Protection ════════ */}
      <ProtectionSection items={protection} canMark={canMark} onToggle={(e) => { void toggleProtection(e); }} />
    </div>
  );
}
