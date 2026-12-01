import { StyleSheet, View } from "react-native";
import type { SuggestionSurface } from "@/api/suggestions";
import { pillLabel } from "@/lib/suggestions";
import { Chip } from "@/ui/Chip";
import { useSuggestionSummary } from "./useSuggestions";

/**
 * A page's "6 transactions to review" (spec §7): the rows its kind has
 * suggestions on, only while there are any. It opens those rows.
 */
export function SuggestionsPill({ surface, onPress, accessibilityLabel }: { surface: SuggestionSurface; onPress: () => void; accessibilityLabel: string }) {
  const summary = useSuggestionSummary();
  const n = summary.data?.bySurface[surface] ?? 0;
  if (n === 0) return null;
  return (
    <View style={styles.row}>
      <Chip label={pillLabel(n, surface)} tone="brand" icon="chevron.right" accessibilityLabel={`${pillLabel(n, surface)}, ${accessibilityLabel}`} onPress={onPress} />
    </View>
  );
}

const styles = StyleSheet.create({ row: { flexDirection: "row" } });
