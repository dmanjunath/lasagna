import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import {
  ASK_LIMIT, ASK_RATE, MATCH_RATE_OPTIONS, MATCH_TEXT_MAX, MATCH_TEXT_PLACEHOLDER,
  matchDraftFrom, matchFormView, pickRate, rateChoice, type MatchDraft, type PlanAnswer, type RateChoice,
} from "@web/lib/employer-match";
import { useTheme as useDesign } from "@/design";
import { saveErrorText } from "@/api/client";
import { profileApi } from "@/api/profile";
import { ChoicePage, DateRow, InputRow, ToggleRow } from "@/components/accounts/FormFields";
import {
  decimalNumber,
  EMPLOYMENT_OPTIONS,
  FILING_STATUS_OPTIONS,
  formErrors,
  formFrom,
  labelOf,
  latestAdultBirthDate,
  RISK_TOLERANCE_OPTIONS,
  SECTION_TITLE,
  updatesFor,
  wholeNumber,
  type FinancialProfile,
  type ProfileForm,
  type ProfileSection,
} from "@/lib/profile";
import { space, themedStyles, type, useTheme, weight } from "@/theme";
import { committed } from "@/ui/feedback";
import { Divider, formStyles, Group, NavRow, SectionHeader, Segmented, SheetBar } from "@/ui/Form";
import { useDiscardGuard } from "@/ui/sheet";
import { ErrorState } from "@/ui/State";

/** Personal info or Income & employment, edited in a sheet (the web's edit panels). */
export default function ProfileEditSheet({ section }: { section: ProfileSection }) {
  const profile = useQuery({ queryKey: ["financial-profile"], queryFn: profileApi.get });
  if (profile.isPending) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator />
      </View>
    );
  }
  if (profile.isError && !profile.data) {
    return (
      <>
        <SheetBar title={SECTION_TITLE[section]} left={{ title: "Cancel", onPress: () => router.back() }} />
        <ErrorState title="Couldn't load your profile" error={profile.error} onRetry={() => void profile.refetch()} />
      </>
    );
  }
  return <Editor section={section} stored={profile.data.financialProfile} />;
}

type Page = "form" | "filing" | "risk" | "employment";

function Editor({ section, stored: loaded }: { section: ProfileSection; stored: FinancialProfile | null }) {
  const t = useTheme();
  const d = useDesign();
  const qc = useQueryClient();
  // What the API holds, updated by a save that read the match's words, which
  // then shows here under them (spec §11).
  const [stored, setStored] = useState(loaded);
  const [initial, setInitial] = useState(() => formFrom(loaded));
  const [form, setForm] = useState<ProfileForm>(initial);
  const set = (patch: Partial<ProfileForm>) => setForm((f) => ({ ...f, ...patch }));
  const [page, setPage] = useState<Page>("form");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const leave = useDiscardGuard(dirty && !saving);
  const { errors, blocking } = formErrors(section, form);
  const setMatch = (patch: Partial<MatchDraft>) => setForm((f) => ({ ...f, match: { ...f.match, ...patch } }));
  const matchView = matchFormView(form.match, stored);
  const maxDob = latestAdultBirthDate();

  const save = async () => {
    if (!dirty) return router.back();
    setSaving(true);
    setError(null);
    let res;
    try {
      res = await profileApi.update(updatesFor(section, form));
    } catch (e) {
      setError(saveErrorText(e, "Couldn't save your changes. Check them and try again."));
      setSaving(false);
      return;
    }
    // The figures feed the journey, the retirement plan and the goals.
    for (const key of [["financial-profile"], ["household-profiles"], ["financial-path"]]) void qc.invalidateQueries({ queryKey: key });
    // A save that read the match's words stays open on what was read. The next Save closes.
    if (res.matchRead && res.financialProfile) {
      const next = { ...form, match: matchDraftFrom(res.financialProfile) };
      setStored(res.financialProfile);
      setForm(next);
      setInitial(next);
      setSaving(false);
      return;
    }
    leave();
    committed("Changes saved");
  };

  const choice = (title: string, options: typeof FILING_STATUS_OPTIONS, value: string, apply: (v: string) => void) => (
    <ChoicePage
      title={title}
      value={value}
      options={options}
      onCancel={() => setPage("form")}
      onPick={(v) => {
        apply(v);
        setPage("form");
      }}
    />
  );
  if (page === "filing") return choice("Filing status", FILING_STATUS_OPTIONS, form.filingStatus, (filingStatus) => set({ filingStatus }));
  if (page === "risk") return choice("Risk tolerance", RISK_TOLERANCE_OPTIONS, form.riskTolerance, (riskTolerance) => set({ riskTolerance }));
  if (page === "employment") return choice("Employment type", EMPLOYMENT_OPTIONS, form.employmentType, (employmentType) => set({ employmentType }));

  const problems = Object.values(errors);
  return (
    <>
      <SheetBar
        title={SECTION_TITLE[section]}
        left={{ title: "Cancel", onPress: () => router.back(), disabled: saving }}
        right={{ title: "Save", strong: true, busy: saving, disabled: blocking, onPress: () => void save() }}
      />
      <ScrollView contentInsetAdjustmentBehavior="never" contentContainerStyle={formStyles.body} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive">
        {section === "personal" ? (
          <>
            <View style={formStyles.section}>
              <SectionHeader>About you</SectionHeader>
              <Group>
                <DateRow label="Date of birth" value={form.dateOfBirth} max={maxDob} start={maxDob} onChange={(dateOfBirth) => set({ dateOfBirth })} />
                <Divider />
                <InputRow
                  label="State"
                  value={form.stateOfResidence}
                  onChange={(v) => set({ stateOfResidence: v.replace(/[^a-zA-Z]/g, "").slice(0, 2).toUpperCase() })}
                  placeholder="CA"
                  autoCapitalize="characters"
                />
                <Divider />
                <NavRow label="Filing status" value={labelOf(FILING_STATUS_OPTIONS, form.filingStatus)} onPress={() => setPage("filing")} />
                <Divider />
                <InputRow label="Dependents" value={form.dependentCount} onChange={(v) => set({ dependentCount: wholeNumber(v).slice(0, 2) })} placeholder="0" keyboardType="number-pad" />
              </Group>
            </View>
            <View style={formStyles.section}>
              <SectionHeader>Plans</SectionHeader>
              <Group>
                <InputRow label="Retirement age" value={form.retirementAge} onChange={(v) => set({ retirementAge: wholeNumber(v).slice(0, 3) })} placeholder="65" keyboardType="number-pad" />
                <Divider />
                <NavRow label="Risk tolerance" value={labelOf(RISK_TOLERANCE_OPTIONS, form.riskTolerance)} onPress={() => setPage("risk")} />
              </Group>
            </View>
            <View style={formStyles.section}>
              <SectionHeader>Health and work</SectionHeader>
              <Group>
                <ToggleRow label="High-deductible health plan" detail="You're enrolled in an HDHP." value={form.hasHDHP} onChange={(hasHDHP) => set({ hasHDHP })} />
                <Divider />
                <ToggleRow label="Public service" detail="You work in public service (PSLF eligible)." value={form.isPSLFEligible} onChange={(isPSLFEligible) => set({ isPSLFEligible })} />
              </Group>
            </View>
          </>
        ) : (
          <View style={formStyles.section}>
            <Group>
              <NavRow label="Employment type" value={labelOf(EMPLOYMENT_OPTIONS, form.employmentType)} onPress={() => setPage("employment")} />
              <Divider />
              <InputRow label="Annual gross income" value={form.annualIncome} onChange={(v) => set({ annualIncome: wholeNumber(v).slice(0, 10) })} placeholder="72,000" keyboardType="number-pad" money />
            </Group>
          </View>
        )}
        {section === "income" ? (
          <>
            <View style={formStyles.section}>
              <SectionHeader>Workplace retirement plan</SectionHeader>
              <Segmented<PlanAnswer>
                accessibilityLabel="Do you have a workplace retirement plan?"
                value={form.match.plan}
                onChange={(plan) => setMatch({ plan })}
                options={[
                  { value: "yes", label: "Yes" },
                  { value: "no", label: "No" },
                ]}
              />
            </View>
            {form.match.plan === "yes" ? (
              <>
                <View style={formStyles.section}>
                  <SectionHeader>How does your employer match?</SectionHeader>
                  {/* The theme's inset fill, as the tax sheet's text box. */}
                  <View style={{ backgroundColor: d.color.surfaceInset, borderRadius: d.radius.md }}>
                    <TextInput
                      value={form.match.text}
                      onChangeText={(text) => setMatch({ text })}
                      multiline
                      maxLength={MATCH_TEXT_MAX}
                      placeholder={MATCH_TEXT_PLACEHOLDER}
                      placeholderTextColor={t.contentFaint}
                      keyboardAppearance={t.keyboard}
                      selectionColor={t.brandInk}
                      accessibilityLabel="How does your employer match?"
                      style={[styles.textarea, { color: t.content }]}
                    />
                  </View>
                  {matchView.line ? (
                    <View style={styles.readRow}>
                      <Text style={[formStyles.footnote, styles.readLine, { color: t.contentSecondary }]} accessibilityLiveRegion="polite">
                        {matchView.line}
                      </Text>
                      {matchView.canEdit ? (
                        <Pressable onPress={() => setMatch({ editing: true })} accessibilityRole="button" accessibilityLabel="Edit employer match" hitSlop={12}>
                          <Text style={[formStyles.footnote, weight.semibold, styles.readEdit, { color: t.brandInk }]}>Edit</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : form.match.text.trim() === "" ? (
                    <Text style={[formStyles.footnote, { color: t.contentMuted }]}>Leave this blank if you do not know it.</Text>
                  ) : null}
                </View>
                {matchView.askRate ? (
                  <View style={formStyles.section}>
                    <SectionHeader>{ASK_RATE}</SectionHeader>
                    <Segmented<RateChoice>
                      accessibilityLabel={ASK_RATE}
                      value={rateChoice(form.match) as RateChoice}
                      onChange={(c) => setMatch(pickRate(form.match, c))}
                      options={MATCH_RATE_OPTIONS}
                    />
                    {rateChoice(form.match) === "other" ? (
                      <Group>
                        <InputRow
                          label="Match rate (%)"
                          value={form.match.rate}
                          onChange={(v) => setMatch({ rate: decimalNumber(v).slice(0, 6), numbersTouched: true })}
                          keyboardType="decimal-pad"
                        />
                      </Group>
                    ) : null}
                  </View>
                ) : null}
                <View style={formStyles.section}>
                  <Group>
                    {matchView.askLimit ? (
                      <>
                        <InputRow
                          label={ASK_LIMIT}
                          value={form.match.limit}
                          onChange={(v) => setMatch({ limit: decimalNumber(v).slice(0, 5), numbersTouched: true })}
                          keyboardType="decimal-pad"
                        />
                        <Divider />
                      </>
                    ) : null}
                    <InputRow
                      label="What % of your pay do you put in?"
                      value={form.workplaceContributionPercent}
                      onChange={(v) => set({ workplaceContributionPercent: decimalNumber(v).slice(0, 5) })}
                      keyboardType="decimal-pad"
                    />
                  </Group>
                </View>
              </>
            ) : null}
          </>
        ) : null}
        {problems.map((p) => (
          <Text key={p} style={[formStyles.error, { color: t.negative }]}>
            {p}
          </Text>
        ))}
        {error ? <Text style={[formStyles.error, { color: t.negative }]}>{error}</Text> : null}
      </ScrollView>
    </>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  textarea: { ...type.body, minHeight: 88, paddingHorizontal: space.rowInset, paddingVertical: 12, textAlignVertical: "top" },
  // The read on the left, Edit at the trailing edge, as a row's action.
  readRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  readLine: { flex: 1, paddingRight: 0 },
  readEdit: { paddingLeft: 0 },
}));
