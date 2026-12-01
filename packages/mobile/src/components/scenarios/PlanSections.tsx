import { useQuery } from "@tanstack/react-query";
import type { PlanAssumption, PlanDive, PlanNowStep, PlanPhaseView, PlanProgressRow, PlanSectionKey, ScenarioDetailResponse, ScenarioGroup, ScenarioVersionView } from "@web/lib/api";
import { toActionRow } from "@web/lib/action-rows";
import {
  AS_OF_TODAY,
  GOALS_EMPTY,
  JOURNEY_HREF,
  MONEY_TODAY,
  PROGRESS_STATUS,
  TYPICAL_MONTH,
  YOUR_PROGRESS,
  monthlyFigures,
  worthFigures,
  type MoneyFigure,
  NOT_RIGHT,
  NO_MONTHLY,
  OLD_ACTIONS_LINE,
  OPEN_ACTIONS,
  SAVE_AS_GOAL,
  VERDICT_LABEL,
  WHATIF_ACTIONS_LINE,
  diveTitle,
  goalStatus,
  goalsFinding,
  groupHref,
  lastsToLabel,
  monthLabel,
  monthlyLine,
  rowsForSteps,
  phaseEndsText,
  phaseMoneyLine,
  phaseSpanLine,
  phaseTitle,
  purposeColors,
  risksFinding,
  repeatsFocus,
  seeStepsLine,
  shortReason,
  shortToken,
  standFinding,
  takeaways,
  usd,
  whatChangedLead,
} from "@web/lib/scenarios";
import * as Haptics from "expo-haptics";
import { SymbolView } from "expo-symbols";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { insightsApi } from "@/api/home";
import { ActionItem } from "@/components/home/ActionItem";
import { useActionVerbs } from "@/components/actions/useActionVerbs";
import { Allocation } from "@/components/allocation/Allocation";
import { openChat } from "@/lib/chat";
import { maskCurrencyInText, useAmountsHidden } from "@/lib/hide-amounts";
import { openPath } from "@/lib/navigation";
import { figures, icon, radius, space, themedStyles, type, useTheme, weight, type Palette } from "@/theme";
import { Button } from "@/ui/Button";
import { TextLink } from "@/ui/Card";
import { Divider, useStackedRows } from "@/ui/Form";
import { SegmentBar, Track } from "@/ui/Track";
import { GuessLine, NoteLine } from "@/components/suggestions/GuessLine";
import { aheadLine, drillLabel, groupTag, handledLine, nowFinding, positionLine, stepLink, stepTag } from "@/lib/plan-copy";
import type { PlanGuess } from "@/api/suggestions";
import { GoalDates } from "./GoalDates";
import { ChangeBars, GoalCompare, PhaseTimeline } from "./CompareFigures";
import { goalCompareRows, phaseTimeline } from "@web/lib/scenarios";
import { OddsMeter } from "./OddsMeter";
import { PhaseGlance } from "./PhaseGlance";

/*
 * The plan document's section bodies on iOS (UX design §6): each renders what
 * goes inside its one card, finding first. The screen wraps each in its
 * numbered SectionTitle and Card, in planSections' order. Every word and rule
 * comes from @web/lib/scenarios, so the two platforms say the same thing.
 */

type Tone = "positive" | "negative" | "caution" | "brand" | "neutral";

function toneColors(t: Palette, tone: Tone): { fill: string; ink: string } {
  if (tone === "positive") return { fill: t.positiveSoft, ink: t.positive };
  if (tone === "negative") return { fill: t.negativeSoft, ink: t.negative };
  if (tone === "caution") return { fill: t.cautionSoft, ink: t.caution };
  if (tone === "brand") return { fill: t.brandSoft, ink: t.brandInk };
  return { fill: t.canvasSunken, ink: t.contentSecondary };
}

/** A status label (the web's Badge). `outline` is the caution outline "Not covered" wears, so it reads as a gap, not an error. */
function Pill({ label, tone, outline }: { label: string; tone: Tone; outline?: boolean }) {
  const t = useTheme();
  const c = toneColors(t, tone);
  return (
    <View style={[styles.pill, outline ? { borderWidth: 1, borderColor: c.ink } : { backgroundColor: c.fill }]}>
      <Text style={[styles.pillText, { color: c.ink }]}>{label}</Text>
    </View>
  );
}

export function Finding({ text }: { text: string | null }) {
  const t = useTheme();
  if (!text) return null;
  return <Text style={[styles.finding, { color: t.content }]}>{maskCurrencyInText(text)}</Text>;
}

function Muted({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={[styles.muted, { color: t.contentMuted }]}>{children}</Text>;
}

function FigureTitle({ title }: { title: string }) {
  const t = useTheme();
  return <Text style={[styles.figureTitle, { color: t.contentMuted }]}>{maskCurrencyInText(title)}</Text>;
}

const latestOf = (d: ScenarioDetailResponse, shown: ScenarioVersionView) => (d.versions.find((v) => v.status === "ready")?.version ?? shown.version) === shown.version;

const chevron = (t: Palette) => <SymbolView name="chevron.right" size={icon.xs} tintColor={t.contentFaint} />;

// ── 1 Summary ───────────────────────────────────────────────────────────────

export function SummaryCard({ detail, shown, onGoTo }: { detail: ScenarioDetailResponse; shown: ScenarioVersionView; onGoTo: (k: PlanSectionKey) => void }) {
  const t = useTheme();
  useAmountsHidden();
  const [open, setOpen] = useState(false);
  const lead = detail.isDefault ? null : whatChangedLead(shown, detail.source);
  const rows = takeaways(shown, detail.defaultHeadline, detail.isDefault);
  const r = shown.retirement && !shown.retirement.notComputable ? shown.retirement.readiness : null;
  const position = positionLine(shown.plan as { positionLine?: string | null } | null);
  return (
    <>
      {position ? <Text style={[styles.position, { color: t.content }]}>{position}</Text> : null}
      {lead || shown.changes.length > 0 ? (
        <Text style={[styles.muted, { color: t.contentMuted }]}>
          {lead ? maskCurrencyInText(lead) : null}
          {shown.changes.length > 0 ? (
            <Text style={[weight.semibold, { color: t.brandInk }]} onPress={() => setOpen((v) => !v)} accessibilityRole="button">
              {`${lead ? " " : ""}${open ? "Hide changes" : "See changes"}`}
            </Text>
          ) : null}
        </Text>
      ) : null}
      {open ? <ChangeBars changes={shown.changes} /> : null}
      {shown.plan?.summary ? <Text style={[styles.lede, { color: t.content }]}>{maskCurrencyInText(shown.plan.summary)}</Text> : null}
      {rows.length > 0 ? (
        <View>
          {rows.map((x, i) => (
            <Fragment key={`${x.section}-${i}`}>
              {i > 0 ? <Divider inset={0} /> : null}
              <Pressable onPress={() => onGoTo(x.section)} accessibilityRole="button" accessibilityLabel={`${maskCurrencyInText(x.token)}. ${maskCurrencyInText(x.text)}`} style={styles.takeaway}>
                <View style={styles.token}>
                  <Text style={[styles.tokenText, { color: toneColors(t, x.tone === "neutral" ? "neutral" : x.tone).ink }, x.tone === "neutral" && { color: t.content }]}>
                    {maskCurrencyInText(shortToken(x.token))}
                  </Text>
                  {x.meter !== null && r ? <OddsMeter value={x.meter} target={r.targetSuccess} verdict={r.verdict} compact /> : null}
                </View>
                <Text style={[styles.subhead, styles.flex, { color: t.content }]}>{maskCurrencyInText(x.text)}</Text>
                {chevron(t)}
              </Pressable>
            </Fragment>
          ))}
        </View>
      ) : null}
      {shown.plan && shown.plan.phases.length > 1 ? (
        <Pressable onPress={() => onGoTo("phases")} accessibilityRole="button" accessibilityHint="Opens the plan, phase by phase">
          <PhaseGlance phases={shown.plan.phases} current={shown.plan.currentPhase} />
        </Pressable>
      ) : null}
    </>
  );
}

// ── 2 What to do now ────────────────────────────────────────────────────────

function StepRow({ step, index, group, linked }: { step: PlanNowStep; index: number | null; group: ScenarioGroup | undefined; linked: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const go = linked ? stepLink(step, group) : null;
  const tag = stepTag(step, group);
  return (
    <View>
      <Pressable
        onPress={() => {
          Haptics.selectionAsync();
          setOpen((v) => !v);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={styles.stepHead}
      >
        {index !== null ? (
          <View style={[styles.num, { backgroundColor: t.canvasSunken }]}>
            <Text style={[styles.numText, { color: t.contentSecondary }]}>{index + 1}</Text>
          </View>
        ) : null}
        <View style={styles.flex}>
          <Text style={[styles.stepTitle, { color: t.content }]}>{maskCurrencyInText(step.title)}</Text>
          {step.amountMonthly !== null || tag ? (
            <View style={styles.meta}>
              {step.amountMonthly !== null ? (
                <View style={[styles.amountPill, { backgroundColor: t.brandSoft }]}>
                  <Text style={[styles.amountText, { color: t.brandInk }]}>{maskCurrencyInText(monthlyLine(step.amountMonthly))}</Text>
                </View>
              ) : null}
              {tag ? <Text style={[styles.caption, { color: t.contentMuted }]}>{tag}</Text> : null}
            </View>
          ) : null}
        </View>
        <SymbolView name={open ? "chevron.up" : "chevron.down"} size={icon.xs} tintColor={t.contentFaint} />
      </Pressable>
      {open ? (
        <View style={[styles.stepBody, index === null && styles.stepBodyFlush]}>
          <Text style={[styles.subhead, { color: t.contentSecondary }]}>{maskCurrencyInText(step.detail)}</Text>
          {go ? <TextLink title={go.label} onPress={() => openPath(go.href)} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** The Default's live list: a step the Actions tab already carries is that tab's own row, with its verbs. */
function LiveSteps({ steps, groups }: { steps: readonly PlanNowStep[]; groups: readonly ScenarioGroup[] }) {
  const q = useQuery({ queryKey: ["insights"], queryFn: insightsApi.list });
  const verbs = useActionVerbs();
  const byStep = useMemo(() => rowsForSteps(steps, q.data?.insights ?? []), [q.data, steps]);
  let first = true;
  return (
    <View>
      {steps.map((s) => {
        const found = byStep.get(s.key);
        if (found) {
          const row = toActionRow(found);
          const f = first;
          first = false;
          return <ActionItem key={row.id} row={row} first={f} here="/scenarios" onComplete={() => verbs.complete(row)} onSnooze={() => verbs.snooze(row.id)} onDismiss={() => verbs.dismiss(row.id)} />;
        }
        first = false;
        return (
          <Fragment key={s.key}>
            <Divider inset={0} />
            <StepRow step={s} index={null} group={groups.find((g) => g.purpose === s.purpose)} linked />
          </Fragment>
        );
      })}
    </View>
  );
}

export function NowCard({ detail, shown, onFeedback, canFeedback }: { detail: ScenarioDetailResponse; shown: ScenarioVersionView; onFeedback: () => void; canFeedback: boolean }) {
  const t = useTheme();
  useAmountsHidden();
  const plan = shown.plan!;
  const onLatest = latestOf(detail, shown);
  const live = detail.isDefault && onLatest;
  const phase = plan.phases[plan.currentPhase];
  const groups = phase?.groups ?? [];
  return (
    <>
      {phase ? <Finding text={nowFinding(plan.nowSteps, phase, plan.phases[plan.currentPhase + 1], live)} /> : null}
      {plan.nowSteps.length > 0 ? (
        live ? (
          <LiveSteps steps={plan.nowSteps} groups={groups} />
        ) : (
          <View>
            {plan.nowSteps.map((s, i) => (
              <Fragment key={s.key}>
                {i > 0 ? <Divider inset={0} /> : null}
                <StepRow step={s} index={detail.isDefault ? null : i} group={groups.find((g) => g.purpose === s.purpose)} linked={detail.isDefault} />
              </Fragment>
            ))}
          </View>
        )
      ) : null}
      {detail.isDefault ? (
        <>
          {!onLatest ? <Muted>{OLD_ACTIONS_LINE}</Muted> : null}
          <Button title={OPEN_ACTIONS} size="compact" onPress={() => openPath("/insights", "tab")} />
        </>
      ) : (
        <Text style={[styles.muted, { color: t.contentMuted }]}>
          {!onLatest ? `${OLD_ACTIONS_LINE} ` : ""}
          {WHATIF_ACTIONS_LINE}
          {onLatest && canFeedback ? (
            <>
              {` ${NOT_RIGHT} `}
              <Text style={[weight.semibold, { color: t.brandInk }]} onPress={onFeedback} accessibilityRole="button">
                Update with feedback
              </Text>
            </>
          ) : null}
        </Text>
      )}
    </>
  );
}

// ── 3 Where you are ─────────────────────────────────────────────────────────

/** Labelled totals over a bar, one per line (the web's Figures at phone width). */
function MoneyFigures({ items }: { items: MoneyFigure[] }) {
  const t = useTheme();
  const tone = (f: MoneyFigure) => (f.tone === "negative" ? t.negative : f.tone === "brand" ? t.brandInk : t.content);
  return (
    <View style={styles.moneyList}>
      {items.map((f) => (
        <View key={f.key}>
          <View style={styles.moneyRow}>
            <Text style={[styles.footnote, weight.semibold, styles.flex, { color: t.contentMuted }]}>{f.label}</Text>
            <Text style={[styles.moneyValue, figures, { color: tone(f) }]}>{maskCurrencyInText(f.value)}</Text>
          </View>
          {f.sub ? <Text style={[styles.caption, figures, { color: t.contentMuted }]}>{maskCurrencyInText(f.sub)}</Text> : null}
        </View>
      ))}
    </View>
  );
}

/** The journey's state pill (JourneyParts StatePill), in this section's words. */
function StatusPill({ status }: { status: PlanProgressRow["status"] }) {
  const t = useTheme();
  const quiet = status === "upcoming";
  return (
    <View style={[styles.statusPill, { backgroundColor: quiet ? t.canvasSunken : t.brandSoft }, status === "now" && { borderWidth: 1.5, borderColor: t.brandRing }]}>
      {status === "done" ? <SymbolView name="checkmark" size={icon.xs} weight="bold" tintColor={t.brandInk} accessibilityElementsHidden importantForAccessibility="no" /> : null}
      {status === "now" ? <View style={[styles.statusDot, { backgroundColor: t.brandInk }]} /> : null}
      <Text style={[styles.pillText, { color: quiet ? t.contentMuted : t.brandInk }]}>{PROGRESS_STATUS[status]}</Text>
    </View>
  );
}

function ProgressRowView({ r, phases }: { r: PlanProgressRow; phases: readonly PlanPhaseView[] }) {
  const t = useTheme();
  const now = r.status === "now";
  const body = (
    <>
      <Text style={[styles.rank, { color: t.contentMuted }]}>{r.order}</Text>
      <View style={[styles.flex, styles.goalMain]}>
        <Text style={[styles.goalName, { color: t.content }]}>{maskCurrencyInText(r.title)}</Text>
        <Text style={[styles.caption, figures, { color: t.contentMuted }]}>{maskCurrencyInText(r.evidence)}</Text>
        {r.bar !== null ? (
          <View style={styles.goalTrack}>
            <Track pct={r.bar} color={t.brand} height={5} />
          </View>
        ) : null}
        {r.phase !== null && phases[r.phase - 1] ? <Text style={[styles.caption, { color: t.contentSecondary }]}>{maskCurrencyInText(handledLine(phaseTitle(phases[r.phase - 1]!)))}</Text> : null}
        <View style={styles.meta}>
          <StatusPill status={r.status} />
        </View>
      </View>
      {now ? chevron(t) : null}
    </>
  );
  return now ? (
    <Pressable style={styles.goalRow} accessibilityRole="button" accessibilityLabel={`Step ${r.order}, ${r.title}, ${PROGRESS_STATUS[r.status]}`} onPress={() => openPath(JOURNEY_HREF)}>
      {body}
    </Pressable>
  ) : (
    <View style={styles.goalRow} accessible accessibilityLabel={`Step ${r.order}, ${r.title}, ${PROGRESS_STATUS[r.status]}, ${r.evidence}`}>{body}</View>
  );
}

export function StandCard({ detail, shown }: { detail: ScenarioDetailResponse; shown: ScenarioVersionView }) {
  const t = useTheme();
  const hidden = useAmountsHidden();
  const s = shown.plan!.stand!;
  const progress = shown.plan!.progress ?? [];
  const free = Math.max(0, s.freeCashMonthly);
  const spending = Math.max(0, s.spendingMonthly ?? s.takeHomeMonthly - s.freeCashMonthly);
  const total = s.assets.reduce((a, x) => a + x.value, 0) || 1;
  const ahead = aheadLine(progress);
  return (
    <>
      <Finding text={standFinding(s)} />
      {!latestOf(detail, shown) ? <Muted>{AS_OF_TODAY}</Muted> : null}
      <Text style={[styles.partTitle, { color: t.content }]}>{MONEY_TODAY}</Text>
      {s.takeHomeMonthly > 0 ? (
        <View style={styles.figure}>
          <FigureTitle title={TYPICAL_MONTH} />
          <MoneyFigures items={monthlyFigures(s)} />
          <View style={styles.flow} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {spending > 0 ? (
              <View style={[styles.flowPart, { flexGrow: spending, backgroundColor: t.faintFill }]}>
                <Text style={[styles.flowText, { color: t.contentSecondary }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>Spending</Text>
              </View>
            ) : null}
            {free > 0 ? (
              <View style={[styles.flowPart, { flexGrow: free, backgroundColor: t.brand }]}>
                <Text style={[styles.flowText, { color: t.brandFg }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>Left</Text>
              </View>
            ) : null}
          </View>
        </View>
      ) : null}
      {s.assets.length > 0 ? (
        <View style={styles.figure}>
          <FigureTitle title="What you own and owe" />
          <MoneyFigures items={worthFigures(s)} />
          <Allocation
            label="Net worth by account type"
            hidden={hidden}
            rows={s.assets.map((a, i) => ({ key: a.key, label: a.label, value: a.value, pct: (a.value / total) * 100, chart: i + 1 }))}
          />
          {s.debts.map((d) => (
            <View key={d.key} style={styles.debtRow}>
              <View style={[styles.debtSwatch, { borderColor: t.negative }]} />
              <Text style={[styles.subhead, styles.flex, { color: t.content }]}>{d.label}</Text>
              <Text style={[styles.subhead, weight.bold, figures, { color: t.negative }]}>{maskCurrencyInText(`-${usd(d.value)}`)}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {progress.length > 0 ? (
        <>
          <Text style={[styles.partTitle, { color: t.content }]}>{YOUR_PROGRESS}</Text>
          {ahead ? <Text style={[styles.body, { color: t.contentSecondary }]}>{ahead}</Text> : null}
          <View>
            {progress.map((r, i) => (
              <Fragment key={r.key}>
                {i > 0 ? <Divider inset={0} /> : null}
                <ProgressRowView r={r} phases={shown.plan!.phases} />
              </Fragment>
            ))}
          </View>
        </>
      ) : null}
    </>
  );
}

// ── 4 Goals ─────────────────────────────────────────────────────────────────

const VERDICT_TONE = { on_track: "positive", needs_attention: "caution", at_risk: "negative" } as const;

export function GoalsCard({ detail, shown, onGoTo }: { detail: ScenarioDetailResponse; shown: ScenarioVersionView; onGoTo: (k: PlanSectionKey) => void }) {
  const t = useTheme();
  useAmountsHidden();
  const plan = shown.plan!;
  const goals = plan.goals;
  const groups = plan.phases[plan.currentPhase]?.groups ?? [];
  const r = shown.retirement && !shown.retirement.notComputable ? shown.retirement.readiness : null;
  const now = new Date().toISOString().slice(0, 7);
  const base = detail.baseline?.view.plan ? { name: detail.baseline.label, goals: detail.baseline.view.plan.goals } : null;
  const compareRows = base ? goalCompareRows(goals, base.goals, base.name) : [];
  return (
    <>
      <Finding text={goals.length === 0 ? GOALS_EMPTY : goalsFinding(goals)} />
      {!latestOf(detail, shown) ? <Muted>{AS_OF_TODAY}</Muted> : null}
      {goals.some((g) => g.reachMonth && g.wantedBy) ? (
        <View style={styles.figure}>
          <FigureTitle title="Goal dates" />
          <View style={[styles.well, { backgroundColor: t.canvasSunken }]}>
            <GoalDates goals={goals} now={now} />
          </View>
        </View>
      ) : null}
      {base && compareRows.some((x) => x.now || x.was) ? (
        <View style={styles.figure}>
          <FigureTitle title={`Reach dates against ${base.name}`} />
          <GoalCompare rows={compareRows} name={base.name} />
        </View>
      ) : null}
      <View>
        {goals.map((g, i) => {
          const st = goalStatus(g);
          const group = groups.find((x) => x.purpose === g.key);
          const body = (
            <>
              <Text style={[styles.rank, { color: t.contentMuted }]}>{g.priority}</Text>
              <View style={[styles.flex, styles.goalMain]}>
                <Text style={[styles.goalName, { color: t.content }]}>{maskCurrencyInText(g.name)}</Text>
                <Text style={[styles.caption, figures, { color: t.contentMuted }]}>{maskCurrencyInText(g.wantedBy ? `${usd(g.target)} by ${monthLabel(g.wantedBy)}` : usd(g.target))}</Text>
                <View style={styles.goalTrack}>
                  <Track pct={g.target > 0 ? (g.saved / g.target) * 100 : 0} color={t.viz[(g.priority - 1) % t.viz.length]!} height={5} />
                </View>
                {g.why ? <Text style={[styles.caption, { color: t.contentSecondary }]}>{maskCurrencyInText(g.why)}</Text> : null}
                <View style={styles.meta}>
                  {g.kind === "new-goal" ? <Pill label="New" tone="brand" /> : null}
                  <Pill label={st.text} tone={st.tone} />
                  {g.kind === "new-goal" && group ? <TextLink title={SAVE_AS_GOAL} onPress={() => openPath(groupHref(group))} /> : null}
                </View>
              </View>
              {g.kind === "goal" ? chevron(t) : null}
            </>
          );
          return (
            <Fragment key={g.key}>
              {i > 0 ? <Divider inset={0} /> : null}
              {g.kind === "goal" ? (
                <Pressable style={styles.goalRow} accessibilityRole="button" onPress={() => openPath(`/plans/savings/${g.key.slice("goal:".length)}`)}>
                  {body}
                </Pressable>
              ) : (
                <View style={styles.goalRow}>{body}</View>
              )}
            </Fragment>
          );
        })}
        {r ? (
          <>
            {goals.length > 0 ? <Divider inset={0} /> : null}
            <Pressable style={styles.goalRow} accessibilityRole="button" onPress={() => onGoTo("readiness")}>
              <Text style={[styles.rank, { color: t.contentMuted }]}>{goals.length + 1}</Text>
              <View style={[styles.flex, styles.goalMain]}>
                <Text style={[styles.goalName, { color: t.content }]}>{`Retire at ${r.retirementAge}`}</Text>
                <Text style={[styles.caption, { color: t.contentMuted }]}>{`Money lasts to ${lastsToLabel(shown.headline.cautiousLastsToAge, r.planThroughAge)}`}</Text>
                <View style={styles.meta}>
                  <Pill label={`${r.successRate}% ${VERDICT_LABEL[r.verdict]}`} tone={VERDICT_TONE[r.verdict]} />
                </View>
              </View>
              {chevron(t)}
            </Pressable>
          </>
        ) : null}
      </View>
      <Button title="Add goal" variant="secondary" size="compact" icon="plus" iconLeading onPress={() => openPath("/goals/new")} />
    </>
  );
}

// ── 5 The plan, phase by phase ──────────────────────────────────────────────

/** One funded purpose (the web's PurposeRow): swatch, step, title, reason, amount. Opens in place to its accounts and the page it is done on. */
function PurposeRow({ g, color, open, onToggle }: { g: ScenarioGroup; color: string; open: boolean; onToggle: () => void }) {
  const t = useTheme();
  const why = g.allocations[0]?.why ?? "";
  const label = groupTag(g);
  const stacked = useStackedRows();
  const amount = <Text style={[styles.subhead, weight.bold, figures, { color: t.content }]}>{maskCurrencyInText(usd(g.totalMonthly))}</Text>;
  return (
    <View>
      <Pressable
        onPress={() => {
          Haptics.selectionAsync();
          onToggle();
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${label ? `${label}, ` : ""}${g.title}, ${maskCurrencyInText(usd(g.totalMonthly))} a month`}
        style={({ pressed }) => [styles.purpose, pressed && { backgroundColor: t.canvasSunken }]}
      >
        {stacked ? null : <View style={[styles.swatch, styles.swatchTop, { marginTop: label ? 20 : 4, backgroundColor: color }]} />}
        <View style={styles.flex}>
          {/* Large text: the swatch sits inline before the step label, so the row still ties to its bar segment. */}
          <View style={styles.labelRow}>
            {stacked ? <View style={[styles.swatch, { backgroundColor: color }]} /> : null}
            {label ? <Text style={[styles.caption, weight.semibold, { color: t.contentMuted }]}>{label}</Text> : null}
          </View>
          {/* Under the phase's own title, so it reads as a detail of it, not a second heading. */}
          <Text style={[styles.subhead, weight.semibold, { color: t.contentSecondary }]}>{maskCurrencyInText(g.title)}</Text>
          {why ? <Text style={[styles.caption, { color: t.contentMuted }]} >{maskCurrencyInText(open ? why : shortReason(why, 60))}</Text> : null}
          {stacked ? amount : null}
        </View>
        {stacked ? null : amount}
        <SymbolView name={open ? "chevron.up" : "chevron.down"} size={icon.xs} tintColor={t.contentFaint} />
      </Pressable>
      {open ? (
        <View style={styles.purposeBody}>
          {g.allocations.map((a, k) => (
            <View key={k} style={styles.account}>
              <Text style={[styles.subhead, weight.semibold, styles.flex, { color: t.content }]}>{maskCurrencyInText(a.account)}</Text>
              <Text style={[styles.subhead, weight.semibold, figures, { color: t.content }]}>{maskCurrencyInText(usd(a.amountMonthly))}</Text>
            </View>
          ))}
          <TextLink title={drillLabel(g)} onPress={() => openPath(groupHref(g))} />
        </View>
      ) : null}
    </View>
  );
}

/** A phase's marker on the timeline (the web's PhaseMarker): the current one filled, a past one muted with a check, a later one hollow. */
function PhaseMarker({ n, state }: { n: number; state: "past" | "now" | "next" }) {
  const t = useTheme();
  const fill = state === "now" ? { backgroundColor: t.brand } : state === "past" ? { backgroundColor: t.canvasSunken } : { backgroundColor: t.panel, borderWidth: 1.5, borderColor: t.lineStrong };
  return (
    <View style={[styles.marker, fill]}>
      {state === "past" ? (
        <SymbolView name="checkmark" size={icon.xs} tintColor={t.contentMuted} weight="bold" />
      ) : (
        <Text style={[styles.numText, { color: state === "now" ? t.brandFg : t.contentSecondary }]}>{n}</Text>
      )}
    </View>
  );
}

/** A phase that funds one thing (the web's OnePurpose): the row already says its amount and where it goes, so its reason, accounts and link show directly. */
function OnePurpose({ g, focus, labelled }: { g: ScenarioGroup; focus: string | null; labelled: boolean }) {
  const t = useTheme();
  const why = g.allocations[0]?.why ?? "";
  return (
    <View style={styles.onePurpose}>
      {why && !(focus && repeatsFocus(why, focus)) ? <Text style={[styles.subhead, { color: t.contentSecondary }]}>{maskCurrencyInText(why)}</Text> : null}
      {g.allocations.length > 1
        ? g.allocations.map((a, k) => (
            <View key={k} style={styles.account}>
              <Text style={[styles.subhead, weight.semibold, styles.flex, { color: t.content }]}>{maskCurrencyInText(a.account)}</Text>
              <Text style={[styles.subhead, weight.semibold, figures, { color: t.content }]}>{maskCurrencyInText(usd(a.amountMonthly))}</Text>
            </View>
          ))
        : null}
      {focus ? <WhyOrder focus={focus} labelled={labelled} /> : null}
      <TextLink title={drillLabel(g)} onPress={() => openPath(groupHref(g))} />
    </View>
  );
}

/** "Why this order: …", the phase's reason for its place in the plan (the web's WhyOrder). */
function WhyOrder({ focus, labelled }: { focus: string; labelled: boolean }) {
  const t = useTheme();
  return (
    <Text style={[styles.subhead, { color: t.contentSecondary }]}>
      {/* "Order" only means something with more than one phase. With one, the reason still explains the split. */}
      {labelled ? <Text style={[weight.semibold, { color: t.content }]}>Why this order: </Text> : null}
      {maskCurrencyInText(focus)}
    </Text>
  );
}

/** An open phase (the web's PhaseBody): its split when it funds two things or more, the purposes, why this order and the steps it creates. */
function PhaseBody({ p, current, many, colorOf, live, steps, onGoTo }: {
  p: PlanPhaseView;
  current: boolean;
  many: boolean;
  colorOf: (purpose: string, k: number) => number;
  live: boolean;
  steps: number;
  onGoTo: (k: PlanSectionKey) => void;
}) {
  const t = useTheme();
  const hidden = useAmountsHidden();
  const [openRow, setOpenRow] = useState<string | null>(null);
  const total = p.groups.reduce((a, g) => a + g.totalMonthly, 0) || 1;
  const unassigned = p.freeCash - p.allocatedMonthly;
  const funded = p.groups.filter((g) => g.totalMonthly > 0);
  const split = funded.length > 1;
  // With one phase and two purposes or more, a purpose reason that already says it keeps the phase's reason out.
  const focus = p.focus && (many || !split || !funded.some((g) => repeatsFocus(g.allocations[0]?.why ?? "", p.focus))) ? p.focus : null;
  return (
    <View style={styles.phaseBody}>
      {split ? (
        // Lines up with the purpose rows' swatches below it.
        <View style={[styles.indent, styles.purposeList]}>
          <Allocation
            label="This phase's monthly split"
            hidden={hidden}
            legend={false}
            selected={openRow}
            rows={p.groups.map((g, k) => ({ key: g.purpose, label: g.title, value: g.totalMonthly, pct: (g.totalMonthly / total) * 100, chart: colorOf(g.purpose, k) }))}
          />
          {unassigned > 0 ? <Muted>{maskCurrencyInText(`Not assigned: ${monthlyLine(unassigned)}`)}</Muted> : null}
        </View>
      ) : null}
      {split ? (
        // The rows take a little more width than the rest of the body, where their titles and amounts are squeezed.
        <View style={styles.purposeList}>
          {p.groups.map((g, k) => (
            <Fragment key={g.purpose}>
              {k > 0 ? <Divider inset={0} /> : null}
              <PurposeRow g={g} color={t.viz[colorOf(g.purpose, k) % t.viz.length]!} open={openRow === g.purpose} onToggle={() => setOpenRow(openRow === g.purpose ? null : g.purpose)} />
            </Fragment>
          ))}
        </View>
      ) : null}
      {split && focus ? <View style={styles.indent}><WhyOrder focus={focus} labelled={many} /></View> : null}
      {!split && funded[0] ? <View style={styles.indent}><OnePurpose g={funded[0]} focus={focus} labelled={many} /></View> : null}
      {/* Nothing funded: the phase's reason is all there is to say, and it says why. */}
      {funded.length === 0 && p.focus ? <View style={styles.indent}><Text style={[styles.subhead, { color: t.contentSecondary }]}>{maskCurrencyInText(p.focus)}</Text></View> : null}
      {current && steps > 0 ? <View style={styles.indent}><TextLink title={seeStepsLine(steps, live)} onPress={() => onGoTo("now")} /></View> : null}
    </View>
  );
}

/**
 * Section 5 (the web's PhasesSection): the plan as one timeline, a row per
 * phase in date order. Each row says when, what it is and where the money
 * goes, and the line to the next row says what ends it. A row opens in place
 * (one at a time, the current one at first). At the largest text sizes the
 * monthly total stacks under the title.
 */
export function PhaseCard({ detail, shown, onGoTo, onFeedback, canFeedback }: {
  detail: ScenarioDetailResponse;
  shown: ScenarioVersionView;
  onGoTo: (k: PlanSectionKey) => void;
  onFeedback: () => void;
  canFeedback: boolean;
}) {
  const t = useTheme();
  useAmountsHidden();
  const stacked = useStackedRows();
  const plan = shown.plan!;
  const [open, setOpen] = useState<number | null>(plan.currentPhase);
  if (plan.phases.length === 0) {
    return (
      <>
        <Text style={[styles.subhead, { color: t.contentSecondary }]}>{NO_MONTHLY}</Text>
        {!detail.isDefault && canFeedback ? <Button title="Update with feedback" variant="secondary" size="compact" onPress={onFeedback} /> : null}
      </>
    );
  }
  const live = detail.isDefault && latestOf(detail, shown);
  const order = purposeColors(plan.phases);
  const colorOf = (purpose: string, k: number) => (order.get(purpose) ?? k + 1) - 1;
  const last = plan.phases.length - 1;
  const base = detail.baseline?.view.plan;
  const timeline = base && base.phases.length > 0
    ? phaseTimeline([
        { label: "This plan", phases: plan.phases, current: plan.currentPhase },
        { label: detail.baseline!.label, phases: base.phases, current: base.currentPhase },
      ])
    : null;
  return (
    <View>
      {timeline ? (
        <View style={styles.figure}>
          <FigureTitle title={`Phases against ${detail.baseline!.label}`} />
          <PhaseTimeline rows={timeline.rows} ticks={timeline.ticks} />
        </View>
      ) : null}
      {plan.phases.map((p, i) => {
        const isOpen = open === i;
        const state = i < plan.currentPhase ? "past" : i === plan.currentPhase ? "now" : "next";
        const span = phaseSpanLine(p, i, plan.currentPhase);
        const money = phaseMoneyLine({ title: phaseTitle(p), endsWhen: p.endsWhen, groups: p.groups });
        // With one purpose the line already says the total.
        const totalLine = p.groups.filter((g) => g.totalMonthly > 0).length > 1 ? monthlyLine(p.allocatedMonthly) : null;
        const ends = phaseEndsText(p, state === "past");
        const total = totalLine ? <Text style={[styles.subhead, weight.bold, figures, { color: t.content }]}>{maskCurrencyInText(totalLine)}</Text> : null;
        return (
          <View key={p.key}>
            {i < last ? <View style={[styles.rail, { backgroundColor: t.lineStrong }]} /> : null}
            <Pressable
              onPress={() => {
                Haptics.selectionAsync();
                setOpen(isOpen ? null : i);
              }}
              accessibilityRole="button"
              accessibilityState={{ expanded: isOpen }}
              accessibilityLabel={maskCurrencyInText([state === "past" ? "Done" : null, span, phaseTitle(p), money, totalLine].filter(Boolean).join(". "))}
              style={({ pressed }) => [styles.phaseRow, pressed && { backgroundColor: t.canvasSunken }]}
            >
              <PhaseMarker n={i + 1} state={state} />
              <View style={[styles.flex, styles.phaseMain]}>
                <Text style={[styles.caption, figures, state === "now" ? [weight.semibold, { color: t.brandInk }] : { color: t.contentMuted }]}>{span}</Text>
                <Text style={[styles.goalName, { color: state === "past" ? t.contentSecondary : t.content }]}>{maskCurrencyInText(phaseTitle(p))}</Text>
                {money ? <Text style={[styles.footnote, figures, { color: t.contentSecondary }]}>{maskCurrencyInText(money)}</Text> : null}
                {stacked ? total : null}
              </View>
              <View style={styles.phaseEnd}>
                {stacked ? null : total}
                <SymbolView name={isOpen ? "chevron.up" : "chevron.down"} size={icon.xs} tintColor={t.contentFaint} />
              </View>
            </Pressable>
            {isOpen ? <PhaseBody p={p} current={state === "now"} many={plan.phases.length > 1} colorOf={colorOf} live={live} steps={plan.nowSteps.length} onGoTo={onGoTo} /> : null}
            {ends ? <Text style={[styles.footnote, styles.phaseEnds, { color: t.contentMuted }]}>{maskCurrencyInText(ends)}</Text> : null}
          </View>
        );
      })}
    </View>
  );
}

// ── 7 Deep dives ────────────────────────────────────────────────────────────

function Recommendation({ r }: { r: PlanDive["recommendations"][number] }) {
  const t = useTheme();
  return (
    <View style={[styles.rec, { backgroundColor: t.brandSofter, borderLeftColor: t.brand }]}>
      <Text style={[styles.subhead, weight.bold, { color: t.content }]}>{maskCurrencyInText(r.title)}</Text>
      <Text style={[styles.footnote, { color: t.contentSecondary }]}>{maskCurrencyInText(r.detail)}</Text>
      {r.quantifiedImpact ? <Text style={[styles.footnote, weight.semibold, { color: t.content }]}>{maskCurrencyInText(r.quantifiedImpact)}</Text> : null}
    </View>
  );
}

function Dive({ d, number, scenarioTitle }: { d: PlanDive; number: string; scenarioTitle: string }) {
  const t = useTheme();
  const [more, setMore] = useState(false);
  const title = diveTitle(d);
  return (
    <View style={styles.dive}>
      <Text style={[styles.diveTitle, { color: t.content }]} accessibilityRole="header">
        <Text style={[styles.subhead, figures, { color: t.contentMuted }]}>{`${number}  `}</Text>
        {title}
      </Text>
      {d.analysis ? <Text style={[styles.body, { color: t.content }]}>{maskCurrencyInText(d.analysis)}</Text> : null}
      {d.recommendations.slice(0, 1).map((r, i) => <Recommendation key={i} r={r} />)}
      {d.recommendations.length > 1 || d.ideas.length > 0 ? (
        <>
          <TextLink title={more ? "Less" : "More"} muted onPress={() => setMore((v) => !v)} />
          {more ? d.recommendations.slice(1).map((r, i) => <Recommendation key={i} r={r} />) : null}
          {more
            ? d.ideas.map((x, i) => (
                <Text key={`i${i}`} style={[styles.footnote, { color: t.contentSecondary }]}>
                  <Text style={[weight.semibold, { color: t.content }]}>{maskCurrencyInText(x.title)}</Text>
                  {` ${maskCurrencyInText(x.detail)}`}
                </Text>
              ))
            : null}
        </>
      ) : null}
      <TextLink title="Ask about this" onPress={() => openChat(`Tell me more about ${title} in ${scenarioTitle}.`, scenarioTitle)} />
    </View>
  );
}

export function DivesCard({ detail, shown, number }: { detail: ScenarioDetailResponse; shown: ScenarioVersionView; number: number }) {
  useAmountsHidden();
  const dives = shown.plan!.dives;
  return (
    <>
      {dives.length > 1 ? <Finding text={`${dives.length} topics your numbers raise.`} /> : null}
      {dives.map((d, j) => (
        <Fragment key={d.kind}>
          {j > 0 ? <Divider inset={0} /> : null}
          <Dive d={d} number={`${number}.${j + 1}`} scenarioTitle={detail.title} />
        </Fragment>
      ))}
    </>
  );
}

// ── 8 Risks ─────────────────────────────────────────────────────────────────

export function RisksCard({ shown, onGoTo }: { shown: ScenarioVersionView; onGoTo: (k: PlanSectionKey) => void }) {
  const t = useTheme();
  useAmountsHidden();
  const risks = shown.plan!.risks;
  return (
    <>
      <Finding text={risksFinding(risks)} />
      {risks.map((r, i) => (
        <Fragment key={r.key}>
          {i > 0 ? <Divider inset={0} /> : null}
          <View style={styles.risk}>
            <View style={[styles.riskDot, { backgroundColor: r.covered === null ? t.contentFaint : r.covered ? t.positive : r.severity === "negative" ? t.negative : t.caution }]} />
            <View style={[styles.flex, styles.goalMain]}>
              <Text style={[styles.subhead, weight.bold, { color: t.content }]}>{maskCurrencyInText(r.title)}</Text>
              <View style={styles.meta}>{r.covered === null ? <Pill label="To watch" tone="neutral" /> : r.covered ? <Pill label="Covered" tone="positive" /> : <Pill label="Not covered" tone="caution" outline />}</View>
              <Text style={[styles.footnote, { color: t.contentSecondary }]}>{maskCurrencyInText(r.detail)}</Text>
              {r.link ? (
                <TextLink
                  title={r.link.label}
                  onPress={() => (r.link!.href ? openPath(r.link!.href) : r.link!.section ? onGoTo(r.link!.section) : undefined)}
                />
              ) : null}
            </View>
          </View>
        </Fragment>
      ))}
    </>
  );
}

// ── 9 Assumptions ───────────────────────────────────────────────────────────

/** An Assumptions line, with what the agent's plan adds (7g): a suggestion it used, or an observation it noted. */
type AssumptionLine = PlanAssumption & { guess?: PlanGuess; note?: true };

export function AssumptionsCard({ shown }: { shown: ScenarioVersionView }) {
  const t = useTheme();
  useAmountsHidden();
  return (
    <>
      {(shown.plan!.assumptions as AssumptionLine[]).map((a, i) => (
        <Fragment key={a.key}>
          {i > 0 ? <Divider inset={0} /> : null}
          {a.guess ? (
            <GuessLine line={{ ...a, guess: a.guess }} onOpen={openPath} />
          ) : a.note ? (
            <NoteLine label={a.label} value={a.value} />
          ) : (
            <View style={styles.assume}>
              <View style={styles.flex}>
                <Text style={[styles.caption, { color: t.contentMuted }]}>{a.label}</Text>
                <Text style={[styles.subhead, weight.bold, figures, { color: t.content }]}>{maskCurrencyInText(a.value)}</Text>
                {a.info ? <Text style={[styles.caption, { color: t.contentMuted }]}>{a.info}</Text> : null}
              </View>
              {a.href ? <TextLink title="Change" onPress={() => openPath(a.href!)} /> : null}
            </View>
          )}
        </Fragment>
      ))}
    </>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    flex: { flex: 1, minWidth: 0 },
    finding: { ...type.body },
    lede: { ...type.callout },
    position: { ...type.subhead, ...weight.semibold },
    muted: { ...type.footnote },
    body: { ...type.subhead },
    subhead: { ...type.subhead },
    footnote: { ...type.footnote },
    caption: { ...type.caption },
    figure: { gap: 8 },
    figureTitle: { ...type.footnote, ...weight.semibold },
    well: { borderRadius: radius.md, padding: 12, gap: 6 },
    takeaway: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
    token: { width: 72, gap: 4 },
    tokenText: { ...type.headline, ...figures },
    pill: { alignSelf: "flex-start", borderRadius: radius.pill, paddingHorizontal: 9, paddingVertical: 4 },
    pillText: { ...type.caption, ...weight.semibold },
    stepHead: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
    stepTitle: { ...type.subhead, ...weight.semibold },
    stepBody: { paddingLeft: 34, paddingBottom: 12, gap: 6 },
    stepBodyFlush: { paddingLeft: 0 },
    num: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
    numText: { ...type.caption, ...weight.bold, ...figures },
    meta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 4 },
    amountPill: { borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
    amountText: { ...type.caption, ...weight.bold, ...figures },
    flow: { flexDirection: "row", gap: 2, height: 36, borderRadius: radius.sm, overflow: "hidden" },
    flowPart: { flexBasis: 0, justifyContent: "center", paddingHorizontal: 10 },
    flowText: { ...type.footnote, ...weight.bold, ...figures },
    flowLabels: { flexDirection: "row", gap: 8 },
    partTitle: { ...type.headline, marginTop: 8 },
    moneyList: { gap: 8 },
    moneyRow: { flexDirection: "row", alignItems: "baseline", gap: 12 },
    moneyValue: { ...type.headline },
    statusPill: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", borderRadius: radius.pill, paddingHorizontal: 9, paddingVertical: 4 },
    statusDot: { width: 6, height: 6, borderRadius: 3 },
    debtRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4 },
    debtSwatch: { width: 11, height: 11, borderRadius: 3, borderWidth: 1.5, borderStyle: "dashed" },
    goalRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
    goalMain: { gap: 3 },
    goalName: { ...type.headline },
    goalTrack: { maxWidth: 240, marginTop: 2 },
    rank: { ...type.footnote, ...weight.bold, ...figures, minWidth: 18 },
    purpose: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
    swatch: { width: 12, height: 12, borderRadius: 4 },
    labelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    purposeBody: { paddingLeft: 24, paddingBottom: 12, gap: 8 },
    onePurpose: { gap: 8 },
    account: { flexDirection: "row", gap: 12 },
    marker: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
    rail: { position: "absolute", left: 13.25, top: 44, bottom: -8, width: 1.5, borderRadius: 1 },
    phaseRow: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 12, minHeight: 44 },
    phaseEnd: { flexDirection: "row", alignItems: "center", gap: 12, alignSelf: "center" },
    phaseMain: { gap: 2 },
    phaseBody: { paddingBottom: 12, gap: 10 },
    indent: { paddingLeft: 40, gap: 10 },
    purposeList: { paddingLeft: 30 },
    swatchTop: { alignSelf: "flex-start" },
    phaseEnds: { paddingLeft: 40, paddingBottom: 12 },
    dive: { gap: 8, paddingVertical: 4 },
    diveTitle: { ...type.headline },
    rec: { borderLeftWidth: 3, borderRadius: radius.sm, paddingHorizontal: 12, paddingVertical: 10, gap: 3 },
    risk: { flexDirection: "row", gap: 12, paddingVertical: 10 },
    riskDot: { width: 8, height: 8, borderRadius: 4, marginTop: 7 },
    assume: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
  }),
);
