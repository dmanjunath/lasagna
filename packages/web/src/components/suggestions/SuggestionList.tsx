import { useState } from 'react';
import { Link } from 'wouter';
import { ChevronRight, Sparkles } from 'lucide-react';
import { useActiveTheme } from '../uikit/design';
import { cn } from '../../lib/utils';
import { useSuggestions, useSuggestionState } from '../../hooks/useSuggestions';
import { groupBySuggestion, groupSubject, reviewTitle } from '../../lib/suggestions';
import { SuggestionRow } from './SuggestionGuessLine';

/**
 * Every pending suggestion, one row each, in the same row and order as the
 * plan's Assumptions. A row answered here stays in place with Undo until the
 * list closes.
 */
export function SuggestionList() {
  const s = useSuggestions();
  const groups = groupBySuggestion(s.items);
  const [shown] = useState(groups);
  const rows = [...shown, ...groups.filter((g) => !shown.some((x) => x.suggestionId === g.suggestionId))];
  return (
    <ul>
      {rows.map((g) => {
        const ids = g.items.map((i) => i.id);
        return (
          <SuggestionRow
            key={g.suggestionId}
            subject={groupSubject(g)}
            change={g.lead.change}
            reason={g.lead.reason}
            href={g.lead.href}
            guess={{ suggestionId: g.suggestionId, itemIds: ids, pendingItemIds: ids, status: 'pending', mode: s.mode, done: g.lead.done }}
          />
        );
      })}
    </ul>
  );
}

/**
 * The Actions page's one row for them: "Review N suggestions to fix your
 * data", opening the Suggestions page. Written by code, not a stored action,
 * so it has no done or snooze: it goes once every suggestion is answered.
 * Same shell as the page's action rows (components/common/action-item.tsx).
 */
export function SuggestionReviewRow({ className }: { className?: string }) {
  const s = useSuggestionState();
  const note = useActiveTheme()?.skin.actionCard === 'highlight';
  const n = groupBySuggestion(s.items).length;
  if (!s.loaded || n === 0) return null;
  return (
    <Link
      href="/suggestions"
      className={cn('ui-focus relative block overflow-hidden rounded-ui-md border border-line bg-panel shadow-ui-sm transition-[box-shadow,border-color] hover:border-line-strong hover:shadow-ui-md active:bg-canvas-sunken', className)}
    >
      {!note && <span className="absolute bottom-0 left-0 top-0 w-1 bg-brand" aria-hidden />}
      <div className="flex items-center gap-3 py-2.5 pl-4 pr-2">
        <span
          className="grid h-6 w-6 shrink-0 place-items-center rounded-ui-sm"
          style={note
            ? { background: 'rgb(var(--ui-canvas-sunken))', color: 'rgb(var(--ui-content-secondary))' }
            : { background: 'var(--ui-brand-soft)', color: 'rgb(var(--ui-brand-ink))' }}
          aria-hidden
        >
          <Sparkles className="h-3.5 w-3.5" />
        </span>
        <h3 className="min-w-0 flex-1 text-[14px] font-semibold leading-tight text-content">{reviewTitle(n)}</h3>
        <ChevronRight className="h-4 w-4 shrink-0 text-content-faint" aria-hidden />
      </div>
    </Link>
  );
}
