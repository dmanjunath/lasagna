import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toActionRow, type ActionRow, type ApiActionRow } from "@web/lib/action-rows";
import type { FinancialPath } from "@web/lib/api";
import { stageStartLine } from "@web/lib/scenarios";
import * as Haptics from "expo-haptics";
import { SymbolView } from "expo-symbols";
import { Fragment, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { authApi } from "@/api/auth";
import { errorText } from "@/api/client";
import { insightsApi, pathApi } from "@/api/home";
import { useAuth } from "@/auth/AuthProvider";
import { useActionVerbs } from "@/components/actions/useActionVerbs";
import { ActionItem, DoneItem } from "@/components/home/ActionItem";
import { Legend, Rail } from "@/components/home/JourneyCard";
import { GoalRow, MatchDetailsRow, ProtectionRow, StageRow } from "@/components/journey/JourneyParts";
import { useStepMark } from "@/components/journey/useStepMark";
import { useTheme as useDesign } from "@/design";
import { openChat } from "@/lib/chat";
import { maskCurrencyInText, useAmountsHidden } from "@/lib/hide-amounts";
import { onboardingResume } from "@/lib/home";
import {
  currentStage,
  goalsWithoutActions,
  journeySummary,
  needsNumbers,
  protectionCountLine,
  stageHelpPrompt,
  stageMarkControl,
  stageProgress,
  stageRows,
  stageState,
  withProtectionItem,
  type DoneAction,
  type JourneyStage,
  type ProtectionEntry,
  type UnlockedGoal,
} from "@/lib/journey";
import { openPath, pushInTab } from "@/lib/navigation";
import { markWebStale } from "@/lib/web-stale";
import { figures, icon, radius, space, themedStyles, type, useTheme, weight } from "@/theme";
import { Button } from "@/ui/Button";
import { Card, CardSkeleton } from "@/ui/Card";
import { failed } from "@/ui/feedback";
import { Divider, SectionHeader } from "@/ui/Form";
import { ScreenScroll } from "@/ui/ScreenScroll";
import { EmptyState, ErrorState } from "@/ui/State";
import { Track } from "@/ui/Track";

/**
 * Where you stand on the financial journey (/financial-level, financial-level.tsx
 * on the web): the climb (the stage you stand on, the rail, the retirement
 * verdict), the 8 stages, each opening in place to show what serves it, and the
 * Protection checklist. `step` is the web's ?step= link: that stage opens first.
 * `section` is the web's ?section=protection link (a Plans protection row): the
 * screen scrolls to the Protection checklist.
 */
export default function JourneyScreen({ step: asked, section }: { step?: string; section?: string }) {
  useAmountsHidden(); // stage names carry amounts
  const path = useQuery({ queryKey: ["financial-path"], queryFn: pathApi.get });
  const insights = useQuery({ queryKey: ["insights"], queryFn: insightsApi.list });
  const done = useQuery({ queryKey: ["insights-done"], queryFn: insightsApi.done });
  const { user } = useAuth();
  const canMark = !user?.isDemo;
  // Where a ?step= link's stage sits in the content, for the scroll view to bring up.
  const [revealY, setRevealY] = useState<{ y: number } | null>(null);

  const [pulling, setPulling] = useState(false);
  const onPull = async () => {
    setPulling(true);
    try {
      await Promise.all([path.refetch(), insights.refetch(), done.refetch()]);
    } finally {
      setPulling(false);
    }
  };

  const body = () => {
    if (path.isPending) {
      return (
        <>
          <CardSkeleton lines={4} />
          <CardSkeleton lines={8} />
        </>
      );
    }
    if (path.isError && !path.data) {
      return (
        <ErrorState
          title="We couldn't load your journey"
          body={`Your steps and everything you have marked are safe. ${errorText(path.error)}`}
          onRetry={() => void path.refetch()}
        />
      );
    }
    const data = path.data!;
    if (needsNumbers(data.summary)) return <NeedsNumbers />;
    return (
      <Journey
        data={data}
        asked={asked}
        section={section}
        canMark={canMark}
        actions={insights.data?.insights ?? []}
        done={done.data?.insights ?? []}
        onReveal={(y) => setRevealY({ y })}
      />
    );
  };

  return (
    <ScreenScroll title="Financial journey" refreshing={pulling} onRefresh={() => void onPull()} revealY={revealY}>
      {body()}
    </ScreenScroll>
  );
}

/** The reveal key for ?section=protection, apart from every stage key. */
const PROTECTION = "section:protection";

/** Nothing to place the household on: finish setup, or connect a bank. */
function NeedsNumbers() {
  const { user, refresh } = useAuth();
  const resume = onboardingResume(user);
  const finishSetup = async () => {
    // Onboarding put off with "Finish later" picks up where it stopped. Finished, the figures live in Settings.
    if (!resume) return openPath("/profile#income");
    try {
      await authApi.onboardingDeferred(false);
      await refresh();
    } catch {
      failed("Couldn't open setup. Try again.");
    }
  };
  return (
    <EmptyState
      icon="flag.checkered"
      title="Let's get your numbers"
      body="Add your income and accounts and we'll show where you stand on each step."
      action={{ title: "Finish setup", onPress: () => void finishSetup() }}
      secondary={{ title: "Connect a bank", onPress: () => openPath("/accounts?autoLink=true") }}
    />
  );
}

function Journey({
  data,
  asked,
  section,
  canMark,
  actions,
  done,
  onReveal,
}: {
  data: FinancialPath;
  asked?: string;
  section?: string;
  canMark: boolean;
  actions: ApiActionRow[];
  done: DoneAction[];
  /** The content y of the stage a ?step= link named, once laid out. */
  onReveal: (y: number) => void;
}) {
  const t = useTheme();
  const qc = useQueryClient();
  const verbs = useActionVerbs();
  const { mark, busy } = useStepMark();
  const { stages, currentStageKey, summary } = data;
  const protection = data.protection ?? [];
  const goals = data.unlockedGoals ?? [];
  const s = journeySummary(data);
  const here = currentStage(data);
  // One stage open at a time, the asked one first, else the one you stand on.
  const [openKey, setOpenKey] = useState<string | null>(() =>
    asked && stages.some((x) => x.key === asked) ? asked : currentStageKey,
  );

  // A ?step= link, on arrival or to this screen already open: that stage opens
  // and scrolls up under the bar. The y is the section's, the list card's in it,
  // and the row's in the card, each from its own layout. Opening the stage
  // changes the card's height, so its layout comes in again once that lands.
  // ?section=protection reveals the Protection checklist instead, from its own layout.
  const layout = useRef<{ section?: number; card?: number; protection?: number; rows: Record<string, number> }>({ rows: {} });
  const revealing = useRef<string | null>(null);
  const tryReveal = () => {
    const key = revealing.current;
    const { section: top, card, protection: checklist, rows } = layout.current;
    if (key === PROTECTION) {
      if (checklist != null) onReveal(checklist);
      return;
    }
    if (!key || top == null || card == null || rows[key] == null) return;
    onReveal(top + card + rows[key]);
  };
  useEffect(() => {
    if (section === "protection" && protection.length > 0) {
      revealing.current = PROTECTION;
    } else {
      if (!asked || !stages.some((x) => x.key === asked)) return;
      setOpenKey(asked);
      revealing.current = asked;
    }
    tryReveal();
    // Later layouts (the stage opening) may still move the row. After that, the user's scrolling is theirs.
    const stop = setTimeout(() => {
      revealing.current = null;
    }, 1000);
    return () => clearTimeout(stop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, section]);
  const measured = (part: "section" | "card" | "protection") => (e: LayoutChangeEvent) => {
    layout.current[part] = e.nativeEvent.layout.y;
    tryReveal();
  };
  const rowMeasured = (key: string) => (e: LayoutChangeEvent) => {
    layout.current.rows[key] = e.nativeEvent.layout.y;
    if (key === revealing.current) tryReveal();
  };

  if (!here) return null;

  const toggleStage = (key: string) => {
    void Haptics.selectionAsync();
    setOpenKey((k) => (k === key ? null : key));
  };
  // The circle flips at once. Only that item is taken from the answer, so a
  // late answer cannot undo a newer tick. A failure puts the circle back.
  const toggleProtection = async (entry: ProtectionEntry) => {
    void Haptics.selectionAsync();
    const next = !entry.done;
    const setItem = (from: boolean | FinancialPath) =>
      qc.setQueryData<FinancialPath>(["financial-path"], (old) => (old ? (withProtectionItem(old, entry.item, from) ?? old) : old));
    // A read in flight would land over the flip. Not awaited, so the circle
    // flips now and a second tap in the meantime sees the new value.
    void qc.cancelQueries({ queryKey: ["financial-path"] });
    setItem(next);
    try {
      setItem(await pathApi.protection(entry.item, next));
      markWebStale();
    } catch {
      setItem(entry.done);
      failed("Couldn't update this item. Try again.");
      void qc.invalidateQueries({ queryKey: ["financial-path"] });
    }
  };

  return (
    <>
      {/* The climb. */}
      <Card hero="income" wash={`radial-gradient(95% 80% at 0% 8%, ${t.brandSofter}, transparent 60%)`} style={styles.hero}>
        <View style={styles.level} accessible accessibilityLabel={`Step ${here.order} of ${stages.length}`}>
          <Text style={[styles.numeral, { color: t.brandInk }]}>{here.order}</Text>
          <Text style={[styles.of, { color: t.contentMuted }]}>{`of ${stages.length}`}</Text>
        </View>
        <View style={{ gap: 4 }}>
          <Text style={[styles.heroStep, { color: t.content }]}>{maskCurrencyInText(here.title)}</Text>
          {!summary.retirement && summary.retirementAgeSet ? <Text style={[styles.heroMeta, { color: t.contentMuted }]}>{`FI target age ${summary.retirementAge}`}</Text> : null}
        </View>
        <View style={{ gap: 10 }}>
          <Rail states={s.states} onHero />
          <View style={styles.legend}>
            <Legend onHero state="done" label={`${s.done} done`} />
            {s.hasCurrent ? <Legend onHero state="current" label="You are here" /> : null}
            {s.ongoing > 0 ? <Legend onHero state="ongoing" label={`${s.ongoing} ongoing`} /> : null}
            {s.future > 0 ? <Legend onHero state="future" label={`${s.future} ahead`} /> : null}
          </View>
        </View>
        {summary.retirement ? <Verdict retirement={summary.retirement} /> : null}
      </Card>

      {/* The 8 stages, each opening in place. */}
      <View style={styles.section} onLayout={measured("section")}>
        <SectionHeader>{`Your ${stages.length} steps`}</SectionHeader>
        <View onLayout={measured("card")}>
          <Card style={styles.listCard}>
            {stages.map((stage, i) => {
              const state = stageState(stage);
              const open = openKey === stage.key;
              return (
                <Fragment key={stage.key}>
                  {i > 0 ? <Divider inset={space.rowInset + 52} /> : null}
                  <StageRow stage={stage} state={state} open={open} onPress={() => toggleStage(stage.key)} onLayout={rowMeasured(stage.key)} />
                  {open ? (
                    <StageBody
                      stage={stage}
                      actions={stageRows(actions, stage, goals).map(toActionRow)}
                      done={stageRows(done, stage, goals)}
                      goals={stage.key === currentStageKey ? goalsWithoutActions(goals, actions, done) : []}
                      matchDetails={stage.key === "employer-match" && data.matchDetailsMissing === true}
                      planStart={stage.status === "upcoming" ? data.planStarts?.[stage.key] ?? null : null}
                      canMark={canMark}
                      busyKey={busy}
                      onMark={(status) => void mark(stage, status)}
                      onComplete={verbs.complete}
                      onSnooze={verbs.snooze}
                      onDismiss={verbs.dismiss}
                    />
                  ) : null}
                </Fragment>
              );
            })}
          </Card>
        </View>
      </View>

      {/* Protection: an older API sends none. */}
      {protection.length > 0 ? (
        <View style={styles.section} onLayout={measured("protection")}>
          <View style={styles.sectionHead}>
            <SectionHeader style={{ flexGrow: 1 }}>Protection</SectionHeader>
            <Text style={[styles.count, { color: t.contentMuted }]}>{protectionCountLine(protection)}</Text>
          </View>
          <Card style={styles.listCard}>
            {protection.map((p, i) => (
              <ProtectionRow key={p.key} item={p} first={i === 0} disabled={!canMark} onPress={() => void toggleProtection(p)} />
            ))}
          </Card>
        </View>
      ) : null}
    </>
  );
}

/** What an opened stage shows: its subtitle, its bar (current stage only), what serves it, and the tick. */
function StageBody({
  stage,
  actions,
  done,
  goals,
  matchDetails,
  planStart,
  canMark,
  busyKey,
  onMark,
  onComplete,
  onSnooze,
  onDismiss,
}: {
  stage: JourneyStage;
  actions: ActionRow[];
  done: DoneAction[];
  goals: UnlockedGoal[];
  /** Stage 2 only: the employer match's numbers are unknown, so it asks for them. */
  matchDetails: boolean;
  /** A stage ahead that a later phase of the Default plan starts: when, and with how much a month. */
  planStart: { month: string; monthly: number } | null;
  canMark: boolean;
  busyKey: string | null;
  onMark: (status: "done" | "pending") => void;
  onComplete: (row: ActionRow) => Promise<void>;
  onSnooze: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  const t = useTheme();
  const d = useDesign();
  const bar = d.skin.actionCard === "accentBar";
  const progress = stageProgress(stage);
  const control = canMark ? stageMarkControl(stage) : null;
  const count = actions.length + goals.length + done.length + (matchDetails ? 1 : 0);
  return (
    <Animated.View entering={FadeIn.duration(160)} style={styles.stageBody}>
      {stage.subtitle ? <Text style={[styles.subtitle, { color: t.contentSecondary }]}>{maskCurrencyInText(stage.subtitle)}</Text> : null}
      {planStart ? <Text style={[styles.subtitle, weight.semibold, figures, { color: t.content }]}>{maskCurrencyInText(stageStartLine(planStart))}</Text> : null}
      {progress ? (
        <View style={{ gap: 8 }}>
          <Track pct={progress.pct} color={t.brand} />
          {progress.label ? <Text style={[styles.detail, { color: t.contentMuted }]}>{maskCurrencyInText(progress.label)}</Text> : null}
        </View>
      ) : null}
      {count > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={[styles.label, { color: t.contentMuted }]}>{count === 1 ? "Action for this step" : "Actions for this step"}</Text>
          <View style={bar && styles.list}>
            {actions.map((r, i) => (
              <ActionItem key={r.id} row={r} first={i === 0} here="/financial-level" onComplete={() => onComplete(r)} onSnooze={() => onSnooze(r.id)} onDismiss={() => onDismiss(r.id)} />
            ))}
            {matchDetails ? <MatchDetailsRow first={actions.length === 0} onPress={() => pushInTab("/profile-edit?section=income")} /> : null}
            {goals.map((g, i) => (
              <GoalRow key={g.id} goal={g} first={actions.length === 0 && !matchDetails && i === 0} onPress={() => openPath(`/goals/${g.id}`)} />
            ))}
            {done.map((x, i) => (
              <DoneItem key={x.id} title={x.title} first={actions.length + goals.length === 0 && !matchDetails && i === 0} />
            ))}
          </View>
        </View>
      ) : null}
      <View style={styles.buttons}>
        <Button title="Walk me through this" size="compact" variant="secondary" icon="arrow.right" onPress={() => openChat(stageHelpPrompt(stage), stage.title)} />
        {control === "mark" ? (
          <Button title="Mark done" size="compact" variant="plain" icon="checkmark" iconLeading loading={busyKey === stage.key} disabled={busyKey !== null} onPress={() => onMark("done")} />
        ) : null}
        {control === "unmark" ? (
          <Button title="Mark not done" size="compact" variant="plain" loading={busyKey === stage.key} disabled={busyKey !== null} onPress={() => onMark("pending")} />
        ) : null}
      </View>
    </Animated.View>
  );
}

/** What the retirement simulation concluded, and the way to the run behind it. */
function Verdict({ retirement }: { retirement: NonNullable<FinancialPath["summary"]["retirement"]> }) {
  const t = useTheme();
  // The simulation's three bands as meaningful color (owner, 2026-11-23): on track basil, needs
  // attention yellow, at risk sauce. The verdict is the server's verdictFor, never recomputed here.
  const v = retirement.verdict;
  const on = v === "on_track";
  const age = retirement.retirementAge;
  const text = on ? `On track to retire at ${age}` : v === "needs_attention" ? `Retiring at ${age} needs attention` : `Retiring at ${age} is at risk`;
  const ink = on ? t.brandInk : v === "needs_attention" ? t.caution : t.negative;
  const fill = on ? t.brandSoft : v === "needs_attention" ? t.cautionSoft : t.negativeSoft;
  return (
    <View style={[styles.verdictBand, { borderTopColor: t.line }]}>
      <Pressable
        onPress={() => openPath("/retirement")}
        accessibilityRole="link"
        accessibilityLabel={`${text}. Opens Retirement`}
        hitSlop={{ top: 6, bottom: 6 }}
        style={({ pressed }) => [styles.verdict, { backgroundColor: fill, opacity: pressed ? 0.6 : 1 }]}
      >
        <SymbolView name={on ? "checkmark" : v === "needs_attention" ? "exclamationmark.circle" : "exclamationmark.triangle"} size={icon.xs} weight="bold" tintColor={ink} accessibilityElementsHidden importantForAccessibility="no" />
        <Text style={[styles.verdictText, { color: ink }]}>{text}</Text>
        <SymbolView name="chevron.right" size={icon.xs} weight="semibold" tintColor={ink} accessibilityElementsHidden importantForAccessibility="no" />
      </Pressable>
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    hero: { gap: 16 },
    level: { flexDirection: "row", alignItems: "baseline", gap: 8 },
    numeral: { ...type.display },
    of: { ...type.headline, ...figures },
    heroStep: { ...type.headline },
    heroMeta: { ...type.footnote, ...weight.medium },
    legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 18, rowGap: 6 },
    verdictBand: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 14 },
    verdict: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", minHeight: 36, borderRadius: radius.pill, paddingHorizontal: 12 },
    verdictText: { ...type.footnote, ...weight.bold, flexShrink: 1 },
    section: { gap: 6 },
    // Wraps, so at a large text size the count drops under the heading instead of breaking it mid-word.
    sectionHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, paddingRight: space.card },
    count: { ...type.subhead, ...figures, paddingLeft: space.card },
    listCard: { padding: 0 },
    // Aligned to the row's title (inset + 40 tile + 12 gap), as an action's body hangs under its title.
    stageBody: { paddingLeft: space.rowInset + 52, paddingRight: space.rowInset, paddingBottom: 14, gap: 10 },
    subtitle: { ...type.subhead },
    detail: { ...type.footnote, ...weight.semibold, fontVariant: ["tabular-nums"] },
    label: { ...type.footnote, ...weight.semibold },
    list: { gap: 8 },
    buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
  }),
);
