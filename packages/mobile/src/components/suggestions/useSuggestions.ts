import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useCallback, useSyncExternalStore } from "react";
import { ApiError } from "@/api/client";
import { suggestionsApi, type SuggestionItem, type SuggestionSurface } from "@/api/suggestions";
import { approvedToast, busySnapshot, dismissedToast, itemsByEntity, modesSnapshot, outcomesSnapshot, ruleNote, setBusy, setOutcome, subscribeModes, subscribeSuggestions, undoneToast } from "@/lib/suggestions";
import { committed, failed } from "@/ui/feedback";
import { useFeatureAccess } from "@/lib/feature-access";
import { showToast } from "@/ui/Toast";

/** Every pending item. One query, so every page reads the same list. */
export function useSuggestionList() {
  // Hidden from this user (lib/feature-access): never read, so every pill, tag and panel stays empty.
  const enabled = useFeatureAccess().canSeeSuggestions;
  return useQuery({ queryKey: ["suggestions", "list"], queryFn: () => suggestionsApi.list(), enabled });
}

/** The counts for the pills and the Actions row. */
export function useSuggestionSummary() {
  const enabled = useFeatureAccess().canSeeSuggestions;
  return useQuery({ queryKey: ["suggestions", "summary"], queryFn: suggestionsApi.summary, enabled });
}

/** This phone's answers, laid over the lists until they read again. */
export function useOutcomes() {
  return useSyncExternalStore(subscribeSuggestions, outcomesSnapshot);
}

/** Whether a screen of this kind is in suggestion mode (its rows show Approve and Deny). */
export function useSuggestionModeOn(surface: SuggestionSurface): boolean {
  return useSyncExternalStore(subscribeModes, modesSnapshot).get(surface) ?? false;
}

export function useBusy() {
  return useSyncExternalStore(subscribeSuggestions, busySnapshot);
}

/** One page's pending items by the row's id. */
export function useEntitySuggestions(surface: SuggestionSurface) {
  const list = useSuggestionList();
  const local = useOutcomes();
  return list.data ? itemsByEntity(list.data.items, surface, local) : new Map<string, SuggestionItem[]>();
}

/** A decision changes the data under every page (a category, an account's flag, the plan), so every query on screen reads again. */
function refreshAll(qc: QueryClient) {
  void qc.invalidateQueries();
}

/** What a Yes or No answers: the rows, and how the toast names them. */
export type Decision = {
  itemIds: string[];
  subject: string;
  change: string;
  done?: string;
  surface?: SuggestionSurface;
  /** Every pending row of this suggestion: answered as one ("Approve all"), which also makes the rule it offers. */
  suggestionId?: string;
  ruleOffer?: { merchant: string; category: string | null } | null;
};

/**
 * Yes, No and Undo, from any page. Each lands as a toast with Undo, an error
 * as a toast with Retry (the item stays), and a refusal (the field moved, the
 * window passed, someone else's profile) says why.
 */
export function useDecide() {
  const qc = useQueryClient();

  const undo = useCallback(
    async (ids: string[], subject?: string) => {
      setBusy(ids, true);
      try {
        await Promise.all(ids.map((id) => suggestionsApi.undo(id)));
        setOutcome(ids, "pending");
        committed(undoneToast(subject ?? "Your answer"));
      } catch (e) {
        failed(e instanceof ApiError && e.status >= 400 && e.status < 500 ? e.message : "Couldn't undo. Try again.");
      } finally {
        setBusy(ids, false);
        refreshAll(qc);
      }
    },
    [qc],
  );

  const decide = useCallback(
    async (d: Decision, action: "approve" | "dismiss"): Promise<boolean> => {
      const ids = d.itemIds;
      if (ids.length === 0) return false;
      setBusy(ids, true);
      try {
        const r =
          ids.length === 1
            ? await (action === "approve" ? suggestionsApi.approve(ids[0]) : suggestionsApi.dismiss(ids[0]))
            : d.suggestionId
              ? await suggestionsApi.bulk({ action, suggestionId: d.suggestionId })
              : await suggestionsApi.bulk({ action, itemIds: ids });
        const decided = r.decided && r.decided.length > 0 ? r.decided : ids;
        if (!r.ok) throw new ApiError("This changed since it was suggested.", 409);
        setOutcome(decided, action === "approve" ? "approved" : "dismissed");
        const rule = action === "approve" && (r.rule === "created" || r.rule === "exists") ? ruleNote(d.ruleOffer) : null;
        committed(action === "approve" ? approvedToast({ subject: d.subject, rule }) : dismissedToast(d.subject), () => void undo(decided, d.subject));
        refreshAll(qc);
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
          // Not this phone's to answer, or no longer there: say why, and the lists drop it.
          failed(e.message);
          refreshAll(qc);
        } else {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          showToast({ tone: "negative", title: "Couldn't save your answer", duration: 6000, action: { label: "Retry", onPress: () => void decide(d, action) } });
        }
        return false;
      } finally {
        setBusy(ids, false);
      }
    },
    [qc, undo],
  );

  return { decide, undo };
}
