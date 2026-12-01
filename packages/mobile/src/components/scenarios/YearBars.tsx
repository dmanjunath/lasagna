import type { RetirementDrawdownOrderUnit, ScheduleSection } from "@web/lib/types";
import { axisAges, axisTicks, partViz, placeMarkerLabels, shortMoney as short, yearLegend, yearMarkers, yearRows, yearSay, type YearPartKey } from "@web/lib/retirement-figures";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { Circle, Defs, G, Line, Path, Pattern, Rect, Text as SvgText } from "react-native-svg";
import * as Haptics from "expo-haptics";
import { formatMoney } from "@/lib/format";
import { maskCurrencyInText, useAmountsHidden } from "@/lib/hide-amounts";
import { figures, font, themedStyles, type, useTheme, weight } from "@/theme";

const PT = 12;
const PR = 8;
const CH = 140;

/**
 * "Paying for each year" (the web's PayingEachYear, mockup iOS frame): a bar
 * per year of retirement stacked by what pays for it, the tax hatched, a
 * shortfall in negative ink, the spending need as a step line, the
 * comparison's totals dashed, and the events marked. Tap or drag to pick a
 * year and read it in the card under the chart. The legend is the drawdown order.
 */
export function YearBars({ schedule, drawdownOrder, baseline }: {
  schedule: ScheduleSection;
  drawdownOrder: readonly RetirementDrawdownOrderUnit[];
  baseline: { name: string; schedule: ScheduleSection | null } | null;
}) {
  const t = useTheme();
  const hidden = useAmountsHidden();
  const rows = useMemo(() => yearRows(schedule), [schedule]);
  const markers = useMemo(() => yearMarkers(rows, schedule.flags, schedule.rows), [rows, schedule]);
  const [width, setWidth] = useState(0);
  const [sel, setSel] = useState(0);
  if (rows.length === 0) return null;
  const viz = (n: number) => t.viz[(n - 1) % t.viz.length]!;
  const color = (k: YearPartKey) => viz(partViz(k));
  const ghost = baseline?.schedule ? yearRows(baseline.schedule) : [];
  const gmap = new Map(ghost.map((g) => [g.age, g.socialSecurity + g.withdrawal]));
  const PL = hidden ? 6 : 40;
  const n = rows.length;
  const cw = Math.max(1, width - PL - PR);
  const slot = cw / n;
  const bw = Math.max(2, slot * 0.72);
  const totals = rows.map((r) => r.parts.reduce((s, p) => s + p.value, 0) + r.short);
  const ticks = axisTicks(Math.max(...totals, ...rows.map((r) => r.need), ...gmap.values(), 1), 3);
  const yMax = ticks[ticks.length - 1]!;
  const y = (v: number) => PT + CH - (v / yMax) * CH;
  const h = (v: number) => (v / yMax) * CH;
  const xL = (i: number) => PL + i * slot + (slot - bw) / 2;
  const mx = (a: number) => PL + (a - rows[0]!.age + 0.5) * slot;
  // Marker labels in rows: no two overlap, and no marker's line crosses another's label.
  const rowsOf = placeMarkerLabels(markers.map((m) => ({ x: mx(m.age), w: m.label.length * 5.8 + 6 })), width);
  const placed = markers.map((m, i) => ({ ...m, X: mx(m.age), row: rowsOf[i]!.row, end: rowsOf[i]!.end }));
  const axisY = PT + CH + 14;
  const Ht = axisY + 16 + (Math.max(0, ...placed.map((p) => p.row)) + 1) * 14 + 2;
  const ink = { brand: t.brandInk, muted: t.contentMuted, ss: color("ss"), negative: t.negative } as const;
  const pick = (e: GestureResponderEvent) => {
    const i = Math.max(0, Math.min(n - 1, Math.floor((e.nativeEvent.locationX - PL) / slot)));
    if (i !== sel) void Haptics.selectionAsync();
    setSel(i);
  };
  let need = "";
  rows.forEach((r, i) => { need += `${i ? "L" : "M"}${PL + i * slot},${y(r.need)}L${PL + (i + 1) * slot},${y(r.need)}`; });
  let gline = "";
  let open = false;
  rows.forEach((r, i) => {
    const gv = gmap.get(r.age);
    if (gv === undefined) { open = false; return; }
    gline += `${open ? "L" : "M"}${PL + i * slot},${y(gv)}L${PL + (i + 1) * slot},${y(gv)}`;
    open = true;
  });
  const r = rows[Math.min(sel, n - 1)]!;
  const money = (v: number) => formatMoney(v, true);
  const label = { fontFamily: font.medium, fontSize: 10.5, fill: t.contentMuted };
  return (
    <View>
      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={pick}
        onResponderMove={pick}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Paying for each year"
        accessibilityValue={{ text: `${r.year}, age ${r.age}` }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => setSel((s) => Math.max(0, Math.min(n - 1, s + (e.nativeEvent.actionName === "increment" ? 1 : -1))))}
        style={{ height: Ht }}
      >
        {width > 0 ? (
          <Svg width={width} height={Ht}>
            <Defs>
              <Pattern id="tax" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <Rect width="5" height="5" fill={t.panel} />
                <Line x1="0" y1="0" x2="0" y2="5" stroke={t.contentMuted} strokeWidth="2" />
              </Pattern>
              <Pattern id="short" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <Rect width="5" height="5" fill={t.negativeSoft} />
                <Line x1="0" y1="0" x2="0" y2="5" stroke={t.negative} strokeWidth="1.5" />
              </Pattern>
            </Defs>
            {ticks.map((v) => (
              <Line key={`g${v}`} x1={PL} x2={width - PR} y1={y(v)} y2={y(v)} stroke={t.line} strokeDasharray={v ? "2 4" : undefined} />
            ))}
            {hidden ? null : ticks.map((v) => <SvgText key={`y${v}`} x={PL - 6} y={y(v) + 3.5} textAnchor="end" {...label}>{v ? short(v) : "$0"}</SvgText>)}
            {placed.map((m) => {
              const Y = axisY + 16 + m.row * 14;
              return (
                <G key={`${m.label}${m.age}`}>
                  <Line x1={m.X} x2={m.X} y1={PT + CH} y2={Y - 9} stroke={ink[m.tone]} strokeWidth={1.25} strokeDasharray="2 2" />
                  <Circle cx={m.X} cy={PT + CH} r={2.5} fill={ink[m.tone]} />
                  <SvgText x={m.X + (m.end ? -3 : 3)} y={Y} textAnchor={m.end ? "end" : "start"} fontFamily={font.bold} fontSize={10.5} fill={ink[m.tone]}>{m.label}</SvgText>
                </G>
              );
            })}
            {rows.map((row, i) => {
              let acc = 0;
              const on = i === sel;
              return (
                <G key={row.age}>
                  {row.parts.map((p) => {
                    const el = <Rect key={p.key} x={xL(i)} y={y(acc + p.value)} width={bw} height={h(p.value)} fill={color(p.key)} opacity={on ? 1 : 0.55} />;
                    acc += p.value;
                    return el;
                  })}
                  {row.tax > 0 && acc > 0 ? <Rect x={xL(i)} y={y(acc)} width={bw} height={h(Math.min(row.tax, acc))} fill="url(#tax)" opacity={on ? 1 : 0.55} /> : null}
                  {row.short > 0 ? <Rect x={xL(i)} y={y(acc + row.short)} width={bw} height={h(row.short)} fill="url(#short)" stroke={t.negative} /> : null}
                  {on ? <Rect x={xL(i) - 1.5} y={y(acc + row.short) - 1.5} width={bw + 3} height={h(acc + row.short) + 3} rx={2} fill="none" stroke={t.content} strokeWidth={1.5} /> : null}
                </G>
              );
            })}
            <Path d={need} fill="none" stroke={t.content} strokeWidth={1.5} />
            {gline ? <Path d={gline} fill="none" stroke={t.contentMuted} strokeWidth={1.75} strokeDasharray="4 3" /> : null}
            {axisAges([rows[0]!.age, 80, rows[n - 1]!.age], markers.map((m) => m.age), 3).map((a) => {
              const i = rows.findIndex((x) => x.age === a);
              return i < 0 ? null : <SvgText key={a} x={PL + (i + 0.5) * slot} y={PT + CH + 12} textAnchor="middle" {...label}>{String(a)}</SvgText>;
            })}
          </Svg>
        ) : null}
      </View>

      <View style={styles.legend}>
        {yearLegend(rows, drawdownOrder).map((u) => (
          <View key={u.key} style={styles.key}>
            <View style={[styles.box, { backgroundColor: color(u.key) }]} />
            <Text style={[styles.keyText, { color: t.contentMuted }]}>
              {maskCurrencyInText([u.n !== null ? String(u.n) : null, u.label, u.balance !== null ? money(u.balance) : null].filter(Boolean).join(" "))}
            </Text>
          </View>
        ))}
        <View style={styles.key}><View style={[styles.box, { borderWidth: 1, borderColor: t.contentMuted, borderStyle: "dashed" }]} /><Text style={[styles.keyText, { color: t.contentMuted }]}>Tax</Text></View>
        <View style={styles.key}><View style={[styles.line, { backgroundColor: t.content }]} /><Text style={[styles.keyText, { color: t.contentMuted }]}>Spending</Text></View>
        {gline ? <View style={styles.key}><View style={[styles.dash, { borderColor: t.contentMuted }]} /><Text style={[styles.keyText, { color: t.contentMuted }]}>{`${baseline!.name} total`}</Text></View> : null}
      </View>

      <View style={[styles.card, { backgroundColor: t.canvasSunken, borderColor: t.line }]} accessibilityLiveRegion="polite">
        <View style={styles.cardHead}>
          <Text style={[styles.cardTitle, { color: t.content }]}>{`${r.year}, age ${r.age}`}</Text>
          {r.short > 0 ? <Text style={[styles.keyText, { color: t.negative }]}>{maskCurrencyInText(`Short ${money(r.short)}`)}</Text> : null}
        </View>
        <Text style={[styles.say, { color: t.contentSecondary }]}>{maskCurrencyInText(yearSay(rows, Math.min(sel, n - 1)))}</Text>
        <View style={styles.stats}>
          {([["Withdrawal", r.withdrawal], ["Tax", r.tax], ["Social Security", r.socialSecurity], ...(r.rental > 0 ? [["Rent", r.rental] as const] : []), ...(r.other > 0 ? [["Other income", r.other] as const] : []), ["Left", r.left]] as const).map(([k, v]) => (
            <View key={k} style={styles.stat}>
              <Text style={[styles.keyText, { color: t.contentMuted }]}>{k}</Text>
              <Text style={[styles.statValue, { color: k === "Left" && v <= 0 ? t.negative : t.content }]}>{maskCurrencyInText(money(v))}</Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 6, marginTop: 8 },
    key: { flexDirection: "row", alignItems: "center", gap: 6 },
    box: { width: 10, height: 10, borderRadius: 3 },
    line: { width: 14, height: 2, borderRadius: 1 },
    dash: { width: 16, height: 0, borderTopWidth: 2, borderStyle: "dashed" },
    keyText: { ...type.caption, ...weight.semibold },
    card: { marginTop: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 6 },
    cardHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" },
    cardTitle: { ...type.headline, ...weight.bold },
    say: { ...type.footnote },
    stats: { flexDirection: "row", flexWrap: "wrap", rowGap: 8, marginTop: 4 },
    stat: { width: "50%", gap: 2 },
    statValue: { ...type.subhead, ...weight.bold, ...figures },
  }),
);
