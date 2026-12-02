import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useTheme as useDesign } from "@/design";
import { maskCurrencyInText } from "@/lib/hide-amounts";
import { isOpen, rowSuggestionOf } from "@/lib/suggestions";
import { useFeatureAccess } from "@/lib/feature-access";
import { themedStyles, type, useTheme, weight } from "@/theme";
import { Button } from "@/ui/Button";
import { useBusy, useDecide, useOutcomes } from "./useSuggestions";

/** `subject` names the row in the toast, `change` is the server's words for what Yes sets. */
export type PanelSuggestion = { itemIds: string[]; subject: string; label: string; change: string; done: string; reason: string };

/**
 * A suggestion on the page of the thing it concerns (a transaction, an
 * account): its question, the change Yes makes, why, and Yes and No. In the Banner's shape, on the
 * brand tint the row's tag wears. Answered, it goes, and the toast carries
 * Undo. `onApproved` lets the page act on a Yes (the transaction sheet
 * closes, since its fields just changed under it).
 */
export function SuggestionPanel({ suggestion, onApproved }: { suggestion: PanelSuggestion | null; onApproved?: () => void }) {
  const local = useOutcomes();
  if (!suggestion || !suggestion.itemIds.some((id) => isOpen(id, local))) return null;
  return <Panel s={suggestion} onApproved={onApproved} />;
}

/** The panel for a row that carries its suggestion (a transaction). */
export function RowSuggestionPanel({ row, onApproved }: { row: unknown; onApproved?: () => void }) {
  const s = useFeatureAccess().canSeeSuggestions ? rowSuggestionOf(row) : null;
  const r = row as { merchantName?: string | null; name?: string };
  const subject = r.merchantName || r.name || "This transaction";
  return <SuggestionPanel suggestion={s ? { itemIds: [s.itemId], subject, label: s.label, change: s.change, done: s.done, reason: s.reason } : null} onApproved={onApproved} />;
}

function Panel({ s, onApproved }: { s: PanelSuggestion; onApproved?: () => void }) {
  const t = useTheme();
  const d = useDesign();
  const busy = useBusy();
  const { decide } = useDecide();
  const [pressed, setPressed] = useState<"approve" | "dismiss" | null>(null);
  const sending = s.itemIds.some((id) => busy.has(id));
  const answer = async (action: "approve" | "dismiss") => {
    setPressed(action);
    const ok = await decide({ itemIds: s.itemIds, subject: s.subject, change: s.change, done: s.done }, action);
    setPressed(null);
    if (ok && action === "approve") onApproved?.();
  };
  return (
    <View style={[styles.panel, { backgroundColor: t.brandSoft, borderRadius: d.radius.md }]}>
      <View style={styles.main}>
        <Text style={[styles.title, { color: t.content }]}>{s.label}</Text>
        <Text style={[styles.change, { color: t.content }]}>{maskCurrencyInText(s.change)}</Text>
        <Text style={[styles.body, { color: t.contentSecondary }]}>{maskCurrencyInText(s.reason)}</Text>
        <View style={styles.actions}>
          <Button size="compact" title="Approve" accessibilityLabel={`Approve, ${s.change}`} loading={sending && pressed === "approve"} disabled={sending} onPress={() => void answer("approve")} />
          <Button size="compact" variant="secondary" title="Deny" accessibilityLabel={`Deny, keep it as it is`} loading={sending && pressed === "dismiss"} disabled={sending} onPress={() => void answer("dismiss")} />
        </View>
      </View>
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    panel: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
    main: { flex: 1, gap: 2 },
    title: { ...type.subhead, ...weight.semibold },
    change: { ...type.footnote, ...weight.medium },
    body: { ...type.footnote },
    actions: { flexDirection: "row", gap: 8, marginTop: 10 },
  }),
);
