import { Badge } from '../uikit';
import { cn } from '../../lib/utils';
import { useSuggestionState } from '../../hooks/useSuggestions';
import { useSuggestionMode } from '../../hooks/useSuggestionMode';
import type { SuggestionSurface } from '../../lib/suggestions';

/**
 * The tag on a row that has a pending suggestion: its short question
 * ("Groceries?", "Link to Cedar Lane Rental?"), a brand-soft chip. Nothing
 * until the list arrives, so a tag never flashes on and off, and gone the
 * moment it is answered anywhere. In suggestion mode the row's answer is its
 * strip under the row (SuggestionStrip), never squeezed in beside the tag.
 */
export function SuggestionTag({ entityIds, surface, className }: {
  /** The row's id, or a group row's category ids. */
  entityIds: readonly string[];
  surface?: SuggestionSurface;
  className?: string;
}) {
  const s = useSuggestionState();
  const mode = useSuggestionMode();
  if (!s.loaded || mode.on) return null;
  const item = s.itemsFor(entityIds, surface)[0];
  if (!item) return null;
  return (
    <Badge tone="brand" size="sm" data-suggestion-tag title={item.reason} className={cn('shrink-0', className)}>
      {item.label}
    </Badge>
  );
}
