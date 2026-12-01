import type { ScenarioHeadline, ScenarioRetirementView, ScenarioVersionView } from "@web/lib/api";
import { fanFinding, leverFigure, pointsDelta, yearRows, yearsCaption } from "@web/lib/retirement-figures";
import type { ReadinessVerdict } from "@web/lib/types";
import { NOT_COMPUTABLE, RETIREMENT_AGE_HREF, VERDICT_LABEL, balanceDiff, lastsToLabel, noRetirementToCompare, readinessFinding } from "@web/lib/scenarios";
import { Fragment } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { formatMoney } from "@/lib/format";
import { maskCurrencyInText, useAmountsHidden } from "@/lib/hide-amounts";
import { openPath } from "@/lib/navigation";
import { figures, space, themedStyles, type, useTheme, weight, type Palette } from "@/theme";
import { Button } from "@/ui/Button";
import { Card, CardHeader, TextLink } from "@/ui/Card";
import { Divider, SectionHeader } from "@/ui/Form";
import { DrawdownCards } from "./DrawdownCards";
import { FanChart } from "./FanChart";
import { LeversPlot } from "./LeversPlot";
import { YearBars } from "./YearBars";
import { OddsMeter } from "./OddsMeter";
import { SectionTitle } from "./SectionTitle";

/** The verdict's ink: on track in the brand, needs attention in caution, at risk in negative. */
function verdictInk(t: Palette, v: ReadinessVerdict): string {
  if (v === "on_track") return t.brandInk;
  if (v === "needs_attention") return t.caution;
  return t.negative;
}

/** "$1.2M", "$640K", as the web's strip sets the balance at retirement. */
function shortMoney(v: number): string {
  const trim = (s: string) => s.replace(/\.0$/, "");
  if (v >= 1e6) return `$${trim((v / 1e6).toFixed(1))}M`;
  if (v >= 1e3) return `$${Math.round(v / 1e3)}K`;
  return `$${Math.round(v)}`;
}

/**
 * "In retirement" (the plan document's section 6): the verdict in a sentence
 * and the readiness strip (odds against the target, how long the money lasts
 * in weak markets, the balance at retirement), then the projected balance,
 * year by year and the drawdown order, and the way to try other ages.
 */
/** How long the money lasts against the comparison (the web's words). */
function lastsDelta(now: number | null, was: number | null, through: number, name: string): string {
  if (now === was) return `Same as ${name}`;
  if (now === null) return `${name} runs out at ${was}`;
  if (was === null) return `${name} lasts past ${through}`;
  const d = Math.abs(now - was);
  return `${d} ${d === 1 ? "year" : "years"} ${now > was ? "longer" : "shorter"} than ${name}`;
}

export function RetirementSection({ retirement: r, headline, baseline, compare = null, number }: {
  retirement: ScenarioRetirementView;
  headline: ScenarioHeadline;
  /** The Default's odds, on a what-if (an API before Compare). */
  baseline: number | null;
  /** Compare with (slice 7e): the version this one is set against. */
  compare?: { name: string; view: ScenarioVersionView } | null;
  number?: number;
}) {
  const t = useTheme();
  useAmountsHidden();
  const { fontScale } = useWindowDimensions();
  const rd = r.readiness;
  if (r.notComputable) {
    return (
      <View style={styles.section}>
        <SectionTitle number={number}>In retirement</SectionTitle>
        <Card style={styles.gap}>
          <Text style={[styles.finding, { color: t.content }]}>{NOT_COMPUTABLE.body}</Text>
          <Button title={NOT_COMPUTABLE.action} variant="secondary" size="compact" onPress={() => openPath(RETIREMENT_AGE_HREF)} />
        </Card>
      </View>
    );
  }
  const schedule = r.schedule?.computed && r.schedule.rows.length > 0 ? r.schedule : null;
  // Money lasts to is the more cautious age. The fan marks weak markets alone (an older API: the same age).
  const lasts = headline.cautiousLastsToAge;
  const weak = headline.weakMarketsLastsToAge !== undefined ? headline.weakMarketsLastsToAge : lasts;
  const cmpR = compare?.view.retirement && !compare.view.retirement.notComputable ? compare.view.retirement : null;
  const tick = compare ? cmpR?.readiness.successRate ?? null : baseline;
  const levers = leverFigure(rd.successRate, r.levers);
  const delta = (text: string | null) => (text ? <Text style={[styles.note, { color: text.startsWith("Same as") ? t.contentMuted : t.contentSecondary }]}>{maskCurrencyInText(text)}</Text> : null);
  const cmpAt = compare?.view.headline.balanceAtRetirement ?? null;
  // Large text: the balance takes its own line so the account name keeps the row's width.
  const stacked = fontScale > 1.3;
  return (
    <>
      <View style={styles.section}>
        <SectionTitle number={number}>In retirement</SectionTitle>
        <Card style={styles.gap}>
          <Text style={[styles.finding, { color: t.content }]}>{readinessFinding(rd)}</Text>
          {compare && !cmpR ? <Text style={[styles.note, { color: t.contentMuted }]}>{maskCurrencyInText(noRetirementToCompare(compare.name))}</Text> : null}
          <View style={styles.strip}>
            <View style={styles.stat}>
              <Text style={[styles.label, { color: t.contentMuted }]}>Retirement odds</Text>
              <View style={styles.statHead}>
                <Text style={[styles.figure, { color: t.content }]}>{`${rd.successRate}%`}</Text>
                <Text style={[styles.verdict, { color: verdictInk(t, rd.verdict) }]}>{VERDICT_LABEL[rd.verdict]}</Text>
              </View>
              <OddsMeter value={rd.successRate} target={rd.targetSuccess} verdict={rd.verdict} baseline={tick} baselineName={compare?.name ?? "Default"} />
              {delta(cmpR ? pointsDelta(rd.successRate, cmpR.readiness.successRate, compare!.name) : null)}
            </View>
            <Divider inset={0} />
            <View style={styles.stat} accessible accessibilityLabel={`Money lasts to ${lastsToLabel(lasts, rd.planThroughAge)}, the earlier of weak markets and the year by year plan with tax`}>
              <Text style={[styles.label, { color: t.contentMuted }]}>Money lasts to</Text>
              <Text style={[styles.figure, { color: lasts !== null ? t.negative : t.content }]}>{lastsToLabel(lasts, rd.planThroughAge)}</Text>
              <Text style={[styles.note, { color: t.contentMuted }]}>The earlier of two ages: weak markets (the path a quarter of outcomes do worse than), or the year by year plan once tax is counted.</Text>
              {delta(cmpR ? lastsDelta(lasts, compare!.view.headline.cautiousLastsToAge, rd.planThroughAge, compare!.name) : null)}
            </View>
            {headline.balanceAtRetirement !== null ? (
              <>
                <Divider inset={0} />
                <View style={styles.stat}>
                  <Text style={[styles.label, { color: t.contentMuted }]}>At retirement</Text>
                  <View style={styles.statHead}>
                    <Text style={[styles.figure, { color: t.content }]}>{maskCurrencyInText(shortMoney(headline.balanceAtRetirement))}</Text>
                    <Text style={[styles.note, { color: t.contentMuted }]}>median</Text>
                  </View>
                  {delta(cmpR && cmpAt !== null ? ((d) => (d ? `${d.less ? "-" : "+"}${d.amount} against ${compare!.name}` : `Same as ${compare!.name}`))(balanceDiff(headline.balanceAtRetirement, cmpAt)) : null)}
                </View>
              </>
            ) : null}
          </View>
        </Card>
      </View>

      {rd.growth.length > 1 ? (
        <Card style={styles.gap}>
          <CardHeader title="Projected balance" />
          {(() => {
            const cap = [fanFinding(rd.growth, weak, rd.planThroughAge), r.note].filter(Boolean).join(" ");
            return cap ? <Text style={[styles.caption, { color: t.content }]}>{maskCurrencyInText(cap)}</Text> : null;
          })()}
          <FanChart
            growth={rd.growth}
            currentAge={rd.currentAge}
            retirementAge={rd.retirementAge}
            runsOutAge={weak}
            year0={new Date(rd.generatedAt).getUTCFullYear()}
            baseline={cmpR ? { name: compare!.name, growth: cmpR.readiness.growth } : null}
          />
        </Card>
      ) : null}

      {schedule ? (
        <Card style={styles.gap}>
          <CardHeader title="Paying for each year" />
          {(() => {
            const cap = yearsCaption(yearRows(schedule), weak);
            return cap ? <Text style={[styles.caption, { color: t.content }]}>{cap}</Text> : null;
          })()}
          <YearBars schedule={schedule} drawdownOrder={rd.drawdownOrder} baseline={cmpR ? { name: compare!.name, schedule: cmpR.schedule?.computed ? cmpR.schedule : null } : null} />
        </Card>
      ) : null}

      {levers ? (
        <Card style={styles.gap}>
          <CardHeader title="What moves your odds" />
          <Text style={[styles.caption, { color: t.content }]}>{levers.same ?? "Each row reruns the plan with one change."}</Text>
          <LeversPlot rows={levers.rows} notes={levers.notes} target={rd.targetSuccess} />
        </Card>
      ) : null}

      {schedule ? (
        <View style={styles.section}>
          <SectionHeader>Year by year</SectionHeader>
          <DrawdownCards schedule={schedule} />
        </View>
      ) : null}

      {rd.drawdownOrder.length > 0 && !schedule ? (
        <View style={styles.section}>
          <SectionHeader>Drawdown order</SectionHeader>
          <Card style={styles.flush}>
            {rd.drawdownOrder.map((u, i) => (
              <Fragment key={u.bucket}>
                {i > 0 ? <Divider /> : null}
                <View style={styles.order} accessible accessibilityLabel={`${i + 1}, ${u.label}, ${formatMoney(u.balance, true)}`}>
                  <View style={[styles.num, { backgroundColor: t.canvasSunken }]}>
                    <Text style={[styles.numText, { color: t.contentSecondary }]}>{i + 1}</Text>
                  </View>
                  {stacked ? (
                    <View style={styles.orderStack}>
                      <Text style={[styles.orderName, { color: t.content }]}>{u.label}</Text>
                      <Text style={[styles.orderAmount, { color: t.content }]}>{formatMoney(u.balance, true)}</Text>
                    </View>
                  ) : (
                    <>
                      <Text style={[styles.orderName, { color: t.content }]}>{u.label}</Text>
                      <Text style={[styles.orderAmount, { color: t.content }]}>{formatMoney(u.balance, true)}</Text>
                    </>
                  )}
                </View>
              </Fragment>
            ))}
          </Card>
        </View>
      ) : null}

      <View style={styles.link}>
        <TextLink title="Try other retirement ages" onPress={() => openPath("/retirement")} />
      </View>
    </>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    section: { gap: 6 },
    gap: { gap: 10 },
    flush: { padding: 0 },
    finding: { ...type.body },
    strip: { gap: 12 },
    stat: { gap: 6 },
    statHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 8 },
    label: { ...type.footnote, ...weight.semibold },
    figure: { ...type.amountL, ...figures },
    verdict: { ...type.subhead, ...weight.bold },
    note: { ...type.footnote },
    caption: { ...type.subhead, ...weight.semibold },
    order: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: space.rowInset, paddingVertical: 10 },
    num: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
    numText: { ...type.footnote, ...weight.bold, ...figures },
    orderName: { ...type.body, ...weight.semibold, flex: 1 },
    orderStack: { flex: 1, gap: 2 },
    orderAmount: { ...type.subhead, ...weight.bold, ...figures },
    link: { paddingHorizontal: space.card },
  }),
);
