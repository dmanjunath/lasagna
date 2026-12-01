import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { SuggestionMode, SuggestionSurface } from "@/api/suggestions";
import { maskCurrencyInText } from "@/lib/hide-amounts";
import { answerAria, answerLabels, decidedLine, ruleNote, type GuessStatus } from "@/lib/suggestions";
import { figures, themedStyles, type, useTheme, weight } from "@/theme";
import { Button } from "@/ui/Button";
import { TextLink } from "@/ui/Card";
import { SuggestionTag } from "./SuggestionTag";
import { useBusy, useDecide } from "./useSuggestions";

/**
 * One suggestion as a line, the same in the plan's Assumptions and the
 * Actions sheet: what it concerns, the change (the server's words), why, and
 * Yes and No ("Yes, all 6" for a group). Answered, the line stays where it is
 * and says what became of it, with Undo for an answer given on this phone.
 * `marker` shows "A guess" while it waits (the plan counted it already).
 */
export function SuggestionLine({
  subject,
  change,
  done,
  surface,
  reason,
  status,
  mode,
  pendingIds,
  answeredIds,
  marker,
  link,
  from,
  to,
  name,
  suggestionId,
  ruleOffer,
}: {
  subject: string;
  change: string;
  /** What Yes did, for the toast. The plan's lines have none. */
  done?: string;
  surface?: SuggestionSurface;
  reason: string | null;
  status: GuessStatus;
  mode: SuggestionMode;
  pendingIds: string[];
  answeredIds: string[];
  marker?: boolean;
  link?: { title: string; onPress: () => void };
  /** The value now and after Approve, shown old to new. */
  from?: string | null;
  to?: string;
  /** The row's name without its amount, for the buttons' accessible names. */
  name?: string;
  /** Set when every row of the suggestion is pending: Approve all answers it as one, making any rule it offers. */
  suggestionId?: string;
  ruleOffer?: { merchant: string; category: string | null } | null;
}) {
  const t = useTheme();
  const busy = useBusy();
  const { decide, undo } = useDecide();
  const [pressed, setPressed] = useState<"approve" | "dismiss" | null>(null);
  const sending = [...pendingIds, ...answeredIds].some((id) => busy.has(id));
  const counted = status === "pending" || status === "approved";
  const note = decidedLine(status, mode);
  const labels = answerLabels(pendingIds.length);
  const aria = { subject: name ?? subject, to, rows: pendingIds.length > 1 ? `${pendingIds.length} ${surface === "transactions" ? "transactions" : "rows"}` : undefined };
  const answer = async (action: "approve" | "dismiss") => {
    setPressed(action);
    await decide({ itemIds: pendingIds, subject, change, done, surface, suggestionId, ruleOffer }, action);
    setPressed(null);
  };
  return (
    <View style={styles.line}>
      <View style={styles.head}>
        <View style={styles.flex}>
          <Text style={[styles.caption, { color: t.contentMuted }]}>{maskCurrencyInText(subject)}</Text>
          {from && to && from !== to ? (
            <Text style={[styles.value, { color: t.contentMuted }]} accessibilityLabel={`${from} to ${to}`}>
              {maskCurrencyInText(from)} <Text style={{ color: t.contentFaint }}>→</Text>{" "}
              <Text style={[weight.bold, { color: counted ? t.brandInk : t.contentMuted }]}>{maskCurrencyInText(to)}</Text>
            </Text>
          ) : (
            <Text style={[styles.value, counted ? [weight.bold, { color: t.content }] : { color: t.contentMuted }]}>{maskCurrencyInText(change)}</Text>
          )}
        </View>
        {link ? <TextLink title={link.title} label={`${link.title}, ${subject}`} onPress={link.onPress} /> : null}
      </View>
      {marker && status === "pending" ? <SuggestionTag label="A guess" /> : null}
      {reason && counted ? <Text style={[styles.caption, { color: t.contentMuted }]}>{maskCurrencyInText(reason)}</Text> : null}
      {status === "pending" && pendingIds.length > 1 && ruleNote(ruleOffer) ? (
        <Text style={[styles.caption, { color: t.contentMuted }]}>{`Approve all ${ruleNote(ruleOffer)!.replace(/^Also/, "also")}`}</Text>
      ) : null}
      {note ? <Text style={[styles.caption, weight.semibold, { color: t.contentSecondary }]}>{note}</Text> : null}
      {status === "pending" && pendingIds.length > 0 ? (
        <View style={styles.actions}>
          <Button size="compact" title={labels.yes} accessibilityLabel={answerAria("approve", aria)} loading={sending && pressed === "approve"} disabled={sending} onPress={() => void answer("approve")} />
          <Button size="compact" variant="secondary" title={labels.no} accessibilityLabel={answerAria("dismiss", aria)} loading={sending && pressed === "dismiss"} disabled={sending} onPress={() => void answer("dismiss")} />
        </View>
      ) : answeredIds.length > 0 ? (
        <View style={styles.undo}>
          <TextLink title="Undo" label={`Undo your answer on ${subject}`} disabled={sending} onPress={() => void undo(answeredIds, subject)} />
        </View>
      ) : null}
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    line: { paddingVertical: 10, gap: 2 },
    head: { flexDirection: "row", alignItems: "center", gap: 12 },
    flex: { flex: 1, minWidth: 0 },
    caption: { ...type.caption },
    value: { ...type.subhead, ...figures },
    actions: { flexDirection: "row", gap: 8, marginTop: 8 },
    undo: { alignSelf: "flex-start", marginTop: 4 },
  }),
);
