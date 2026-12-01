import type { ScheduleSection } from "@web/lib/types";
import { scheduleChips } from "@web/lib/scenarios";
import { SymbolView } from "expo-symbols";
import { Fragment, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { formatMoney } from "@/lib/format";
import { maskCurrencyInText, useAmountsHidden } from "@/lib/hide-amounts";
import { drawdownCardRows, type DrawdownCardRow } from "@/lib/scenarios";
import { figures, icon, space, themedStyles, type, useTheme, weight } from "@/theme";
import { Card } from "@/ui/Card";
import { Divider, useStackedRows } from "@/ui/Form";
import { pressFeedback } from "@/ui/press";

const money = (v: number) => formatMoney(v, true);
// A year with nothing drawn shows a dash, not "$0".
const cell = (v: number) => (v > 0 ? money(v) : "–");
// The engine grows spending and Social Security with inflation from retirement (the web table says the same).
const FOOT = "In future dollars, with spending and Social Security rising with inflation from retirement.";

/**
 * "Year by year" (the web's drawdown table, as rows), in future dollars: the key figures, then
 * the current year, the retirement year and every year of retirement, each with
 * what is left, the withdrawal and its tax. Chronological on purpose, so not
 * sortable. A year opens to the accounts that fund it. At large text sizes
 * every year is its own card.
 */
export function DrawdownCards({ schedule }: { schedule: ScheduleSection }) {
  const t = useTheme();
  useAmountsHidden(); // the figures are masked through formatMoney
  const stacked = useStackedRows();
  const rows = useMemo(() => drawdownCardRows(schedule), [schedule]);
  const chips = scheduleChips(schedule.flags);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const toggle = (age: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(age)) next.delete(age);
      else next.add(age);
      return next;
    });
  const hasDetail = rows.some((r) => r.flows.length > 0);

  return (
    <>
      {chips.length > 0 ? (
        <Card style={styles.flush}>
          {chips.map((c, i) => (
            <Fragment key={c.label}>
              {i > 0 ? <Divider /> : null}
              <View style={[styles.chip, stacked && styles.chipStacked]} accessible accessibilityLabel={maskCurrencyInText(`${c.label}, ${c.value}`)}>
                <Text style={[styles.chipLabel, { color: t.contentSecondary }]}>{c.label}</Text>
                <Text style={[styles.chipValue, { color: c.caution ? t.negative : t.content }]}>{maskCurrencyInText(c.value)}</Text>
              </View>
            </Fragment>
          ))}
        </Card>
      ) : null}
      {stacked ? (
        rows.map((r) => (
          <Card key={r.age} style={styles.flush}>
            <Year row={r} open={open.has(r.age)} onToggle={() => toggle(r.age)} stacked />
          </Card>
        ))
      ) : (
        <Card style={styles.flush}>
          {rows.map((r, i) => (
            <Fragment key={r.age}>
              {i > 0 ? <Divider /> : null}
              <Year row={r} open={open.has(r.age)} onToggle={() => toggle(r.age)} />
            </Fragment>
          ))}
        </Card>
      )}
      <Text style={[styles.foot, { color: t.contentMuted }]}>
        {hasDetail ? `${FOOT} Tap a year to see which accounts fund it.` : FOOT}
      </Text>
    </>
  );
}

function Year({ row: r, open, onToggle, stacked }: { row: DrawdownCardRow; open: boolean; onToggle: () => void; stacked?: boolean }) {
  const t = useTheme();
  const canOpen = r.flows.length > 0;
  const age = `Age ${r.age}${r.retire ? ", retire" : ""}`;
  const ss = r.note ? `Social Security begins, ${money(r.note.socialSecurity)}` : null;
  const drew = r.withdrawal > 0 || r.tax > 0;
  const spoken = [`${r.year}`, age, `${money(r.left)} left`, drew ? `withdrawal ${cell(r.withdrawal)}` : null, drew ? `tax ${cell(r.tax)}` : null, ss].filter(Boolean).join(", ");
  return (
    <Pressable
      onPress={canOpen ? onToggle : undefined}
      disabled={!canOpen}
      accessibilityRole={canOpen ? "button" : undefined}
      accessibilityState={canOpen ? { expanded: open } : undefined}
      accessibilityLabel={spoken}
      style={({ pressed }) => [styles.year, open && { backgroundColor: t.canvasSunken }, pressFeedback(t, pressed && canOpen)]}
    >
      <View style={[styles.head, stacked && styles.headStacked]}>
        <View style={styles.when}>
          {canOpen ? (
            <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
              <SymbolView name="chevron.right" size={icon.xs} weight="semibold" tintColor={t.contentFaint} accessibilityElementsHidden importantForAccessibility="no" />
            </View>
          ) : null}
          <Text style={[styles.yearText, { color: t.content }]}>{r.year}</Text>
          <Text style={[styles.age, { color: t.contentMuted }]}>{age}</Text>
        </View>
        <Text style={[styles.left, { color: r.short ? t.negative : t.content }]}>{`${money(r.left)} left`}</Text>
      </View>
      {/* A year with nothing drawn (this year, before retirement) has no draws to show. */}
      {r.withdrawal > 0 || r.tax > 0 ? (
        <View style={styles.draws}>
          <Text style={[styles.draw, { color: t.contentSecondary }]}>{`Withdrawal ${cell(r.withdrawal)}`}</Text>
          <Text style={[styles.draw, { color: t.contentSecondary }]}>{`Tax ${cell(r.tax)}`}</Text>
        </View>
      ) : null}
      {ss ? <Text style={[styles.note, { color: t.contentMuted }]}>{ss}</Text> : null}
      {open ? (
        <View style={styles.flows}>
          {r.flows.map((f) => (
            <View key={f.id} style={[styles.flow, stacked && styles.flowStacked]}>
              <Text style={[styles.flowName, { color: t.contentSecondary }]}>{f.earmarked ? `${f.name}, earmarked` : f.name}</Text>
              <Text style={[styles.flowFig, { color: t.contentMuted }]}>
                {f.withdrawal > 0 ? <Text style={{ color: t.content }}>{`${money(-f.withdrawal)} `}</Text> : null}
                {f.contribution > 0 ? <Text style={{ color: t.brandInk }}>{`+${money(f.contribution)} `}</Text> : null}
                {`${money(f.end)} left`}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    flush: { padding: 0 },
    chip: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, minHeight: 48, paddingHorizontal: space.rowInset, paddingVertical: 12 },
    chipStacked: { flexDirection: "column", alignItems: "flex-start", gap: 2 },
    chipLabel: { ...type.subhead, flexShrink: 1 },
    chipValue: { ...type.subhead, ...weight.bold, ...figures },
    year: { paddingHorizontal: space.rowInset, paddingVertical: 12, gap: 4 },
    head: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 10, rowGap: 2 },
    headStacked: { flexDirection: "column", alignItems: "flex-start" },
    when: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6 },
    yearText: { ...type.headline, ...figures },
    age: { ...type.footnote, ...weight.medium },
    left: { ...type.subhead, ...weight.bold, ...figures },
    draws: { flexDirection: "row", flexWrap: "wrap", columnGap: 12 },
    draw: { ...type.footnote, ...weight.semibold, ...figures },
    note: { ...type.footnote },
    flows: { marginTop: 6, gap: 6 },
    flow: { flexDirection: "row", justifyContent: "space-between", gap: 10 },
    flowStacked: { flexDirection: "column", gap: 0 },
    flowName: { ...type.footnote, flexShrink: 1 },
    flowFig: { ...type.footnote, ...weight.semibold, ...figures },
    foot: { ...type.footnote, paddingHorizontal: space.card },
  }),
);
