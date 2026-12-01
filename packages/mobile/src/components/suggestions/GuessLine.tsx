import { StyleSheet, Text, View } from "react-native";
import type { PlanGuess } from "@/api/suggestions";
import { maskCurrencyInText } from "@/lib/hide-amounts";
import { guessStatus } from "@/lib/suggestions";
import { themedStyles, type, useTheme } from "@/theme";
import { SuggestionLine } from "./SuggestionLine";
import { useOutcomes } from "./useSuggestions";

export type GuessAssumption = { key: string; label: string; value: string; href: string | null; info: string | null; guess: PlanGuess };

/**
 * An Assumptions line the plan took from a suggestion (spec §7.2), in the
 * Actions sheet's layout: marked as a guess with Yes and No. After Yes it
 * reads as any other assumption, after No (or when the row moved under it) it
 * says it is not counted.
 */
export function GuessLine({ line, onOpen }: { line: GuessAssumption; onOpen: (href: string) => void }) {
  const local = useOutcomes();
  const g = line.guess;
  return (
    <SuggestionLine
      subject={line.label}
      change={line.value}
      done={g.done}
      // The plan names several rows "N transactions like ...": only transactions group.
      surface={g.itemIds.length > 1 ? "transactions" : undefined}
      reason={line.info}
      status={guessStatus(g, local)}
      mode={g.mode}
      pendingIds={g.itemIds.filter((id) => (local.get(id) ?? (g.pendingItemIds.includes(id) ? "pending" : null)) === "pending")}
      answeredIds={g.itemIds.filter((id) => local.get(id) === "approved" || local.get(id) === "dismissed")}
      marker
      link={line.href ? { title: "Change", onPress: () => onOpen(line.href!) } : undefined}
    />
  );
}

/** An observation the plan noted: a plain line, not a figure. */
export function NoteLine({ label, value }: { label: string; value: string }) {
  const t = useTheme();
  return (
    <View style={styles.line}>
      <Text style={[styles.caption, { color: t.contentMuted }]}>{label}</Text>
      <Text style={[styles.text, { color: t.content }]}>{maskCurrencyInText(value)}</Text>
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    line: { paddingVertical: 10, gap: 2 },
    caption: { ...type.caption },
    text: { ...type.subhead },
  }),
);
