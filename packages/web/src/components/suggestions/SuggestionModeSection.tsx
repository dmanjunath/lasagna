import { useSuggestionMode } from '../../hooks/useSuggestionMode';
import type { SuggestionSurface } from '../../lib/suggestions';
import { SuggestionBulkBar } from './SuggestionBulkBar';
import { SuggestionPanel } from './SuggestionPanel';

/**
 * What a page shows on top in suggestion mode. A page whose rows carry their
 * own Approve and Deny (`rowsInline`) gets one bar per suggestion that covers
 * many rows ("Approve all 6"). A page without tagged rows gets each
 * suggestion with its reason and Approve and Deny. Nothing in normal mode.
 */
export function SuggestionModeSection({ surface, rowsInline, className }: {
  surface: SuggestionSurface;
  rowsInline?: boolean;
  className?: string;
}) {
  const mode = useSuggestionMode();
  if (!mode.on) return null;
  return rowsInline
    ? <SuggestionBulkBar surface={surface} minItems={2} className={className} />
    : <SuggestionPanel surface={surface} className={className} />;
}
