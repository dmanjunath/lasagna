import { verdictFor } from "@lasagna/core/retirement-verdict";
import type { LeverRow } from "@web/lib/retirement-figures";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle, G, Line, Text as SvgText } from "react-native-svg";
import { maskCurrencyInText } from "@/lib/hide-amounts";
import { figures, font, themedStyles, type, useTheme, weight } from "@/theme";

const RH = 42;

/**
 * "What moves your odds" (the web's LeversPlot, phone layout): each rerun's
 * label above its track on a shared 0 to 100 odds scale, the plan's own odds
 * first, each dot in its verdict tone with a line back to the plan's odds,
 * the target dashed. A lever measured in tax is said in words under it.
 */
export function LeversPlot({ rows, notes, target }: { rows: LeverRow[]; notes: Array<{ label: string; detail: string }>; target: number }) {
  const t = useTheme();
  const [width, setWidth] = useState(0);
  const fill = (odds: number) => {
    const v = verdictFor(odds);
    return v === "on_track" ? t.brand : v === "needs_attention" ? t.caution : t.negative;
  };
  const L = 4;
  const R = 44;
  // A detail ("Paid off at 64, not 72.") gets its own line under the track.
  const heights = rows.map((r) => RH + (r.detail ? 16 : 0));
  const tops = heights.map((_, i) => heights.slice(0, i).reduce((x, y) => x + y, 0));
  const Ht = heights.reduce((x, y) => x + y, 0) + 22;
  const direction = { gain: t.positive, loss: t.negative, same: t.contentMuted } as const;
  const x = (v: number) => L + (Math.max(0, Math.min(100, v)) / 100) * Math.max(1, width - L - R);
  const base = rows.find((r) => r.base)?.odds ?? 0;
  return (
    <View>
      {rows.length > 1 ? (
        <View
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          accessible
          accessibilityRole="image"
          accessibilityLabel={`What moves your odds. ${rows.map((r) => `${r.label}, ${r.odds}%${r.detail ? `, ${r.detail}` : ""}`).join(". ")}.`}
          style={{ height: Ht }}
        >
          {width > 0 ? (
            <Svg width={width} height={Ht}>
              <Line x1={x(target)} x2={x(target)} y1={0} y2={Ht - 18} stroke={t.contentSecondary} strokeDasharray="3 3" />
              <SvgText x={x(target)} y={Ht - 4} textAnchor="middle" fontFamily={font.medium} fontSize={10.5} fill={t.contentMuted}>{`Target ${target}%`}</SvgText>
              {rows.map((r, i) => {
                const yy = tops[i]! + 30;
                // The plan's own dot in its verdict tone, a lever by which way it moves the odds (never red for a gain).
                const c = r.base ? fill(r.odds) : direction[r.direction];
                return (
                  <G key={r.key}>
                    <SvgText x={0} y={yy - 12} fontFamily={r.base ? font.bold : font.medium} fontSize={13} fill={r.base ? t.content : t.contentSecondary}>{r.label}</SvgText>
                    <Line x1={x(0)} x2={x(100)} y1={yy} y2={yy} stroke={t.line} />
                    {r.base ? null : <Line x1={x(base)} x2={x(r.odds)} y1={yy} y2={yy} stroke={c} strokeWidth={2} />}
                    <Circle cx={x(r.odds)} cy={yy} r={r.base ? 6 : 5} fill={c} />
                    {r.detail ? <SvgText x={0} y={yy + 20} fontFamily={font.medium} fontSize={11.5} fill={t.contentMuted}>{r.detail}</SvgText> : null}
                    <SvgText x={x(100) + 8} y={yy + 4} fontFamily={font.bold} fontSize={12.5} fill={t.content}>{`${r.odds}%`}</SvgText>
                  </G>
                );
              })}
            </Svg>
          ) : null}
        </View>
      ) : null}
      {notes.map((n) => (
        <Text key={n.label} style={[styles.note, { color: t.contentSecondary }]}>
          <Text style={[weight.semibold, { color: t.content }]}>{`${n.label}: `}</Text>
          {maskCurrencyInText(n.detail)}
        </Text>
      ))}
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    note: { ...type.footnote, ...figures, marginTop: 6 },
  }),
);
