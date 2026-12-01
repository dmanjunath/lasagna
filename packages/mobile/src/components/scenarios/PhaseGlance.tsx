import { phaseGlance } from "@web/lib/scenarios";
import { StyleSheet, Text, View } from "react-native";
import { font, themedStyles, type, useTheme } from "@/theme";

/** The plan at a glance (the web's PhaseGlance): the phases as a rail by length, the current one ringed, and where they are now. */
export function PhaseGlance({ phases, current }: { phases: Parameters<typeof phaseGlance>[0]; current: number }) {
  const t = useTheme();
  const g = phaseGlance(phases, current);
  return (
    <View style={styles.glance}>
      <View style={styles.rail}>
        {g.segments.map((s, i) => (
          <View
            key={i}
            style={[
              styles.seg,
              { flex: s.flex, backgroundColor: s.current ? t.brand : t.canvasSunken },
              s.current && { borderWidth: 2, borderColor: t.brandRing },
            ]}
          />
        ))}
      </View>
      <Text style={[styles.glanceText, { color: t.contentSecondary }]}>{g.label}</Text>
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    glance: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
    rail: { flexDirection: "row", gap: 3, width: 120, height: 10 },
    seg: { borderRadius: 5, minWidth: 12 },
    glanceText: { ...type.footnote, fontFamily: font.semibold },
  }),
);
