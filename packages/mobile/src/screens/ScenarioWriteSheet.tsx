import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { CREATE_BLOCKED, SCENARIO_TEXT_MAX, START_FAILED_RETRY, WAITING_COPY, writeCopy, type WriteMode } from "@web/lib/scenarios";
import { useEffect, useRef, useState } from "react";
import { ActionSheetIOS, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { ApiError, errorText, saveErrorText } from "@/api/client";
import { scenariosApi } from "@/api/scenarios";
import { useTheme as useDesign } from "@/design";
import { maskCurrencyInText } from "@/lib/hide-amounts";
import { pushInTab } from "@/lib/navigation";
import { limitBanner, startLabel, startOptions } from "@/lib/scenarios";
import { space, themedStyles, type, useTheme } from "@/theme";
import { Banner } from "@/ui/Banner";
import { formStyles, Group, NavRow, SectionHeader, SheetBar } from "@/ui/Form";
import { useDiscardGuard } from "@/ui/sheet";

/** Where the character count appears, as on the web. */
const COUNTER_FROM = 450;

/**
 * New scenario, Fork and Update with feedback as one sheet (the web's
 * WriteModal). New and Fork pick where they start from, then the text. When
 * the household has used its writes, or a new scenario has no Default to
 * start from, the reason replaces the text box. Write starts the write in the
 * background, closes the sheet, and a new scenario's page opens.
 */
export default function ScenarioWriteSheet({ mode, id, version, title }: { mode: WriteMode; id?: string; version?: number; title?: string }) {
  const t = useTheme();
  const d = useDesign();
  const qc = useQueryClient();
  const feedback = mode === "feedback";
  // Each opening reads the limit afresh, so the sheet opens already showing it.
  const list = useQuery({ queryKey: ["scenarios"], queryFn: scenariosApi.list, refetchOnMount: "always", enabled: !feedback });
  const detail = useQuery({ queryKey: ["scenario", id ?? "", "latest"], queryFn: () => scenariosApi.detail(id!), refetchOnMount: "always", enabled: feedback && !!id });

  // A Fork names what it was opened on by its own title, even before the list carries it.
  const options = startOptions(list.data, mode === "fork" && id && version && title ? { planId: id, title, version } : undefined);
  const [from, setFrom] = useState<{ planId: string; version: number } | null>(id && version ? { planId: id, version } : null);
  // Until one is picked, New starts from the Default, Fork from what it was opened on.
  const start = from ?? (options[0] ? { planId: options[0].planId, version: options[0].version } : null);
  const startOption = options.find((o) => o.planId === start?.planId);

  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const leave = useDiscardGuard(text.trim().length > 0 && !saving);
  // Swiped away while the write was posting: the sheet is gone, so nothing may step back again (that would pop the page beneath).
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const nextVersion = feedback ? (detail.data?.versions[0]?.version ?? 0) + 1 : 1;
  // Feedback builds on the newest ready version (a failed one can sit above it).
  const base = feedback ? (detail.data?.versions.find((v) => v.status === "ready")?.version ?? null) : null;
  const copy = writeCopy(mode, nextVersion, base);
  const nextWriteAt = feedback ? (detail.data?.nextWriteAt ?? null) : (list.data?.nextWriteAt ?? null);
  const waiting = !feedback && list.data && list.data.default.status !== "ready" ? list.data.default.status : null;
  const source = feedback ? detail : list;
  const loading = source.isPending;
  // Nothing to check the limit or the start against: say so, and hold Write.
  const loadError = source.isError && !source.data ? source.error : null;
  const blocked = !!nextWriteAt || !!waiting || loading || !!loadError;
  const ready = !blocked && !saving && text.trim().length > 0;

  const pickStart = () =>
    ActionSheetIOS.showActionSheetWithOptions(
      { title: "Start from", options: [...options.map((o) => maskCurrencyInText(o.title)), "Cancel"], cancelButtonIndex: options.length },
      (i) => {
        const o = options[i];
        if (o) setFrom({ planId: o.planId, version: o.version });
      },
    );

  const submit = async () => {
    if (!ready) return;
    setSaving(true);
    setError(null);
    let created: { id: string } | null = null;
    try {
      if (feedback) {
        try {
          await scenariosApi.feedback(id!, text.trim());
        } catch (e) {
          // Another write is already running: the page shows it.
          if (!(e instanceof ApiError && e.status === 409)) throw e;
        }
      } else {
        created = await scenariosApi.create({ scenario: text.trim(), mode: mode === "fork" ? "fork" : "new", from: start ?? undefined });
      }
    } catch (e) {
      if (!alive.current) return;
      setSaving(false);
      if (e instanceof ApiError && e.status === 429) {
        // The limit: read it again, and the sheet shows it in place of the text (kept, should they wait).
        void (feedback ? detail.refetch() : list.refetch());
      } else {
        setError(saveErrorText(e, START_FAILED_RETRY));
      }
      return;
    }
    void qc.invalidateQueries({ queryKey: ["scenarios"] });
    if (id) void qc.invalidateQueries({ queryKey: ["scenario", id] });
    if (!alive.current) return;
    leave();
    if (created) pushInTab(`/scenarios/${created.id}`);
  };

  const limit = nextWriteAt ? limitBanner(nextWriteAt) : null;
  return (
    <>
      <SheetBar
        title={copy.title}
        left={{ title: "Cancel", onPress: () => router.back(), disabled: saving }}
        right={{ title: "Write", strong: true, busy: saving, disabled: !ready, onPress: () => void submit() }}
      />
      <ScrollView contentInsetAdjustmentBehavior="never" keyboardShouldPersistTaps="handled" contentContainerStyle={formStyles.body}>
        {copy.context && !limit ? <Text style={[formStyles.lead, { color: t.contentSecondary }]}>{copy.context}</Text> : null}

        {loadError ? (
          <Banner tone="negative" title={feedback ? "We couldn't load this scenario" : "We couldn't load your scenarios"} body={errorText(loadError)} action={{ title: "Try again", onPress: () => void source.refetch() }} />
        ) : limit ? (
          <Banner tone="caution" title={limit.title} body={limit.body} />
        ) : waiting ? (
          <Banner tone="caution" title={CREATE_BLOCKED} body={WAITING_COPY[waiting].body} />
        ) : (
          <>
            {!feedback && start ? (
              <Group>
                <NavRow label="Start from" value={maskCurrencyInText(startLabel(startOption, start.version))} onPress={pickStart} />
              </Group>
            ) : null}
            <View style={formStyles.section}>
              <SectionHeader>{copy.label}</SectionHeader>
              {/* The theme's inset fill (the Segmented track's), so the box shows on the sheet in every skin. */}
              <View style={{ backgroundColor: d.color.surfaceInset, borderRadius: d.radius.md, opacity: saving ? 0.5 : 1 }}>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  multiline
                  autoFocus
                  editable={!saving}
                  maxLength={SCENARIO_TEXT_MAX}
                  placeholder={copy.placeholder}
                  placeholderTextColor={t.contentFaint}
                  keyboardAppearance={t.keyboard}
                  selectionColor={t.brandInk}
                  accessibilityLabel={copy.label}
                  style={[styles.textarea, { color: t.content }]}
                />
              </View>
              {text.length >= COUNTER_FROM ? (
                <Text style={[formStyles.footnote, { color: t.contentMuted }]}>{`${text.length} of ${SCENARIO_TEXT_MAX}`}</Text>
              ) : null}
            </View>
          </>
        )}

        {error ? <Banner tone="negative" title={error} /> : null}
      </ScrollView>
    </>
  );
}

const styles = themedStyles(() =>
  StyleSheet.create({
    textarea: { ...type.body, minHeight: 140, paddingHorizontal: space.rowInset, paddingVertical: 12, textAlignVertical: "top" },
  }),
);
