import type { ReadinessVerdict } from "@web/lib/types";
import { View } from "react-native";
import { useTheme, type Palette } from "@/theme";

const fill = (t: Palette, v: ReadinessVerdict) => (v === "on_track" ? t.brand : v === "needs_attention" ? t.caution : t.negative);

/**
 * Retirement odds as a track (the web's OddsMeter): the verdict's tone fills
 * to the odds, the target is a tick, a comparison a hollow ring.
 */
export function OddsMeter({ value, target, verdict, baseline, baselineName, compact = false }: {
  value: number;
  target: number;
  verdict: ReadinessVerdict;
  baseline?: number | null;
  baselineName?: string;
  compact?: boolean;
}) {
  const t = useTheme();
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  const h = compact ? 5 : 8;
  const tick = compact ? 3 : 5;
  const label = `${value}% retirement odds, target ${target}%${baseline != null && baselineName ? `, ${baselineName} ${baseline}%` : ""}`;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ height: h + tick * 2, justifyContent: "center" }}>
      <View style={{ height: h, borderRadius: h / 2, backgroundColor: t.faintFill }}>
        <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${clamp(value)}%`, borderRadius: h / 2, backgroundColor: fill(t, verdict) }} />
      </View>
      <View style={{ position: "absolute", top: 0, bottom: 0, width: 2, marginLeft: -1, borderRadius: 1, left: `${clamp(target)}%`, backgroundColor: t.contentSecondary }} />
      {baseline != null && !compact ? (
        <View
          style={{
            position: "absolute",
            left: `${clamp(baseline)}%`,
            top: tick + h / 2 - 6,
            width: 12,
            height: 12,
            marginLeft: -6,
            borderRadius: 6,
            borderWidth: 2,
            borderColor: t.contentSecondary,
            backgroundColor: t.panel,
          }}
        />
      ) : null}
    </View>
  );
}
