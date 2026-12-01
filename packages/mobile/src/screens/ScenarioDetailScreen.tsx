import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DefaultWaiting, ScenarioCompareKey, ScenarioDetailResponse, ScenarioVersionView } from "@web/lib/api";
import {
  compareWaitTip,
  DEFAULT_SCENARIO_TITLE,
  LEGACY_LINE,
  NOT_FOUND,
  PROJECTIONS_DISCLAIMER,
  VERSION_MISSING,
  WAITING_COPY,
  stepsCount,
  askPrompt,
  oldVersionLine,
  pickerLabel,
  planSections,
  readyToast,
  scenarioHref,
  scenarioQuote,
  shortDate,
  waitingAction,
  writeFailedLine,
  writingAlert,
  type PlanSectionEntry,
} from "@web/lib/scenarios";
import type { PlanSectionKey } from "@web/lib/api";
import { router, Stack, useFocusEffect, useIsFocused } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActionSheetIOS, StyleSheet, Text, View } from "react-native";
import { scenariosApi } from "@/api/scenarios";
import { useAuth } from "@/auth/AuthProvider";
import { useTheme as useDesign } from "@/design";
import {
  AssumptionsCard, DivesCard, GoalsCard, NowCard, PhaseCard, RisksCard, StandCard, SummaryCard,
} from "@/components/scenarios/PlanSections";
import { RetirementSection } from "@/components/scenarios/RetirementSection";
import { SectionTitle } from "@/components/scenarios/SectionTitle";
import { confirmDelete, promptRename } from "@/components/scenarios/manage";
import { openChat } from "@/lib/chat";
import { maskCurrencyInText, useAmountsHidden } from "@/lib/hide-amounts";
import { openPath } from "@/lib/navigation";
import { webFallbackHref } from "@/lib/routes";
import { contentsOptions, detailActions, limitBanner, loadFailure, retryOutcome } from "@/lib/scenarios";
import { openScenarioVersions, openScenarioWrite, takePickedVersion } from "@/lib/scenario-sheets";
import { useOwnTab } from "@/shell/tab-context";
import { space, themedStyles, type, useTheme, weight } from "@/theme";
import { Banner } from "@/ui/Banner";
import { Button } from "@/ui/Button";
import { Card, CardHeader, CardSkeleton } from "@/ui/Card";
import { Divider, NavRow, Segmented } from "@/ui/Form";
import { BAR_SIDE, ScreenScroll } from "@/ui/ScreenScroll";
import { Skeleton } from "@/ui/Skeleton";
import { EmptyState, ErrorState } from "@/ui/State";
import { showToast } from "@/ui/Toast";

/**
 * One financial scenario at one version (/scenarios/:id, ?v=N for an older
 * one), the Default included (scenario-detail.tsx on the web): the scenario,
 * its version and source, then the plan document's numbered sections, each in
 * one card, with a Contents menu in the header that scrolls to a section.
 * Which actions show is all that differs (detailActions).
 */
export default function ScenarioDetailScreen({ id, version }: { id: string; version?: number }) {
  const t = useTheme();
  const d0 = useDesign();
  useAmountsHidden(); // every figure is masked through maskCurrencyInText
  const { user, tenant } = useAuth();
  const isDemo = !!user?.isDemo;
  const qc = useQueryClient();
  // Polls only while on screen: a write landing (5 s), or a Default not written yet (10 s).
  const focused = useIsFocused();
  // Compare with (slice 7e): undefined until picked, so the server's first choice is on.
  const [compare, setCompare] = useState<ScenarioCompareKey | undefined>(undefined);
  useEffect(() => setCompare(undefined), [id, version]);
  const q = useQuery({
    queryKey: ["scenario", id, version ?? "latest", compare ?? "first"],
    queryFn: () => scenariosApi.detail(id, version, compare),
    // Another version of this scenario stays on screen while the next loads (the route keys the screen by id).
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      if (!focused) return false;
      const data = query.state.data;
      if (data?.writing) return 5_000;
      if (id === "default" && (!data ? query.state.status === "error" : !data.shown && !data.failed)) return 10_000;
      return false;
    },
  });
  const d = q.data;
  const failure = q.isError && !d ? loadFailure(q.error, id) : null;
  // A 404 on the Default: no Default yet, said as the list says it.
  const list = useQuery({ queryKey: ["scenarios"], queryFn: scenariosApi.list, enabled: failure === "check-default" });
  const defaultWaiting = failure === "check-default" && list.data && list.data.default.status !== "ready" ? list.data.default.status : null;
  const [pulling, setPulling] = useState(false);
  const [retryNotice, setRetryNotice] = useState<"limit" | { tone: "caution" | "negative"; title: string } | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Where each section sits in the scroll content, for the Contents menu.
  const sectionY = useRef<Partial<Record<PlanSectionKey, number>>>({});
  const [revealY, setRevealY] = useState<{ y: number } | null>(null);
  const onPull = async () => {
    setPulling(true);
    try {
      await q.refetch();
    } finally {
      setPulling(false);
    }
  };

  // A version picked in the versions sheet: show it here (one detail screen in the stack).
  useFocusEffect(
    useCallback(() => {
      const p = takePickedVersion(id);
      if (p) router.setParams({ v: p.version ? String(p.version) : undefined });
    }, [id]),
  );

  // A version that was writing has landed: say so once. A failed one says so in its banner.
  const lastWriting = useRef<number | null>(null);
  useEffect(() => {
    if (!d || q.isPlaceholderData) return;
    const was = lastWriting.current;
    lastWriting.current = d.writing?.version ?? null;
    if (was === null || d.writing) return;
    void qc.invalidateQueries({ queryKey: ["scenarios"] });
    if (d.versions.find((x) => x.version === was)?.status === "ready") {
      // On an older version, View brings the new one up. On the latest it is already here.
      showToast({ tone: "positive", title: readyToast(was), action: version ? { label: "View", onPress: () => router.setParams({ v: undefined }) } : undefined });
    }
  }, [d, q.isPlaceholderData, qc, version]);

  if (q.isPending || (failure === "check-default" && list.isPending)) {
    return (
      <ScreenScroll title="" header={<Skeleton width="65%" height={30} style={styles.titleSkeleton} />}>
        <CardSkeleton lines={2} />
        <CardSkeleton lines={5} />
        <CardSkeleton lines={4} />
        <CardSkeleton lines={3} />
      </ScreenScroll>
    );
  }
  if (failure) {
    const back = () => (router.canGoBack() ? router.back() : openPath("/scenarios", "tab"));
    return (
      <>
        <Stack.Screen options={{ title: "", headerTransparent: false, headerBackground: undefined, headerTitle: undefined }} />
        {failure === "missing-version" ? (
          <EmptyState gutter icon="list.bullet.clipboard" art={false} title={VERSION_MISSING} action={{ title: "See the latest version", onPress: () => router.setParams({ v: undefined }) }} />
        ) : defaultWaiting ? (
          <DefaultWaitingState status={defaultWaiting} gutter />
        ) : failure === "not-found" || failure === "check-default" ? (
          <EmptyState gutter icon="list.bullet.clipboard" art={false} title={NOT_FOUND.title} body={NOT_FOUND.body} action={{ title: NOT_FOUND.action, onPress: back }} />
        ) : (
          <ErrorState title="We couldn't load this scenario" error={q.error} onRetry={() => void q.refetch()} />
        )}
      </>
    );
  }

  const detail = d!;
  const shown = detail.shown;
  const latest = detail.versions.find((x) => x.status === "ready")?.version ?? 0;
  const writing = detail.writing?.version ?? null;
  const viewingOld = !!shown && shown.version !== latest;
  const actions = detailActions({ isDefault: detail.isDefault, isDemo, viewingOld, writing: writing !== null });
  const text = scenarioQuote(detail.title, detail.scenario);
  const title = detail.isDefault ? DEFAULT_SCENARIO_TITLE : detail.title;

  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    setRetryNotice(null);
    try {
      await scenariosApi.retry(detail.id);
    } catch (e) {
      setRetryNotice(retryOutcome(e));
    } finally {
      setRetrying(false);
    }
    void q.refetch();
    void qc.invalidateQueries({ queryKey: ["scenarios"] });
  };
  const remove = () => confirmDelete({ id: detail.id, title: detail.title, versions: detail.versions.filter((x) => x.status === "ready").length }, qc, () => router.back());
  const more = () => {
    const options = [...actions.more, "Cancel"];
    const del = actions.more.indexOf("Delete");
    ActionSheetIOS.showActionSheetWithOptions({ options, cancelButtonIndex: options.length - 1, destructiveButtonIndex: del >= 0 ? del : undefined }, (i) => {
      const a = actions.more[i];
      if (a === "Rename") promptRename(detail, qc);
      if (a === "Delete") remove();
    });
  };
  const sections = shown ? planSections(shown, detail.isDefault) : [];
  const goTo = (k: PlanSectionKey) => {
    const y = sectionY.current[k];
    if (y != null) setRevealY({ y });
  };
  const contents = () => {
    const { options, cancelButtonIndex } = contentsOptions(sections);
    ActionSheetIOS.showActionSheetWithOptions({ options, cancelButtonIndex, title: "Contents" }, (i) => {
      const s = sections[i];
      if (s) goTo(s.key);
    });
  };
  const fork = (v: number) => openScenarioWrite("fork", detail.id, v, title);
  const ask = () => openChat(askPrompt({ isDefault: detail.isDefault, version: shown?.version ?? latest, title: detail.title }), detail.title);
  const assistant = d0.mascot?.name ?? "Lasagna";

  return (
    <>
      {/* The chrome contract: the page's main verb, and Rename and Delete under More when there are any. */}
      {(actions.toolbar && shown) || actions.more.length > 0 || sections.length > 0 ? (
        <Stack.Toolbar placement="right">
          {sections.length > 0 ? <Stack.Toolbar.Button icon="list.bullet" accessibilityLabel="Contents" onPress={contents} /> : null}
          {actions.toolbar && shown ? (
            <Stack.Toolbar.Button accessibilityLabel="Fork scenario" onPress={() => fork(shown.version)}>
              Fork
            </Stack.Toolbar.Button>
          ) : null}
          {actions.more.length > 0 ? <Stack.Toolbar.Button icon="ellipsis.circle" accessibilityLabel="More" onPress={more} /> : null}
        </Stack.Toolbar>
      ) : null}

      <ScreenScroll
        title={maskCurrencyInText(title)}
        barSide={[actions.toolbar && shown, actions.more.length > 0, sections.length > 0].filter(Boolean).length > 1 ? BAR_SIDE.pair : BAR_SIDE.one}
        revealY={revealY}
        refreshing={pulling}
        onRefresh={() => void onPull()}
      >
        {text ? (
          <Card>
            <Text style={[styles.quote, { color: t.contentSecondary }]}>{maskCurrencyInText(text)}</Text>
          </Card>
        ) : null}

        <Notices
          detail={detail}
          shown={shown}
          latest={latest}
          writing={writing}
          viewingOld={viewingOld}
          retryNotice={retryNotice}
          canWrite={!isDemo}
          retrying={retrying}
          onRetry={() => void retry()}
        />
        {viewingOld && shown && actions.banner?.includes("Fork this version") ? (
          <Button title="Fork this version" variant="secondary" onPress={() => fork(shown.version)} />
        ) : null}

        <Meta
          detail={detail}
          shown={shown}
          latest={latest}
          writing={writing}
          onVersions={() => openScenarioVersions(id, shown?.version ?? latest)}
          onActions={() => goTo("now")}
        />

        {shown && detail.compare && detail.compare.options.length > 0 && !shown.legacyHtml ? (
          <Card style={styles.gap}>
            <Text style={[styles.compareLabel, { color: t.contentMuted }]}>Compare with</Text>
            <Segmented
              accessibilityLabel="Compare with"
              value={detail.compare.selected}
              options={detail.compare.options.map((o) => ({ value: o.key, label: o.label }))}
              onChange={setCompare}
              disabled={writing !== null}
            />
            {writing !== null ? <Text style={[styles.compareLabel, { color: t.contentMuted }]}>{compareWaitTip(writing)}</Text> : null}
          </Card>
        ) : null}

        {actions.primary ? <Button title={actions.primary} onPress={() => openScenarioWrite("feedback", detail.id)} /> : null}
        {shown ? <Button title={`Ask ${assistant}`} variant="secondary" icon="bubble.left" iconLeading onPress={ask} /> : null}

        {shown ? (
          <VersionContent
            detail={detail}
            shown={shown}
            sections={sections}
            onLayoutSection={(k, y) => { sectionY.current[k] = y; }}
            onGoTo={goTo}
            onFeedback={() => openScenarioWrite("feedback", detail.id)}
            canFeedback={!isDemo && writing === null}
          />
        ) : writing !== null ? (
          <>
            <CardSkeleton lines={5} />
            <CardSkeleton lines={4} />
            <CardSkeleton lines={3} />
          </>
        ) : detail.failed ? (
          <EmptyState
            compact
            title={writeFailedLine(detail.failed.version, null)}
            action={isDemo ? undefined : { title: "Try again", onPress: () => void retry(), loading: retrying }}
            secondary={isDemo ? undefined : { title: "Delete", onPress: remove }}
          />
        ) : detail.isDefault ? (
          // Nothing written and nothing writing: the Default is on its way (the page checks again every 10 s).
          <Card>
            <DefaultWaitingState status="pending" />
          </Card>
        ) : (
          // A scenario with no version at all (an old report that could not be read): say so, and let it go.
          <EmptyState compact title={writeFailedLine(1, null)} secondary={isDemo ? undefined : { title: "Delete", onPress: remove }} />
        )}

        {shown && tenant?.plan === "pro" ? <Text style={[styles.disclaimer, { color: t.contentFaint }]}>{PROJECTIONS_DISCLAIMER}</Text> : null}
      </ScreenScroll>
    </>
  );
}

/** The Default before it is written: what it waits on, and the way forward when the household can act. */
function DefaultWaitingState({ status, gutter }: { status: DefaultWaiting; gutter?: boolean }) {
  const copy = WAITING_COPY[status];
  const next = waitingAction(status);
  return (
    <EmptyState
      compact={!gutter}
      gutter={gutter}
      art={false}
      icon="list.bullet.clipboard"
      title={copy.title}
      body={copy.body}
      action={next ? { title: next.label, onPress: () => openPath(next.href) } : undefined}
    />
  );
}

/** The page's notices, at the top of what they concern: a version writing, a write that failed, the limit, an older version on screen. */
function Notices({
  detail,
  shown,
  latest,
  writing,
  viewingOld,
  retryNotice,
  canWrite,
  retrying,
  onRetry,
}: {
  detail: ScenarioDetailResponse;
  shown: ScenarioVersionView | null;
  latest: number;
  writing: number | null;
  viewingOld: boolean;
  retryNotice: "limit" | { tone: "caution" | "negative"; title: string } | null;
  canWrite: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const limit = retryNotice === "limit" && detail.nextWriteAt ? limitBanner(detail.nextWriteAt) : null;
  const notice = retryNotice && retryNotice !== "limit" ? retryNotice : null;
  return (
    <>
      {writing !== null ? <Banner tone="info" title={writingAlert(writing).title} body={writingAlert(writing).body} /> : null}
      {detail.failed && shown ? (
        <Banner tone="negative" title={writeFailedLine(detail.failed.version, latest || null)} action={canWrite && !retrying ? { title: "Try again", onPress: onRetry } : undefined} />
      ) : null}
      {limit ? <Banner tone="caution" title={limit.title} body={limit.body} /> : null}
      {notice ? <Banner tone={notice.tone} title={notice.title} /> : null}
      {viewingOld && shown ? <Banner tone="info" title={oldVersionLine(shown)} action={{ title: "Back to latest", onPress: () => router.setParams({ v: undefined }) }} /> : null}
    </>
  );
}

/** Which version is on screen (opening the versions sheet), and where the scenario came from, or the Default's role. */
function Meta({
  detail,
  shown,
  latest,
  writing,
  onVersions,
  onActions,
}: {
  detail: ScenarioDetailResponse;
  shown: ScenarioVersionView | null;
  latest: number;
  writing: number | null;
  onVersions: () => void;
  onActions: () => void;
}) {
  const source = detail.source;
  const steps = shown?.plan?.nowSteps.length ?? 0;
  // "This month" is the row's label, so the value is the count alone (and fits at large text).
  const actionsLink = detail.isDefault && shown && shown.version === latest && steps > 0 ? stepsCount(steps) : null;
  const hasVersions = detail.versions.length > 0;
  if (!hasVersions && !source && !detail.isDefault) return null;
  const label = pickerLabel({ shown: shown?.version ?? latest, latestReady: latest, writing });
  return (
    <Card style={styles.flush}>
      {hasVersions ? (
        <NavRow
          label={label}
          value={shown ? shortDate(shown.writtenAt) : ""}
          accessibilityLabel={`${label}${shown ? `, updated ${shortDate(shown.writtenAt)}` : ""}. Shows every version.`}
          onPress={onVersions}
        />
      ) : null}
      {source ? (
        <>
          {hasVersions ? <Divider /> : null}
          <NavRow
            label="From"
            value={maskCurrencyInText(source.isDefault || source.version == null ? source.title : `${source.title}, version ${source.version}`)}
            highlight
            onPress={() => openPath(scenarioHref(source.planId, source.version ?? undefined))}
          />
        </>
      ) : null}
      {actionsLink ? (
        <>
          {hasVersions ? <Divider /> : null}
          <NavRow label="This month" value={actionsLink} highlight onPress={onActions} />
        </>
      ) : null}
    </Card>
  );
}

/** The plan document: each section present, numbered, in its card. A freeform report opens as the web page. */
function VersionContent({ detail, shown, sections, onLayoutSection, onGoTo, onFeedback, canFeedback }: {
  detail: ScenarioDetailResponse;
  shown: ScenarioVersionView;
  sections: readonly PlanSectionEntry[];
  onLayoutSection: (k: PlanSectionKey, y: number) => void;
  onGoTo: (k: PlanSectionKey) => void;
  onFeedback: () => void;
  canFeedback: boolean;
}) {
  const tab = useOwnTab();
  if (shown.legacyHtml) {
    return (
      <>
        <Banner tone="info" title={LEGACY_LINE} />
        <Card style={styles.flush}>
          <NavRow label="Open the written report" value="" onPress={() => router.push(webFallbackHref(scenarioHref(detail.id, shown.version), tab) as never)} />
        </Card>
      </>
    );
  }
  return (
    <>
      {sections.map((s) => {
        const layout = (e: { nativeEvent: { layout: { y: number } } }) => onLayoutSection(s.key, e.nativeEvent.layout.y);
        if (s.key === "readiness" && shown.retirement) {
          return (
            <View key={s.key} onLayout={layout} style={styles.block}>
              <RetirementSection
                retirement={shown.retirement}
                headline={shown.headline}
                baseline={detail.compare ? null : detail.isDefault ? null : detail.defaultHeadline?.successRate ?? null}
                compare={detail.baseline ? { name: detail.baseline.label, view: detail.baseline.view } : null}
                number={s.number}
              />
            </View>
          );
        }
        const body =
          s.key === "summary" ? <SummaryCard detail={detail} shown={shown} onGoTo={onGoTo} />
          : s.key === "now" ? <NowCard detail={detail} shown={shown} onFeedback={onFeedback} canFeedback={canFeedback} />
          : s.key === "stand" ? <StandCard detail={detail} shown={shown} />
          : s.key === "goals" ? <GoalsCard detail={detail} shown={shown} onGoTo={onGoTo} />
          : s.key === "phases" ? <PhaseCard detail={detail} shown={shown} onGoTo={onGoTo} onFeedback={onFeedback} canFeedback={canFeedback} />
          : s.key === "dives" ? <DivesCard detail={detail} shown={shown} number={s.number} />
          : s.key === "risks" ? <RisksCard shown={shown} onGoTo={onGoTo} />
          : s.key === "assumptions" ? <AssumptionsCard shown={shown} />
          : null;
        if (!body) return null;
        return (
          <View key={s.key} onLayout={layout} style={styles.section}>
            <SectionTitle number={s.number}>{s.title}</SectionTitle>
            <Card style={styles.gap}>{body}</Card>
          </View>
        );
      })}
    </>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    titleSkeleton: { marginHorizontal: space.card, marginVertical: 4 },
    flush: { padding: 0 },
    gap: { gap: 10 },
    section: { gap: 6 },
    block: { gap: space.md },
    quote: { ...type.callout },
    disclaimer: { ...type.caption, paddingHorizontal: space.card },
    compareLabel: { ...type.footnote, ...weight.semibold },
  }),
);
