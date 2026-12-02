import { useState } from 'react';
import { OptionMenu } from '../common/OptionMenu';
import { useToast } from '../uikit';
import { api } from '../../lib/api';
import { refreshSuggestions } from '../../hooks/useSuggestions';
import { useFeatureAccess } from '../../lib/feature-access';
import { bodyOf, choiceOf, classChoices, type ClassChoice } from '../../lib/holding-class';

/**
 * A position's asset class, set by hand: the app's own pick, or one of the
 * portfolio's classes for every account the position is held in. Saved at
 * once (PATCH /api/portfolio/holdings/:id), then the page reads again.
 */
export function HoldingClassMenu({ ids, sets, onSaved }: {
  ids: readonly string[];
  /** The class the household set on each position, if any. */
  sets: ReadonlyArray<string | undefined>;
  onSaved: () => void;
}) {
  const toast = useToast();
  const { canSeeSuggestions } = useFeatureAccess();
  const [value, setValue] = useState<ClassChoice>(choiceOf(sets));
  const [busy, setBusy] = useState(false);
  if (ids.length === 0) return null;
  const save = async (next: ClassChoice) => {
    const before = value;
    setValue(next);
    setBusy(true);
    try {
      await Promise.all(ids.map((id) => api.setHoldingClass(id, bodyOf(next))));
      toast({ tone: 'positive', title: next === 'auto' ? "Asset class set back to the app's pick" : `Moved to ${next}` });
      // A pending suggestion on this position is answered by this, so the list reads again.
      if (canSeeSuggestions) void refreshSuggestions();
      onSaved();
    } catch {
      setValue(before);
      toast({ tone: 'negative', title: "Couldn't save the asset class. Try again." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mb-1 flex items-center justify-between gap-3 border-b border-line/70 pb-2" aria-busy={busy || undefined}>
      <span className="text-[13px] font-semibold text-content-muted">Asset class</span>
      {/* In a portal, fixed under the trigger: the holding cards below would otherwise cover it. */}
      <OptionMenu<ClassChoice> ariaLabel="Asset class" value={value} options={classChoices()} onChange={(v) => void save(v)} portal />
    </div>
  );
}
