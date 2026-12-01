import { MenuView, type NativeActionEvent } from "@react-native-menu/menu";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DefaultCard, ScenarioRow } from "@web/lib/api";
import { router, Stack, useIsFocused, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Fragment, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { scenariosApi } from "@/api/scenarios";
import { useAuth } from "@/auth/AuthProvider";
import { confirmDelete, promptRename } from "@/components/scenarios/manage";
import { maskCurrencyInText, useAmountsHidden } from "@/lib/hide-amounts";
import { openPath, pushInTab } from "@/lib/navigation";
import {
  DEFAULT_SCENARIO_TITLE,
  EMPTY_LIST,
  WAITING_COPY,
  defaultFiguresLine,
  oddsLine,
  rowStatus,
  scenarioHref,
  sourceLine,
  updatedLine,
  versionsLine,
  waitingAction,
} from "@web/lib/scenarios";
import { figures, icon, space, themedStyles, type, useTheme, weight } from "@/theme";
import { Card, CardSkeleton } from "@/ui/Card";
import { Divider, SectionHeader } from "@/ui/Form";
import { ScreenScroll } from "@/ui/ScreenScroll";
import { EmptyState, ErrorState } from "@/ui/State";
import { pressFeedback, pressScale } from "@/ui/press";
import { PhaseGlance } from "@/components/scenarios/PhaseGlance";

const NEW_SCENARIO = "/scenario-write?mode=new";

/**
 * Financial scenarios (/scenarios, scenarios-page.tsx on the web): the
 * Default scenario pinned on top, then the household's own what-ifs, newest
 * first. A row opens the scenario. Long press renames or deletes it. Copy and
 * links come from the shared @web/lib/scenarios.
 */
export default function ScenariosScreen() {
  useAmountsHidden(); // the summary and figures carry amounts
  const { user } = useAuth();
  const isDemo = !!user?.isDemo;
  const qc = useQueryClient();
  // Polls every 10 s while a row writes, and only while on screen.
  const focused = useIsFocused();
  const q = useQuery({
    queryKey: ["scenarios"],
    queryFn: scenariosApi.list,
    refetchInterval: (query) => (focused && query.state.data?.scenarios.some((s) => s.latest?.status === "writing") ? 10_000 : false),
  });
  // A link with ?new=1 (the web's NEW_SCENARIO_HREF) opens New scenario once, then drops the query.
  const { new: openNew } = useLocalSearchParams<{ new?: string }>();
  useEffect(() => {
    if (openNew !== "1") return;
    router.setParams({ new: undefined });
    if (!isDemo) pushInTab(NEW_SCENARIO);
  }, [openNew, isDemo]);
  const [pulling, setPulling] = useState(false);
  const onPull = async () => {
    setPulling(true);
    try {
      await q.refetch();
    } finally {
      setPulling(false);
    }
  };

  // New starts from the Default, so it is offered once the Default is written.
  const canNew = !isDemo && q.data?.default.status === "ready";

  const body = () => {
    if (q.isPending) {
      return (
        <>
          <CardSkeleton lines={4} />
          <CardSkeleton lines={6} />
        </>
      );
    }
    if (q.isError && !q.data) {
      return <ErrorState title="We couldn't load your scenarios" error={q.error} onRetry={() => void q.refetch()} />;
    }
    const data = q.data!;
    const waiting = data.default.status !== "ready";
    return (
      <>
        <DefaultScenarioCard card={data.default} />
        {data.scenarios.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader>Your scenarios</SectionHeader>
            <Card style={styles.listCard}>
              {data.scenarios.map((s, i) => (
                <Fragment key={s.id}>
                  {i > 0 ? <Divider /> : null}
                  <Row
                    row={s}
                    onRename={isDemo ? undefined : () => promptRename(s, qc)}
                    onDelete={isDemo ? undefined : () => confirmDelete({ id: s.id, title: s.title, versions: s.versionCount }, qc)}
                  />
                </Fragment>
              ))}
            </Card>
          </View>
        ) : waiting ? null : (
          // Nothing to fork yet: the open empty state, with the sleeping mascot where the theme has one.
          <View style={styles.section}>
            <SectionHeader>Your scenarios</SectionHeader>
            <EmptyState
              icon="list.bullet.clipboard"
              title={EMPTY_LIST.title}
              body={EMPTY_LIST.body}
              action={canNew ? { title: "New scenario", onPress: () => pushInTab(NEW_SCENARIO) } : undefined}
            />
          </View>
        )}
      </>
    );
  };

  return (
    <>
      {/* The chrome contract: the page's create verb. */}
      {canNew ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon="plus" accessibilityLabel="New scenario" onPress={() => pushInTab(NEW_SCENARIO)} />
        </Stack.Toolbar>
      ) : null}
      <ScreenScroll title="Financial scenarios" refreshing={pulling} onRefresh={() => void onPull()}>
        {body()}
      </ScreenScroll>
    </>
  );
}

/** The Default, pinned: opens the Default's page. Waiting: why there is none yet, and the way out when there is one. */
function DefaultScenarioCard({ card }: { card: DefaultCard }) {
  const t = useTheme();
  if (card.status !== "ready") {
    const copy = WAITING_COPY[card.status];
    const next = waitingAction(card.status);
    return (
      <Card>
        <EmptyState
          compact
          icon="list.bullet.clipboard"
          title={copy.title}
          body={copy.body}
          action={next ? { title: next.label, onPress: () => openPath(next.href) } : undefined}
        />
      </Card>
    );
  }
  const figuresLine = defaultFiguresLine(card);
  const lines = [figuresLine, card.successRate != null ? oddsLine(card.successRate) : null].filter((x): x is string => !!x);
  return (
    <Pressable
      onPress={() => openPath(scenarioHref("default"))}
      accessibilityRole="button"
      accessibilityLabel={maskCurrencyInText([DEFAULT_SCENARIO_TITLE, updatedLine(card.writtenAt), ...lines].join(", "))}
      style={({ pressed }) => pressScale(pressed)}
    >
        <Card style={styles.default}>
          <View style={styles.defaultHead}>
            <Text style={[styles.defaultTitle, { color: t.content }]} accessibilityRole="header">
              {DEFAULT_SCENARIO_TITLE}
            </Text>
            <Text style={[styles.meta, { color: t.contentMuted }]}>{updatedLine(card.writtenAt)}</Text>
          </View>
          {card.summary ? (
            <Text style={[styles.summary, { color: t.content }]} numberOfLines={2}>
              {maskCurrencyInText(card.summary)}
            </Text>
          ) : null}
          {card.phases && card.phases.length > 1 ? <PhaseGlance phases={card.phases} current={card.currentPhase ?? 0} /> : null}
          <View style={styles.figuresRow}>
            <View style={styles.figures}>
              {lines.map((l) => (
                <Text key={l} style={[styles.figure, { color: t.contentSecondary }]}>
                  {maskCurrencyInText(l)}
                </Text>
              ))}
            </View>
            <SymbolView name="chevron.right" size={icon.xs} weight="semibold" tintColor={t.contentFaint} accessibilityElementsHidden importantForAccessibility="no" />
          </View>
        </Card>
    </Pressable>
  );
}

/** A scenario: its title, its text when that says more, and where it came from, how it stands and how many versions it has. Long press renames or deletes it. */
function Row({ row, onRename, onDelete }: { row: ScenarioRow; onRename?: () => void; onDelete?: () => void }) {
  const t = useTheme();
  const status = rowStatus(row);
  const text = row.scenario && row.scenario.trim() !== row.title.trim() ? row.scenario : null;
  const meta = [row.source ? sourceLine(row.source) : null, row.versionCount > 0 ? versionsLine(row.versionCount) : null];
  const pressable = (
    <Pressable
      onPress={() => openPath(scenarioHref(row.id))}
      accessibilityRole="button"
      accessibilityLabel={maskCurrencyInText([row.title, meta[0], status.text, meta[1]].filter(Boolean).join(", "))}
      accessibilityHint={onRename ? "Opens the scenario. Long press to rename or delete." : undefined}
      accessibilityActions={onRename ? [{ name: "rename", label: "Rename" }, { name: "delete", label: "Delete" }] : undefined}
      onAccessibilityAction={(e) => (e.nativeEvent.actionName === "rename" ? onRename?.() : onDelete?.())}
      style={({ pressed }) => [styles.row, pressFeedback(t, pressed)]}
    >
      <View style={styles.rowBody}>
        <Text style={[styles.rowTitle, { color: t.content }]} numberOfLines={2}>
          {maskCurrencyInText(row.title)}
        </Text>
        {text ? (
          <Text style={[styles.rowText, { color: t.contentSecondary }]} numberOfLines={2}>
            {maskCurrencyInText(text)}
          </Text>
        ) : null}
        <View style={styles.rowMeta}>
          {meta[0] ? <Text style={[styles.metaText, { color: t.contentMuted }]}>{maskCurrencyInText(meta[0])}</Text> : null}
          <View style={styles.status}>
            {status.busy ? <ActivityIndicator size="small" color={t.info} /> : null}
            <Text
              style={[
                styles.metaText,
                status.busy && weight.semibold,
                { color: status.tone === "negative" ? t.negative : status.busy ? t.info : t.contentMuted },
              ]}
            >
              {status.text}
            </Text>
          </View>
          {meta[1] ? <Text style={[styles.metaText, { color: t.contentMuted }]}>{meta[1]}</Text> : null}
        </View>
      </View>
      <SymbolView name="chevron.right" size={icon.xs} weight="semibold" tintColor={t.contentFaint} accessibilityElementsHidden importantForAccessibility="no" />
    </Pressable>
  );
  if (!onRename || !onDelete) return pressable;
  return (
    <MenuView
      shouldOpenOnLongPress
      title={maskCurrencyInText(row.title)}
      actions={[
        // Icons and colors as on a goal card's menu.
        { id: "rename", title: "Rename", image: "pencil", imageColor: t.content },
        { id: "delete", title: "Delete", image: "trash", imageColor: t.negative, attributes: { destructive: true } },
      ]}
      onPressAction={({ nativeEvent }: NativeActionEvent) => (nativeEvent.event === "rename" ? onRename() : onDelete())}
    >
      {pressable}
    </MenuView>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    default: { gap: 10 },
    // Wraps, so at a large text size the date drops under the title instead of breaking it.
    defaultHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 12, rowGap: 2 },
    defaultTitle: { ...type.headline },
    meta: { ...type.footnote, ...weight.medium },
    summary: { ...type.body },
    figuresRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    figures: { flex: 1, gap: 2 },
    figure: { ...type.subhead, ...weight.bold, ...figures },
    section: { gap: 6 },
    listCard: { padding: 0 },
    row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: space.rowInset, paddingVertical: 14 },
    rowBody: { flex: 1, gap: 3 },
    rowTitle: { ...type.headline },
    rowText: { ...type.subhead },
    rowMeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 2, marginTop: 1 },
    status: { flexDirection: "row", alignItems: "center", gap: 5 },
    metaText: { ...type.footnote },
  }),
);
