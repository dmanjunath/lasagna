import { cn } from '../../lib/utils';
import type { SuggestionItem } from '../../lib/suggestions';

/**
 * What a suggestion changes, old to new ("Dining Out → Healthcare"), the new
 * value in the brand ink. The server's own sentence when there is no old
 * value to show (an older API, a field with nothing set yet).
 */
export function ChangeLine({ item, className }: { item: Pick<SuggestionItem, 'change' | 'from' | 'to'>; className?: string }) {
  const base = cn('text-[13.5px] font-semibold', className);
  if (!item.from || !item.to || item.from === item.to) return <p className={cn(base, 'text-[rgb(var(--ui-brand-ink))]')}>{item.change}</p>;
  return (
    <p className={base}>
      <span className="font-medium text-content-muted">{item.from}</span>
      <span className="mx-1.5 text-content-faint" aria-label="to">→</span>
      <span className="text-[rgb(var(--ui-brand-ink))]">{item.to}</span>
    </p>
  );
}
