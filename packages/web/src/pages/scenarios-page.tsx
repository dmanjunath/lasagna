import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { AlertCircle, ChevronRight, ClipboardList, GitFork, Loader2, Plus } from 'lucide-react';
import { api, type ScenarioListResponse, type ScenarioRow } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useMobileHeader } from '../lib/mobile-header';
import { HeaderAction } from '../components/layout/app-header';
import { PageTitle } from '../components/ds/PageTitle';
import { useConfirm } from '../components/ds';
import { Button, button, EmptyState, MaskedText, Skeleton, useToast } from '../components/uikit';
import { RowMenu } from '../components/common/row-menu';
import { LIST, SCENARIO_PAGE, SECTION_TITLE } from '../components/scenarios/layout';
import { WriteModal, startFromList } from '../components/scenarios/write-modal';
import { RenameModal } from '../components/scenarios/rename-modal';
import { watchScenario } from '../lib/scenario-watcher';
import { cn } from '../lib/utils';
import { PhaseGlance } from '../components/scenarios/phase-glance';
import {
  DEFAULT_SCENARIO_TITLE, DELETED_TOAST, DELETE_FAILED_TOAST, EMPTY_LIST, LOAD_ERROR_BODY, SCENARIOS_HREF, WAITING_COPY,
  defaultFiguresLine, deleteConfirm, oddsLine, opensNewScenario, rowStatus, scenarioHref, sourceLine, titleFromText, updatedLine, versionsLine, waitingAction,
} from '../lib/scenarios';

/**
 * Financial scenarios (/scenarios): the household's Default scenario, pinned
 * as one card, then the scenarios the household wrote ("Your scenarios"), one
 * row each. New scenario opens the write sheet (also from /scenarios?new=1).
 */
export function ScenariosPage() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const isDemo = !!user?.isDemo;
  const confirm = useConfirm();
  const toast = useToast();
  const [data, setData] = useState<ScenarioListResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [writeOpen, setWriteOpen] = useState(() => opensNewScenario(search));
  const [renaming, setRenaming] = useState<ScenarioRow | null>(null);

  const load = useCallback(() => {
    setFailed(false);
    api.listScenarios().then(setData).catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  // The ?new=1 link opens the sheet once. Replace, so Back and a reload do not
  // reopen it. Only once the sheet is up: on a phone the shell can remount the
  // page while it settles, and a remount must still see the query.
  useEffect(() => {
    if (data && writeOpen && opensNewScenario(search)) navigate(SCENARIOS_HREF, { replace: true });
  }, [data, writeOpen, search, navigate]);
  // A row writing: poll the list every 10 s until nothing is.
  const writing = data?.scenarios.some((s) => s.latest?.status === 'writing') ?? false;
  useEffect(() => {
    if (!writing) return;
    const t = window.setInterval(load, 10_000);
    return () => window.clearInterval(t);
  }, [writing, load]);

  const canNew = !isDemo && !!data && showsNew(data);
  // Below 768 px the New scenario button is the mobile header's action (UX plan).
  useMobileHeader(
    canNew
      ? { actions: <HeaderAction label="New scenario" onClick={() => setWriteOpen(true)}><Plus size={20} aria-hidden /></HeaderAction> }
      : null,
  );

  const remove = async (row: ScenarioRow) => {
    const c = deleteConfirm(row.title, row.versionCount);
    if (!(await confirm({ title: c.title, body: c.body, confirmLabel: c.confirm, destructive: true }))) return;
    try {
      await api.deleteScenario(row.id);
      toast({ tone: 'positive', title: DELETED_TOAST });
      load();
    } catch {
      toast({ tone: 'negative', title: DELETE_FAILED_TOAST });
    }
  };

  const ready = data?.default.status === 'ready' ? data.default : null;
  const startFrom = data ? startFromList(data) : [];

  return (
    <div className={SCENARIO_PAGE}>
      {failed ? (
        <>
          <TitleRow showNew={false} onNew={() => {}} />
          <EmptyState
            className="mt-4 md:mt-8"
            tone="negative"
            icon={<AlertCircle className="h-7 w-7" />}
            title="We couldn't load your scenarios"
            description={LOAD_ERROR_BODY}
            action={<Button onClick={load}>Try again</Button>}
          />
        </>
      ) : !data ? (
        <>
          <TitleRow showNew={false} onNew={() => {}} />
          <ListSkeleton />
        </>
      ) : (
        <ScenariosBody
          data={data}
          isDemo={isDemo}
          onNew={() => setWriteOpen(true)}
          onRename={setRenaming}
          onDelete={(r) => void remove(r)}
        />
      )}

      {!isDemo && (
        <WriteModal
          mode="new"
          // Open once the list is here, so the sheet knows where it starts from and whether it can.
          open={writeOpen && !!data}
          startFrom={startFrom}
          initialFrom={ready ? { planId: ready.id, version: ready.version } : null}
          nextVersion={1}
          baseVersion={null}
          nextWriteAt={data?.nextWriteAt ?? null}
          canCreate={!!ready}
          waitingBody={data && data.default.status !== 'ready' ? WAITING_COPY[data.default.status].body : null}
          onClose={() => setWriteOpen(false)}
          onLimit={load}
          onSubmit={async ({ text, from }) => {
            const fromDefault = !from || from.planId === ready?.id;
            const created = await api.createScenario(
              fromDefault ? { scenario: text, mode: 'new' } : { scenario: text, mode: 'fork', from },
            );
            watchScenario(created.id, created.version, titleFromText(text));
            setWriteOpen(false);
            navigate(scenarioHref(created.id));
          }}
        />
      )}
      <RenameModal
        open={!!renaming}
        title={renaming?.title ?? ''}
        onClose={() => setRenaming(null)}
        onSave={async (title) => {
          await api.renameScenario(renaming!.id, title);
          setRenaming(null);
          load();
        }}
      />
    </div>
  );
}

/** New scenario shows unless there is nothing to start from and nothing listed (the waiting card says why). */
function showsNew(data: ScenarioListResponse): boolean {
  return data.default.status === 'ready' || data.scenarios.length > 0;
}

function TitleRow({ showNew, onNew }: { showNew: boolean; onNew: () => void }) {
  return (
    <header className="flex items-center justify-between gap-4 animate-fade-in">
      <PageTitle className="sm:text-[36px]">Financial scenarios</PageTitle>
      {showNew && (
        <Button variant="primary" leadingIcon={<Plus className="h-4 w-4" aria-hidden />} onClick={onNew} className="hidden md:inline-flex">
          New scenario
        </Button>
      )}
    </header>
  );
}

export function ScenariosBody({
  data,
  isDemo,
  onNew,
  onRename,
  onDelete,
}: {
  data: ScenarioListResponse;
  isDemo: boolean;
  onNew: () => void;
  onRename: (row: ScenarioRow) => void;
  onDelete: (row: ScenarioRow) => void;
}) {
  const canNew = !isDemo && showsNew(data);
  return (
    <>
      <TitleRow showNew={canNew} onNew={onNew} />
      <div className="mt-0 md:mt-8">
        <DefaultCard data={data} />
      </div>
      {(data.scenarios.length > 0 || data.default.status === 'ready') && (
        <section aria-labelledby="your-scenarios" className="mt-10 sm:mt-14">
          <h2 id="your-scenarios" className={SECTION_TITLE}>Your scenarios</h2>
          {data.scenarios.length === 0 ? (
            <EmptyState
              className="mt-4"
              icon={<GitFork className="h-7 w-7" />}
              title={EMPTY_LIST.title}
              description={EMPTY_LIST.body}
              action={
                canNew ? (
                  <Button variant="primary" leadingIcon={<Plus className="h-4 w-4" aria-hidden />} onClick={onNew}>New scenario</Button>
                ) : undefined
              }
            />
          ) : (
            <ul className={LIST}>
              {data.scenarios.map((s) => (
                <ScenarioListRow key={s.id} row={s} isDemo={isDemo} onRename={onRename} onDelete={onDelete} />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

const CARD = 'block rounded-ui-xl border border-line bg-panel shadow-ui-sm p-6 sm:p-7';
const CARD_TITLE = 'font-editorial text-[22px] font-bold tracking-[-0.02em] text-content';

function DefaultCard({ data }: { data: ScenarioListResponse }) {
  const d = data.default;
  if (d.status !== 'ready') {
    const copy = WAITING_COPY[d.status];
    const next = waitingAction(d.status);
    return (
      <div className={cn(CARD, 'animate-fade-in')}>
        <h2 className={CARD_TITLE}>{DEFAULT_SCENARIO_TITLE}</h2>
        <div className="mt-4 flex items-start gap-3.5">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-ui-md bg-brand-soft text-brand-ink" aria-hidden>
            <ClipboardList className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <p className="text-[15px] font-semibold text-content">{copy.title}</p>
            <p className="mt-1 text-[14px] leading-[1.55] text-content-secondary max-w-[60ch]">{copy.body}</p>
            {next && (
              <Link href={next.href} className={cn(button({ variant: 'primary' }), 'mt-4')}>{next.label}</Link>
            )}
          </div>
        </div>
      </div>
    );
  }
  const figures = defaultFiguresLine(d);
  return (
    <Link
      href="/scenarios/default"
      className={cn(CARD, 'ui-focus group animate-fade-in transition-colors hover:bg-brand-softer')}
    >
      <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className={cn(CARD_TITLE, 'transition-colors group-hover:text-brand')}>{DEFAULT_SCENARIO_TITLE}</span>
        <span className="text-[13px] font-medium text-content-muted">{updatedLine(d.writtenAt)}</span>
      </span>
      {d.summary && (
        <span className="mt-3 text-[15px] leading-[1.6] text-content max-w-[75ch] line-clamp-2">
          <MaskedText text={d.summary} />
        </span>
      )}
      {d.phases && d.phases.length > 1 && (
        <span className="mt-3.5 block"><PhaseGlance phases={d.phases} current={d.currentPhase ?? 0} /></span>
      )}
      <span className="mt-3.5 flex items-center gap-3">
        <span className="flex min-w-0 flex-1 flex-wrap gap-x-5 gap-y-1 text-[13.5px] font-semibold text-content-secondary ui-tnum">
          {figures && <span><MaskedText text={figures} /></span>}
          {d.successRate != null && <span>{oddsLine(d.successRate)}</span>}
        </span>
        <ChevronRight size={16} className="shrink-0 text-content-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
      </span>
    </Link>
  );
}

function ScenarioListRow({
  row,
  isDemo,
  onRename,
  onDelete,
}: {
  row: ScenarioRow;
  isDemo: boolean;
  onRename: (row: ScenarioRow) => void;
  onDelete: (row: ScenarioRow) => void;
}) {
  const status = rowStatus(row);
  const text = row.scenario && row.scenario.trim() !== row.title.trim() ? row.scenario : null;
  return (
    <li className="relative border-t border-line first:border-t-0">
      <Link
        href={scenarioHref(row.id)}
        className="ui-focus group flex min-w-0 items-start gap-3 rounded-ui-md px-2 sm:px-3 py-3.5 min-h-touch transition-colors hover:bg-brand-softer"
      >
        <span className="min-w-0 flex-1">
          <span className="font-editorial text-[15.5px] font-bold leading-[1.25] tracking-[-0.012em] text-content transition-colors group-hover:text-brand line-clamp-2">
            <MaskedText text={row.title} />
          </span>
          {text && (
            <span className="mt-1 text-[13.5px] leading-[1.5] text-content-secondary max-w-[75ch] line-clamp-2">
              <MaskedText text={text} />
            </span>
          )}
          <span className="mt-1.5 flex flex-wrap gap-x-3.5 gap-y-0.5 text-[12.5px] font-medium text-content-muted">
            {row.source && <span><MaskedText text={sourceLine(row.source)} /></span>}
            <span className={cn('inline-flex items-center gap-1', status.tone === 'negative' && 'text-negative')}>
              {status.busy && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
              {status.text}
            </span>
            {row.versionCount > 0 && <span>{versionsLine(row.versionCount)}</span>}
          </span>
        </span>
        {/* Room for the menu, which sits over the row (outside the link) just before the chevron. */}
        {!isDemo && <span className="w-8 shrink-0" aria-hidden />}
        <ChevronRight size={16} className="mt-1 shrink-0 text-content-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
      </Link>
      {!isDemo && (
        <span className="absolute right-7 top-2.5 sm:right-8">
          <RowMenu
            label={`More for ${row.title}`}
            items={[
              { label: 'Rename', onSelect: () => onRename(row) },
              { label: 'Delete', tone: 'danger', onSelect: () => onDelete(row) },
            ]}
          />
        </span>
      )}
    </li>
  );
}

function ListSkeleton() {
  return (
    <>
      <div className={cn(CARD, 'mt-0 md:mt-8')}>
        <Skeleton className="h-6 w-44" />
        <Skeleton className="mt-4 h-4 w-full max-w-[70ch]" />
        <Skeleton className="mt-2 h-4 w-3/5 max-w-[48ch]" />
      </div>
      <Skeleton className="mt-14 h-6 w-36" />
      <div className={LIST}>
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="px-3 py-4 border-t border-line first:border-t-0">
            <Skeleton className={`h-4 ${['w-1/2', 'w-2/5', 'w-1/3'][i]}`} />
            <Skeleton className="mt-2.5 h-3 w-48" />
          </div>
        ))}
      </div>
    </>
  );
}
