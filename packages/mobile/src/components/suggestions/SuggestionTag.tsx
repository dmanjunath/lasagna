import { StyleSheet, Text, View } from "react-native";
import type { RowSuggestion } from "@/api/suggestions";
import { isOpen } from "@/lib/suggestions";
import { radius, themedStyles, type, useTheme, weight } from "@/theme";
import { InlineAnswer } from "./InlineAnswer";
import { useOutcomes, useSuggestionModeOn } from "./useSuggestions";

/**
 * A suggestion's short question on the row it concerns ("Rental property?"),
 * a brand-soft tag in the same shape as the row tags beside it (Synced,
 * Frozen). The row opened carries the panel that answers it.
 */
export function SuggestionTag({ label, lead }: { label: string; lead?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.tag, lead && styles.lead, { backgroundColor: t.brandSoft }]}>
      <Text style={[styles.text, { color: t.brandInk }]} numberOfLines={1} maxFontSizeMultiplier={1.4}>
        {label}
      </Text>
    </View>
  );
}

/** A row's tag, from the suggestion the row carries. Gone the moment it is answered on any screen. */
export function RowSuggestionTag({ suggestion }: { suggestion: RowSuggestion | null }) {
  const local = useOutcomes();
  // A transaction row's: in suggestion mode it answers in place.
  const answering = useSuggestionModeOn("transactions");
  const t = useTheme();
  if (!suggestion || !isOpen(suggestion.itemId, local)) return null;
  if (answering) {
    return (
      <View>
        <SuggestionTag label={suggestion.label} lead />
        {/* The reason sits with its row, unless the suggestion covers several rows and its group above says it once. */}
        {suggestion.siblings <= 1 ? <Text style={[styles.reason, { color: t.contentSecondary }]}>{suggestion.reason}</Text> : null}
        <InlineAnswer itemId={suggestion.itemId} subject={suggestion.label} change={suggestion.change} done={suggestion.done} surface="transactions" />
      </View>
    );
  }
  return <SuggestionTag label={suggestion.label} lead />;
}

const styles = themedStyles(() =>
  StyleSheet.create({
    tag: { alignSelf: "flex-start", borderRadius: radius.pill, paddingHorizontal: 7, paddingVertical: 2, maxWidth: "100%" },
    /** Under a row's text lines, a step off them. */
    lead: { marginTop: 2 },
    text: { ...type.caption, ...weight.bold },
    reason: { ...type.footnote, marginTop: 4 },
  }),
);
