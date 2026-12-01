import { changeBar, monthLabel, usd, type GoalCompareRow, type TimelineRow } from "@web/lib/scenarios";
import { Fragment } from "react";
import { StyleSheet, Text, View } from "react-native";
import { maskCurrencyInText } from "@/lib/hide-amounts";
import { figures, themedStyles, type, useTheme, weight } from "@/theme";
import { Divider } from "@/ui/Form";

/**
 * Compare with and What changed on iOS (the web's GoalCompare, PhaseTimeline
 * and ChangeBars, slice 7e). The comparison is drawn dashed (the ghost
 * encoding), never in a color of its own.
 */

/** The changes behind "See changes": money as was-to-now bars on one scale, a date as was-to-now, anything else in words. */
export function ChangeBars({ changes }: { changes: readonly string[] }) {
  const t = useTheme();
  const bars = changes.map(changeBar);
  const max = Math.max(1, ...bars.flatMap((b) => (b.kind === "money" ? [b.now, b.was ?? 0] : [])));
  const w = (v: number) => `${Math.max(2, (v / max) * 70)}%` as const;
  return (
    <View style={[styles.box, { borderColor: t.line }]}>
      {bars.map((b, i) => (
        <Fragment key={i}>
          {i > 0 ? <Divider inset={0} /> : null}
          <View style={styles.change}>
            {b.kind === "text" ? (
              <Text style={[styles.text, { color: t.contentSecondary }]}>{maskCurrencyInText(b.line)}</Text>
            ) : (
              <>
                <Text style={[styles.label, { color: t.content }]}>{maskCurrencyInText(b.label)}</Text>
                {b.kind === "date" ? (
                  <Text style={[styles.text, { color: t.contentMuted }]}>
                    {`${b.was} to `}
                    <Text style={[weight.bold, { color: t.content }]}>{b.now}</Text>
                  </Text>
                ) : (
                  <>
                    {b.was === null ? (
                      <Text style={[styles.small, weight.semibold, { color: t.brandInk }]}>New</Text>
                    ) : (
                      <View style={styles.barRow}>
                        <View style={[styles.bar, styles.ghost, { width: w(b.was), borderColor: t.lineStrong }]} />
                        <Text style={[styles.small, { color: t.contentMuted }]}>{maskCurrencyInText(`was ${usd(b.was)}`)}</Text>
                      </View>
                    )}
                    <View style={styles.barRow}>
                      <View style={[styles.bar, { width: w(b.now), backgroundColor: t.contentSecondary }]} />
                      <Text style={[styles.small, weight.semibold, { color: t.content }]}>{maskCurrencyInText(b.now === 0 ? "none" : `${usd(b.now)} a month`)}</Text>
                    </View>
                  </>
                )}
              </>
            )}
          </View>
        </Fragment>
      ))}
    </View>
  );
}

/** When this plan and the comparison reach each goal, and the difference in words. */
export function GoalCompare({ rows, name }: { rows: GoalCompareRow[]; name: string }) {
  const t = useTheme();
  const ink = { positive: t.positive, negative: t.negative, neutral: t.contentMuted } as const;
  return (
    <View>
      {rows.map((r, i) => (
        <Fragment key={r.key}>
          {i > 0 ? <Divider inset={0} /> : null}
          <View style={styles.goal} accessible accessibilityLabel={`${r.name}. This plan ${r.now ? monthLabel(r.now) : "not reached"}. ${name} ${r.was ? monthLabel(r.was) : "not reached"}. ${r.change}.`}>
            <Text style={[styles.label, { color: t.content }]}>{maskCurrencyInText(r.name)}</Text>
            <Text style={[styles.text, { color: t.contentSecondary }]}>
              {`This plan ${r.now ? monthLabel(r.now) : "-"}, ${name} ${r.was ? monthLabel(r.was) : "-"}`}
            </Text>
            <Text style={[styles.small, weight.semibold, { color: ink[r.tone] }]}>{r.change}</Text>
          </View>
        </Fragment>
      ))}
    </View>
  );
}

/** This plan's phases over the comparison's on one month axis, each by its number, named in full in the key under it. The current phase is ringed, the comparison dashed. */
export function PhaseTimeline({ rows, ticks }: { rows: TimelineRow[]; ticks: Array<{ left: number; label: string }> }) {
  const t = useTheme();
  return (
    <View style={styles.timeline}>
      {rows.map((r, ri) => (
        <View key={r.label} style={styles.tlRow}>
          <Text style={[styles.small, weight.semibold, { color: t.contentSecondary }]}>{maskCurrencyInText(r.label)}</Text>
          <View style={styles.track}>
            {r.segments.map((s, i) => (
              <View
                key={i}
                accessible
                accessibilityLabel={s.title}
                style={[
                  styles.seg,
                  { left: `${s.left}%`, width: `${s.width}%`, borderColor: ri === 0 ? (s.current ? t.brand : t.line) : t.lineStrong, backgroundColor: ri === 0 ? (s.current ? t.brandSoft : t.panel) : "transparent" },
                  ri > 0 && { borderStyle: "dashed" },
                ]}
              >
                <Text style={[styles.segText, { color: ri === 0 && s.current ? t.brandInk : ri === 0 ? t.contentSecondary : t.contentMuted }]}>{String(i + 1)}</Text>
              </View>
            ))}
          </View>
        </View>
      ))}
      <View style={styles.ticks}>
        {ticks.map((k) => (
          <Text key={k.label} style={[styles.tick, { left: `${k.left}%`, color: t.contentMuted }]}>{k.label}</Text>
        ))}
      </View>
      {/* The key: each phase by number, its whole name, so no name is cut short in the bar. */}
      <View style={[styles.key, { borderTopColor: t.line }]}>
        {rows.map((r) => (
          <Text key={r.label} style={[styles.text, { color: t.contentMuted }]}>
            <Text style={[weight.semibold, { color: t.contentSecondary }]}>{`${maskCurrencyInText(r.label)}: `}</Text>
            {r.segments.map((s, i) => `${i + 1} ${s.title}`).join(". ")}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 12 },
    change: { paddingVertical: 10, gap: 4 },
    label: { ...type.subhead, ...weight.semibold },
    text: { ...type.footnote, ...figures },
    small: { ...type.caption, ...figures },
    barRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    bar: { height: 8, borderRadius: 3 },
    ghost: { borderWidth: 1.5, borderStyle: "dashed" },
    goal: { paddingVertical: 10, gap: 2 },
    timeline: { gap: 8 },
    tlRow: { gap: 4 },
    track: { height: 30, position: "relative" },
    seg: { position: "absolute", top: 0, bottom: 0, borderWidth: 1, borderRadius: 6, justifyContent: "center", paddingHorizontal: 5, overflow: "hidden" },
    segText: { ...type.caption, ...weight.bold, textAlign: "center" },
    key: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 4 },
    ticks: { height: 16, position: "relative" },
    tick: { position: "absolute", ...type.caption, transform: [{ translateX: -14 }] },
  }),
);
