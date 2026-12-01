import type { RetirementGrowthPoint } from "@web/lib/types";
import { ageTicks, axisTicks, fanReadout, shortMoney as short } from "@web/lib/retirement-figures";
import { useState } from "react";
import { StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import * as Haptics from "expo-haptics";
import { HIDDEN_AMOUNT, useAmountsHidden } from "@/lib/hide-amounts";
import { font, themedStyles, type, useTheme, weight } from "@/theme";

const H = 200;
const PT = 18;
const PB = 24;
const PR = 12;

/**
 * "Projected balance" (the web's FanChart, mockup iOS frame): the median and
 * the middle half of market paths by age on a linear money axis, the
 * retirement age, where weak markets run out, and the comparison's median
 * dashed. Drag across it to read an age in the line above the chart (the
 * retirement age until then). Amounts hidden: the money labels go.
 */
export function FanChart({ growth, currentAge, retirementAge, runsOutAge, year0, baseline }: {
  growth: readonly RetirementGrowthPoint[];
  currentAge: number;
  retirementAge: number;
  runsOutAge: number | null;
  year0: number;
  baseline: { name: string; growth: readonly RetirementGrowthPoint[] } | null;
}) {
  const t = useTheme();
  const hidden = useAmountsHidden();
  const [width, setWidth] = useState(0);
  const [age, setAge] = useState<number | null>(null);
  if (growth.length < 2) return null;
  const color = t.viz[1] ?? t.brand;
  const first = growth[0]!.age;
  const last = growth[growth.length - 1]!.age;
  const PL = hidden ? 6 : 40;
  const base = baseline?.growth.filter((p) => p.age >= first && p.age <= last) ?? [];
  const ticks = axisTicks(Math.max(...growth.map((p) => p.p75), ...base.map((p) => p.median), 1), 3);
  const yMax = ticks[ticks.length - 1]!;
  const cw = Math.max(1, width - PL - PR);
  const ch = H - PT - PB;
  const x = (a: number) => PL + ((a - first) / Math.max(1, last - first)) * cw;
  const y = (v: number) => PT + ch - (Math.max(0, v) / yMax) * ch;
  const path = (pts: readonly RetirementGrowthPoint[], k: "median" | "p25" | "p75") => pts.map((p, i) => `${i ? "L" : "M"}${x(p.age).toFixed(1)},${y(p[k]).toFixed(1)}`).join("");
  const band = `${path(growth, "p75")}${growth.slice().reverse().map((p) => `L${x(p.age).toFixed(1)},${y(p.p25).toFixed(1)}`).join("")}Z`;
  const at = age ?? retirementAge;
  const readout = fanReadout(growth, at, year0, currentAge, baseline);
  const point = growth.find((p) => p.age === at);
  const ghost = base.find((p) => p.age === at);
  const runsOut = runsOutAge !== null && runsOutAge > first && runsOutAge <= last ? runsOutAge : null;
  const label = { fontFamily: font.medium, fontSize: 10.5, fill: t.contentMuted };
  const pick = (e: GestureResponderEvent) => {
    const a = Math.max(first, Math.min(last, Math.round(first + ((e.nativeEvent.locationX - PL) / cw) * (last - first))));
    if (a !== age) void Haptics.selectionAsync();
    setAge(a);
  };
  const money = (s: string) => (hidden ? s.replace(/-?\$[\d.]+[KMB]?/g, HIDDEN_AMOUNT) : s);
  return (
    <View>
      {readout ? (
        <View style={styles.readout} accessibilityLiveRegion="polite">
          <Text style={[styles.readoutAge, { color: t.contentMuted }]}>{readout.title}</Text>
          <Text style={[styles.readoutValue, { color: t.content }]}>
            {money(readout.lines[0]!.replace(/^Median /, ""))}
            {readout.lines[2] ? <Text style={[styles.readoutAge, { color: t.contentMuted }]}>{`  ${money(readout.lines[2])}`}</Text> : null}
          </Text>
        </View>
      ) : null}
      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={pick}
        onResponderMove={pick}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Projected balance by age"
        accessibilityValue={{ text: readout ? `${readout.title}. ${money(readout.lines.join(". "))}` : undefined }}
        onAccessibilityAction={(e) => setAge(Math.max(first, Math.min(last, at + (e.nativeEvent.actionName === "increment" ? 1 : -1))))}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        style={{ height: H }}
      >
        {width > 0 ? (
          <Svg width={width} height={H}>
            {ticks.map((v) => (
              <Line key={`g${v}`} x1={PL} x2={width - PR} y1={y(v)} y2={y(v)} stroke={t.line} strokeDasharray={v ? "2 4" : undefined} />
            ))}
            {hidden ? null : ticks.map((v) => (
              <SvgText key={`y${v}`} x={PL - 6} y={y(v) + 3.5} textAnchor="end" {...label}>{v ? short(v) : "$0"}</SvgText>
            ))}
            <Path d={band} fill={color} fillOpacity={0.18} />
            <Path d={path(growth, "median")} fill="none" stroke={color} strokeWidth={2.25} strokeLinejoin="round" />
            {base.length > 1 ? <Path d={path(base, "median")} fill="none" stroke={t.contentMuted} strokeWidth={1.75} strokeDasharray="5 4" /> : null}
            {retirementAge > first && retirementAge < last ? (
              <>
                <Line x1={x(retirementAge)} x2={x(retirementAge)} y1={PT - 4} y2={PT + ch} stroke={t.brand} strokeDasharray="3 3" />
                <SvgText x={x(retirementAge) + 5} y={PT + 6} fontFamily={font.bold} fontSize={10.5} fill={t.brandInk}>{`Retire ${retirementAge}`}</SvgText>
              </>
            ) : null}
            {runsOut !== null ? (
              <>
                <Line x1={x(runsOut)} x2={x(runsOut)} y1={PT + ch * 0.35} y2={PT + ch} stroke={t.negative} strokeDasharray="3 3" />
                <Circle cx={x(runsOut)} cy={y(0)} r={4} fill={t.negative} />
                <SvgText x={x(runsOut) - 6} y={PT + ch * 0.35 + 10} textAnchor="end" fontFamily={font.bold} fontSize={10.5} fill={t.negative}>{`Weak markets run out at ${runsOut}`}</SvgText>
              </>
            ) : null}
            {ageTicks(first, last, retirementAge, true).map((a) => (
              <SvgText key={a} x={x(a)} y={H - 6} textAnchor={a === first ? "start" : a === last ? "end" : "middle"} {...label}>{a === first ? `Age ${a}` : String(a)}</SvgText>
            ))}
            {age !== null && point ? (
              <>
                <Line x1={x(age)} x2={x(age)} y1={PT} y2={PT + ch} stroke={t.contentSecondary} />
                <Circle cx={x(age)} cy={y(point.median)} r={4.5} fill={color} stroke={t.panel} strokeWidth={2} />
                {ghost ? <Circle cx={x(age)} cy={y(ghost.median)} r={4} fill={t.panel} stroke={t.contentMuted} strokeWidth={2} /> : null}
              </>
            ) : null}
          </Svg>
        ) : null}
      </View>
      <View style={styles.legend}>
        <View style={styles.key}>
          <View style={[styles.lineKey, { backgroundColor: color }]} />
          <Text style={[styles.keyText, { color: t.contentMuted }]}>Median</Text>
        </View>
        <View style={styles.key}>
          <View style={[styles.bandKey, { backgroundColor: color }]} />
          <Text style={[styles.keyText, { color: t.contentMuted }]}>25th to 75th percentile</Text>
        </View>
        {base.length > 1 ? (
          <View style={styles.key}>
            <View style={[styles.dashKey, { borderColor: t.contentMuted }]} />
            <Text style={[styles.keyText, { color: t.contentMuted }]}>{baseline!.name}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    readout: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 8, minHeight: 22 },
    readoutAge: { ...type.footnote, ...weight.semibold },
    readoutValue: { ...type.headline, ...weight.bold },
    legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4, marginTop: 6 },
    key: { flexDirection: "row", alignItems: "center", gap: 6 },
    lineKey: { width: 16, height: 3, borderRadius: 9 },
    bandKey: { width: 10, height: 10, borderRadius: 3, opacity: 0.2 },
    dashKey: { width: 16, height: 0, borderTopWidth: 2, borderStyle: "dashed" },
    keyText: { ...type.caption, ...weight.semibold },
  }),
);
