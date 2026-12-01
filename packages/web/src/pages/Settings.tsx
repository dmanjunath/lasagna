import { AnimatePresence, motion } from "framer-motion";
import { SuggestionPanel } from "../components/suggestions/SuggestionPanel";
import { useLocation } from "wouter";
import { useAuth } from "../lib/auth";
import { api } from "../lib/api";
import { useBilling, startUpgrade, openPortal } from "../lib/billing";
import { formatMoney, cn, exactSyncTime, formatInstant, formatStoredDate, latestAdultBirthDate } from "../lib/utils";
import { useState, useEffect, useCallback, useRef, useId } from "react";
import {
  User,
  Users,
  Briefcase,
  Building2,
  ChevronRight,
  ChevronDown,
  Pencil,
  LogOut,
  Sparkles,
  Check,
  Fingerprint,
  KeyRound,
  Trash2,
  ScanFace,
  Bell,
  Moon,
  EyeOff,
  Mail,
  UserPlus,
  Clock,
  AlertCircle,
  ChevronLeft,
  X,
  Tag,
  ListFilter,
  type LucideIcon,
} from "lucide-react";
import { useMobileHeader } from "../lib/mobile-header";
import { useConfirm } from "../components/ds";
import { isNativeApp, hasNativePlugin, setNativeToken } from "../lib/native";
import type { PushState } from "../lib/push";
import { hapticLight, hapticWarning } from "../lib/haptics";
import { isLockEnabled, setLockEnabled } from "../lib/biometric-lock";
import { isAmountsHidden, setAmountsHidden } from "../lib/hide-amounts";
import { setPasskeyRegistered } from "../lib/passkey-hint";
import { CategoryManager } from "../components/settings/CategoryManager";
import { RulesManager } from "../components/settings/RulesManager";
import { OptionMenu } from "../components/common/OptionMenu";
import { contributionLine } from "../lib/contribution";
import {
  ASK_LIMIT, ASK_RATE, MATCH_RATE_OPTIONS, MATCH_TEXT_MAX, MATCH_TEXT_PLACEHOLDER,
  matchDraftFrom, matchErrors, matchFormView, matchSummary, matchUpdates, pickRate, planAnswerFrom, rateChoice,
  type MatchDraft, type PlanAnswer, type RateChoice, type StoredMatch,
} from "../lib/employer-match";
import {
  Button,
  Surface,
  Field,
  Input,
  Label,
  Textarea,
  MoneyInput,
  Badge,
  Alert,
  Skeleton,
  useUiMode,
  SegmentedControl,
  useToast,
} from "../components/uikit";

// ─── Types ───────────────────────────────────────────────────────────────────

type FinancialProfile = {
  dateOfBirth: string | null;
  age: number | null;
  annualIncome: number | null;
  filingStatus: string | null;
  stateOfResidence: string | null;
  employmentType: string | null;
  riskTolerance: string | null;
  retirementAge: number | null;
  employerMatchPercent: number | null;
  /** Absent from an API older than migration 0044. */
  workplaceContributionPercent?: number | null;
  dependentCount: number | null;
  hasHDHP: boolean | null;
  isPSLFEligible: boolean | null;
} & StoredMatch;

type EditSection = "personal" | "income" | null;

// One settings section. Every section is addressable as /profile#<id>, so other
// screens can deep-link to the one they mean.
interface SettingsSection {
  id: string;
  title: string;
  icon: LucideIcon;
  hint?: string;
  body: React.ReactNode;
}

const sectionFromHash = () => window.location.hash.replace(/^#/, "") || null;

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    setMatches(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

type AuthUser = NonNullable<ReturnType<typeof useAuth>["user"]>;

/**
 * Everyone can delete their account, except on the shared demo. Shared by the
 * card and by the rail entry that holds it, so the rail can never offer a
 * section whose only contents render nothing. A type guard, so the card keeps
 * the non-null `user` its early return used to give it.
 */
function canDeleteAccount(user: AuthUser | null | undefined, isDemo: boolean): user is AuthUser {
  return !isDemo && !!user && !user.isDemo;
}

const FILING_STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "single", label: "Single" },
  { value: "married_joint", label: "Married filing jointly" },
  { value: "married_separate", label: "Married filing separately" },
  { value: "head_of_household", label: "Head of household" },
  { value: "qualifying_widow", label: "Qualifying widow(er)" },
];

const RISK_TOLERANCE_OPTIONS: { value: string; label: string }[] = [
  { value: "conservative", label: "Conservative" },
  { value: "moderate_conservative", label: "Moderate-conservative" },
  { value: "moderate", label: "Moderate" },
  { value: "moderate_aggressive", label: "Moderate-aggressive" },
  { value: "aggressive", label: "Aggressive" },
];

function formatFilingStatus(status: string | null): string {
  if (!status) return "Not set";
  const match = FILING_STATUS_OPTIONS.find((o) => o.value === status);
  return match?.label || status;
}

function formatRiskTolerance(risk: string | null): string {
  if (!risk) return "Not set";
  const match = RISK_TOLERANCE_OPTIONS.find((o) => o.value === risk);
  return match?.label || risk;
}

function formatEmployment(type: string): string {
  switch (type) {
    case "w2": return "W2 employee";
    case "self_employed": return "Self-employed";
    case "1099": return "1099 / contractor";
    case "business_owner": return "Business owner";
    case "Not set": return "Not set";
    default: return type;
  }
}

// ─── Main component ──────────────────────────────────────────────────────────

export function Settings() {
  const { user, tenant } = useAuth();
  const [, navigate] = useLocation();

  const [profile, setProfile] = useState<FinancialProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [editSection, setEditSection] = useState<EditSection>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Show a "Welcome to Pro" banner at the top of the page after a successful
  // upgrade redirect (?upgraded=1). Billing status refresh is handled in PlanCard.
  const [showProWelcome, setShowProWelcome] = useState(false);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("upgraded") === "1") {
      setShowProWelcome(true);
    }
  }, []);

  // Which section is open. Desktop always shows one (the rail's selection);
  // mobile starts with everything collapsed unless a hash names a section.
  // The rail needs ROOM, not merely "not a phone". `useIsMobile()` flips at 768,
  // which is the exact width the 268px app sidebar appears at — so at 768 the
  // content pane measured 125px and Set password / Manage subscription / the
  // Active badge rendered OUTSIDE their cards. Gate on the same 1024 the admin
  // table's pinned column settled on, and for the same reason: what matters is
  // the pane, not the viewport.
  //
  // matchMedia, not innerWidth: a page that overflows horizontally inflates
  // innerWidth and would flip this back on (see lib/hooks/use-mobile.ts).
  const wideEnoughForRail = useMediaQuery("(min-width: 1024px)");
  // Returning from Stripe lands on the section that return is about: it also
  // mounts PlanCard, which is what repolls the plan while the webhook catches up.
  const [active, setActive] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("upgraded") === "1" ? "billing" : sectionFromHash(),
  );

  // Deep links: the category picker's "Manage categories" lands on
  // /profile#categories, and the address bar keeps up as sections are opened.
  useEffect(() => {
    const id = sectionFromHash();
    if (id) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView());
    const onHash = () => setActive(sectionFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const select = (id: string | null) => {
    setActive(id);
    window.history.replaceState(null, "", id ? `${window.location.pathname}#${id}` : window.location.pathname);
  };

  // On a phone each section is its own screen. Opening one pushes a history
  // entry, so the browser's back returns to the list, and so does the top bar's.
  // A keyboard open moves focus into the screen, and back returns it to the
  // row it came from. A tap leaves focus alone, so no ring appears.
  const keyboardOpened = useRef<string | null>(null);
  const sectionScreenRef = useRef<HTMLDivElement>(null);
  const openOnPhone = (id: string, byKeyboard: boolean) => {
    keyboardOpened.current = byKeyboard ? id : null;
    window.history.pushState({ settingsSection: id }, "", `${window.location.pathname}#${id}`);
    setActive(id);
    window.scrollTo(0, 0);
  };
  const backToList = () => {
    setShowProWelcome(false);
    if ((window.history.state as { settingsSection?: string } | null)?.settingsSection) window.history.back();
    else select(null);
  };

  // The employer match being edited (spec §11). Kept apart from the flat form,
  // since the API reads its words on save and the panel then shows the read.
  const [match, setMatch] = useState<MatchDraft>(() => matchDraftFrom(null));

  // Edit form state
  const [formData, setFormData] = useState({
    dateOfBirth: "",
    annualIncome: "",
    filingStatus: "",
    stateOfResidence: "",
    riskTolerance: "",
    workplaceContributionPercent: "",
    retirementAge: "",
    employmentType: "w2",
    dependentCount: "",
    hasHDHP: false,
    isPSLFEligible: false,
  });

  const displayName = tenant?.name || user?.name || "Profile";
  const firstName = displayName.split(" ")[0] || "Profile";
  const email = user?.email || "";

  const fetchProfile = useCallback(async () => {
    try {
      const res = await api.getFinancialProfile();
      setProfile(res.financialProfile);
    } catch {
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchProfile();
  }, [fetchProfile]);

  // Stage 2's "Add your match details" lands on /profile?edit=income#financial:
  // the income panel open, on the match field. The query is dropped, so a
  // reload or Back does not reopen it.
  const editAsked = useRef(new URLSearchParams(window.location.search).get("edit") === "income");
  useEffect(() => {
    if (loading || !editAsked.current) return;
    editAsked.current = false;
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.hash}`);
    openEdit("income");
    // After the panel has rendered and the section's own hash scroll has run.
    window.setTimeout(() => {
      // The first number still missing, else the words, else the plan question.
      const el =
        document.querySelector<HTMLElement>(`#${MATCH_RATE_ID} [role="radio"]`) ??
        document.getElementById(MATCH_LIMIT_ID) ??
        document.getElementById(MATCH_TEXT_ID) ??
        document.querySelector<HTMLElement>('[aria-label="Workplace retirement plan"] [aria-checked="true"], [aria-label="Workplace retirement plan"] button');
      el?.scrollIntoView({ block: "center" });
      el?.focus({ preventScroll: true });
    }, 250);
  }, [loading]); // eslint-disable-line react-hooks/exhaustive-deps

  const openEdit = (section: EditSection) => {
    setSaveError(null);
    if (editSection === section) {
      setEditSection(null);
      return;
    }
    setFormData({
      dateOfBirth: profile?.dateOfBirth ? profile.dateOfBirth.split("T")[0] : "",
      annualIncome: profile?.annualIncome?.toString() ?? "",
      filingStatus: profile?.filingStatus ?? "",
      stateOfResidence: profile?.stateOfResidence ?? "",
      riskTolerance: profile?.riskTolerance ?? "",
      workplaceContributionPercent: profile?.workplaceContributionPercent?.toString() ?? "",
      retirementAge: profile?.retirementAge?.toString() ?? "",
      employmentType: profile?.employmentType ?? "w2",
      dependentCount: profile?.dependentCount?.toString() ?? "",
      hasHDHP: profile?.hasHDHP ?? false,
      isPSLFEligible: profile?.isPSLFEligible ?? false,
    });
    setMatch(matchDraftFrom(profile));
    setEditSection(section);
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const updates: Record<string, unknown> = {};

      if (editSection === "personal") {
        updates.dateOfBirth = formData.dateOfBirth || null;
        updates.filingStatus = formData.filingStatus || null;
        updates.stateOfResidence =
          formData.stateOfResidence.toUpperCase() || null;
        updates.riskTolerance = formData.riskTolerance || null;
        updates.retirementAge = formData.retirementAge
          ? Number(formData.retirementAge)
          : null;
        updates.dependentCount = formData.dependentCount !== ""
          ? Number(formData.dependentCount)
          : null;
        updates.hasHDHP = formData.hasHDHP;
        updates.isPSLFEligible = formData.isPSLFEligible;
      } else if (editSection === "income") {
        updates.annualIncome = formData.annualIncome
          ? Number(formData.annualIncome)
          : null;
        Object.assign(updates, matchUpdates(match));
        // Sent only when the field is on screen: with no plan there is nothing to put in.
        updates.workplaceContributionPercent =
          formData.workplaceContributionPercent && match.plan === "yes"
            ? Number(formData.workplaceContributionPercent)
            : null;
        updates.employmentType = formData.employmentType || null;
      }

      const res = await api.updateFinancialProfile(updates);
      await fetchProfile();
      // A save that read the match's words keeps the panel open on what was read.
      if (res.matchRead && res.financialProfile) {
        setMatch(matchDraftFrom(res.financialProfile));
        return;
      }
      setEditSection(null);
    } catch (err) {
      console.error("Failed to save profile:", err);
      setSaveError(err instanceof Error && err.message ? err.message : "Couldn't save your changes. Try again.");
    } finally {
      setSaving(false);
    }
  };

  // Display values
  const age = profile?.age != null ? String(profile.age) : "Not set";
  const grossIncome =
    profile?.annualIncome != null
      ? `${formatMoney(profile.annualIncome, true)}/yr`
      : "Not set";
  const filingStatus = formatFilingStatus(profile?.filingStatus ?? null);
  const state = profile?.stateOfResidence || "Not set";
  const riskTolerance = formatRiskTolerance(profile?.riskTolerance ?? null);
  const planAnswer = planAnswerFrom(profile);
  const workplacePlan = planAnswer === "yes" ? "Yes" : planAnswer === "no" ? "No" : "Not set";
  const employerMatch = matchSummary(profile) ?? "Not set";
  const retirementAge =
    profile?.retirementAge != null ? String(profile.retirementAge) : "Not set";
  const dependents = profile?.dependentCount != null ? String(profile.dependentCount) : "Not set";
  const employmentType = profile?.employmentType || "Not set";

  const isDemoMode = import.meta.env.VITE_DEMO_MODE === "true";
  const canEdit = !isDemoMode;

  const personalRows: DetailRow[] = [
    { label: "Date of birth", value: profile?.dateOfBirth ? formatStoredDate(profile.dateOfBirth, { month: 'long', day: 'numeric', year: 'numeric' }) : "Not set", muted: !profile?.dateOfBirth },
    { label: "Age", value: age, muted: age === "Not set" },
    { label: "Retirement age", value: retirementAge, muted: retirementAge === "Not set", money: true },
    { label: "Filing status", value: filingStatus, muted: !profile?.filingStatus },
    { label: "State of residence", value: state, muted: state === "Not set" },
    { label: "Risk tolerance", value: riskTolerance, muted: !profile?.riskTolerance },
    { label: "Dependents", value: dependents, muted: dependents === "Not set" },
  ];

  const incomeRows: DetailRow[] = [
    { label: "Gross income", value: grossIncome, muted: grossIncome === "Not set", money: true },
    { label: "Employment type", value: formatEmployment(employmentType), muted: employmentType === "Not set" },
    { label: "Workplace plan", value: workplacePlan, muted: workplacePlan === "Not set" },
    ...(planAnswer === "yes"
      ? [{ label: "Employer match", value: employerMatch, muted: employerMatch === "Not set", money: true, after: user ? <SuggestionPanel entityIds={[user.id]} surface="profile" fields={["employerMatchRatePct", "employerMatchLimitPct"]} className="mt-2 basis-full" /> : undefined }]
      : []),
    ...(planAnswer === "yes" || profile?.workplaceContributionPercent != null
      ? [{
          label: "Your contribution",
          value: contributionLine(profile?.workplaceContributionPercent ?? null) ?? "Not set",
          muted: profile?.workplaceContributionPercent == null,
          money: true,
          after: user ? <SuggestionPanel entityIds={[user.id]} surface="profile" fields={["workplaceContributionPercent"]} className="mt-2 basis-full" /> : undefined,
        }]
      : []),
  ];

  const initials = displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase() || "U";

  const sections: SettingsSection[] = [
    {
      id: "financial",
      icon: User,
      title: "Financial profile",
      hint: "Powers your tax, retirement, and cash-flow insights",
      body: (
        <div className="space-y-4">
          <DetailCard
            icon={<User className="h-5 w-5" />}
            title="Personal info"
            rows={personalRows}
            loading={loading}
            editable={canEdit}
            expanded={editSection === "personal"}
            onEdit={() => openEdit("personal")}
          >
            {editSection === "personal" && canEdit && (
              <PersonalEditPanel
                formData={formData}
                setFormData={setFormData}
                saving={saving}
                saveError={saveError}
                onCancel={() => setEditSection(null)}
                onSave={handleSave}
              />
            )}
          </DetailCard>

          <DetailCard
            icon={<Briefcase className="h-5 w-5" />}
            title="Income & employment"
            rows={incomeRows}
            loading={loading}
            editable={canEdit}
            expanded={editSection === "income"}
            onEdit={() => openEdit("income")}
          >
            {editSection === "income" && canEdit && (
              <IncomeEditPanel
                formData={formData}
                setFormData={setFormData}
                saving={saving}
                saveError={saveError}
                onCancel={() => setEditSection(null)}
                onSave={handleSave}
                profile={profile}
                match={match}
                setMatch={setMatch}
              />
            )}
          </DetailCard>
        </div>
      ),
    },
    {
      id: "accounts",
      icon: Building2,
      title: "Accounts",
      hint: "Add, reconnect, or remove the accounts you track",
      body: (
        <NavCard
          icon={<Building2 className="h-5 w-5" />}
          label="Connected accounts"
          sub="Banks, brokerages, manual balances"
          onClick={() => navigate("/accounts")}
        />
      ),
    },
    ...(isDemoMode
      ? []
      : [
          {
            id: "household",
            icon: Users,
            title: "Household",
            hint: "Share your accounts and financial picture with a partner. Each gets their own login and private chat.",
            body: <HouseholdSection />,
          } as SettingsSection,
        ]),
    {
      id: "billing",
      icon: Sparkles,
      title: "Plan & billing",
      hint: "Your subscription and what's included",
      body: <PlanCard />,
    },
    {
      id: "security",
      icon: KeyRound,
      title: "Security",
      hint: "Your password, sign-in history, and device passkeys",
      body: (
        <div className="space-y-4">
          <PasswordSecurityCard />
          <PasskeysCard />
          {isNativeApp() && <FaceIdLockCard />}
        </div>
      ),
    },
    // Native only, and only on a shell that has the plugin: anywhere else the
    // switch could not do anything.
    ...(hasNativePlugin("FirebaseMessaging")
      ? [
          {
            id: "notifications",
            icon: Bell,
            title: "Notifications",
            hint: "Alerts LasagnaFi sends to this phone",
            body: <PushNotificationsCard />,
          } as SettingsSection,
        ]
      : []),
    {
      id: "display",
      icon: Moon,
      title: "Display",
      hint: "How the app looks on this device",
      body: (
        <div className="space-y-4">
          <DisplayCard />
          {isNativeApp() && <BuildVersion />}
        </div>
      ),
    },
    {
      id: "categories",
      icon: Tag,
      title: "Categories",
      hint: "Rename, disable, and organize how transactions are categorized",
      body: (
        <CategoryManager />
      ),
    },
    {
      id: "rules",
      icon: ListFilter,
      title: "Transaction rules",
      hint: "File matching transactions into a category automatically",
      body: <RulesManager />,
    },
    ...(canDeleteAccount(user, isDemoMode)
      ? [
          {
            id: "delete",
            icon: Trash2,
            title: "Delete account",
            hint: "Permanently remove your account and everything in it",
            body: <DeleteAccountCard />,
          } as SettingsSection,
        ]
      : []),
  ];

  // A hash that names no section (or none at all) falls back to the first one on
  // desktop and to nothing expanded on mobile.
  const activeSection = sections.find((s) => s.id === active) ?? sections[0];
  // The phone's open section, if any.
  const phoneSection = wideEnoughForRail ? null : sections.find((s) => s.id === active) ?? null;

  useMobileHeader(phoneSection ? { title: phoneSection.title, onBack: backToList } : null);

  const phoneSectionId = phoneSection?.id ?? null;
  useEffect(() => {
    const id = keyboardOpened.current;
    if (!id) return;
    if (phoneSectionId === id) sectionScreenRef.current?.focus();
    else if (phoneSectionId === null) {
      document.getElementById(id)?.focus();
      keyboardOpened.current = null;
    }
  }, [phoneSectionId]);

  if (phoneSection) {
    return (
      <div
        ref={sectionScreenRef}
        tabIndex={-1}
        className="mx-auto max-w-[1000px] px-3 sm:px-11 pt-4 sm:pt-9 pb-6 sm:pb-28 text-content focus:outline-none"
      >
        {/* Below md the top bar carries the title and the back step. Between
            md and the rail's 1024 there is no top bar, so the page carries them. */}
        <button
          type="button"
          onClick={backToList}
          className="ui-focus -ml-1 mb-3 hidden items-center gap-1 rounded-ui-sm px-1 py-1 text-[14px] font-semibold text-content-secondary hover:text-content md:inline-flex"
        >
          <ChevronLeft className="h-4 w-4" />
          Profile
        </button>
        <h2 className="hidden px-1 text-[18px] font-semibold leading-snug text-content md:block">{phoneSection.title}</h2>
        {phoneSection.hint && (
          <p className="px-1 text-[13px] font-medium text-content-muted md:mt-1">{phoneSection.hint}</p>
        )}
        {showProWelcome && (
          <Alert tone="positive" className="mt-4">
            Welcome to Pro! Your account is being upgraded.
          </Alert>
        )}
        <div className="mt-4">{phoneSection.body}</div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1000px] px-3 sm:px-11 pt-4 sm:pt-9 pb-6 sm:pb-28 text-content">
      {/* ════════ Identity header ════════ */}
      <header className="animate-fade-in flex min-w-0 items-center gap-4 border-b border-line pb-7">
        <span
          aria-hidden
          className="grid h-14 w-14 shrink-0 place-items-center rounded-ui-lg bg-brand-soft font-editorial text-[22px] font-bold tracking-tight text-[rgb(var(--ui-brand-ink))] ring-1 ring-inset ring-[var(--ui-brand-soft)]"
        >
          {initials}
        </span>
        <div className="min-w-0">
          <h1 className="truncate font-editorial text-[26px] sm:text-[32px] font-bold leading-[1.04] tracking-[-0.026em] text-content">
            {displayName}
          </h1>
          {email && (
            <p className="mt-1 truncate text-[13.5px] font-medium text-content-muted">{email}</p>
          )}
        </div>
      </header>

      {showProWelcome && (
        <Alert tone="positive" className="mt-6">
          Welcome to Pro! Your account is being upgraded.
        </Alert>
      )}

      {!wideEnoughForRail ? (
        /* Each row opens its section as its own screen, the way a phone's
           settings do. A section can run past a whole screen, so expanding it
           in place pushed the rest of the list out of reach. */
        <nav aria-label="Settings sections" className="mt-4">
          {/* No Accounts row: the tab bar and the sidebar already go there. */}
          {sections.filter((s) => s.id !== "accounts").map((section) => {
            const Icon = section.icon;
            return (
              <div key={section.id} className="border-b border-line py-0.5">
              <button
                id={section.id}
                type="button"
                onClick={(e) => openOnPhone(section.id, e.detail === 0)}
                className="ui-focus flex min-h-[52px] w-full items-center gap-3 rounded-ui-md px-1 py-2 text-left transition-colors [@media(hover:hover)]:hover:bg-canvas-sunken active:bg-canvas-sunken"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ui-md bg-canvas-sunken text-content-muted">
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1 truncate text-[15.5px] font-semibold text-content">{section.title}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-content-faint" />
              </button>
              </div>
            );
          })}
        </nav>
      ) : (
        <div className="mt-8 grid grid-cols-[196px_minmax(0,1fr)] gap-10">
          <nav aria-label="Settings sections" className="sticky top-4 flex flex-col gap-0.5 self-start">
            {sections.map((section) => {
              const current = activeSection.id === section.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  onClick={() => select(section.id)}
                  // "true", not "page": this switches a pane in place, it does
                  // not navigate to another page.
                  aria-current={current ? "true" : undefined}
                  className={cn(
                    "ui-focus rounded-ui-md px-3 py-2 text-left text-[13.5px] transition-colors",
                    current
                      ? "bg-brand-soft font-bold text-[rgb(var(--ui-brand-ink))]"
                      : "font-semibold text-content-secondary hover:bg-canvas-sunken hover:text-content",
                  )}
                >
                  {section.title}
                </button>
              );
            })}
          </nav>

          <div id={activeSection.id} className="min-w-0">
            <GroupHeader title={activeSection.title} hint={activeSection.hint} />
            <div className="mt-4">{activeSection.body}</div>
          </div>
        </div>
      )}

    </div>
  );
}

// ─── Build version — native shell only ───────────────────────────────────────

/**
 * The store build plus the web bundle running on top of it. Those two can differ
 * once a bundle ships over the air, so the store version alone no longer
 * identifies what a device is running.
 */
function BuildVersion() {
  const [label, setLabel] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const [{ App: CapApp }, { runningBundleVersion, buildVersionLabel }] = await Promise.all([
        import('@capacitor/app'),
        import('../lib/ota'),
      ]);
      const [info, bundle] = await Promise.all([CapApp.getInfo(), runningBundleVersion()]);
      if (active) setLabel(buildVersionLabel(info.version, info.build, bundle));
    })().catch(() => {}); // no version line is better than a broken one
    return () => {
      active = false;
    };
  }, []);

  if (!label) return null;
  return <p className="mt-10 text-center text-[12.5px] text-content-muted">{label}</p>;
}

// ─── Household — members, invites, and each member's personal profile ────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type PendingInvite = { id: string; email: string; role: string; expiresAt: string; createdAt: string };
type MemberProfile = Awaited<ReturnType<typeof api.household.householdProfiles>>["members"][number];

function HouseholdSection() {
  const { user } = useAuth();
  const confirm = useConfirm();
  const isOwner = user?.role === "owner";

  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [profiles, setProfiles] = useState<MemberProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const p = await api.household.householdProfiles();
      setProfiles(p.members);
      // Only the owner can see pending invites.
      if (user?.role === "owner") {
        const inv = await api.household.listInvites();
        setInvites(inv.invites);
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load your household.");
    } finally {
      setLoading(false);
    }
  }, [user?.role]);

  useEffect(() => {
    void load();
  }, [load]);

  const removeMember = async (m: MemberProfile) => {
    const ok = await confirm({
      title: `Remove ${m.name || m.email}?`,
      body: "They'll lose their login and their private chat history. Your shared accounts and financial data stay intact.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.household.removeMember(m.userId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't remove that member.");
    }
  };

  const leave = async () => {
    const ok = await confirm({
      title: "Leave this household?",
      body: "You'll lose access to these shared accounts and your login here. This can't be undone.",
      confirmLabel: "Leave",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.household.leave();
      // Session cookie is cleared server-side — hard-reload to the signed-out landing page.
      window.location.href = "/";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't leave the household.");
    }
  };

  if (loading) {
    return (
      <Surface className="p-5 space-y-3">
        <Skeleton className="h-10 rounded-ui-md" />
        <Skeleton className="h-10 rounded-ui-md" />
      </Surface>
    );
  }

  return (
    <div className="space-y-4">
      {error && <Alert tone="negative">{error}</Alert>}

      {/* Members */}
      <Surface pad="none" className="overflow-hidden">
        <div className="flex items-center gap-3.5 px-5 py-4 sm:px-6">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-[var(--ui-accent-soft)] text-[rgb(var(--ui-accent-ink))]">
            <Users className="h-5 w-5" />
          </span>
          <h3 className="min-w-0 flex-1 font-editorial text-[17px] sm:text-[19px] font-bold leading-[1.15] tracking-[-0.018em] text-content">
            Members
          </h3>
          <Badge tone="neutral" size="sm">{profiles.length}</Badge>
        </div>

        <ul className="divide-y divide-line border-t border-line">
          {profiles.map((m) => {
            const profile = m.profile;
            return (
              <li key={m.userId} className="px-5 py-4 sm:px-6">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-soft font-semibold text-[13px] text-brand">
                      {(m.name || m.email).trim().charAt(0).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-[14.5px] font-semibold text-content">{m.name || m.email}</p>
                        {m.isYou && <Badge tone="brand" size="sm">You</Badge>}
                        {m.role === "owner" && <Badge tone="neutral" size="sm">Owner</Badge>}
                      </div>
                      <p className="mt-0.5 truncate text-[12.5px] font-medium text-content-muted">{m.email}</p>
                    </div>
                  </div>
                  {isOwner && !m.isYou && m.role !== "owner" && (
                    <Button variant="ghost" size="sm" onClick={() => void removeMember(m)}>
                      Remove
                    </Button>
                  )}
                </div>

                {/* Each member's personal profile snapshot. Only "you" is editable
                    (via the Financial profile section above) — a partner's personal
                    fields are theirs to edit from their own login. */}
                <MemberProfileGrid profile={profile} />
              </li>
            );
          })}
        </ul>

        {/* Member self-leave (owner uses account deletion instead). */}
        {!isOwner && (
          <div className="border-t border-line px-5 py-4 sm:px-6">
            <Button variant="ghost" size="sm" onClick={() => void leave()} leadingIcon={<LogOut className="h-4 w-4" />}>
              Leave household
            </Button>
          </div>
        )}
      </Surface>

      {/* Invite + pending invites (owner only) */}
      {isOwner && <InvitePanel invites={invites} onChanged={() => void load()} />}
    </div>
  );
}

function MemberProfileGrid({ profile }: { profile: MemberProfile["profile"] | undefined }) {
  if (!profile) return null;
  const income = profile.annualIncome != null ? `${formatMoney(profile.annualIncome, true)}/yr` : "Not set";
  const age = profile.age != null ? String(profile.age) : "Not set";
  const retire = profile.retirementAge != null ? String(profile.retirementAge) : "Not set";
  const rows: { label: string; value: string; muted: boolean }[] = [
    { label: "Income", value: income, muted: profile.annualIncome == null },
    { label: "Age", value: age, muted: profile.age == null },
    { label: "Retire at", value: retire, muted: profile.retirementAge == null },
  ];
  return (
    <div className="mt-3 grid grid-cols-3 gap-x-4 gap-y-1 rounded-ui-md bg-canvas-sunken px-3.5 py-2.5">
      {rows.map((r) => (
        <div key={r.label} className="min-w-0">
          <div className="text-[12px] font-semibold text-content-muted">{r.label}</div>
          <div className={cn("mt-0.5 truncate text-[13.5px] font-semibold ui-tnum", r.muted ? "text-content-faint" : "text-content")}>
            {r.value}
          </div>
        </div>
      ))}
    </div>
  );
}

function InvitePanel({ invites, onChanged }: { invites: PendingInvite[]; onChanged: () => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();

  const invite = async () => {
    const trimmed = email.trim().toLowerCase();
    if (!EMAIL_RE.test(trimmed)) {
      setError("Enter a valid email address.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.household.createInvite(trimmed);
      setEmail("");
      toast({ tone: "positive", title: "Invite sent", description: `${trimmed} will get a link by email.` });
      onChanged();
    } catch (err) {
      console.error(err);
      setError("Couldn't send that invite. Check the email and try again.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    try {
      await api.household.revokeInvite(id);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't revoke that invite.");
    }
  };

  return (
    <Surface pad="none" className="overflow-hidden">
      <div className="flex items-center gap-3.5 px-5 py-4 sm:px-6">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-[var(--ui-accent-soft)] text-[rgb(var(--ui-accent-ink))]">
          <UserPlus className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-editorial text-[17px] sm:text-[19px] font-bold leading-[1.15] tracking-[-0.018em] text-content">
            Invite a partner
          </h3>
          <p className="mt-0.5 text-[12.5px] font-medium text-content-muted">
            They'll get an email link to create their own login on this household.
          </p>
        </div>
      </div>

      <div className="border-t border-line px-5 py-5 sm:px-6">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            type="email"
            enterKeyHint="send"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void invite(); }}
            placeholder="partner@example.com"
            leadingIcon={<Mail className="h-4 w-4" />}
            autoComplete="off"
          />
          <Button onClick={() => void invite()} loading={busy} disabled={busy} className="shrink-0">
            Send invite
          </Button>
        </div>

        {error && <p role="alert" className="mt-2 text-[12.5px] font-medium text-negative">{error}</p>}

        {invites.length > 0 && (
          <ul className="mt-4 divide-y divide-line border-t border-line">
            {invites.map((inv) => {
              const expired = new Date(inv.expiresAt).getTime() < Date.now();
              const StatusIcon = expired ? AlertCircle : Clock;
              return (
              <li key={inv.id} className="flex items-center justify-between gap-3 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <StatusIcon className={`h-4 w-4 shrink-0 ${expired ? "text-caution" : "text-content-muted"}`} />
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-semibold text-content">{inv.email}</p>
                    <p className={`mt-0.5 text-[12px] font-medium ${expired ? "text-caution" : "text-content-muted"}`}>
                      {expired ? "Expired" : "Pending, expires"}{" "}
                      {formatInstant(inv.expiresAt, { month: "short", day: "numeric", year: "numeric" })}
                    </p>
                  </div>
                </div>
                <Button variant="ghost" size="sm" className="shrink-0" onClick={() => void revoke(inv.id)}>
                  Revoke
                </Button>
              </li>
              );
            })}
          </ul>
        )}
      </div>
    </Surface>
  );
}

// ─── Password + last-signed-in card ──────────────────────────────────────────

function PasswordSecurityCard() {
  const { user } = useAuth();
  const isDemo = import.meta.env.VITE_DEMO_MODE === "true";
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  if (isDemo || !user) return null;

  const hasPassword = user.hasPassword;
  const lastLogin = (user.lastLoginAt && exactSyncTime(user.lastLoginAt)) || "—";

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await api.setPassword(password);
      setPassword("");
      setOpen(false);
      setDone(true);
      // hasPassword flips server-side; the label refreshes on the next /me.
    } catch (err) {
      console.error(err);
      setError("Couldn't set your password. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Surface className="p-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-canvas-sunken text-content-muted">
            <KeyRound className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h3 className="text-[15px] font-bold text-content">Password</h3>
            <p className="mt-0.5 text-[13px] font-medium text-content-muted">
              {hasPassword
                ? "A password is set for your account."
                : "No password. You sign in with an emailed code."}
            </p>
            <p className="mt-0.5 text-[12.5px] font-medium text-content-muted">
              Last signed in: {lastLogin}
            </p>
          </div>
        </div>
        {!open && (
          <Button
            variant="neutral"
            size="sm"
            className="ml-[52px] shrink-0 self-start lg:ml-0"
            onClick={() => {
              setOpen(true);
              setDone(false);
            }}
          >
            {hasPassword ? "Change" : "Set password"}
          </Button>
        )}
      </div>

      {done && !open && (
        <Alert tone="positive" className="mt-4">
          Password updated.
        </Alert>
      )}

      {open && (
        <div className="mt-4 space-y-3">
          <Field label={hasPassword ? "New password" : "Password"} hint="At least 8 characters">
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={8}
              autoComplete="new-password"
              placeholder="••••••••"
            />
          </Field>
          {error && <Alert tone="negative">{error}</Alert>}
          <div className="flex gap-2">
            <Button size="sm" onClick={save} loading={busy} disabled={busy || password.length < 8}>
              Save
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(false);
                setPassword("");
                setError("");
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </Surface>
  );
}

// ─── Passkeys card — register/list/remove Face ID / Touch ID credentials ─────

function PasskeysCard() {
  const [creds, setCreds] = useState<
    { id: string; deviceName: string | null; createdAt: string; lastUsedAt: string | null }[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirm = useConfirm();
  const supported = typeof window !== "undefined" && !!window.PublicKeyCredential;

  const load = useCallback(async () => {
    try {
      const { credentials } = await api.listPasskeys();
      setCreds(credentials);
      // Keep the native login screen's "Sign in with Face ID" gate in sync with
      // whether the account actually has any passkeys (iCloud-synced across the
      // user's devices), so a fresh install never offers a button that can't work.
      setPasskeyRegistered(credentials.length > 0);
    } catch {
      // Non-fatal: the section just shows the add button.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const addPasskey = async () => {
    setBusy(true);
    setError("");
    try {
      const { startRegistration } = await import("@simplewebauthn/browser");
      const options = await api.webauthnRegisterOptions();
      const response = await startRegistration({ optionsJSON: options as never });
      await api.webauthnRegisterVerify({ response });
      await load();
    } catch (err) {
      // NotAllowedError = the user dismissed the system prompt.
      if (err instanceof Error && err.name !== "NotAllowedError") setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const removePasskey = async (id: string) => {
    const ok = await confirm({
      title: "Remove this passkey?",
      body: "You won't be able to sign in with it anymore. You can add it again anytime.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    await api.deletePasskey(id);
    await load();
  };

  return (
    <Surface className="p-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-canvas-sunken text-content-muted">
            <Fingerprint className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h3 className="text-[15px] font-bold text-content">Face ID &amp; passkeys</h3>
            <p className="mt-0.5 text-[13px] font-medium text-content-muted">
              Skip the password on devices you trust.
            </p>
          </div>
        </div>
        {supported && (
          <Button variant="neutral" size="sm" className="ml-[52px] shrink-0 self-start lg:ml-0" onClick={addPasskey} loading={busy} disabled={busy}>
            Add passkey
          </Button>
        )}
      </div>

      {!supported && (
        <p className="mt-4 text-[13px] font-medium text-content-muted">
          This browser doesn't support passkeys.
        </p>
      )}

      {error && (
        <Alert tone="negative" className="mt-4">
          {error}
        </Alert>
      )}

      {loading ? (
        <Skeleton className="mt-4 h-10 rounded-ui-md" />
      ) : creds.length > 0 ? (
        <ul className="mt-4 divide-y divide-line border-t border-line">
          {creds.map((cr) => (
            <li key={cr.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="truncate text-[14px] font-semibold text-content">
                  {cr.deviceName || "Passkey"}
                </p>
                <p className="mt-0.5 text-[12.5px] font-medium text-content-muted">
                  Added {formatInstant(cr.createdAt, { month: "short", day: "numeric", year: "numeric" })}
                  {cr.lastUsedAt ? `, last used ${formatInstant(cr.lastUsedAt, { month: "short", day: "numeric", year: "numeric" })}` : ""}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Remove passkey"
                onClick={() => removePasskey(cr.id)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        supported && (
          <p className="mt-4 text-[13px] font-medium text-content-muted">
            No passkeys yet. Add one to sign in with Face ID on this device.
          </p>
        )
      )}
    </Surface>
  );
}

// ─── Face ID lock — native-shell app lock toggle ──────────────────────────────

function FaceIdLockCard() {
  const [enabled, setEnabled] = useState(() => isLockEnabled());
  const [available, setAvailable] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Dynamic import so the Capacitor plugin never lands in the web page chunk.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { BiometricAuth } = await import("@aparajita/capacitor-biometric-auth");
        const result = await BiometricAuth.checkBiometry();
        if (cancelled) return;
        setAvailable(result.isAvailable);
        if (!result.isAvailable) {
          setReason(result.reason || "Biometrics unavailable on this device");
        }
      } catch {
        if (!cancelled) setReason("Biometrics unavailable on this device");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = async () => {
    setError("");
    if (enabled) {
      setLockEnabled(false);
      setEnabled(false);
      return;
    }
    // Confirm Face ID works BEFORE enabling — a broken sensor would lock the
    // user out of the app on next launch.
    setBusy(true);
    try {
      const { BiometricAuth } = await import("@aparajita/capacitor-biometric-auth");
      await BiometricAuth.authenticate({ reason: "Confirm Face ID" });
      setLockEnabled(true);
      setEnabled(true);
    } catch (err) {
      // BiometryError — userCancel = the user dismissed the prompt.
      if ((err as { code?: string }).code !== "userCancel") {
        setError(err instanceof Error && err.message ? err.message : "Face ID confirmation failed.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Surface className="p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-canvas-sunken text-content-muted">
            <ScanFace className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h3 className="text-[15px] font-bold text-content">Face ID lock</h3>
            <p className="mt-0.5 text-[13px] font-medium text-content-muted">
              Require Face ID when you open the app.
            </p>
          </div>
        </div>
        <Switch
          checked={enabled}
          onChange={() => void toggle()}
          label=""
          disabled={busy || (!available && !enabled)}
          aria-label="Face ID lock"
          title="Face ID lock"
        />
      </div>

      {reason && (
        <p className="mt-4 text-[13px] font-medium text-content-muted">{reason}</p>
      )}

      {error && (
        <p role="alert" className="mt-4 text-[12.5px] font-medium text-negative">{error}</p>
      )}
    </Surface>
  );
}

// ─── Push notifications — native-shell, per device ───────────────────────────

function PushNotificationsCard() {
  // null until the plugin answers, so the switch never flashes the wrong state.
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Dynamic import so the Firebase plugin never lands in the web page chunk.
  // Read again on resume: the iOS prompt and iOS Settings both change the
  // answer while the app is in the background.
  useEffect(() => {
    let cancelled = false;
    const read = () =>
      import("../lib/push")
        .then((m) => m.getPushState())
        .then((s) => { if (!cancelled) setState(s); })
        .catch(() => { if (!cancelled) setState((prev) => prev ?? "off"); });
    void read();
    window.addEventListener("native:resume", read);
    return () => {
      cancelled = true;
      window.removeEventListener("native:resume", read);
    };
  }, []);

  const toggle = async () => {
    // Not disabled while busy: that would drop keyboard focus to the page.
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      const { setPushEnabled } = await import("../lib/push");
      setState(await setPushEnabled(state !== "on"));
    } catch {
      setError("Couldn't update notifications. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Surface className="p-5">
      <SettingRow
        icon={<Bell className="h-5 w-5" />}
        title="Push notifications"
        description={state === "blocked" ? "Notifications are off for LasagnaFi in iOS. Turn them on in the Settings app." : undefined}
        checked={state === "on"}
        onChange={() => void toggle()}
        disabled={state === null || state === "blocked"}
        busy={busy}
      />

      {error && (
        <p role="alert" className="mt-4 text-[12.5px] font-medium text-negative">{error}</p>
      )}
    </Surface>
  );
}

// ─── Display — the device-local look settings ────────────────────────────────

/**
 * The only place either toggle can be reached on a phone: the mobile header
 * carries one chrome button and the drawer carries none.
 */
function DisplayCard() {
  const { mode, toggle: toggleMode } = useUiMode();
  const hidden = isAmountsHidden();

  return (
    <Surface className="p-5">
      <SettingRow
        icon={<Moon className="h-5 w-5" />}
        title="Dark mode"
        checked={mode === "dark"}
        onChange={() => toggleMode()}
      />
      <div className="my-4 h-px bg-line" />
      <SettingRow
        icon={<EyeOff className="h-5 w-5" />}
        title="Hide amounts"
        description="Replace dollar amounts with dots so nothing shows on a shared screen."
        checked={hidden}
        onChange={setAmountsHidden}
      />
    </Surface>
  );
}

function SettingRow({ icon, title, description, checked, onChange, disabled, busy }: {
  icon: React.ReactNode;
  title: string;
  description?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const descriptionId = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      {/* The icon pairs with the TITLE, so it tops out with it once there is a
          description to wrap: on a phone "Hide amounts" runs to three lines and
          centring dropped the icon a line and a half below its own heading. A
          title on its own has nothing to top-align to, so that row centres. */}
      <div className={cn("flex min-w-0 gap-3", description ? "items-start" : "items-center")}>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-canvas-sunken text-content-muted">
          {icon}
        </span>
        <div className="min-w-0">
          <h3 className="text-[15px] font-bold text-content">{title}</h3>
          {description && <p id={descriptionId} className="mt-0.5 text-[13px] font-medium text-content-muted">{description}</p>}
        </div>
      </div>
      <div className="shrink-0">
        <Switch
          checked={checked}
          onChange={onChange}
          label=""
          disabled={disabled}
          aria-busy={busy}
          aria-describedby={description ? descriptionId : undefined}
          aria-label={title}
          title={title}
        />
      </div>
    </div>
  );
}

// ─── Group header — a section heading over a band of cards ───────────────────

function GroupHeader({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="px-1">
      <h2 className="text-[18px] font-semibold leading-snug text-content">{title}</h2>
      {hint && <p className="mt-1 text-[13px] font-medium text-content-muted">{hint}</p>}
    </div>
  );
}

// ─── Detail card — icon + title + Edit, with a definition grid or edit form ──

interface DetailRow {
  label: string;
  value: string;
  muted?: boolean;
  money?: boolean;
  /** Shown under the field, across the card (a suggestion about it). */
  after?: React.ReactNode;
}

interface DetailCardProps {
  icon: React.ReactNode;
  title: string;
  rows: DetailRow[];
  loading: boolean;
  editable: boolean;
  expanded: boolean;
  onEdit: () => void;
  children?: React.ReactNode;
}

function DetailCard({ icon, title, rows, loading, editable, expanded, onEdit, children }: DetailCardProps) {
  return (
    <Surface pad="none" className="overflow-hidden">
      <div className="flex items-center gap-3.5 px-5 py-4 sm:px-6">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-[var(--ui-accent-soft)] text-[rgb(var(--ui-accent-ink))]">
          {icon}
        </span>
        <h3 className="min-w-0 flex-1 font-editorial text-[17px] sm:text-[19px] font-bold leading-[1.15] tracking-[-0.018em] text-content">
          {title}
        </h3>
        {editable && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onEdit}
            aria-expanded={expanded}
            trailingIcon={
              expanded ? <X className="h-4 w-4" /> : <Pencil className="h-3.5 w-3.5" />
            }
          >
            {/* Icon only on a phone, so the title keeps one line. */}
            <span className="sr-only sm:not-sr-only">{expanded ? "Close" : "Edit"}</span>
          </Button>
        )}
      </div>

      <div className="border-t border-line px-5 py-5 sm:px-6">
        {loading ? (
          <div className="grid grid-cols-1 gap-x-8 gap-y-5 xl:grid-cols-2">
            {rows.map((_, i) => (
              <div key={i} className="flex items-center justify-between sm:block sm:space-y-2">
                <Skeleton className="h-2.5 w-20 rounded-full" />
                <Skeleton className={cn("h-3.5 rounded-full", ["w-28", "w-24", "w-32", "w-20"][i % 4])} />
              </div>
            ))}
          </div>
        ) : (
          <AnimatePresence initial={false} mode="wait">
            {expanded && editable ? (
              <motion.div
                key="edit"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                {children}
              </motion.div>
            ) : (
              <motion.div
                key="rows"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="grid grid-cols-1 gap-x-8 gap-y-3.5 sm:gap-y-5 xl:grid-cols-2"
              >
                {/* A phone gets one line per field, label left and value right,
                    so the card is half as tall. */}
                {rows.map((r) => (
                  <div key={r.label} className={cn("flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 sm:block", r.after && "xl:col-span-2")}>
                    <div className="shrink-0 text-[14px] font-medium text-content-muted sm:text-[12.5px] sm:font-semibold">
                      {r.label}
                    </div>
                    <div
                      className={cn(
                        "min-w-0 break-words text-right text-[15px] font-semibold text-content sm:mt-1 sm:text-left sm:text-[15.5px]",
                        r.money && "ui-tnum",
                        r.muted && "font-medium text-content-faint",
                      )}
                    >
                      {r.value}
                    </div>
                    {r.after}
                  </div>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </div>
    </Surface>
  );
}

// ─── NavCard — a settings row that navigates somewhere ───────────────────────

function NavCard({
  icon, label, sub, onClick,
}: { icon: React.ReactNode; label: string; sub?: string; onClick: () => void }) {
  return (
    <Surface pad="none" interactive className="group">
      <button
        type="button"
        onClick={onClick}
        className="flex min-h-touch w-full items-center gap-3.5 px-5 py-4 text-left sm:px-5"
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-[var(--ui-accent-soft)] text-[rgb(var(--ui-accent-ink))]">
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-editorial text-[17px] font-bold leading-[1.15] tracking-[-0.018em] text-content transition-colors group-hover:text-[rgb(var(--ui-brand-ink))]">{label}</span>
          {sub && <span className="mt-0.5 block text-[12.5px] font-medium text-content-muted">{sub}</span>}
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-content-muted transition-transform group-hover:translate-x-0.5 group-hover:text-[rgb(var(--ui-brand-ink))]" />
      </button>
    </Surface>
  );
}

// ─── Delete account — re-authentication + typed-DELETE confirmation ──────────
// Password accounts confirm with the password, passwordless ones with an
// emailed code, matching how each signs in.

function DeleteAccountCard() {
  const { user } = useAuth();
  const isDemo = import.meta.env.VITE_DEMO_MODE === "true";
  const usesPassword = Boolean(user?.hasPassword);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [secret, setSecret] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  // A rejected password or code belongs under its field. Anything else (a
  // household that still has members, a network failure) belongs to the panel.
  const [errorOnSecret, setErrorOnSecret] = useState(false);
  // Without this the card says the same thing before and after a resend, so a
  // user who got no email cannot tell the button did anything.
  const [resent, setResent] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const secretRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Mobile: the panel expands behind the fixed tab bar — bring it into view
  // (again when an error alert grows it).
  useEffect(() => {
    if (open) panelRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [open, error]);

  // Send the user back to the field that was rejected. It has to wait for the
  // render that re-enables it, since focus() does nothing on a disabled input.
  useEffect(() => {
    if (errorOnSecret) secretRef.current?.focus();
  }, [errorOnSecret]);

  // A failure that belongs to no field leaves focus nowhere, because disabling
  // the pressed button blurs it. Park focus on the panel so Tab carries on here
  // rather than restarting at the top of the page.
  useEffect(() => {
    if (open && error && !errorOnSecret) panelRef.current?.focus();
  }, [open, error, errorOnSecret]);

  const start = async () => {
    setSending(true);
    setError("");
    try {
      if (!usesPassword) await api.requestDeletionCode();
      setSecret("");
      setConfirmText("");
      setResent(false);
      hapticWarning(); // warn as the destructive panel opens (ConfirmDialog precedent)
      setOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a verification code.");
    } finally {
      setSending(false);
    }
  };

  // "Delete…" is hidden while the panel is open, so `sending` is free to reuse.
  const resend = async () => {
    setSending(true);
    setError("");
    // Cleared first, so a second resend changes the line again rather than
    // leaving it already reading as sent.
    setResent(false);
    try {
      await api.requestDeletionCode();
      setResent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a verification code.");
    } finally {
      setSending(false);
    }
  };

  const confirmDelete = async () => {
    setDeleting(true);
    setError("");
    setErrorOnSecret(false);
    try {
      await api.deleteAccount(usesPassword ? { password: secret } : { code: secret.trim() });
      // The API already cleared the session cookie — drop the native token
      // and hard-reload to the signed-out landing page.
      setNativeToken(null);
      window.location.href = "/";
    } catch (err) {
      const rejected = (err as { status?: number }).status === 401;
      setError(err instanceof Error ? err.message : "Could not delete your account.");
      setErrorOnSecret(rejected);
      setDeleting(false);
    }
  };

  const close = () => {
    setOpen(false);
    setSecret("");
    setConfirmText("");
    setError("");
    setErrorOnSecret(false);
    setResent(false);
    // "Delete…" unmounts while the panel is open, so focus has to be put back.
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  // Trimmed: the iOS predictive bar appends a space to a tapped word, and that
  // space is not a mistake the user can see.
  const typed = confirmText.trim();
  const canConfirm = secret.trim().length > 0 && typed === "DELETE";
  // Silence while the word is still being typed, complain once it cannot match.
  const confirmError = typed && !"DELETE".startsWith(typed) ? "Type DELETE exactly." : undefined;

  // The API rejects demo sessions anyway — don't show them a dead end.
  if (!canDeleteAccount(user, isDemo)) return null;

  return (
    <Surface className="p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-negative-soft text-negative">
            <Trash2 className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h3 className="text-[15px] font-bold text-content">Delete account</h3>
            <p className="mt-0.5 text-[13px] font-medium text-content-muted">
              {user.role === "owner"
                ? "Permanently delete your account and data."
                : "Permanently delete your account. The household and its data stay with its owner."}
            </p>
          </div>
        </div>
        {!open && (
          <Button ref={triggerRef} variant="destructive" size="sm" onClick={start} loading={sending} disabled={sending}>
            Delete…
          </Button>
        )}
      </div>

      {error && !open && (
        <Alert tone="negative" className="mt-4">
          {error}
        </Alert>
      )}

      {open && (
        <div ref={panelRef} tabIndex={-1} className="mt-4 space-y-3 focus:outline-none">
          {usesPassword ? (
            <Field label="Password" error={errorOnSecret ? error : undefined}>
              <Input
                ref={secretRef}
                type="password"
                autoComplete="current-password"
                autoFocus
                invalid={errorOnSecret}
                disabled={deleting}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="••••••••"
              />
            </Field>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <p className={cn("text-[13px] font-medium", resent ? "text-positive" : "text-content-muted")}>
                  {resent ? "New code sent to" : "We sent a code to"} {user.email}.
                </p>
                {/* The negative margins cancel the ghost padding, so the label lines up with
                    the field edge below it and with the copy when it wraps to its own line */}
                <Button variant="ghost" size="sm" className="-ml-3.5 -mr-3.5" onClick={resend} loading={sending} disabled={sending || deleting}>
                  Resend code
                </Button>
              </div>
              <Field label="Verification code" error={errorOnSecret ? error : undefined}>
                <Input
                  ref={secretRef}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  invalid={errorOnSecret}
                  disabled={deleting}
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="123456"
                />
              </Field>
            </>
          )}
          <Field label={'Type "DELETE" to confirm'} error={confirmError}>
            <Input
              autoComplete="off"
              invalid={Boolean(confirmError)}
              disabled={deleting}
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
            />
          </Field>
          {error && !errorOnSecret && <Alert tone="negative">{error}</Alert>}
          <div className="flex gap-2">
            <Button
              variant="destructive"
              size="sm"
              onClick={confirmDelete}
              loading={deleting}
              disabled={deleting || !canConfirm}
            >
              Permanently delete
            </Button>
            {/* Disabled mid-flight: closing the panel does not abort the request,
                so an enabled Cancel would read as an undo that never happened. */}
            <Button variant="ghost" size="sm" onClick={close} disabled={deleting}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </Surface>
  );
}

// ─── Plan & billing ──────────────────────────────────────────────────────────

const PRO_FEATURES = [
  "Up to 50 connected institutions",
  'Manual "Sync now"',
  "Premium AI models",
];

const FREE_FEATURES = [
  "Up to 2 connected institutions",
  "Daily auto-sync",
  "Basic AI model",
];

function FeatureList({ features, tone = "brand" }: { features: string[]; tone?: "brand" | "accent" }) {
  const checkClass = tone === "accent" ? "text-[rgb(var(--ui-accent-ink))]" : "text-brand";
  return (
    <ul className="flex flex-col gap-2">
      {features.map((f) => (
        <li key={f} className="flex items-start gap-2 text-[13px] font-medium text-content-secondary">
          <Check className={cn("h-3.5 w-3.5 shrink-0", checkClass)} strokeWidth={2.5} /> {f}
        </li>
      ))}
    </ul>
  );
}

function PlanCard() {
  const { status, loading, refresh } = useBilling();
  const [upgrading, setUpgrading] = useState(false);
  const [managing, setManaging] = useState(false);
  const [error, setError] = useState("");

  // After Stripe Checkout redirects back with ?upgraded=1, the webhook that
  // flips the plan may land a beat later — so refresh now and again shortly.
  // (The "Welcome to Pro" banner now renders at the top of the page — see Settings.)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("upgraded") !== "1") return;
    refresh();
    const t = setTimeout(() => refresh(), 2000);
    return () => clearTimeout(t);
  }, [refresh]);

  const handleUpgrade = async () => {
    setUpgrading(true);
    setError("");
    try {
      await startUpgrade();
    } catch (err) {
      console.error(err);
      setError("Couldn't start the upgrade. Try again in a moment.");
    } finally {
      // On native, startUpgrade resolves once the browser sheet is presented (the
      // page stays mounted), so always reset — otherwise the button stays stuck.
      setUpgrading(false);
    }
  };

  const handleManage = async () => {
    setManaging(true);
    setError("");
    try {
      await openPortal();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to open billing portal");
    } finally {
      setManaging(false);
    }
  };

  // US storefront apps may link out to external web checkout (post-May-2025
  // Apple guideline update); the native shell opens Stripe Checkout in a
  // browser sheet.
  const isPro = status?.plan === "pro";
  const periodDate = status?.currentPeriodEnd
    ? formatInstant(status.currentPeriodEnd, { month: "long", day: "numeric", year: "numeric" })
    : null;
  const cancelScheduled = !!status?.cancelAtPeriodEnd;
  // When a cancellation is scheduled, the subscription is still active (Pro)
  // until the period end — so show "Cancels on" instead of "Renews".
  const periodLabel = periodDate
    ? `${cancelScheduled ? "Cancels" : "Renews"} ${periodDate}`
    : null;

  const summary = isPro
    ? cancelScheduled
      ? (periodLabel ?? "Cancels at period end")
      : `${(status?.subscriptionStatus ?? "active").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}${periodLabel ? `, ${periodLabel.charAt(0).toLowerCase()}${periodLabel.slice(1)}` : ""}`
    : "Upgrade any time";

  return (
    <Surface pad="none" className="overflow-hidden">
      <div className="flex items-center gap-3.5 px-5 py-4 sm:px-6">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-ui-md bg-[var(--ui-accent-soft)] text-[rgb(var(--ui-accent-ink))]">
          <Sparkles className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <span className="block font-editorial text-[17px] sm:text-[19px] font-bold leading-[1.15] tracking-[-0.018em] text-content">
            {isPro ? "Pro" : "Free plan"}
          </span>
          <span className="mt-0.5 block truncate text-[12.5px] font-medium text-content-muted">{summary}</span>
        </div>
        {/* No "Active" badge beside a summary that already opens with the word.
            The badge earns its place only when it says something the line does
            not, which is why Canceling keeps one. */}
        {isPro && cancelScheduled && <Badge tone="caution" size="sm">Canceling</Badge>}
      </div>

      <div className="border-t border-line px-5 py-5 sm:px-6">
        {loading ? (
          <div className="space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center justify-between">
                <Skeleton className={cn("h-3 rounded-full", ["w-32", "w-36", "w-40"][i])} />
                <Skeleton className="h-3 w-12 rounded-full" />
              </div>
            ))}
          </div>
        ) : isPro ? (
          <div className="flex flex-col items-start gap-5">
            <FeatureList features={PRO_FEATURES} />
            {cancelScheduled && periodDate && (
              <p className="text-[13px] leading-relaxed text-content-muted">
                Your subscription is set to cancel on {periodDate}. You'll keep Pro until then, and
                you can reactivate any time from Manage subscription.
              </p>
            )}
            <Button variant="neutral" onClick={handleManage} disabled={managing} loading={managing}>
              {managing ? "Redirecting…" : "Manage subscription"}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-5">
            <div className="grid w-full grid-cols-1 gap-3 xl:grid-cols-2">
              <div className="rounded-ui-lg border border-line bg-canvas-sunken p-4">
                <div className="mb-2.5 flex items-baseline justify-between">
                  <p className="text-[13px] font-bold text-content">Free</p>
                  <p className="text-[12px] font-semibold text-content-muted">Current</p>
                </div>
                <FeatureList features={FREE_FEATURES} />
              </div>
              <div className="rounded-ui-lg border border-[var(--ui-accent-soft)] bg-[var(--ui-accent-soft)] p-4 ring-1 ring-inset ring-[var(--ui-accent-soft)]">
                <div className="mb-2.5 flex items-baseline justify-between">
                  <p className="text-[13px] font-bold text-[rgb(var(--ui-accent-ink))]">Pro</p>
                  <p className="text-[12px] font-bold text-[rgb(var(--ui-accent-ink))] ui-tnum">$11.99/mo</p>
                </div>
                <FeatureList features={PRO_FEATURES} tone="accent" />
              </div>
            </div>
            <Button onClick={handleUpgrade} disabled={upgrading} loading={upgrading} leadingIcon={<Sparkles className="h-4 w-4" />}>
              {upgrading ? "Redirecting…" : "Upgrade to Pro"}
            </Button>
          </div>
        )}

        {error && <p role="alert" className="mt-3 text-[13px] font-semibold text-negative">{error}</p>}
      </div>
    </Surface>
  );
}

// ─── Switch — brand toggle ───────────────────────────────────────────────────

function Switch({
  checked, onChange, label, disabled, title, "aria-label": ariaLabel, "aria-describedby": ariaDescribedBy, "aria-busy": ariaBusy,
}: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; title?: string; "aria-label"?: string; "aria-describedby"?: string; "aria-busy"?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      aria-busy={ariaBusy}
      onClick={() => { hapticLight(); onChange(!checked); }}
      disabled={disabled}
      title={title}
      className="ui-focus flex min-h-touch w-full items-center gap-3 rounded-ui-md text-left disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <span
        className={cn(
          "relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors duration-150 ease-ui",
          checked ? "bg-brand" : "bg-line-strong",
        )}
      >
        <span
          className={cn(
            "inline-block h-[18px] w-[18px] rounded-full bg-panel shadow-ui-sm transition-transform duration-150 ease-ui",
            checked ? "translate-x-[18px]" : "translate-x-[2px]",
          )}
        />
      </span>
      {/* No span when there is no label: an empty one still takes the gap, and
          those 12px pushed every unlabelled track off the card's right edge. */}
      {label && <span className="text-[13.5px] font-medium text-content-secondary">{label}</span>}
    </button>
  );
}

// ─── Edit panels ─────────────────────────────────────────────────────────────

interface EditPanelProps {
  formData: {
    dateOfBirth: string;
    annualIncome: string;
    filingStatus: string;
    stateOfResidence: string;
    riskTolerance: string;
    workplaceContributionPercent: string;
    retirementAge: string;
    employmentType: string;
    dependentCount: string;
    hasHDHP: boolean;
    isPSLFEligible: boolean;
  };
  setFormData: React.Dispatch<React.SetStateAction<EditPanelProps['formData']>>;
  saving: boolean;
  saveError?: string | null;
  onCancel: () => void;
  onSave: () => void;
}

function PersonalEditPanel({ formData, setFormData, saving, saveError, onCancel, onSave }: EditPanelProps) {
  // Inline validation (visual only — never blocks save, matching prior behavior).
  const stateError = formData.stateOfResidence.length === 1 ? "Use a 2-letter code" : undefined;
  const retAgeNum = Number(formData.retirementAge);
  const retAgeError = formData.retirementAge && (retAgeNum < 30 || retAgeNum > 100) ? "Between 30 and 100" : undefined;
  const depNum = Number(formData.dependentCount);
  const depError = formData.dependentCount && (depNum < 0 || depNum > 10) ? "Between 0 and 10" : undefined;
  const maxDob = latestAdultBirthDate();
  const dobError = formData.dateOfBirth && formData.dateOfBirth > maxDob ? "You need to be 18 or older to use LasagnaFi." : undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Field label="Date of birth" error={dobError}>
          <Input
            type="date"
            max={maxDob}
            invalid={!!dobError}
            value={formData.dateOfBirth}
            onChange={(e) => setFormData((f) => ({ ...f, dateOfBirth: e.target.value }))}
          />
        </Field>

        <Field label="State of residence" hint="2-letter code" error={stateError}>
          <Input
            type="text"
            maxLength={2}
            invalid={!!stateError}
            value={formData.stateOfResidence}
            onChange={(e) => setFormData((f) => ({ ...f, stateOfResidence: e.target.value }))}
            placeholder="CA"
            className="uppercase"
          />
        </Field>

        <Field label="Filing status">
          <OptionMenu
            portal
            ariaLabel="Filing status"
            value={formData.filingStatus}
            triggerLabel={formData.filingStatus ? undefined : "Choose one"}
            options={FILING_STATUS_OPTIONS}
            onChange={(filingStatus) => setFormData((f) => ({ ...f, filingStatus }))}
          />
        </Field>

        <Field label="Risk tolerance">
          <OptionMenu
            portal
            ariaLabel="Risk tolerance"
            value={formData.riskTolerance}
            triggerLabel={formData.riskTolerance ? undefined : "Choose one"}
            options={RISK_TOLERANCE_OPTIONS}
            onChange={(riskTolerance) => setFormData((f) => ({ ...f, riskTolerance }))}
          />
        </Field>

        <Field label="Retirement age" error={retAgeError}>
          <Input
            type="number"
            min={30}
            max={100}
            invalid={!!retAgeError}
            value={formData.retirementAge}
            onChange={(e) => setFormData((f) => ({ ...f, retirementAge: e.target.value }))}
            placeholder="65"
            className="ui-tnum"
          />
        </Field>

        <Field label="Number of dependents" error={depError}>
          <Input
            type="number"
            min={0}
            max={10}
            invalid={!!depError}
            value={formData.dependentCount}
            onChange={(e) => setFormData((f) => ({ ...f, dependentCount: e.target.value }))}
            placeholder="0"
            className="ui-tnum"
          />
        </Field>
      </div>

      <div className="flex flex-col gap-1 rounded-ui-md bg-canvas-sunken px-4 py-2">
        <Switch
          checked={formData.hasHDHP}
          onChange={(v) => setFormData((f) => ({ ...f, hasHDHP: v }))}
          label="Enrolled in a high-deductible health plan (HDHP)"
        />
        <Switch
          checked={formData.isPSLFEligible}
          onChange={(v) => setFormData((f) => ({ ...f, isPSLFEligible: v }))}
          label="Work in public service (PSLF eligible)"
        />
      </div>

      {saveError && (
        <p role="alert" className="text-[12.5px] font-medium text-negative">{saveError}</p>
      )}

      <div className="flex gap-2 pt-1">
        <Button onClick={onSave} disabled={saving || !!dobError} loading={saving}>
          {saving ? "Saving…" : "Save changes"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

/** The match field's id, which stage 2's "Add your match details" (/profile?edit=income) focuses. */
const MATCH_TEXT_ID = "employer-match-text";
/** The match follow-ups' ids, focused by Edit and by the deep link when that number is what is missing. */
const MATCH_RATE_ID = "employer-match-rate";
const MATCH_LIMIT_ID = "employer-match-limit";

/** A percent input with the % suffix onboarding uses, in Field's frame (label, control, error). */
function PercentField({ id, label, error, value, max, onChange }: {
  id: string;
  label: string;
  error?: string;
  value: string;
  max: number;
  onChange: (v: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type="number"
          min={0}
          max={max}
          step={0.5}
          invalid={!!error}
          aria-describedby={error ? `${id}-desc` : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="pr-9 ui-tnum"
        />
        <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-sm text-content-faint" aria-hidden>%</span>
      </div>
      {error && (
        <p id={`${id}-desc`} className="flex items-center gap-1.5 text-[12px] font-medium text-negative">
          <AlertCircle className="h-3.5 w-3.5" aria-hidden />
          {error}
        </p>
      )}
    </div>
  );
}

function IncomeEditPanel({ formData, setFormData, saving, saveError, onCancel, onSave, profile, match, setMatch }: EditPanelProps & {
  profile: FinancialProfile | null;
  match: MatchDraft;
  setMatch: React.Dispatch<React.SetStateAction<MatchDraft>>;
}) {
  const editMatch = (patch: Partial<MatchDraft>) => setMatch((m) => ({ ...m, ...patch }));
  const view = matchFormView(match, profile);
  const matchError = matchErrors(match);
  const showContribution = match.plan === "yes";
  const contributionNum = Number(formData.workplaceContributionPercent);
  // Blocks Save: the journey and the plan are worked out from it.
  const contributionError =
    showContribution && formData.workplaceContributionPercent && (contributionNum < 0 || contributionNum > 100)
      ? "Between 0 and 100"
      : undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Field label="Employment type" className="sm:col-span-2">
          <OptionMenu
            portal
            ariaLabel="Employment type"
            value={formData.employmentType}
            options={[
              { value: "w2", label: "W2 employee" },
              { value: "self_employed", label: "Self-employed" },
              { value: "1099", label: "1099 / contractor" },
              { value: "business_owner", label: "Business owner" },
            ]}
            onChange={(employmentType) => setFormData((f) => ({ ...f, employmentType }))}
          />
        </Field>

        <Field label="Annual gross income" className="xl:col-span-2">
          <MoneyInput
            type="number"
            min={0}
            step={1000}
            value={formData.annualIncome}
            onChange={(e) => setFormData((f) => ({ ...f, annualIncome: e.target.value }))}
            placeholder="72000"
            className="ui-tnum"
            leadingIcon={<span className="text-[13px]">$</span>}
          />
        </Field>

        <Field label="Workplace retirement plan" className="xl:col-span-2">
          <SegmentedControl<PlanAnswer>
            aria-label="Workplace retirement plan"
            stretch={false}
            value={match.plan}
            onChange={(plan) => editMatch({ plan })}
            options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]}
          />
        </Field>

        {match.plan === "yes" && (
          <Field
            label="How does your employer match?"
            className="xl:col-span-2"
            hint={view.line ? (
              <span aria-live="polite">
                {view.line}
                {view.canEdit && (
                  <>
                    {" "}
                    <button
                      type="button"
                      onClick={() => {
                        editMatch({ editing: true });
                        // Edit leaves the page, so focus goes to the first number it opens.
                        window.setTimeout(() => document.querySelector<HTMLElement>(`#${MATCH_RATE_ID} [role="radio"]`)?.focus(), 30);
                      }}
                      aria-label="Edit employer match"
                      className="ui-focus relative rounded-ui-sm font-semibold text-[rgb(var(--ui-brand-ink))] underline-offset-2 hover:underline before:absolute before:-inset-x-2 before:-inset-y-3 before:content-['']"
                    >
                      Edit
                    </button>
                  </>
                )}
              </span>
            ) : undefined}
          >
            <Textarea
              id={MATCH_TEXT_ID}
              rows={2}
              maxLength={MATCH_TEXT_MAX}
              value={match.text}
              onChange={(e) => editMatch({ text: e.target.value })}
              placeholder={MATCH_TEXT_PLACEHOLDER}
              className="min-h-[4.5rem] max-h-[12rem] resize-none [field-sizing:content]"
            />
          </Field>
        )}

        {match.plan === "yes" && view.askRate && (
          <Field label={ASK_RATE} error={matchError.rate}>
            <div id={MATCH_RATE_ID} className="flex flex-wrap items-center gap-2">
              <SegmentedControl<RateChoice>
                aria-label={ASK_RATE}
                stretch={false}
                value={rateChoice(match) as RateChoice}
                onChange={(c) => editMatch(pickRate(match, c))}
                options={MATCH_RATE_OPTIONS}
              />
              {rateChoice(match) === "other" && (
                <div className="relative w-[104px]">
                  <Input
                    type="number"
                    min={0}
                    max={200}
                    aria-label="Match rate, percent"
                    invalid={!!matchError.rate}
                    value={match.rate}
                    onChange={(e) => editMatch({ rate: e.target.value, numbersTouched: true })}
                    className="pr-9 ui-tnum"
                  />
                  <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-sm text-content-faint" aria-hidden>%</span>
                </div>
              )}
            </div>
          </Field>
        )}

        {match.plan === "yes" && view.askLimit && (
          <PercentField
            id={MATCH_LIMIT_ID}
            label={ASK_LIMIT}
            error={matchError.limit}
            value={match.limit}
            max={100}
            onChange={(limit) => editMatch({ limit, numbersTouched: true })}
          />
        )}

        {showContribution && (
          <PercentField
            id="workplace-contribution"
            label="How much of your pay do you put in?"
            error={contributionError}
            value={formData.workplaceContributionPercent}
            max={100}
            onChange={(v) => setFormData((f) => ({ ...f, workplaceContributionPercent: v }))}
          />
        )}
      </div>

      {saveError && (
        <p role="alert" className="text-[12.5px] font-medium text-negative">{saveError}</p>
      )}

      <div className="flex gap-2 pt-1">
        <Button onClick={onSave} disabled={saving || !!contributionError || !!matchError.rate || !!matchError.limit} loading={saving}>
          {saving ? "Saving…" : "Save changes"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
