import { Button } from '../uikit';
import { cn } from '../../lib/utils';
import { useSuggestions } from '../../hooks/useSuggestions';
import { useSuggestionMode } from '../../hooks/useSuggestionMode';
import { answerAria, type SuggestionSurface } from '../../lib/suggestions';
import { ChangeLine } from './ChangeLine';

/**
 * A row's suggestion in suggestion mode, on its own line under the row: the
 * change old to new, why, and Approve and Deny for this row. Where the
 * suggestion covers several rows, its reason and "Approve all" sit once in the
 * bar above the list, so the row keeps only its own change and answer.
 * Nothing in normal mode. A tap answers and never opens the row.
 */
export function SuggestionStrip({ entityIds, surface, className }: {
  entityIds: readonly string[];
  surface: SuggestionSurface;
  className?: string;
}) {
  const s = useSuggestions();
  const mode = useSuggestionMode();
  if (!mode.on || !s.loaded) return null;
  const item = s.itemsFor(entityIds, surface)[0];
  if (!item) return null;
  const busy = s.isBusy([item.id]);
  const aria = { subject: item.name ?? item.subject, to: item.to };
  const stop = (e: { preventDefault: () => void; stopPropagation: () => void }) => { e.preventDefault(); e.stopPropagation(); };
  return (
    <div
      role="group"
      aria-label={`Suggestion for ${item.name ?? item.subject}`}
      data-suggestion-tag
      onClick={stop}
      onKeyDown={(e) => e.stopPropagation()}
      className={cn('flex cursor-default flex-col gap-2 rounded-ui-md border border-brand/30 bg-brand-softer px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3', className)}
    >
      <div className="min-w-0 flex-1">
        <ChangeLine item={item} />
        {item.siblings <= 1 && <p className="mt-0.5 text-[12.5px] leading-snug text-content-secondary">{item.reason}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button variant="secondary" size="sm" loading={busy} aria-label={answerAria('approve', aria)} onClick={(e) => { stop(e); void s.approve({ kind: 'item', item }); }}>Approve</Button>
        <Button variant="neutral" size="sm" disabled={busy} aria-label={answerAria('dismiss', aria)} onClick={(e) => { stop(e); void s.dismiss({ kind: 'item', item }); }}>Deny</Button>
      </div>
    </div>
  );
}
