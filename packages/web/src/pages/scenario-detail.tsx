import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams, useSearch } from 'wouter';
import { AlertCircle, ChevronLeft, ClipboardList, GitFork, List, Loader2, MessageSquare } from 'lucide-react';
import { api, type DefaultWaiting as DefaultWaitingStatus, type ScenarioCompareKey, type ScenarioDetailResponse, type ScenarioListResponse, type ScenarioVersionView } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useChatStore } from '../lib/chat-store';
import { assistantName } from '../lib/assistant-name';
import { useMobileHeader } from '../lib/mobile-header';
import { maskCurrencyInText } from '../lib/hide-amounts';
import { cn, formatInstant } from '../lib/utils';
import { useConfirm } from '../components/ds';
import { Alert, Button, button, EmptyState, MaskedText, SegmentedControl, Skeleton, useToast } from '../components/uikit';
import { RowMenu, type RowMenuItem } from '../components/common/row-menu';
import { LegalDisclaimer } from '../components/common/legal-disclaimer';
import { HeaderAction } from '../components/layout/app-header';
import { VersionPicker } from '../components/scenarios/version-picker';
import { WriteModal, startFromList, type StartFromOption, type StartPoint } from '../components/scenarios/write-modal';
import { RenameModal } from '../components/scenarios/rename-modal';
import { PrintCover, printPlanToPdf } from '../components/scenarios/print';
import { SCENARIO_PAGE } from '../components/scenarios/layout';
import { ContentsMenu, PlanContents, goToSection, useScrollSpy, type ContentsDiffers } from '../components/scenarios/plan-contents';
import { SummarySection } from '../components/scenarios/sections/summary';
import { NowSection } from '../components/scenarios/sections/now';
import { StandSection } from '../components/scenarios/sections/stand';
import { GoalsSection } from '../components/scenarios/sections/goals';
import { PhasesSection } from '../components/scenarios/sections/phases';
import { ReadinessSection } from '../components/scenarios/sections/readiness';
import { DivesSection } from '../components/scenarios/sections/dives';
import { RisksSection } from '../components/scenarios/sections/risks';
import { AssumptionsSection } from '../components/scenarios/sections/assumptions';
import { unwatchScenario, watchScenario } from '../lib/scenario-watcher';
import {
  CONTENTS, DEFAULT_SCENARIO_TITLE, DELETED_TOAST, DELETE_FAILED_TOAST, LEGACY_LINE, LOAD_ERROR_BODY, NOT_FOUND, SCENARIOS_HREF, SECTION_ID,
  stepsThisMonth, askPrompt, compareWaitTip, deleteConfirm, sectionDiffers, limitLine, oldVersionLine, pickerLabel, planSections, readyToast, scenarioHref,
  START_FAILED_RETRY, VERSION_MISSING, WAITING_COPY, scenarioQuote, sourceLine, titleFromText, updatedLine, waitingAction, writeFailedLine, writingAlert,
  type PlanSectionEntry, type WriteMode,
} from '../lib/scenarios';

const CARD = 'rounded-ui-xl border border-line bg-panel shadow-ui-sm';
/** The document column (UX design §2a): 720px, beside the contents rail from 1280px. */
const COLUMN = 'mx-auto w-full min-w-0 max-w-[720px] xl:mx-0';
const fullDate = (iso: string) => formatInstant(iso, { month: 'short', day: 'numeric', year: 'numeric' });

export interface ScenarioHandlers {
  onAsk: () => void;
  onFeedback: () => void;
  onFork: (version: number | null) => void;
  onRename: () => void;
  onDelete: () => void;
  onPdf: () => void;
  onRetry: () => void;
  onPick: (version: number) => void;
  onLatest: () => void;
  /** Compare with (slice 7e). Absent: no control. */
  onCompare?: (key: ScenarioCompareKey) => void;
}

/** The sections that differ from the comparison, for the contents dots. Null with Compare off. */
function contentsDiffers(d: ScenarioDetailResponse | null): ContentsDiffers | null {
  if (!d?.shown || !d.baseline) return null;
  return { keys: sectionDiffers(d.shown, d.baseline.view), name: d.baseline.label };
}

/** The latest ready version, 0 when there is none yet. */
function latestReady(d: Pick<ScenarioDetailResponse, 'versions'>): number {
  return d.versions.find((v) => v.status === 'ready')?.version ?? 0;
}

/** The overflow menu: Rename and Delete on the household's own scenarios, Download PDF on every one. */
export function overflowItems(d: Pick<ScenarioDetailResponse, 'isDefault'>, isDemo: boolean, h: Pick<ScenarioHandlers, 'onRename' | 'onPdf' | 'onDelete'>): RowMenuItem[] {
  const own = !d.isDefault && !isDemo;
  return [
    ...(own ? [{ label: 'Rename', onSelect: h.onRename }] : []),
    { label: 'Download PDF', onSelect: h.onPdf },
    ...(own ? [{ label: 'Delete', tone: 'danger' as const, onSelect: h.onDelete }] : []),
  ];
}

/**
 * What a failed read of the scenario means for the page: a version that is
 * not there (the API's `missing-version` code), no Default yet (checked
 * against the list), the scenario gone, or an error. A background poll keeps
 * the page through anything but the scenario being gone.
 */
export function loadFailure(err: unknown, at: { poll: boolean; id: string }): 'keep' | 'missing-version' | 'check-default' | 'not-found' | 'error' {
  const e = err as { status?: number; code?: string } | null;
  if (e?.status === 404 && e.code === 'missing-version') return 'missing-version';
  if (e?.status === 404) return at.id === 'default' ? 'check-default' : 'not-found';
  return at.poll ? 'keep' : 'error';
}

/** Why Try again did not start: the household's limit (said inline), another write running (the server says which), or anything else. */
export function retryOutcome(err: unknown): 'limit' | { tone: 'caution' | 'negative'; title: string } {
  const e = err as { status?: number; message?: string } | null;
  if (e?.status === 429) return 'limit';
  if (e?.status === 409 && e.message) return { tone: 'caution', title: e.message };
  return { tone: 'negative', title: START_FAILED_RETRY };
}

/**
 * One scenario at one version (/scenarios/:id, ?v=N for an older one), the
 * Default included: a planner's document (UX design, content design §1). The
 * header, then nine numbered, boxed sections read top to bottom, with a
 * contents rail from 1280px and a Contents menu below it. Which actions show
 * is all that differs between the Default and a what-if.
 */
export function ScenarioDetailPage() {
  const { id } = useParams<{ id: string }>();
  const search = useSearch();
  const v = Number(new URLSearchParams(search).get('v')) || undefined;
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const isDemo = !!user?.isDemo;
  const { openChat } = useChatStore();
  const confirm = useConfirm();
  const toast = useToast();
  const [detail, setDetail] = useState<ScenarioDetailResponse | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'not-found' | 'missing-version' | 'error'>('loading');
  const [defaultWaiting, setDefaultWaiting] = useState<DefaultWaitingStatus | null>(null);
  const [write, setWrite] = useState<{ mode: WriteMode; from: StartPoint | null } | null>(null);
  const [list, setList] = useState<ScenarioListResponse | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [retryLimited, setRetryLimited] = useState(false);

  // The comparison asked for (Compare with). Undefined: the server's first choice.
  const compareRef = useRef<ScenarioCompareKey | undefined>(undefined);
  // `poll`: a background re-read, which keeps the page as it is through a transient failure.
  const load = useCallback(async (poll = false) => {
    try {
      const d = await api.getScenario(id, v, compareRef.current);
      setDetail(d);
      setDefaultWaiting(null);
      setState('ready');
      return d;
    } catch (e) {
      const out = loadFailure(e, { poll, id });
      if (out === 'keep') return null;
      if (out === 'check-default') {
        // No Default yet: say what it waits on, as the list does.
        const list = await api.listScenarios().catch(() => null);
        if (list && list.default.status !== 'ready') {
          setDefaultWaiting(list.default.status);
          setState('ready');
        } else if (!poll) setState('not-found');
      } else setState(out);
      return null;
    }
  }, [id, v]);
  useEffect(() => {
    compareRef.current = undefined;
    setState('loading');
    setDetail(null);
    setDefaultWaiting(null);
    setRetryLimited(false);
    void load();
  }, [load]);

  // A link to a section (the Retirement page's "/scenarios/default#readiness", or the old #in-retirement) lands on it once the version has drawn.
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (state !== 'ready' || !detail?.shown || !hash || scrolledTo.current === hash) return;
    const el = document.getElementById(hash);
    if (!el) return;
    scrolledTo.current = hash;
    el.scrollIntoView({ block: 'start' });
  }, [state, detail]);

  // A Default not written yet: check again every 10 s. (A user scenario with no version never changes.)
  const nothingYet = defaultWaiting !== null || (!!detail?.isDefault && !detail.shown && !detail.writing && !detail.failed);
  useEffect(() => {
    if (!nothingYet) return;
    const t = window.setInterval(() => void load(true), 10_000);
    return () => window.clearInterval(t);
  }, [nothingYet, load]);

  // A version writing: poll every 5 s until it lands, then say so here (the watcher skips this page).
  const writingVersion = detail?.writing?.version ?? null;
  const lastWriting = useRef<number | null>(null);
  useEffect(() => {
    if (writingVersion === null || !detail) return;
    watchScenario(detail.id, writingVersion, detail.title);
    const t = window.setInterval(() => void load(true), 5_000);
    return () => window.clearInterval(t);
  }, [writingVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const was = lastWriting.current;
    lastWriting.current = writingVersion;
    if (was === null || writingVersion !== null || !detail) return;
    unwatchScenario(detail.id);
    if (detail.versions.find((x) => x.version === was)?.status === 'ready') {
      toast({ tone: 'positive', title: readyToast(was), description: detail.title });
    }
  }, [writingVersion, detail, toast]);

  const latest = detail ? latestReady(detail) : 0;
  // Its own function, so the overflow menu is built without the handlers that hold a ref (compareRef).
  const onDelete = async () => {
    if (!detail) return;
    const c = deleteConfirm(detail.title, detail.versions.filter((x) => x.status === 'ready').length);
    if (!(await confirm({ title: c.title, body: c.body, confirmLabel: c.confirm, destructive: true }))) return;
    try {
      await api.deleteScenario(detail.id);
      unwatchScenario(detail.id);
      toast({ tone: 'positive', title: DELETED_TOAST });
      navigate(SCENARIOS_HREF);
    } catch {
      toast({ tone: 'negative', title: DELETE_FAILED_TOAST });
    }
  };
  const handlers: ScenarioHandlers = {
    onAsk: () => detail && openChat(askPrompt({ isDefault: detail.isDefault, version: detail.shown?.version ?? latest, title: detail.title }), detail.title),
    onFeedback: () => setWrite({ mode: 'feedback', from: null }),
    onFork: (version) => {
      if (!detail) return;
      setWrite({ mode: 'fork', from: { planId: detail.id, version: version ?? latest } });
      if (!list) api.listScenarios().then(setList).catch(() => {});
    },
    onRename: () => setRenaming(true),
    onDelete,
    onPdf: printPlanToPdf,
    onRetry: async () => {
      if (!detail) return;
      setRetryLimited(false);
      try {
        const r = await api.retryScenario(detail.id);
        watchScenario(detail.id, r.version, detail.title);
      } catch (e) {
        const out = retryOutcome(e);
        if (out === 'limit') setRetryLimited(true);
        else toast({ tone: out.tone, title: out.title });
      }
      void load(true);
    },
    onPick: (version) => navigate(scenarioHref(id, version === latest ? undefined : version)),
    onLatest: () => navigate(scenarioHref(id)),
    onCompare: (key) => {
      compareRef.current = key;
      // The control moves at once, and the comparison follows the read.
      setDetail((d) => (d?.compare ? { ...d, compare: { ...d.compare, selected: key }, baseline: key === 'off' ? null : d.baseline } : d));
      void load(true);
    },
  };

  const sections = detail?.shown ? planSections(detail.shown, detail.isDefault) : [];
  const differs = contentsDiffers(detail);
  useMobileHeader(
    detail
      ? {
          actions: (
            <>
              {sections.length > 0 && (
                <ContentsMenu
                  sections={sections}
                  differs={differs}
                  trigger={({ open, toggle }) => (
                    <HeaderAction label={CONTENTS} onClick={toggle} expanded={open}>
                      <List size={20} />
                    </HeaderAction>
                  )}
                />
              )}
              <RowMenu label="More" items={overflowItems(detail, isDemo, { onRename: () => setRenaming(true), onPdf: printPlanToPdf, onDelete })} />
            </>
          ),
        }
      : null,
  );

  // Fork starts from any scenario: the Default, each of the household's, and this one at any ready version.
  const startFrom: StartFromOption[] = (() => {
    if (!detail) return [];
    const here: StartFromOption = {
      planId: detail.id,
      title: detail.isDefault ? DEFAULT_SCENARIO_TITLE : detail.title,
      versions: detail.versions.filter((x) => x.status === 'ready').map((x) => x.version),
    };
    const all = list ? startFromList(list) : [];
    const at = all.findIndex((s) => s.planId === detail.id);
    if (at >= 0) return all.map((s) => (s.planId === detail.id ? here : s));
    return detail.isDefault ? [here, ...all] : [...all.slice(0, 1), here, ...all.slice(1)];
  })();

  if (state === 'not-found') {
    return (
      <div className={SCENARIO_PAGE}>
        <EmptyState
          className="mt-4 md:mt-8 max-w-[760px]"
          icon={<ClipboardList className="h-7 w-7" />}
          title={NOT_FOUND.title}
          description={NOT_FOUND.body}
          action={<Link href={SCENARIOS_HREF} className={button({ variant: 'secondary' })}>{NOT_FOUND.action}</Link>}
        />
      </div>
    );
  }
  if (state === 'missing-version') {
    return (
      <div className={SCENARIO_PAGE}>
        <VersionMissing id={id} />
      </div>
    );
  }
  if (defaultWaiting) {
    return (
      <div className={SCENARIO_PAGE}>
        <DefaultWaiting status={defaultWaiting} />
      </div>
    );
  }
  if (state === 'error') {
    return (
      <div className={SCENARIO_PAGE}>
        <EmptyState
          className="mt-4 md:mt-8 max-w-[760px]"
          tone="negative"
          icon={<AlertCircle className="h-7 w-7" />}
          title="We couldn't load this scenario"
          description={LOAD_ERROR_BODY}
          action={<Button onClick={() => { setState('loading'); void load(); }}>Try again</Button>}
        />
      </div>
    );
  }
  if (!detail) {
    return (
      <div className={SCENARIO_PAGE}>
        <div className="xl:grid xl:grid-cols-[184px_minmax(0,720px)] xl:justify-center xl:gap-10">
          <div className="hidden xl:flex xl:flex-col xl:gap-3 xl:pl-3 xl:pt-1" aria-hidden>
            {[0, 1, 2, 3, 4, 5, 6].map((i) => <Skeleton key={i} className="h-4 w-32" />)}
          </div>
          <div className={COLUMN}>
            <Skeleton className="hidden md:block h-4 w-36" />
            <Skeleton className="mt-4 h-10 w-3/4" />
            <Skeleton className="mt-5 h-9 w-56" />
            <BodySkeleton />
          </div>
        </div>
      </div>
    );
  }

  const nextVersion = (detail.versions[0]?.version ?? 0) + 1;
  const base = latestReady(detail) || null;
  return (
    <div className={cn(SCENARIO_PAGE, 'plan-print-root')}>
      <PrintCover title={detail.title} preparedFor={user?.name ?? null} dateLabel={detail.shown ? fullDate(detail.shown.writtenAt) : ''} />
      <ScenarioBody
        detail={detail}
        isDemo={isDemo}
        assistant={assistantName()}
        retryLimited={retryLimited}
        onAskAbout={(prompt) => openChat(prompt, detail.title)}
        {...handlers}
      />
      {!isDemo && write && (
        <WriteModal
          mode={write.mode}
          open
          startFrom={startFrom}
          initialFrom={write.from}
          nextVersion={write.mode === 'feedback' ? nextVersion : 1}
          baseVersion={write.mode === 'feedback' ? base : null}
          nextWriteAt={detail.nextWriteAt}
          canCreate={detail.canCreate}
          onClose={() => setWrite(null)}
          onLimit={() => void load(true)}
          onSubmit={async ({ text, from }) => {
            if (write.mode === 'feedback') {
              try {
                const r = await api.scenarioFeedback(detail.id, text);
                watchScenario(detail.id, r.version, detail.title);
              } catch (e) {
                // Another write is already running: show it.
                if ((e as { status?: number }).status !== 409) throw e;
              }
              setWrite(null);
              void load(true);
              return;
            }
            const created = await api.createScenario({ scenario: text, mode: 'fork', from: from ?? undefined });
            watchScenario(created.id, created.version, titleFromText(text));
            setWrite(null);
            navigate(scenarioHref(created.id));
          }}
        />
      )}
      <RenameModal
        open={renaming}
        title={detail.title}
        onClose={() => setRenaming(false)}
        onSave={async (title) => {
          await api.renameScenario(detail.id, title);
          setRenaming(false);
          void load(true);
        }}
      />
    </div>
  );
}

export function ScenarioBody({
  detail,
  isDemo,
  assistant,
  retryLimited = false,
  onAskAbout = () => {},
  ...h
}: { detail: ScenarioDetailResponse; isDemo: boolean; assistant: string; retryLimited?: boolean; onAskAbout?: (prompt: string) => void } & ScenarioHandlers) {
  const shown = detail.shown;
  const latest = latestReady(detail);
  const writing = detail.writing?.version ?? null;
  const onLatest = !shown || shown.version === latest;
  const text = scenarioQuote(detail.title, detail.scenario);
  const label = pickerLabel({ shown: shown?.version ?? latest, latestReady: latest, writing });
  const canWrite = !isDemo;
  const sections = shown ? planSections(shown, detail.isDefault) : [];
  const differs = contentsDiffers(detail);
  const current = useScrollSpy(sections.map((s) => s.id));
  const steps = shown?.plan?.nowSteps.length ?? 0;
  const actionsLink = detail.isDefault && onLatest && steps > 0 ? stepsThisMonth(steps) : null;
  const ask = (
    <Button variant="secondary" leadingIcon={<MessageSquare className="h-4 w-4" aria-hidden />} onClick={h.onAsk} disabled={!shown}>
      Ask {assistant}
    </Button>
  );

  return (
    <div className={cn(sections.length > 0 && 'xl:grid xl:grid-cols-[184px_minmax(0,720px)] xl:justify-center xl:gap-10')}>
      {sections.length > 0 && (
        <div className="hidden xl:block">
          <PlanContents sections={sections} current={current} actionsLink={actionsLink} differs={differs} />
        </div>
      )}
      <div className={COLUMN}>
        <Link href={SCENARIOS_HREF} className="ui-focus plan-print-hide hidden md:inline-flex items-center gap-1 rounded-ui-sm text-[13.5px] font-semibold text-content-secondary hover:text-content">
          <ChevronLeft className="h-4 w-4" aria-hidden />
          Financial scenarios
        </Link>
        <h1 className="mt-1 md:mt-3 font-editorial text-[30px] sm:text-[40px] font-bold leading-[1.08] tracking-[-0.028em] text-content">
          <MaskedText text={detail.title} />
        </h1>
        {text && (
          <blockquote className="mt-4 rounded-ui-md bg-canvas-sunken px-4 py-3 text-[15px] leading-[1.55] text-content-secondary">
            <MaskedText text={text} />
          </blockquote>
        )}

        <div className="plan-print-hide mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13.5px]">
          {(latest > 0 || writing !== null) && (
            <VersionPicker
              label={label}
              busy={writing !== null}
              versions={detail.versions}
              shown={shown?.version ?? 0}
              sourceTitle={detail.source?.title ?? null}
              onPick={h.onPick}
            />
          )}
          {shown && <span className="text-content-muted">{updatedLine(shown.writtenAt)}</span>}
          {detail.source && (
            <Link
              href={scenarioHref(detail.source.planId, detail.source.version ?? undefined)}
              className="ui-focus rounded-ui-sm font-semibold text-content hover:underline max-sm:basis-full"
            >
              <MaskedText text={sourceLine(detail.source)} />
            </Link>
          )}
          {actionsLink && (
            <a
              href={`#${SECTION_ID.now}`}
              onClick={(e) => { e.preventDefault(); goToSection(SECTION_ID.now); }}
              className="ui-focus rounded-ui-sm font-bold text-[rgb(var(--ui-brand-ink))] [@media(hover:hover)]:hover:underline"
            >
              {actionsLink}
            </a>
          )}
          {shown && h.onCompare && detail.compare && detail.compare.options.length > 0 && !shown.legacyHtml && (
            <CompareControl compare={detail.compare} writing={writing} onChange={h.onCompare} />
          )}
        </div>

        <Actions detail={detail} isDemo={isDemo} onLatest={onLatest} ask={ask} sections={sections} differs={differs} h={h} />

        <div className="mt-5 space-y-3">
          {writing !== null && (
            <Alert tone="info" title={writingAlert(writing).title} icon={<Loader2 className="h-5 w-5 animate-spin text-info" />}>
              {writingAlert(writing).body}
            </Alert>
          )}
          {detail.failed && shown && (
            <Alert
              tone="negative"
              action={canWrite ? <Button variant="neutral" size="sm" onClick={h.onRetry}>Try again</Button> : undefined}
            >
              <span className="text-[14px] font-medium text-content">{writeFailedLine(detail.failed.version, latest || null)}</span>
            </Alert>
          )}
          {retryLimited && detail.nextWriteAt && <Alert tone="caution">{limitLine(detail.nextWriteAt)}</Alert>}
          {shown && !onLatest && (
            <Alert
              tone="info"
              action={
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" size="sm" onClick={h.onLatest}>Back to latest</Button>
                  {canWrite && <Button variant="secondary" size="sm" onClick={() => h.onFork(shown.version)}>Fork this version</Button>}
                </div>
              }
            >
              <span className="text-[14px] font-medium text-content">{oldVersionLine(shown)}</span>
            </Alert>
          )}
        </div>

        {shown ? (
          shown.legacyHtml ? (
            <>
              <Alert
                className="mt-6"
                tone="info"
                action={!detail.isDefault && canWrite && onLatest ? <Button variant="primary" size="sm" onClick={h.onFeedback} disabled={writing !== null}>Update with feedback</Button> : undefined}
              >
                <span className="text-[14px] font-medium text-content">{LEGACY_LINE}</span>
              </Alert>
              <LegacyFrame html={shown.legacyHtml} />
            </>
          ) : (
            <div className="mt-6">
              {sections.map((sec) => (
                <PlanSectionFor
                  key={sec.key}
                  entry={sec}
                  detail={detail}
                  shown={shown}
                  canFeedback={canWrite && writing === null}
                  onFeedback={h.onFeedback}
                  onAskAbout={onAskAbout}
                />
              ))}
            </div>
          )
        ) : detail.failed ? (
          <EmptyState
            className="mt-6"
            tone="negative"
            icon={<AlertCircle className="h-7 w-7" />}
            title={writeFailedLine(detail.failed.version, null)}
            action={
              canWrite ? (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="primary" onClick={h.onRetry}>Try again</Button>
                  <Button variant="ghost" onClick={h.onDelete}>Delete</Button>
                </div>
              ) : undefined
            }
          />
        ) : writing !== null ? (
          <BodySkeleton />
        ) : detail.isDefault ? (
          // Nothing written and nothing writing: the Default is on its way (the page checks again).
          <div className="mt-6"><DefaultWaiting status="pending" bare /></div>
        ) : (
          // A scenario with no version at all (an old report that could not be read): say so, and let it go.
          <EmptyState
            className="mt-6"
            tone="negative"
            icon={<AlertCircle className="h-7 w-7" />}
            title={writeFailedLine(1, null)}
            action={canWrite ? <Button variant="ghost" onClick={h.onDelete}>Delete</Button> : undefined}
          />
        )}

        {/* The Assumptions section closes with the disclaimer. Without it, it still closes the page. */}
        {!sections.some((s) => s.key === 'assumptions') && (
          <div className="mt-10">
            <LegalDisclaimer variant="projections" />
          </div>
        )}
      </div>
    </div>
  );
}

/** One section of the document, numbered as `planSections` numbers it. */
function PlanSectionFor({ entry, detail, shown, canFeedback, onFeedback, onAskAbout }: {
  entry: PlanSectionEntry;
  detail: ScenarioDetailResponse;
  shown: ScenarioVersionView;
  canFeedback: boolean;
  onFeedback: () => void;
  onAskAbout: (prompt: string) => void;
}) {
  const n = entry.number;
  switch (entry.key) {
    case 'summary': return <SummarySection number={n} detail={detail} shown={shown} />;
    case 'now': return <NowSection number={n} detail={detail} shown={shown} onFeedback={onFeedback} canFeedback={canFeedback} />;
    case 'stand': return <StandSection number={n} detail={detail} shown={shown} />;
    case 'goals': return <GoalsSection number={n} detail={detail} shown={shown} />;
    case 'phases': return <PhasesSection number={n} detail={detail} shown={shown} onFeedback={onFeedback} canFeedback={canFeedback} />;
    case 'readiness': return <ReadinessSection number={n} detail={detail} shown={shown} />;
    case 'dives': return <DivesSection number={n} detail={detail} shown={shown} onAsk={onAskAbout} />;
    case 'risks': return <RisksSection number={n} shown={shown} />;
    case 'assumptions': return <AssumptionsSection number={n} shown={shown} />;
  }
}

/** An old link to a version that is gone or not ready: the scenario is still here, at its latest. */
export function VersionMissing({ id }: { id: string }) {
  return (
    <EmptyState
      className="mt-4 md:mt-8 max-w-[760px]"
      icon={<ClipboardList className="h-7 w-7" />}
      title={VERSION_MISSING}
      action={<Link href={scenarioHref(id)} className={button({ variant: 'secondary' })}>See the latest version</Link>}
    />
  );
}

/** The Default before it is written: what it waits on, and the way forward when the household can act. */
export function DefaultWaiting({ status, bare = false }: { status: DefaultWaitingStatus; bare?: boolean }) {
  const copy = WAITING_COPY[status];
  const next = waitingAction(status);
  return (
    <EmptyState
      className={bare ? undefined : 'mt-4 md:mt-8 max-w-[760px]'}
      icon={<ClipboardList className="h-7 w-7" />}
      title={copy.title}
      description={copy.body}
      action={next ? <Link href={next.href} className={button({ variant: 'primary' })}>{next.label}</Link> : undefined}
    />
  );
}

function Actions({
  detail,
  isDemo,
  onLatest,
  ask,
  sections,
  differs,
  h,
}: {
  detail: ScenarioDetailResponse;
  isDemo: boolean;
  onLatest: boolean;
  ask: ReactNode;
  sections: readonly PlanSectionEntry[];
  differs: ContentsDiffers | null;
  h: ScenarioHandlers;
}) {
  const shown = detail.shown;
  const fork = (variant: 'primary' | 'secondary') => (
    <Button variant={variant} leadingIcon={<GitFork className="h-4 w-4" aria-hidden />} onClick={() => h.onFork(null)}>
      Fork
    </Button>
  );
  const own = !isDemo && !detail.isDefault;
  const forks = !isDemo && !!shown && onLatest;
  return (
    <div className="plan-print-hide mt-5 grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:items-center">
      {own && shown && onLatest && (
        <Button variant="primary" onClick={h.onFeedback} disabled={detail.writing !== null} className="col-span-2">
          Update with feedback
        </Button>
      )}
      {forks && fork(detail.isDefault ? 'primary' : 'secondary')}
      {/* On a phone Fork and Ask share a row. Alone, Ask takes the row. */}
      {forks ? ask : <div className="grid max-sm:col-span-2">{ask}</div>}
      {/* From 1280px the rail is the contents. Below 768px the phone top bar has it. */}
      {sections.length > 0 && (
        <span className="hidden md:inline-flex xl:hidden">
          <ContentsMenu
            sections={sections}
            differs={differs}
            trigger={({ open, toggle }) => (
              <Button variant="neutral" leadingIcon={<List className="h-4 w-4" aria-hidden />} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
                {CONTENTS}
              </Button>
            )}
          />
        </span>
      )}
      <span className="hidden md:inline-flex">
        <RowMenu label="More" items={overflowItems(detail, isDemo, h)} />
      </span>
    </div>
  );
}

/**
 * "Compare with" (UX design §2c, slice 7e): the server's options as a compact
 * segmented control, inline in the meta row (its own row on a phone). Off
 * while a version is written, with a line that says until when.
 */
function CompareControl({ compare, writing, onChange }: {
  compare: NonNullable<ScenarioDetailResponse['compare']>;
  writing: number | null;
  onChange: (key: ScenarioCompareKey) => void;
}) {
  return (
    <div data-compare className="plan-print-hide flex flex-wrap items-center gap-x-2.5 gap-y-1.5 max-sm:basis-full">
      <span className="text-[13px] font-semibold text-content-muted">Compare with</span>
      <SegmentedControl
        size="sm"
        stretch={false}
        aria-label="Compare with"
        value={compare.selected}
        onChange={onChange}
        options={compare.options.map((o) => ({ value: o.key, label: o.label }))}
        disabled={writing !== null}
      />
      {/* Said in words, not a hover tip: a disabled control takes no focus or tap. */}
      {writing !== null && <span className="text-[12.5px] text-content-muted">{compareWaitTip(writing)}</span>}
    </div>
  );
}

/** Section-shaped placeholders in boxes (UX design §5): the lede and takeaways, a chart, the year bars. */
function BodySkeleton() {
  const box = cn(CARD, 'mt-[18px] first:mt-0 p-5 sm:p-6');
  return (
    <div className="mt-6" aria-hidden>
      <div className={box}>
        <Skeleton className="h-6 w-32" />
        <Skeleton className="mt-4 h-4 w-full" />
        <Skeleton className="mt-2 h-4 w-11/12" />
        <Skeleton className="mt-2 h-4 w-3/4" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="mt-4 flex items-center gap-4 border-t border-line pt-4">
            <Skeleton className="h-6 w-16" />
            <Skeleton className="h-4 flex-1" />
          </div>
        ))}
      </div>
      <div className={box}>
        <Skeleton className="h-6 w-40" />
        <Skeleton className="mt-4 h-[160px] w-full rounded-ui-md" />
      </div>
      <div className={box}>
        <Skeleton className="h-6 w-36" />
        <div className="mt-4 flex h-[120px] items-end gap-2">
          {Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="flex-1 rounded-ui-xs" style={{ height: `${30 + ((i * 37) % 70)}%` }} />)}
        </div>
      </div>
    </div>
  );
}

/**
 * A migrated freeform report, as it was written: sandboxed (no scripts), sized
 * to its content. The report paints its own light paper in either mode, so it
 * sits as a sheet on a sunken well, a document laid on the page rather than a
 * light hole in a dark one. `color-scheme: light` keeps a report that sets no
 * background on a light page too.
 */
function LegacyFrame({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(1200);
  const measure = () => {
    const doc = ref.current?.contentDocument;
    if (doc?.body) setHeight(Math.max(600, doc.body.scrollHeight + 40));
  };
  return (
    <div className="mt-5 rounded-ui-lg bg-canvas-sunken p-2 sm:p-3">
      <iframe
        ref={ref}
        title="Retirement report"
        sandbox="allow-same-origin"
        srcDoc={maskCurrencyInText(html)}
        onLoad={measure}
        style={{ height, colorScheme: 'light' }}
        className="block w-full rounded-ui-md border border-line shadow-ui-sm"
      />
    </div>
  );
}
