import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { suggestionsApi, type SuggestionItem } from "@/api/suggestions";
import { SuggestionList } from "@/components/suggestions/SuggestionList";
import { useDecide, useOutcomes, useSuggestionList } from "@/components/suggestions/useSuggestions";
import { groupItems, historyLine, kindSections, mergeGroups, outcomesSnapshot, type SuggestionGroup } from "@/lib/suggestions";
import { space, themedStyles, type, useTheme, weight } from "@/theme";
import { Button } from "@/ui/Button";
import { Card, CardSkeleton } from "@/ui/Card";
import { Divider, Segmented } from "@/ui/Form";
import { ScreenScroll } from "@/ui/ScreenScroll";
import { EmptyState, ErrorState } from "@/ui/State";

/**
 * Every suggestion in one place (web pages/suggestions.tsx): Open, in
 * sections by kind of fix, each with its change, why, Approve and Deny and a
 * link to its page; History, what was answered in the last 30 days, with Undo
 * while it is open. An answer leaves its entry in place (with Undo) while the
 * screen is open, so nothing jumps.
 */
type Tab = "open" | "history";

const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

function History() {
  const t = useTheme();
  const q = useQuery({ queryKey: ["suggestions", "history"], queryFn: suggestionsApi.history });
  const { undo } = useDecide();
  if (q.isPending) return <CardSkeleton lines={3} />;
  if (q.isError) return <ErrorState compact title="Couldn't load your history" error={q.error} onRetry={() => void q.refetch()} />;
  // One entry per suggestion: its rows were answered together.
  const bySuggestion = new Map<string, SuggestionItem[]>();
  for (const i of q.data.items) bySuggestion.set(i.suggestionId + (i.status ?? ""), [...(bySuggestion.get(i.suggestionId + (i.status ?? "")) ?? []), i]);
  const entries = [...bySuggestion.values()];
  if (entries.length === 0) return <EmptyState compact title="Nothing answered yet" body="Suggestions you approve or deny show here for 30 days." />;
  return (
    <Card style={styles.flush}>
      {entries.map((list, k) => {
        const lead = list[0]!;
        return (
          <Fragment key={lead.suggestionId + lead.status}>
            {k > 0 ? <Divider /> : null}
            <View style={styles.entry}>
              <View style={styles.entryText}>
              <Text style={[styles.subject, { color: t.content }]}>{groupItems(list)[0]!.subject}</Text>
              <Text style={[styles.change, { color: t.contentSecondary }]}>
                {lead.change}. <Text style={[weight.semibold, { color: lead.status === "dismissed" ? t.contentMuted : t.brandInk }]}>{historyLine(lead)} {day(lead.decidedAt)}</Text>
              </Text>
              </View>
              {lead.undoable ? (
                <View style={styles.undo}>
                  <Button size="compact" variant="secondary" title="Undo" onPress={() => void undo(list.map((i) => i.id), groupItems(list)[0]!.subject).then(() => q.refetch())} />
                </View>
              ) : null}
            </View>
          </Fragment>
        );
      })}
    </Card>
  );
}

export default function SuggestionsScreen() {
  const t = useTheme();
  const q = useSuggestionList();
  useOutcomes();
  const [tab, setTab] = useState<Tab>("open");
  const [groups, setGroups] = useState<SuggestionGroup[]>([]);
  useEffect(() => {
    if (q.data) setGroups((prev) => mergeGroups(prev, groupItems(q.data.items), outcomesSnapshot()));
  }, [q.data]);
  const sections = kindSections(groups, q.data?.items ?? []);
  const open = groupItems(q.data?.items ?? []).length;

  return (
    <ScreenScroll title="Suggestions">
      <Segmented<Tab>
        accessibilityLabel="Open or answered"
        value={tab}
        onChange={setTab}
        options={[{ value: "open", label: open > 0 ? `Open (${open})` : "Open" }, { value: "history", label: "History" }]}
      />
      {tab === "history" ? (
        <History />
      ) : q.isPending ? (
        <CardSkeleton lines={4} />
      ) : q.isError && !q.data ? (
        <ErrorState compact title="Couldn't load your suggestions" error={q.error} onRetry={() => void q.refetch()} />
      ) : sections.length === 0 ? (
        <EmptyState compact title="Nothing to review" body="When something looks filed in the wrong place, such as a transaction category or a fund's bucket, it shows here." />
      ) : (
        sections.map((s) => (
          <View key={s.key} style={styles.section}>
            <Text style={[styles.heading, { color: t.content }]} accessibilityRole="header">
              {s.title} <Text style={[weight.regular, { color: t.contentMuted }]}>{s.groups.length}</Text>
            </Text>
            <SuggestionList groups={s.groups} mode={q.data?.mode ?? "apply-then-tell"} />
          </View>
        ))
      )}
    </ScreenScroll>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    flush: { padding: 0 },
    // The answer on the left, a compact Undo on the right.
    entry: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: space.rowInset, paddingVertical: 12 },
    entryText: { flex: 1, gap: 2 },
    subject: { ...type.body, ...weight.semibold },
    change: { ...type.footnote },
    undo: { flexShrink: 0 },
    section: { gap: 8 },
    heading: { ...type.headline },
  }),
);
