import type { PlanGoalLine } from "@web/lib/api";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle, G, Line, Text as SvgText } from "react-native-svg";
import { goalDatesGeometry } from "@/lib/scenarios";
import { font, themedStyles, type, useTheme } from "@/theme";

function clip(name: string, max: number): string {
  return name.length <= max ? name : `${name.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Goal dates (the web's GoalDates): a wanted ring and a projected dot per goal
 * on one axis from now, joined in negative ink when late, positive on time.
 * The geometry is lib/scenarios.ts goalDatesGeometry, tested there.
 */
export function GoalDates({ goals, now }: { goals: ReadonlyArray<Pick<PlanGoalLine, "key" | "name" | "wantedBy" | "reachMonth" | "onTrack">>; now: string }) {
  const t = useTheme();
  const [width, setWidth] = useState(0);
  const g = width > 0 ? goalDatesGeometry(goals, now, width) : null;
  const label = goals
    .filter((x) => x.reachMonth && x.wantedBy)
    .map((x) => `${x.name}: ${x.wantedBy ? `wanted ${x.wantedBy}, ` : ""}projected ${x.reachMonth}`)
    .join(". ");
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} accessible accessibilityRole="image" accessibilityLabel={`Goal dates, projected against wanted. ${label}`}>
      {g && g.rows.length > 0 ? (
        <Svg width={width} height={g.height}>
          {g.years.map((y) => (
            <Line key={y.label} x1={y.x} x2={y.x} y1={8} y2={g.height - 20} stroke={t.line} strokeDasharray="2 4" />
          ))}
          {g.years.map((y) => (
            <SvgText key={`l${y.label}`} x={y.x} y={g.height - 6} textAnchor="middle" fill={t.contentMuted} fontSize={11} fontFamily={font.regular}>
              {y.label}
            </SvgText>
          ))}
          {g.nowX !== null ? <Line x1={g.nowX} x2={g.nowX} y1={8} y2={g.height - 20} stroke={t.contentFaint} /> : null}
          {g.rows.map((r) => {
            const ink = r.late ? t.negative : t.positive;
            return (
              <G key={r.key}>
                <SvgText x={g.labelsAbove ? g.left : 0} y={r.labelY} fill={t.content} fontSize={12.5} fontFamily={font.semibold}>
                  {clip(r.name, g.labelsAbove ? 44 : 22)}
                </SvgText>
                {r.wantX !== null ? <Line x1={Math.min(r.wantX, r.reachX)} x2={Math.max(r.wantX, r.reachX)} y1={r.y} y2={r.y} stroke={ink} strokeWidth={3} /> : null}
                {r.wantX !== null ? <Circle cx={r.wantX} cy={r.y} r={6} fill={t.panel} stroke={t.contentSecondary} strokeWidth={2} /> : null}
                <Circle cx={r.reachX} cy={r.y} r={5} fill={ink} />
              </G>
            );
          })}
        </Svg>
      ) : null}
      <View style={styles.legend}>
        <View style={styles.key}>
          <View style={[styles.dot, { backgroundColor: t.positive }]} />
          <Text style={[styles.keyText, { color: t.contentMuted }]}>Projected</Text>
        </View>
        <View style={styles.key}>
          <View style={[styles.dot, styles.ring, { borderColor: t.contentSecondary }]} />
          <Text style={[styles.keyText, { color: t.contentMuted }]}>Wanted by</Text>
        </View>
      </View>
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    legend: { flexDirection: "row", flexWrap: "wrap", gap: 16, marginTop: 8 },
    key: { flexDirection: "row", alignItems: "center", gap: 6 },
    dot: { width: 10, height: 10, borderRadius: 5 },
    ring: { borderWidth: 2, backgroundColor: "transparent" },
    keyText: { ...type.caption },
  }),
);
