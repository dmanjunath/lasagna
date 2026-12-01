import { SymbolView } from "expo-symbols";
import { Pressable, StyleSheet, View } from "react-native";
import type { SuggestionSurface } from "@/api/suggestions";
import { answerAria } from "@/lib/suggestions";
import { icon, useTheme } from "@/theme";
import { useBusy, useDecide } from "./useSuggestions";

/** Approve and Deny for one row's item, beside its tag in suggestion mode. A tap answers, never opens the row. */
export function InlineAnswer({ itemId, subject, change, done, surface }: { itemId: string; subject: string; change: string; done: string; surface: SuggestionSurface }) {
  const t = useTheme();
  const busy = useBusy();
  const { decide } = useDecide();
  const sending = busy.has(itemId);
  const answer = (action: "approve" | "dismiss") => void decide({ itemIds: [itemId], subject, change, done, surface }, action);
  return (
    <View style={styles.inline}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={answerAria("approve", { subject, to: change })}
        disabled={sending}
        hitSlop={8}
        onPress={() => answer("approve")}
        style={[styles.circle, { backgroundColor: t.brandSoft, borderColor: t.brandInk, opacity: sending ? 0.5 : 1 }]}
      >
        <SymbolView name="checkmark" size={icon.xs} weight="bold" tintColor={t.brandInk} accessibilityElementsHidden importantForAccessibility="no" />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={answerAria("dismiss", { subject, to: change })}
        disabled={sending}
        hitSlop={8}
        onPress={() => answer("dismiss")}
        style={[styles.circle, { backgroundColor: t.panel, borderColor: t.contentMuted, opacity: sending ? 0.5 : 1 }]}
      >
        <SymbolView name="xmark" size={icon.xs} weight="bold" tintColor={t.content} accessibilityElementsHidden importantForAccessibility="no" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  inline: { flexDirection: "row", gap: 10, marginTop: 6 },
  circle: { width: 30, height: 30, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth * 2, alignItems: "center", justifyContent: "center" },
});
