import { useCallback, useEffect, useReducer } from 'react';
import { useLocation, useSearch } from 'wouter';
import { useFeatureAccess } from '../lib/feature-access';

/**
 * Suggestion mode for the page on screen. It starts from the URL
 * (`?suggest=1`), so a link from the Suggestions page opens a page straight
 * into it, and is kept per page while you stay on it, so a page that rewrites
 * its own query (Spending's month) does not drop it. Leaving the page leaves
 * the mode. On Transactions the mode is its "Has suggestion" filter
 * (`hasSuggestion=true`), which that page owns. Rows read it to show Approve
 * and Deny in place of their tag.
 */
let store = { path: '', on: false };
const listeners = new Set<() => void>();

export function useSuggestionMode(): { on: boolean; set: (on: boolean) => void } {
  const { canSeeSuggestions } = useFeatureAccess();
  const [location, navigate] = useLocation();
  const params = new URLSearchParams(useSearch());
  const urlOn = params.get('suggest') === '1';
  const filterOn = params.get('hasSuggestion') === 'true';
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    listeners.add(rerender);
    return () => { listeners.delete(rerender); };
  }, []);
  if (store.path !== location || (urlOn && !store.on)) store = { path: location, on: urlOn };
  const set = useCallback((next: boolean) => {
    if (!canSeeSuggestions) return;
    store = { path: location, on: next };
    for (const l of listeners) l();
    const p = new URLSearchParams(window.location.search);
    if (next) p.set('suggest', '1');
    else p.delete('suggest');
    const q = p.toString();
    navigate(q ? `${location}?${q}` : location, { replace: true });
  }, [location, navigate, canSeeSuggestions]);
  return { on: canSeeSuggestions && (store.on || filterOn), set };
}
