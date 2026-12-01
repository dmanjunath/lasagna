import { SymbolView } from "expo-symbols";
import { Pressable, StyleSheet, Text } from "react-native";
import { pushInTab } from "@/lib/navigation";
import { reviewTitle } from "@/lib/suggestions";
import { icon, space, themedStyles, type, useTheme, weight } from "@/theme";
import { Card } from "@/ui/Card";
import { pressFeedback } from "@/ui/press";
import { useSuggestionSummary } from "./useSuggestions";

/** Opens the open suggestions in their sheet. */
export const openSuggestions = () => pushInTab("/suggestions");

/**
 * The Actions screen's "Review N suggestions that change your plan" (spec
 * §7.3), written by code from the count, not a stored action. It opens the
 * sheet with each one's Yes and No, and is gone at zero.
 */
export function SuggestionsRow() {
  const t = useTheme();
  const summary = useSuggestionSummary();
  const n = summary.data?.suggestions ?? 0;
  if (n === 0) return null;
  const title = reviewTitle(n);
  return (
    <Card style={styles.flush}>
      <Pressable onPress={openSuggestions} accessibilityRole="button" accessibilityLabel={title} style={({ pressed }) => [styles.row, pressFeedback(t, pressed)]}>
        <SymbolView name="lightbulb.fill" size={icon.md} tintColor={t.brandInk} accessibilityElementsHidden importantForAccessibility="no" />
        <Text style={[styles.title, { color: t.content }]}>{title}</Text>
        <SymbolView name="chevron.right" size={icon.sm} weight="semibold" tintColor={t.contentFaint} accessibilityElementsHidden importantForAccessibility="no" />
      </Pressable>
    </Card>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    flush: { padding: 0 },
    row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: space.rowInset, paddingVertical: 14, minHeight: 56 },
    title: { ...type.callout, ...weight.semibold, flex: 1 },
  }),
);
