import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'wouter';
import { CheckCircle2, Sparkles } from 'lucide-react';
import { api } from '../lib/api';
import { Button, EmptyState, SegmentedControl, Skeleton } from '../components/uikit';
import { OptionMenu } from '../components/common/OptionMenu';
import { PageTitle } from '../components/ds/PageTitle';
import { useSuggestions, useSuggestionDecisions } from '../hooks/useSuggestions';
import {
  answerAria, answerLabels, countNoun, groupSubject, historyLine, hrefLabel, itemsSubject, kindGroups, ruleNote, surfaceOfHref,
  type SuggestionGroup, type SuggestionItem,
} from '../lib/suggestions';
import { cn, formatInstant } from '../lib/utils';
import { ChangeLine } from '../components/suggestions/ChangeLine';

/**
 * Every suggestion in one place (spec §7): Open, grouped by kind, with
 * Approve and Deny per suggestion ("Approve all 6" where one covers many
 * rows), a filter by kind, and History: what was answered in the last 30
 * days, with Undo while it is open. The pages show the same suggestions in
 * their own suggestion mode, one state between them (hooks/useSuggestions.ts).
 */

type Tab = 'open' | 'history';

/** A page's link opened in suggestion mode, so its rows carry Approve and Deny. */
function modeHref(href: string): string {
  if (href.includes('hasSuggestion=true')) return href;
  return `${href}${href.includes('?') ? '&' : '?'}suggest=1`;
}

function GroupRow({ g }: { g: SuggestionGroup }) {
  const s = useSuggestions();
  const ids = g.items.map((i) => i.id);
  const labels = answerLabels(ids.length);
  const busy = s.isBusy(ids);
  const target = { kind: 'suggestion' as const, suggestionId: g.suggestionId, ids, subject: groupSubject(g), change: g.lead.change, done: g.lead.done };
  const rule = g.lead.ruleOffer;
  const aria = { subject: g.lead.name ?? g.lead.subject, to: g.lead.to, rows: ids.length > 1 ? countNoun(g.lead.entity, ids.length) : undefined };
  return (
    <li className="flex flex-col gap-3 border-b border-line py-4 last:border-b-0 sm:flex-row sm:items-start">
      <div className="min-w-0 flex-1">
        <p className="text-[14.5px] font-semibold text-content">{groupSubject(g)}</p>
        <ChangeLine item={g.lead} className="mt-0.5" />
        <p className="mt-1 text-[13.5px] leading-relaxed text-content-secondary">{g.lead.reason}</p>
        {ids.length > 1 && ruleNote(rule) && (
          <p className="mt-1 text-[12.5px] text-content-muted">Approve all {ruleNote(rule)!.replace(/^Also/, 'also')}</p>
        )}
        <Link href={modeHref(g.lead.href)} className="ui-focus mt-1.5 inline-flex text-[13px] font-semibold text-[rgb(var(--ui-brand-ink))] hover:underline">
          {hrefLabel(surfaceOfHref(g.lead.href))}
        </Link>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button variant="secondary" size="sm" loading={busy} aria-label={answerAria('approve', aria)} onClick={() => void s.approve(target)}>{labels.yes}</Button>
        <Button variant="neutral" size="sm" disabled={busy} aria-label={answerAria('dismiss', aria)} onClick={() => void s.dismiss(target)}>{labels.no}</Button>
      </div>
    </li>
  );
}

const day = (iso: string | null | undefined) => (iso ? formatInstant(iso, { month: 'short', day: 'numeric' }) : '');

function HistoryList() {
  const s = useSuggestions();
  const [items, setItems] = useState<SuggestionItem[] | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(() => {
    api.listSuggestionHistory().then((r) => { setItems(r.items); setError(false); }).catch(() => setError(true));
  }, []);
  useEffect(load, [load]);
  // An answer or an Undo on any page changes History.
  useSuggestionDecisions(load);
  if (error) {
    return (
      <EmptyState className="mt-6" title="History did not load" description="Check your connection and try again." action={<Button variant="neutral" size="sm" onClick={load}>Try again</Button>} />
    );
  }
  if (!items) {
    return (
      <div className="mt-6 flex flex-col gap-3" aria-hidden>
        {[0, 1, 2].map((k) => <Skeleton key={k} className="h-16 w-full rounded-ui-md" />)}
      </div>
    );
  }
  if (items.length === 0) {
    return <EmptyState className="mt-6" icon={<CheckCircle2 className="h-7 w-7" />} title="Nothing answered yet" description="Suggestions you approve or deny show here for 30 days." />;
  }
  // One line per suggestion: the rows it covered were answered together.
  const bySuggestion = new Map<string, SuggestionItem[]>();
  for (const i of items) bySuggestion.set(i.suggestionId + (i.status ?? ''), [...(bySuggestion.get(i.suggestionId + (i.status ?? '')) ?? []), i]);
  return (
    <ul className="mt-4 rounded-ui-md border border-line bg-panel px-4 shadow-ui-sm">
      {[...bySuggestion.values()].map((list) => {
        const lead = list[0]!;
        const ids = list.map((i) => i.id);
        const busy = s.isBusy(ids);
        return (
          <li key={lead.suggestionId + lead.status} className="flex items-center gap-3 border-b border-line py-3.5 last:border-b-0">
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-semibold text-content">{itemsSubject(list)}</p>
              <p className="mt-0.5 text-[13px] text-content-secondary">
                {lead.change}. <span className={cn('font-semibold', lead.status === 'dismissed' ? 'text-content-muted' : 'text-[rgb(var(--ui-brand-ink))]')}>{historyLine(lead)} {day(lead.decidedAt)}</span>
              </p>
            </div>
            {lead.undoable && (
              <Button variant="neutral" size="sm" className="h-8 shrink-0 px-3 text-[12.5px]" loading={busy} aria-label={`Undo: ${itemsSubject(list)}`} onClick={() => void s.undo(ids, itemsSubject(list)).then(load)}>Undo</Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function SuggestionsPage() {
  const s = useSuggestions();
  const [tab, setTab] = useState<Tab>('open');
  const groups = useMemo(() => kindGroups(s.items), [s.items]);
  const [filter, setFilter] = useState<string>('all');
  const shown = filter === 'all' ? groups : groups.filter((g) => g.key === filter);
  // A filter whose last suggestion was answered falls back to all.
  useEffect(() => { if (filter !== 'all' && !groups.some((g) => g.key === filter)) setFilter('all'); }, [groups, filter]);
  const total = groups.reduce((n, g) => n + g.suggestions.length, 0);

  return (
    <div className="mx-auto max-w-[920px] px-3 pb-6 pt-4 text-content sm:px-11 sm:pb-28 md:pt-9">
      <header className="animate-fade-in">
        <PageTitle className="tracking-[-0.03em]">Suggestions</PageTitle>
      </header>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SegmentedControl<Tab>
          aria-label="Open or answered"
          tone="brand"
          stretch={false}
          value={tab}
          onChange={setTab}
          options={[{ value: 'open', label: total > 0 ? `Open (${total})` : 'Open' }, { value: 'history', label: 'History' }]}
        />
        {tab === 'open' && groups.length > 1 && (
          <OptionMenu
            ariaLabel="Show suggestions of one kind"
            prefix="Showing"
            value={filter}
            onChange={setFilter}
            options={[{ value: 'all', label: 'All kinds' }, ...groups.map((g) => ({ value: g.key, label: g.title }))]}
            panelClassName="left-auto right-0"
          />
        )}
      </div>

      {tab === 'history' ? (
        <HistoryList />
      ) : !s.loaded ? (
        <div className="mt-6 flex flex-col gap-3" aria-hidden>
          <Skeleton className="h-5 w-48" />
          {[0, 1].map((k) => <Skeleton key={k} className="h-24 w-full rounded-ui-md" />)}
        </div>
      ) : groups.length === 0 ? (
        <EmptyState
          className="mt-6"
          icon={<Sparkles className="h-7 w-7" />}
          title="Nothing to review"
          description="When something looks filed in the wrong place, such as a transaction category or a fund's bucket, it shows here."
        />
      ) : (
        shown.map((g) => (
          <section key={g.key} className="mt-7" aria-labelledby={`kind-${g.key}`}>
            <h2 id={`kind-${g.key}`} className="text-[16px] font-semibold text-content">
              {g.title} <span className="ui-tnum font-normal text-content-muted">{g.suggestions.length}</span>
            </h2>
            <ul className="mt-2 rounded-ui-md border border-line bg-panel px-4 shadow-ui-sm">
              {g.suggestions.map((x) => <GroupRow key={x.suggestionId} g={x} />)}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

export default SuggestionsPage;
