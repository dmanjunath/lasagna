import { isOpen } from "@/lib/suggestions";
import type { SuggestionSurface } from "@/api/suggestions";
import { SuggestionPanel } from "./SuggestionPanel";
import { useOutcomes, useSuggestionList } from "./useSuggestions";

/**
 * A detail screen's suggestions, shown directly where the field they change
 * is (an account's page, the employer match under Income and employment),
 * each with its change, why and Approve and Deny. A detail screen has
 * nothing to switch between, so no toggle.
 */
export function SurfacePanels({ surface, entityIds, fields }: { surface: SuggestionSurface; entityIds?: readonly string[]; fields?: readonly string[] }) {
  const q = useSuggestionList();
  const local = useOutcomes();
  const items = (q.data?.items ?? []).filter(
    (i) => i.surface === surface && isOpen(i.id, local) && (!entityIds || entityIds.includes(i.entityId)) && (!fields || fields.includes(i.field)),
  );
  return (
    <>
      {items.map((s) => (
        <SuggestionPanel key={s.id} suggestion={{ itemIds: [s.id], subject: s.subject, label: s.label, change: s.from && s.to && s.from !== s.to ? `${s.from} → ${s.to}` : s.change, done: s.done, reason: s.reason }} />
      ))}
    </>
  );
}
