import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import type { SuggestionSurface } from "@/api/suggestions";
import { groupItems, modeGroups, modeLabel, screenItems, setSuggestionMode } from "@/lib/suggestions";
import { space, themedStyles } from "@/theme";
import { Segmented } from "@/ui/Form";
import { SuggestionList } from "./SuggestionList";
import { useOutcomes, useSuggestionList, useSuggestionModeOn } from "./useSuggestions";


/**
 * A screen's "Normal | Suggestions (N)", the web's toggle: shown only while
 * the screen has open suggestions, and in suggestion mode the suggestions
 * under it with Approve and Deny ("Approve all N" for a group). With
 * `rowsInline` the rows answer their own, so only the groups covering several
 * rows list here. `on` and `onChange` let a screen that holds the mode another
 * way (Transactions, its "Has suggestion" filter) drive it. The mode ends with
 * the screen and when the last suggestion is answered.
 */
export function SuggestionModeBar({ surface, entityIds, rowsInline = false, on: onProp, onChange }: {
  surface: SuggestionSurface;
  /** One row's screen (an account): only its suggestions. */
  entityIds?: readonly string[];
  rowsInline?: boolean;
  on?: boolean;
  onChange?: (on: boolean) => void;
}) {
  const q = useSuggestionList();
  const local = useOutcomes();
  const own = useSuggestionModeOn(surface);
  const on = onProp ?? own;
  const items = q.data ? screenItems(q.data.items, surface, local, entityIds) : [];
  // The toggle counts suggestions, as the Actions row and the Suggestions screen do: one however many rows it covers.
  const n = groupItems(items).length;
  const set = (next: boolean) => (onChange ? onChange(next) : setSuggestionMode(surface, next));
  // The rows follow the screen's mode, and it ends with the screen.
  useEffect(() => setSuggestionMode(surface, on), [surface, on]);
  useEffect(() => () => setSuggestionMode(surface, false), [surface]);
  useEffect(() => {
    if (q.data && n === 0 && on) set(false);
  }, [q.data, n, on]); // eslint-disable-line react-hooks/exhaustive-deps
  if (n === 0) return null;
  const groups = on ? modeGroups(items, rowsInline) : [];
  return (
    <View style={styles.bar}>
      <Segmented
        accessibilityLabel="Suggestion mode"
        value={on ? "suggest" : "normal"}
        onChange={(v) => set(v === "suggest")}
        options={[{ value: "normal", label: "Normal" }, { value: "suggest", label: modeLabel(n) }]}
      />
      {groups.length > 0 ? <SuggestionList groups={groups} mode={q.data?.mode ?? "apply-then-tell"} /> : null}
    </View>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  bar: { gap: space.md },
}));
