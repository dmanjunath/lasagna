import { useSuggestionMode } from '../../hooks/useSuggestionMode';
import { SuggestionStrip } from './SuggestionStrip';
import { SuggestionTag } from './SuggestionTag';

/**
 * A position's suggestion on the Portfolio page, under its row (the row is a
 * button, so the answer cannot sit inside it): the tag in normal mode, the
 * change, why and Approve and Deny in suggestion mode.
 */
export function HoldingSuggestion({ ids }: { ids: readonly string[] }) {
  const mode = useSuggestionMode();
  if (ids.length === 0) return null;
  return mode.on
    ? <SuggestionStrip entityIds={ids} surface="portfolio" className="mx-4 mb-3 sm:mx-5" />
    : <div className="px-4 pb-3 empty:hidden sm:px-5"><SuggestionTag entityIds={ids} surface="portfolio" /></div>;
}
