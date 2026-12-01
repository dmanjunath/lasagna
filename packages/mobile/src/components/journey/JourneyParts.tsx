import { SymbolView, type SFSymbol } from "expo-symbols";
import { useContext } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import { ActionRowLine } from "@/components/home/ActionItem";
import { useTheme as useDesign } from "@/design";
import { maskCurrencyInText } from "@/lib/hide-amounts";
import { goalMonthlyLine, stagePillLabel, type JourneyStage, type LevelState, type ProtectionEntry, type UnlockedGoal } from "@/lib/journey";
import { icon, radius, space, themedStyles, type, useTheme, weight } from "@/theme";
import { Card } from "@/ui/Card";
import { Note } from "@/ui/Note";
import { pressFeedback } from "@/ui/press";

// The journey screen's pieces (pages/financial-level.tsx on the web): a
// stage's tile, its state pill, its row, and the goal and protection rows.

// The mark each stage has always worn, as SF Symbols.
const STAGE_SYMBOL: Record<string, SFSymbol> = {
  "starter-fund": "shield",
  "employer-match": "gift",
  "high-interest-debt": "flame",
  "emergency-fund": "banknote",
  "invest-rate": "percent",
  "invest-multiple": "chart.xyaxis.line",
  "low-interest-debt": "flame",
  "financial-independence": "flag.checkered",
};

/** A stage's tile: the brand fill on the stage you stand on, a tick once done, quiet otherwise. */
function StageTile({ stageKey, state }: { stageKey: string; state: LevelState }) {
  const t = useTheme();
  const current = state === "current";
  const done = state === "done";
  const bg = current ? t.brand : done ? t.brandSoft : t.canvasSunken;
  const fg = current ? t.brandFg : done ? t.brandInk : t.contentMuted;
  return (
    <View style={[styles.tile, { backgroundColor: bg }]}>
      <SymbolView name={done ? "checkmark" : (STAGE_SYMBOL[stageKey] ?? "square.3.layers.3d")} size={icon.md} weight={done ? "bold" : "medium"} tintColor={fg} accessibilityElementsHidden importantForAccessibility="no" />
    </View>
  );
}

/**
 * Where a stage stands, never by color alone. On the stage you stand on, a
 * theme with a handwritten accent says "you're here" in its hand instead.
 */
function StatePill({ state, onTint }: { state: LevelState; onTint?: boolean }) {
  const t = useTheme();
  const d = useDesign();
  const label = stagePillLabel(state);
  if (state === "current" && d.skin.noteAccent === "handwritten") return <Note>you're here</Note>;
  const quiet = state === "future";
  const here = state === "current";
  return (
    <View
      style={[
        styles.pill,
        { backgroundColor: quiet ? t.canvasSunken : here && onTint ? t.panel : t.brandSoft },
        here && { borderWidth: 1.5, borderColor: t.brandRing },
      ]}
    >
      {state === "done" ? <SymbolView name="checkmark" size={icon.xs} weight="bold" tintColor={t.brandInk} accessibilityElementsHidden importantForAccessibility="no" /> : null}
      {here ? <View style={[styles.dot, { backgroundColor: t.brandInk }]} /> : null}
      <Text style={[styles.pillText, { color: quiet ? t.contentMuted : t.brandInk }]}>{label}</Text>
    </View>
  );
}

/** One stage in the list: tile, number, name and state. It opens in place, as an action row does. */
export function StageRow({
  stage,
  state,
  open,
  onPress,
  onLayout,
}: {
  stage: JourneyStage;
  state: LevelState;
  open: boolean;
  onPress: () => void;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const t = useTheme();
  const current = state === "current";
  const title = maskCurrencyInText(stage.title);
  return (
    <Pressable
      onPress={onPress}
      onLayout={onLayout}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={`Step ${stage.order}, ${title}, ${stagePillLabel(state)}`}
      accessibilityHint={open ? "Hides the details" : "Shows the details"}
      style={({ pressed }) => [styles.row, current && { backgroundColor: t.brandSoft }, pressed && { backgroundColor: current ? t.brandSofter : t.canvasSunken }]}
    >
      {current ? <View style={[styles.bar, { backgroundColor: t.brand }]} /> : null}
      <StageTile stageKey={stage.key} state={state} />
      <View style={styles.body}>
        <Text style={[styles.order, { color: t.contentMuted }]}>{`Step ${stage.order}`}</Text>
        <Text style={[styles.title, { color: t.content }]}>{title}</Text>
        <View style={styles.pillLine}>
          <StatePill state={state} onTint={current} />
        </View>
      </View>
      <SymbolView name={open ? "chevron.up" : "chevron.down"} size={icon.sm} weight="semibold" tintColor={t.contentFaint} accessibilityElementsHidden importantForAccessibility="no" />
    </Pressable>
  );
}

/** An unlocked goal, listed as one of the stage's actions. It opens the goal. */
export function GoalRow({ goal, first, onPress }: { goal: UnlockedGoal; first: boolean; onPress: () => void }) {
  const t = useTheme();
  const d = useDesign();
  const line = useContext(ActionRowLine) ?? d.color.line;
  const bar = d.skin.actionCard === "accentBar";
  const monthly = goalMonthlyLine(goal);
  const row = (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={monthly ? `${goal.name}, ${maskCurrencyInText(monthly)}` : goal.name}
      style={({ pressed }) => [styles.goalRow, bar ? styles.goalRowBar : !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: line }, pressFeedback(t, pressed)]}
    >
      <View style={[styles.goalGlyph, { backgroundColor: t.canvasSunken }]}>
        <SymbolView name="target" size={icon.sm} weight="semibold" tintColor={t.contentSecondary} accessibilityElementsHidden importantForAccessibility="no" />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.goalName, { color: t.content }]} numberOfLines={2}>
          {goal.name}
        </Text>
        {monthly ? <Text style={[styles.goalMonthly, { color: t.contentSecondary }]}>{maskCurrencyInText(monthly)}</Text> : null}
      </View>
      <SymbolView name="chevron.right" size={icon.sm} weight="semibold" tintColor={t.contentFaint} accessibilityElementsHidden importantForAccessibility="no" />
    </Pressable>
  );
  return bar ? <Card nested>{row}</Card> : <Animated.View layout={LinearTransition.duration(180)}>{row}</Animated.View>;
}

/** Stage 2 asks for the employer match's numbers while one is unknown (spec §11), in the goal row's frame. */
export function MatchDetailsRow({ first, onPress }: { first: boolean; onPress: () => void }) {
  const t = useTheme();
  const d = useDesign();
  const line = useContext(ActionRowLine) ?? d.color.line;
  const bar = d.skin.actionCard === "accentBar";
  const row = (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Add your match details"
      style={({ pressed }) => [styles.goalRow, bar ? styles.goalRowBar : !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: line }, pressFeedback(t, pressed)]}
    >
      <View style={[styles.goalGlyph, { backgroundColor: t.canvasSunken }]}>
        <SymbolView name="pencil.line" size={icon.sm} weight="semibold" tintColor={t.contentSecondary} accessibilityElementsHidden importantForAccessibility="no" />
      </View>
      <Text style={[styles.goalName, { color: t.content, flex: 1 }]} numberOfLines={2}>
        Add your match details
      </Text>
      <SymbolView name="chevron.right" size={icon.sm} weight="semibold" tintColor={t.contentFaint} accessibilityElementsHidden importantForAccessibility="no" />
    </Pressable>
  );
  return bar ? <Card nested>{row}</Card> : <Animated.View layout={LinearTransition.duration(180)}>{row}</Animated.View>;
}

/** One Protection item: a check circle (the done action's) and its title and detail. */
export function ProtectionRow({ item, first, disabled, onPress }: { item: ProtectionEntry; first: boolean; disabled: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: item.done, disabled }}
      accessibilityLabel={`${item.title}, ${item.detail}`}
      style={({ pressed }) => [styles.protRow, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.line }, pressFeedback(t, pressed)]}
    >
      <View style={[styles.check, item.done ? { backgroundColor: t.brand, borderColor: t.brand } : { borderColor: t.contentMuted }]}>
        {/* Always mounted, shown by opacity: mounted and unmounted on quick taps, the glyph lost its native view and the unmount crashed the app. */}
        <SymbolView name="checkmark" size={icon.sm} weight="bold" tintColor={t.brandFg} style={{ opacity: item.done ? 1 : 0 }} accessibilityElementsHidden importantForAccessibility="no" />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.protTitle, { color: item.done ? t.contentMuted : t.content }]}>{item.title}</Text>
        <Text style={[styles.protDetail, { color: t.contentMuted }]}>{item.detail}</Text>
      </View>
    </Pressable>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    tile: { width: 40, height: 40, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
    pill: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
    dot: { width: 6, height: 6, borderRadius: 3 },
    pillText: { ...type.caption, ...weight.semibold },
    row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingHorizontal: space.rowInset, paddingVertical: 10 },
    bar: { position: "absolute", left: 0, top: 8, bottom: 8, width: 4, borderTopRightRadius: 2, borderBottomRightRadius: 2 },
    body: { flex: 1, gap: 3 },
    order: { ...type.caption, ...weight.semibold },
    title: { ...type.callout, ...weight.semibold, flexShrink: 1 },
    pillLine: { flexDirection: "row", marginTop: 2 },
    goalRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 10 },
    goalRowBar: { paddingLeft: 16, paddingRight: 12 },
    goalGlyph: { width: 28, height: 28, borderRadius: radius.xs, alignItems: "center", justifyContent: "center" },
    goalName: { ...type.subhead, ...weight.semibold },
    goalMonthly: { ...type.footnote },
    protRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: space.rowInset, paddingVertical: 10 },
    check: { width: 28, height: 28, borderRadius: 14, borderWidth: 2, alignItems: "center", justifyContent: "center" },
    protTitle: { ...type.subhead, ...weight.semibold },
    protDetail: { ...type.footnote },
  }),
);
