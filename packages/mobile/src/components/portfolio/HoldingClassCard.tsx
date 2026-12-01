import { useQuery, useQueryClient } from "@tanstack/react-query";
import { bodyOf, choiceOf, classChoices, type ClassChoice } from "@web/lib/holding-class";
import { SymbolView } from "expo-symbols";
import { Fragment, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text } from "react-native";
import { portfolioApi } from "@/api/portfolio";
import { icon, space, themedStyles, type, useTheme, weight } from "@/theme";
import { Card } from "@/ui/Card";
import { committed, failed } from "@/ui/feedback";
import { Divider, SectionHeader } from "@/ui/Form";
import { pressFeedback } from "@/ui/press";

/**
 * A position's asset class, set by hand in its sheet (the web's holding row
 * menu): the app's own pick, or one of the portfolio's classes, for every
 * account the position is held in. A choice list, the iOS idiom for one of a
 * few, saved at once.
 */
export function HoldingClassCard({ symbol }: { symbol: string }) {
  const t = useTheme();
  const qc = useQueryClient();
  const composition = useQuery({ queryKey: ["portfolio", "composition"], queryFn: portfolioApi.composition });
  const positions = (composition.data?.assetClasses ?? []).flatMap((ac) => ac.categories.flatMap((c) => c.holdings)).filter((h) => h.ticker === symbol && h.id);
  const [saving, setSaving] = useState<ClassChoice | null>(null);
  if (positions.length === 0) return null;
  const value = choiceOf(positions.map((p) => p.assetClassSet));
  const choose = async (next: ClassChoice) => {
    if (next === value || saving) return;
    setSaving(next);
    try {
      await Promise.all(positions.map((p) => portfolioApi.setHoldingClass(p.id!, bodyOf(next))));
      committed(next === "auto" ? "Asset class set back to the app's pick" : `Moved to ${next}`);
      // The chart, the rows and any suggestion on this position read again.
      await qc.invalidateQueries();
    } catch {
      failed("Couldn't save the asset class. Try again.");
    } finally {
      setSaving(null);
    }
  };
  return (
    <>
      <SectionHeader>Asset class</SectionHeader>
      <Card style={styles.card}>
        {classChoices().map((c, i) => {
          const on = c.value === value;
          return (
            <Fragment key={c.value}>
              {i > 0 ? <Divider /> : null}
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ selected: on, busy: saving === c.value }}
                accessibilityLabel={c.label}
                onPress={() => void choose(c.value)}
                style={({ pressed }) => [styles.row, pressFeedback(t, pressed)]}
              >
                <Text style={[styles.label, { color: t.content }, on && weight.semibold]}>{c.label}</Text>
                {saving === c.value ? (
                  <ActivityIndicator size="small" />
                ) : on ? (
                  <SymbolView name="checkmark" size={icon.sm} weight="semibold" tintColor={t.brandInk} accessibilityElementsHidden importantForAccessibility="no" />
                ) : null}
              </Pressable>
            </Fragment>
          );
        })}
      </Card>
    </>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    card: { padding: 0 },
    row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: space.rowInset, minHeight: 48 },
    label: { ...type.callout },
  }),
);
