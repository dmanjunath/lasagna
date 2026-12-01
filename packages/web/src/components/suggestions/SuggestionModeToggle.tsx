import { useEffect } from 'react';
import { Sparkles } from 'lucide-react';
import { SegmentedControl } from '../uikit';
import { cn } from '../../lib/utils';
import { useSuggestionState } from '../../hooks/useSuggestions';
import { useSuggestionMode } from '../../hooks/useSuggestionMode';
import { countNoun, modeLabel, suggestionCount, type SuggestionSurface } from '../../lib/suggestions';

const ENTITY: Record<SuggestionSurface, string> = {
  transactions: 'transaction', accounts: 'account', categories: 'category', goals: 'goal', profile: 'item', portfolio: 'holding',
};

/**
 * A page's "Normal | Suggestions (N)", in its title row: shown only while the
 * page has open suggestions. N counts suggestions, as the Actions row and the
 * Suggestions page do. The rows they cover are said once, in the accessible
 * name. Suggestion mode puts Approve and Deny on every row a suggestion is
 * about. The last answer takes the page back to normal. `variant="chip"` is
 * the phone's one-tap toggle, for a row the page already has (two segmented
 * controls never stack). `on` and `onChange` let a page that owns the mode
 * another way (Transactions, its filter) drive it.
 */
export function SuggestionModeToggle({ surface, variant = 'segmented', on: onProp, onChange, className }: {
  surface: SuggestionSurface;
  variant?: 'segmented' | 'chip';
  on?: boolean;
  onChange?: (on: boolean) => void;
  className?: string;
}) {
  const s = useSuggestionState();
  const mode = useSuggestionMode();
  const items = s.items.filter((i) => i.surface === surface);
  const n = suggestionCount(items);
  const on = onProp ?? mode.on;
  const set = onChange ?? mode.set;
  const empty = s.loaded && n === 0;
  useEffect(() => { if (empty && on) set(false); }, [empty]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s.loaded || n === 0) return null;
  const rows = `${n === 1 ? '1 suggestion' : `${n} suggestions`} covering ${countNoun(ENTITY[surface], items.length)}`;
  if (variant === 'chip') {
    return (
      <button
        type="button"
        aria-pressed={on}
        aria-label={`Suggestion mode, ${rows}`}
        onClick={() => set(!on)}
        className={cn(
          "ui-focus relative inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-bold leading-none transition-colors before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-['']",
          on ? 'bg-brand text-brand-fg' : 'bg-brand-soft text-[rgb(var(--ui-brand-ink))]',
          className,
        )}
      >
        <Sparkles className="h-3.5 w-3.5" aria-hidden />
        {modeLabel(n)}
      </button>
    );
  }
  // The page's placement classes (hidden on a phone, say) go on a wrapper: the
  // radiogroup's own display rule outranks a `hidden` passed to it.
  return (
    <div className={cn('shrink-0', className)}>
      <SegmentedControl
        aria-label={`Suggestion mode, ${rows}`}
        size="sm"
        tone="brand"
        stretch={false}
        value={on ? 'suggest' : 'normal'}
        onChange={(v) => set(v === 'suggest')}
        options={[{ value: 'normal', label: 'Normal' }, { value: 'suggest', label: modeLabel(n) }]}
      />
    </div>
  );
}
