import { useEffect } from 'react';
import { Button } from '../uikit';
import { cn } from '../../lib/utils';
import { useSuggestions } from '../../hooks/useSuggestions';
import { answerAria, answerLabels, countNoun, groupBySuggestion, groupSubject, ruleNote, type SuggestionSurface } from '../../lib/suggestions';
import { ChangeLine } from './ChangeLine';

/**
 * Over a list filtered to its suggestions: one bar per suggestion, so the rows
 * one reason covers are answered together ("Approve all 6").
 */
export function SuggestionBulkBar({ surface, onEmpty, minItems = 1, className }: {
  surface: SuggestionSurface;
  /** Only suggestions covering at least this many rows (suggestion mode: single rows are answered on the row). */
  minItems?: number;
  /** Nothing left to review: the page drops its filter, so the list never sits empty under it. */
  onEmpty?: () => void;
  className?: string;
}) {
  const s = useSuggestions();
  const all = groupBySuggestion(s.items.filter((i) => i.surface === surface));
  const groups = all.filter((g) => g.items.length >= minItems);
  const empty = s.loaded && all.length === 0;
  useEffect(() => { if (empty) onEmpty?.(); }, [empty]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s.loaded || groups.length === 0) return null;
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {groups.map((g) => {
        const ids = g.items.map((i) => i.id);
        const labels = answerLabels(ids.length);
        const target = { kind: 'suggestion' as const, suggestionId: g.suggestionId, ids, subject: groupSubject(g), change: g.lead.change, done: g.lead.done };
        const busy = s.isBusy(ids);
        const aria = { subject: g.lead.name ?? g.lead.subject, to: g.lead.to, rows: ids.length > 1 ? countNoun(g.lead.entity, ids.length) : undefined };
        return (
          <div
            key={g.suggestionId}
            role="group"
            aria-label={g.lead.change}
            className="flex flex-col gap-3 rounded-ui-md border border-brand/30 bg-brand-softer px-4 py-3 sm:flex-row sm:items-center"
          >
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-content">{groupSubject(g)}</p>
                <ChangeLine item={g.lead} className="mt-0.5" />
                <p className="mt-0.5 text-[13px] leading-relaxed text-content-secondary">{g.lead.reason}</p>
                {ids.length > 1 && ruleNote(g.lead.ruleOffer) && <p className="mt-0.5 text-[12.5px] text-content-muted">Approve all {ruleNote(g.lead.ruleOffer)!.replace(/^Also/, 'also')}</p>}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="secondary" size="sm" loading={busy} aria-label={answerAria('approve', aria)} onClick={() => void s.approve(target)}>
                {labels.yes}
              </Button>
              <Button variant="neutral" size="sm" disabled={busy} aria-label={answerAria('dismiss', aria)} onClick={() => void s.dismiss(target)}>
                {labels.no}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
