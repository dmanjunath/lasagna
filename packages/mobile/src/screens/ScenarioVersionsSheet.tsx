import { useQuery } from "@tanstack/react-query";
import type { ScenarioVersionSummary } from "@web/lib/api";
import { reasonLine, shortDate } from "@web/lib/scenarios";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Fragment } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { scenariosApi } from "@/api/scenarios";
import { maskCurrencyInText } from "@/lib/hide-amounts";
import { pickVersion } from "@/lib/scenario-sheets";
import { icon, space, themedStyles, type, useTheme, weight } from "@/theme";
import { Card, CardSkeleton } from "@/ui/Card";
import { Divider, formStyles, SheetBar } from "@/ui/Form";
import { ErrorState } from "@/ui/State";
import { pressFeedback } from "@/ui/press";

/**
 * A scenario's versions, newest first (the web's VersionPicker): each with
 * its date, why it was written and its first change, the one on screen
 * checked. Picking one shows it on the scenario's page under the sheet. A
 * version still writing, or one that failed, has nothing to show yet.
 */
export default function ScenarioVersionsSheet({ id, shown }: { id: string; shown?: number }) {
  const t = useTheme();
  const q = useQuery({ queryKey: ["scenario", id, "latest"], queryFn: () => scenariosApi.detail(id) });
  const latest = q.data?.versions.find((v) => v.status === "ready")?.version ?? null;
  const pick = (v: number) => {
    pickVersion(id, v === latest ? null : v);
    router.back();
  };

  return (
    <>
      <SheetBar title="Versions" right={{ title: "Done", strong: true, onPress: () => router.back() }} />
      <ScrollView contentInsetAdjustmentBehavior="never" contentContainerStyle={formStyles.body}>
        {q.isPending ? (
          <CardSkeleton lines={4} />
        ) : q.isError && !q.data ? (
          <ErrorState compact title="We couldn't load the versions" error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <Card style={styles.flush}>
            {q.data!.versions.map((v, i) => (
              <Fragment key={v.version}>
                {i > 0 ? <Divider /> : null}
                <VersionRow v={v} sourceTitle={q.data!.source?.title ?? null} checked={v.version === (shown ?? latest)} onPress={() => pick(v.version)} color={t} />
              </Fragment>
            ))}
          </Card>
        )}
      </ScrollView>
    </>
  );
}

function VersionRow({ v, sourceTitle, checked, onPress, color: t }: { v: ScenarioVersionSummary; sourceTitle: string | null; checked: boolean; onPress: () => void; color: ReturnType<typeof useTheme> }) {
  const ready = v.status === "ready";
  const status = v.status === "writing" ? "Writing" : v.status === "failed" ? "Couldn't be written" : null;
  const reason = maskCurrencyInText(reasonLine(v, sourceTitle));
  return (
    <Pressable
      onPress={onPress}
      disabled={!ready}
      accessibilityRole="button"
      accessibilityState={{ selected: checked, disabled: !ready }}
      accessibilityLabel={[`Version ${v.version}`, shortDate(v.writtenAt), status, reason, v.firstChange ? maskCurrencyInText(v.firstChange) : null].filter(Boolean).join(", ")}
      style={({ pressed }) => [styles.row, pressFeedback(t, pressed && ready)]}
    >
      <View style={styles.body}>
        <View style={styles.head}>
          <Text style={[styles.title, { color: ready ? t.content : t.contentMuted }]}>{`Version ${v.version}`}</Text>
          <Text style={[styles.date, { color: t.contentMuted }]}>{shortDate(v.writtenAt)}</Text>
        </View>
        {status ? (
          <View style={styles.status}>
            {v.status === "writing" ? <ActivityIndicator size="small" color={t.info} /> : null}
            <Text style={[styles.reason, weight.semibold, { color: v.status === "failed" ? t.negative : t.info }]}>{status}</Text>
          </View>
        ) : null}
        <Text style={[styles.reason, { color: t.contentSecondary }]} numberOfLines={2}>
          {reason}
        </Text>
        {v.firstChange ? <Text style={[styles.reason, { color: t.contentMuted }]}>{maskCurrencyInText(v.firstChange)}</Text> : null}
      </View>
      <View style={styles.check}>
        {checked ? <SymbolView name="checkmark" size={icon.md} weight="semibold" tintColor={t.brandInk} accessibilityElementsHidden importantForAccessibility="no" /> : null}
      </View>
    </Pressable>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    flush: { padding: 0 },
    row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: space.rowInset, paddingVertical: 12 },
    body: { flex: 1, gap: 2 },
    head: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 10 },
    title: { ...type.headline },
    date: { ...type.footnote },
    status: { flexDirection: "row", alignItems: "center", gap: 5 },
    reason: { ...type.footnote },
    check: { width: 20, marginTop: 2 },
  }),
);
