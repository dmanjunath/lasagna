import type {
  DefaultWaiting, FinancialPlanView, PlanDive, PlanGoalLine, PlanJourneyPosition, PlanNowStep, PlanPhaseView, PlanProgressRow, PlanRisk, PlanSectionKey, PlanStand,
  ScenarioGroup, ScenarioHeadline, ScenarioRow, ScenarioSource, ScenarioVersionSummary, ScenarioVersionView, VersionReason,
} from './api';
import { stagePillLabel } from './journey';
import { formatInstant } from './utils';
import type { ReadinessVerdict, RetirementReadinessSection, ScheduleFlags, ScheduleRow } from './types';

/**
 * Financial scenarios' rules (spec §12), in one place for the web pages and
 * the iOS screens: copy, links, version and reason lines, the headline
 * figures against the Default, and the usage limit in the viewer's time.
 * Pure and React free (type-only imports from ./api).
 */

export type PlanGroup = ScenarioGroup;

export function usd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(value);
}

/** "$400", for a figure under a heading that already says "Each month". */
export function amountLine(amount: number): string {
  return usd(amount);
}

/** "$400 a month". */
export function monthlyLine(amount: number): string {
  return `${usd(amount)} a month`;
}

/** How much of what is left each month the plan puts to work. Null when nothing is left, which the summary already explains. */
export function allocatedLine(plan: Pick<FinancialPlanView, 'allocatedMonthly' | 'monthlyFreeCash'>): string | null {
  if (plan.monthlyFreeCash <= 0) return null;
  if (plan.allocatedMonthly >= plan.monthlyFreeCash) return `All ${usd(plan.monthlyFreeCash)} you have left each month`;
  return `${usd(plan.allocatedMonthly)} of the ${usd(plan.monthlyFreeCash)} you have left each month`;
}

/** "Updated Nov 26, 2026", in the viewer's time zone. */
export function updatedLine(writtenAt: string): string {
  return `Updated ${formatInstant(writtenAt, { month: 'short', day: 'numeric', year: 'numeric' })}`;
}

/** A title as the middle of a sentence: "Pay down the card" reads "pay down the card". */
function lowerFirst(t: string): string {
  return t.charAt(0).toLowerCase() + t.slice(1);
}

/** The drill link to a journey item's page. Plain words: people do not remember journey step numbers. */
const SEE_IN_JOURNEY = 'See it in your journey';

/** The way out of a waiting state, when the household can act: both missing-data states are fixed by connecting an account. */
export function waitingAction(status: DefaultWaiting): { label: string; href: string } | null {
  return status === 'needs-accounts' || status === 'needs-spending'
    ? { label: 'Connect an account', href: '/accounts' }
    : null;
}

export const SCENARIOS_HREF = '/scenarios';
export const DEFAULT_SCENARIO_TITLE = 'Default scenario';
/** The list page with the New scenario sheet open. Opened once, then the query is dropped. */
export const NEW_SCENARIO_HREF = '/scenarios?new=1';
export const RETIREMENT_AGE_HREF = '/profile#financial';
/** The Default's In retirement section, from the Retirement page. The detail page scrolls to the hash. #in-retirement stays as an alias anchor so old links land. */
export const DEFAULT_RETIREMENT_HREF = '/scenarios/default#readiness';

export function opensNewScenario(search: string): boolean {
  return new URLSearchParams(search).get('new') === '1';
}

export function scenarioHref(id: string, version?: number): string {
  return `/scenarios/${id}${version ? `?v=${version}` : ''}`;
}

/** Old links to the plan pages, where they land now (or null when the path is not one). */
export function scenarioRedirect(pathname: string, search: string): string | null {
  if (pathname === '/plans' || pathname === '/financial-plans') return SCENARIOS_HREF;
  const report = /^\/financial-plans\/([^/]+)$/.exec(pathname);
  if (report) return `/scenarios/${report[1]}`;
  if (pathname === '/retirement' && new URLSearchParams(search).get('tab') === 'plans') return SCENARIOS_HREF;
  return null;
}

/** A title or a scenario's text as said, for comparing: no "What if", case or punctuation. */
function plainWords(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}$%]+/gu, ' ').trim().replace(/^what if\s+/, '');
}

/** The scenario text for the quote under the title, or null when it only says the title again. */
export function scenarioQuote(title: string, text: string | null): string | null {
  if (!text?.trim()) return null;
  return plainWords(text) === plainWords(title) ? null : text;
}

/** "Nov 26", in the viewer's time zone. */
export function shortDate(iso: string): string {
  return formatInstant(iso, { month: 'short', day: 'numeric' });
}

/** Where a group's work is: its stage, the goal, the Protection checklist, or the New goal form for a goal the scenario starts. */
export function groupHref(group: Pick<PlanGroup, 'kind' | 'purpose' | 'title' | 'totalMonthly' | 'newGoal'>): string {
  if (group.kind === 'stage') return `/financial-level?step=${group.purpose}`;
  if (group.kind === 'goal') return `/plans/savings/${group.purpose.slice('goal:'.length)}`;
  if (group.kind === 'new-goal' && group.newGoal) {
    const q = new URLSearchParams({ kind: group.newGoal.category, name: group.title, monthly: String(group.totalMonthly) });
    if (group.newGoal.targetAmount != null) q.set('target', String(group.newGoal.targetAmount));
    if (group.newGoal.wantedBy) q.set('by', group.newGoal.wantedBy);
    return `/goals/new?${q}`;
  }
  return '/financial-level?section=protection';
}

/**
 * What a household with no Default scenario yet is told. Each line is true of
 * the daily run that writes it: it is promised within a day only before any
 * write has failed, since after two failures the next try may be 3 days off.
 */
export const WAITING_COPY: Record<DefaultWaiting, { title: string; body: string }> = {
  'needs-accounts': { title: 'No Default scenario yet', body: 'Connect an account and your Default scenario is written within a day.' },
  'needs-spending': {
    title: 'No Default scenario yet',
    body: 'Your Default scenario splits what you have left after your spending each month. Connect the checking or card account you spend from and it is written within a day.',
  },
  pending: { title: 'No Default scenario yet', body: 'Your Default scenario is written within a day.' },
  delayed: { title: 'No Default scenario yet', body: 'Your Default scenario is on its way.' },
};

export function defaultFiguresLine(d: { allocatedMonthly: number | null; monthlyFreeCash: number | null }): string | null {
  if (d.allocatedMonthly == null || d.monthlyFreeCash == null || d.monthlyFreeCash <= 0) return null;
  if (d.allocatedMonthly >= d.monthlyFreeCash) return `All ${usd(d.monthlyFreeCash)} put to work each month`;
  return `${usd(d.allocatedMonthly)} of ${usd(d.monthlyFreeCash)} put to work each month`;
}

export function oddsLine(rate: number): string {
  return `${rate}% retirement odds`;
}

export function versionsLine(n: number): string {
  return n === 1 ? '1 version' : `${n} versions`;
}

export function sourceLine(s: Pick<ScenarioSource, 'title' | 'version' | 'isDefault'>): string {
  return s.isDefault || s.version == null ? `From ${s.title}` : `From ${s.title}, version ${s.version}`;
}

export function rowStatus(row: Pick<ScenarioRow, 'versionCount' | 'latest' | 'updatedAt'>): { text: string; tone: 'muted' | 'negative'; busy: boolean } {
  const l = row.latest;
  if (l?.status === 'writing') return { text: row.versionCount === 0 ? 'Writing' : `Writing version ${l.version}`, tone: 'muted', busy: true };
  if (l?.status === 'failed') return { text: `Couldn't write version ${l.version}`, tone: 'negative', busy: false };
  return { text: updatedLine(row.updatedAt), tone: 'muted', busy: false };
}

export function pickerLabel(p: { shown: number; latestReady: number; writing: number | null }): string {
  if (p.writing !== null && p.shown === p.latestReady) return `Version ${p.writing} (writing)`;
  return `Version ${p.shown} of ${p.latestReady}`;
}

export function reasonLine(v: Pick<ScenarioVersionSummary, 'reason' | 'feedback' | 'baseVersion'>, sourceTitle: string | null): string {
  switch (v.reason) {
    case 'feedback':
      return `Your feedback: ${v.feedback ?? ''}`.trim();
    case 'fork':
      return `Forked from ${sourceTitle ?? 'another scenario'}, version ${v.baseVersion}`;
    case 'monthly':
      return 'Monthly update';
    case 'changed':
      return 'Updated after your accounts changed';
    default:
      return 'First version';
  }
}

/** The line above "What changed": the feedback that asked for it, or where a first version started. Null on the Default. */
export function whatChangedLead(
  v: { version: number; reason: VersionReason; feedback: string | null },
  source: Pick<ScenarioSource, 'title' | 'version' | 'isDefault'> | null,
): string | null {
  if (v.reason === 'feedback' && v.feedback) return `Your feedback: ${v.feedback}`;
  if ((v.reason === 'first' || v.reason === 'fork') && source) {
    return `${v.reason === 'fork' ? 'Forked from' : 'From'} ${source.title}, version ${source.version}.`;
  }
  return null;
}

export function oldVersionLine(v: { version: number; writtenAt: string }): string {
  return `You're viewing version ${v.version} from ${shortDate(v.writtenAt)}.`;
}

export function writingAlert(version: number): { title: string; body: string } {
  return {
    title: version === 1 ? 'Writing your scenario.' : `Writing version ${version}.`,
    body: 'This usually takes under a minute, and you can leave this page.',
  };
}

/** `lastReady` is the latest ready version, the one left as it was (null when there is none yet). */
export function writeFailedLine(version: number, lastReady: number | null): string {
  return lastReady === null ? "This scenario couldn't be written." : `Version ${version} couldn't be written. Version ${lastReady} is unchanged.`;
}

/** The usage limit, with the time in the viewer's own zone (the server sends UTC). */
export function limitLine(retryAfter: string): string {
  const at = new Date(retryAfter);
  const day = formatInstant(at, { month: 'short', day: 'numeric' });
  const time = formatInstant(at, { hour: 'numeric', minute: '2-digit' });
  return `Your household can write scenarios twice every 24 hours, and both have been used. A write that fails still counts. You can write again after ${day} at ${time}.`;
}

export function lastsToLabel(age: number | null, planThroughAge: number): string {
  return age === null ? `${planThroughAge}+` : String(age);
}

/** The verdict's words, on web and iOS. */
export const VERDICT_LABEL: Record<ReadinessVerdict, string> = {
  on_track: 'On track',
  needs_attention: 'Needs attention',
  at_risk: 'At risk',
};

export function verdictLine(r: { medianLastsToAge: number | null; planThroughAge: number; retirementAge: number; targetSuccess: number }): string {
  const lasts = r.medianLastsToAge === null ? `through age ${r.planThroughAge}` : `to age ${r.medianLastsToAge}`;
  return `Odds your money lasts ${lasts}, retiring at ${r.retirementAge}. Target is ${r.targetSuccess}%.`;
}

export function assumesLine(a: { retirementAge: number; monthlySpend: number } | null): string | null {
  if (!a) return null;
  return a.monthlySpend > 0
    ? `Assumes retiring at ${a.retirementAge}, ${usd(a.monthlySpend)} a month spending.`
    : `Assumes retiring at ${a.retirementAge}.`;
}

export function deleteConfirm(title: string, versions: number): { title: string; body: string; confirm: string } {
  return {
    title: `Delete “${title}”?`,
    body: versions > 1 ? `This deletes all ${versions} versions. You can't undo this.` : "You can't undo this.",
    confirm: 'Delete',
  };
}

export function askPrompt(s: { isDefault: boolean; version: number; title: string }): string {
  return s.isDefault ? 'Walk me through the Default scenario.' : `Walk me through version ${s.version} of ${s.title}.`;
}

export type WriteMode = 'new' | 'fork' | 'feedback';

/** `baseVersion` is the latest ready version, which feedback builds on (a failed version can sit between). */
export function writeCopy(mode: WriteMode, nextVersion: number, baseVersion: number | null) {
  if (mode === 'feedback') {
    return {
      title: 'Update with feedback',
      submit: `Write version ${nextVersion}`,
      label: 'What should change?',
      placeholder: 'Push the purchase to spring 2029',
      context: baseVersion === null ? null : `Version ${nextVersion} builds on version ${baseVersion}.`,
    };
  }
  return {
    title: mode === 'fork' ? 'Fork scenario' : 'New scenario',
    submit: 'Write scenario',
    label: 'What do you want to try?',
    placeholder: 'We buy a $600,000 house in 2028 with 20% down',
    context: null,
  };
}

/**
 * The year by year table's rows: the current year, the retirement year, then
 * every year of retirement (the accumulation years between are left out).
 */
export function selectScheduleRows<R extends Pick<ScheduleRow, 'age' | 'phase'>>(rows: readonly R[]): R[] {
  const current = rows[0];
  if (!current) return [];
  return [current, ...rows.filter((r) => r.phase === 'retirement' && r !== current)];
}

const TITLE_MAX = 80;

/** A scenario's title from its text, as the server makes it (api lib/scenario.ts titleFromScenario): the first line, cut at a word. */
export function titleFromText(text: string): string {
  const first = text.trim().split(/\r?\n/)[0]!.trim();
  if (first.length <= TITLE_MAX) return first;
  const cut = first.slice(0, TITLE_MAX - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > 20 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/** A key figure above "Year by year": the bridge to 59½, tax-free withdrawals, the first required withdrawal. */
export interface ScheduleChip { label: string; value: string; hint: string; caution: boolean }

/** The key figures above the drawdown, for the iOS cards (the web table's chips say the same). */
export function scheduleChips(flags: ScheduleFlags): ScheduleChip[] {
  const chips: ScheduleChip[] = [];
  if (flags.bridge) {
    chips.push({
      label: 'Bridge to 59½',
      value: flags.bridge.covered ? 'Covered' : `${usd(flags.bridge.shortfallTotal)} short`,
      hint: 'Taxable and cash fund you until retirement accounts unlock.',
      caution: !flags.bridge.covered,
    });
  }
  if (flags.taxFreeCapacityAtRetirement > 0) {
    chips.push({
      label: 'Tax-free withdrawals',
      value: `${usd(flags.taxFreeCapacityAtRetirement)}/yr`,
      hint: 'At zero federal tax, with the standard deduction and the 0% gains band.',
      caution: false,
    });
  }
  if (flags.rmd) {
    chips.push({
      label: 'First required withdrawal',
      value: `${usd(flags.rmd.firstAmount)} at ${flags.rmd.firstAge}`,
      hint: 'Estimated IRS minimum from your 401(k)s.',
      caution: false,
    });
  }
  return chips;
}

/** An old link to a version that is gone or not ready (the API's missing-version). */
export const VERSION_MISSING = "That version isn't available.";
/** The projections disclaimer at the foot of a scenario (the web's LegalDisclaimer projections copy). */
export const PROJECTIONS_DISCLAIMER = 'Projections are based on historical data and assumptions that may not reflect future results. This is not financial advice.';

export const SCENARIO_TEXT_MAX = 500;
export const CREATE_BLOCKED = "Scenarios start from your Default scenario, which isn't written yet.";
export const EMPTY_LIST = { title: 'No scenarios yet', body: 'Describe a change, like a new home or an earlier retirement, and see what it does to your money.' };
export const LOAD_ERROR_BODY = 'This is on our side, so trying again usually works.';
export const NOT_FOUND = { title: 'Scenario not found', body: 'It may have been deleted.', action: 'Back to scenarios' };
export const NO_MONTHLY = 'This version has no monthly split. Update it with feedback to add one.';
export const NOT_COMPUTABLE = { body: 'Add your retirement age to see how this scenario pays for retirement.', action: 'Add your retirement age' };
export const DELETED_TOAST = 'Scenario deleted';
export const START_FAILED_RETRY = "Couldn't start the write. Try again.";
export const DELETE_FAILED_TOAST = "Couldn't delete the scenario. Try again.";

export function readyToast(version: number): string {
  return version === 1 ? 'Your scenario is ready' : `Version ${version} is ready`;
}
export function failedToast(version: number): string {
  return version === 1 ? "Your scenario couldn't be written" : `Version ${version} couldn't be written`;
}

// ── The plan document (slice 7a) ───────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2029-03" as "Mar 2029". */
export function monthLabel(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : ym;
}

function monthIndex(ym: string): number {
  const [y, m] = ym.split('-').map(Number);
  return y! * 12 + m! - 1;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const NOW_TITLE = 'What to do now';
export const WHERE_YOU_ARE = 'Where you are';
export const NOW_TITLE_WHATIF = 'What this plan would have you do';
export const WHATIF_ACTIONS_LINE = 'Your actions follow your Default scenario.';
export const OLD_ACTIONS_LINE = "These were this version's actions.";
export const NOW_EMPTY = 'Nothing to do this month.';
export const GOALS_EMPTY = 'No goals yet. Add one and the plan makes room for it.';
export const LEGACY_LINE = 'This version uses an older format. Update it with feedback to get the full plan.';
export const AS_OF_TODAY = 'Figures as of today.';
export const CONTENTS = 'Contents';
/** A goal the plan proposes and the household has not created: the link that creates it. */
export const SAVE_AS_GOAL = 'Save as a goal';
export const OPEN_ACTIONS = 'Open Actions';
export const NOT_RIGHT = 'Not right?';

const SECTION_TITLES: Record<PlanSectionKey, string> = {
  summary: 'Summary', now: NOW_TITLE, stand: WHERE_YOU_ARE, goals: 'Goals', phases: 'The plan, phase by phase',
  readiness: 'In retirement', dives: 'Deep dives', risks: 'Risks', assumptions: 'Assumptions',
};
/** The anchor each section gets on the page. `readiness` keeps `in-retirement` as an alias (DEFAULT_RETIREMENT_HREF used to point there). */
export const SECTION_ID: Record<PlanSectionKey, string> = {
  summary: 'summary', now: 'now', stand: 'where-you-are', goals: 'goals', phases: 'phases',
  readiness: 'readiness', dives: 'deep-dives', risks: 'risks', assumptions: 'assumptions',
};

export interface PlanSectionEntry { key: PlanSectionKey; id: string; number: number; title: string; subs: Array<{ id: string; number: string; title: string }> }

/** The sections this version has, in reading order, numbered. A section with nothing to say is left out and the numbers close up. None for a freeform report. */
export function planSections(v: Pick<ScenarioVersionView, 'plan' | 'retirement' | 'legacyHtml'>, isDefault: boolean): PlanSectionEntry[] {
  const p = v.plan;
  if (v.legacyHtml || !p) return [];
  const keys: PlanSectionKey[] = [];
  if (p.summary || v.retirement) keys.push('summary');
  if (p.phases.length > 0 || isDefault) keys.push('now');
  if (p.stand) keys.push('stand');
  keys.push('goals', 'phases');
  if (v.retirement) keys.push('readiness');
  if (p.dives.length > 0) keys.push('dives');
  // Always present, as the mockup's sectionsFor: an empty list says "Nothing major the plan does not cover."
  keys.push('risks');
  if (p.assumptions.length > 0) keys.push('assumptions');
  return keys.map((key, i) => ({
    key,
    id: SECTION_ID[key],
    number: i + 1,
    title: key === 'now' && !isDefault ? NOW_TITLE_WHATIF : SECTION_TITLES[key],
    subs: key === 'dives' && p.dives.length > 1 ? p.dives.map((d, j) => ({ id: `dive-${d.kind}`, number: `${i + 1}.${j + 1}`, title: diveTitle(d) })) : [],
  }));
}

const DIVE_TITLES: Record<string, string> = {
  strategy: 'Retirement strategy', bridge: 'Bridge to 59½', rmd: 'Required withdrawals and taxes', concentration: 'One holding is a big share',
  'real-estate': 'How much of your wealth is your home', sequence: 'The first years of retirement', 'debt-drag': 'Debt that slows the plan',
  'cash-drag': 'Cash that could work harder', 'social-security': 'When to claim Social Security', 'match-gap': 'Your employer match',
};
export function diveTitle(d: Pick<PlanDive, 'kind'>): string {
  return DIVE_TITLES[d.kind] ?? 'Deep dive';
}

/** A phase's dates: "Now to May 2027" for the current one, "May 2027 to Oct 2030", "From Oct 2030". */
export function phaseSpanLine(p: Pick<PlanPhaseView, 'startsMonth' | 'endsMonth'> & Partial<Pick<PlanPhaseView, 'endsLine' | 'endsWhen' | 'groups'>>, index: number, current = 0): string {
  const start = index === current ? 'Now' : monthLabel(p.startsMonth);
  if (p.endsMonth) return `${start} to ${monthLabel(p.endsMonth)}`;
  // It ends on something with no projected month: say what, never "onward".
  const reason = endsReason(p);
  if (reason) return `${index === current ? start : `From ${start}`}, until ${reason}`;
  return index === current ? 'Now onward' : `From ${start}`;
}

/** What a purpose split over several accounts is, in a few words after "to". */
const DESTINATION: Record<string, string> = {
  'starter-fund': 'your starter fund', 'employer-match': 'your employer match', 'high-interest-debt': 'high-rate debt', 'emergency-fund': 'your emergency fund',
  'invest-rate': 'investing', 'invest-multiple': 'investing', 'low-interest-debt': 'low-rate debt', 'financial-independence': 'investing',
  'protection:term-life': 'life cover', 'protection:will': 'a will', 'protection:trust': 'a trust', 'protection:beneficiaries': 'beneficiaries',
  'protection:disability-insurance': 'disability cover', 'protection:health-insurance': 'health cover', 'protection:umbrella': 'umbrella cover',
};

const DEBT_PURPOSES = new Set(['high-interest-debt', 'low-interest-debt']);

/** A debt's short name from the plan's account words: "Extra principal on the 4.25% mortgage" is "the 4.25% mortgage". Null when the words name no debt. */
function debtName(g: Pick<PlanGroup, 'purpose' | 'allocations'>, label?: string): string | null {
  if (!DEBT_PURPOSES.has(g.purpose) || g.allocations.length !== 1) return null;
  const m = /\bon (?:the|your) (.+)$/i.exec(g.allocations[0]!.account.trim());
  // The account words win when they carry a rate ("4.25% mortgage"), else the phase's own name for the debt ("car loan").
  if (m && (/\d/.test(m[1]!) || !label)) return `the ${m[1]}`;
  return label ? `the ${label}` : null;
}

const debtLabel = (e: PlanPhaseView['endsWhen'] | undefined) => (e?.kind === 'debt-paid' ? e.label : undefined);

/** An account in the plan's words as a phrase after "to": its first clause, lower case unless a name, with an article. */
function accountPhrase(account: string): string {
  // The first clause, without an order word the plan writer left on it ("Roth IRA first").
  const head = account.split(',')[0]!.trim().replace(/\s+(first|then|next|after that)$/i, '');
  if (/^(your|a|an|the) /i.test(head)) return head.replace(/^\w+/, (w) => w.toLowerCase());
  // A capitalised plain word ("High-yield", "Workplace") is lowered. A name or an acronym ("Roth", "SEP", "IRA") keeps its case.
  const first = head.split(' ')[0]!;
  const plain = /^[A-Z][a-z]/.test(first) && !PROPER.has(first);
  const phrase = plain ? head.charAt(0).toLowerCase() + head.slice(1) : head;
  return `${/^[aeiouAEIOU]/.test(phrase) ? 'an' : 'a'} ${phrase}`;
}
const PROPER = new Set(['Roth', 'Coverdell', 'Traditional']);

/** Where a purpose's money goes, with its preposition: "to the 4.25% mortgage", "in extra payments" when the title names the debt, "to investing". */
function purposeDestination(g: Pick<PlanGroup, 'purpose' | 'title' | 'allocations'>, title: string, label?: string): string {
  const debt = debtName(g, label);
  if (debt) return title.toLowerCase().includes(debt.slice(4).toLowerCase()) ? 'in extra payments' : `to ${debt}`;
  const accounts = new Set(g.allocations.map((a) => a.account));
  if (accounts.size === 1 && !DEBT_PURPOSES.has(g.purpose)) return `to ${accountPhrase([...accounts][0]!).replace(/\bhigh yield\b/i, (m) => `${m.slice(0, 4)}-${m.slice(5)}`)}`;
  return `to ${DESTINATION[g.purpose] ?? g.title}`;
}

/** A timeline row's line: where the money goes ("$390 a month to the 26.24% credit card"), the two biggest and how many more. Null when it funds nothing. */
export function phaseMoneyLine(p: { title: string; endsWhen?: PlanPhaseView['endsWhen']; groups: readonly Pick<PlanGroup, 'purpose' | 'title' | 'totalMonthly' | 'allocations'>[] }): string | null {
  const label = debtLabel(p.endsWhen);
  const funded = p.groups.filter((g) => g.totalMonthly > 0).sort((a, b) => b.totalMonthly - a.totalMonthly);
  if (funded.length === 0) return null;
  const [a, b] = funded;
  const first = `${monthlyLine(a!.totalMonthly)} ${purposeDestination(a!, p.title, label)}`;
  if (!b) return first;
  const second = `${usd(b.totalMonthly)} ${purposeDestination(b, p.title, label)}`;
  const more = funded.length - 2;
  // Non-breaking, so "and 1 more" never wraps apart.
  return more > 0 ? `${first}, ${second}\u00a0and\u00a0${more}\u00a0more` : `${first} and ${second}`;
}

/** A purpose row's reason while it is closed: whole when short, else cut at a word with an ellipsis (never mid-word). */
export function shortReason(text: string, max = 90): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > 0 ? cut.slice(0, at) : text.slice(0, max)).replace(/[\s,.:]+$/, '')}…`;
}

/** What ends a phase in words ("your 4.25% mortgage is paid off"), naming the debt from the plan's words. Null when it runs on. */
function endsReason(p: Partial<Pick<PlanPhaseView, 'endsLine' | 'endsWhen'>> & { groups?: readonly Pick<PlanGroup, 'purpose' | 'allocations'>[] }): string | null {
  if (p.endsWhen?.kind === 'debt-paid') {
    const debt = (p.groups ?? []).map((g) => debtName(g, debtLabel(p.endsWhen))).find((d) => d);
    if (debt) return `your ${debt.slice(4)} is paid off`;
  }
  return p.endsLine ?? null;
}

const words = (t: string) => new Set(t.toLowerCase().match(/[a-z0-9$%.,]+/g)?.map((w) => w.replace(/[.,]+$/, '')).filter((w) => w.length > 3) ?? []);

/** Whether a purpose's reason says what its phase's reason already says (most of its longer words are in it), so a one-purpose phase explains itself once. */
export function repeatsFocus(why: string, focus: string): boolean {
  const a = words(why);
  const b = words(focus);
  if (a.size === 0 || b.size === 0) return false;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / a.size >= 0.6;
}

const PAST_TENSE: Array<[RegExp, string]> = [[/\bis\b/, 'was'], [/\bholds\b/, 'held'], [/\bhave\b/, 'had'], [/\binvest\b/, 'invested'], [/\bsave\b/, 'saved']];

/**
 * What ends a phase, for the line to the next one: "Ends when your 4.25%
 * mortgage is paid off, about Sep 2031", naming the debt from the plan's
 * words. A past phase says "Ended when ... was paid off, in Jul 2027". Null when it runs on.
 */
export function phaseEndsText(p: Pick<PlanPhaseView, 'endsLine' | 'endsMonth' | 'endsWhen'> & { groups: readonly Pick<PlanGroup, 'purpose' | 'allocations'>[] }, past = false): string | null {
  const when = p.endsMonth ? monthLabel(p.endsMonth) : null;
  const line = endsReason(p);
  if (past) {
    const done = line ? PAST_TENSE.reduce((t, [re, w]) => (t === line ? t.replace(re, w) : t), line) : null;
    if (done) return `Ended when ${done}${when ? `, in ${when}` : ''}`;
    return when ? `Ended in ${when}` : null;
  }
  if (line) return `Ends when ${line}${when ? `, about ${when}` : ''}`;
  return when ? `Ends about ${when}` : null;
}

/** A phase's title: the model's, or on a healed plan the stage it ends on. */
export function phaseTitle(p: Pick<PlanPhaseView, 'title' | 'endsWhen' | 'groups'>): string {
  if (p.title) return p.title;
  const e = p.endsWhen;
  if (e.kind === 'stage-done') { const g = p.groups.find((x) => x.purpose === e.stage); if (g) return g.title; }
  return 'This month';
}

export function goalStatus(g: Pick<PlanGoalLine, 'reachMonth' | 'wantedBy' | 'onTrack'> & Partial<PlanGoalLine>): { text: string; tone: 'positive' | 'negative' | 'neutral' } {
  if (!g.reachMonth) return { text: (g.fundedMonthly ?? 0) > 0 ? 'Not reached in the plan' : 'Not funded yet', tone: 'neutral' };
  if (g.onTrack === false && g.wantedBy) return { text: `${plural(monthIndex(g.reachMonth) - monthIndex(g.wantedBy), 'month', 'months')} late`, tone: 'negative' };
  if (g.onTrack) return { text: 'On track', tone: 'positive' };
  return { text: `About ${monthLabel(g.reachMonth)}`, tone: 'neutral' };
}

export function standFinding(s: Pick<PlanStand, 'freeCashMonthly' | 'takeHomeMonthly'>): string | null {
  if (s.takeHomeMonthly <= 0) return null;
  if (s.freeCashMonthly < 0) return `You spend ${usd(-s.freeCashMonthly)} a month more than you bring in.`;
  return `You have ${usd(s.freeCashMonthly)} of ${usd(s.takeHomeMonthly)} left each month.`;
}

// ── Where you are (section 3): the money today, then every journey step ─────

export const MONEY_TODAY = 'Your money today';
/** The month figures' title: take-home and spending are a typical month, the same months the plan reads (path-context.ts), not this month. */
export const TYPICAL_MONTH = 'A typical month';
export const YOUR_PROGRESS = 'Your progress';
/** Where the current step row leads: the Financial journey page. */
export const JOURNEY_HREF = '/financial-level';
/** The journey page's own pill words (journey.ts stagePillLabel), so the two pages cannot drift. */
export const PROGRESS_STATUS: Record<PlanProgressRow['status'], string> = {
  done: stagePillLabel('done'), now: stagePillLabel('current'), upcoming: stagePillLabel('future'),
};

export interface MoneyFigure { key: string; label: string; value: string; sub: string | null; tone: 'neutral' | 'brand' | 'negative' }

const signed = (n: number) => (n < 0 ? `-${usd(-n)}` : `+${usd(n)}`);

/** A typical month: take-home (paychecks and rent), spending, and what is left with its sign and share of take-home. */
export function monthlyFigures(s: PlanStand): MoneyFigure[] {
  const rent = s.rentalMonthly ?? 0;
  const spending = Math.max(0, s.spendingMonthly ?? s.takeHomeMonthly - s.freeCashMonthly);
  const share = s.takeHomeMonthly > 0 ? Math.round((Math.abs(s.freeCashMonthly) / s.takeHomeMonthly) * 100) : null;
  return [
    { key: 'income', label: 'Take-home', value: usd(s.takeHomeMonthly), sub: rent > 0 ? `Paychecks ${usd(s.takeHomeMonthly - rent)} and rent ${usd(rent)}` : null, tone: 'neutral' },
    { key: 'spending', label: 'Spending', value: usd(spending), sub: null, tone: 'neutral' },
    {
      key: 'left', label: 'Left', value: signed(s.freeCashMonthly),
      sub: share === null ? null : s.freeCashMonthly < 0 ? `${share}% over take-home` : `${share}% of take-home`,
      tone: s.freeCashMonthly < 0 ? 'negative' : 'brand',
    },
  ];
}

/** Net worth, what they own and what they owe. */
export function worthFigures(s: PlanStand): MoneyFigure[] {
  const owe = s.debtsTotal ?? s.debts.reduce((a, d) => a + d.value, 0);
  return [
    { key: 'net-worth', label: 'Net worth', value: usd(s.netWorth), sub: null, tone: 'neutral' },
    { key: 'own', label: 'You own', value: usd(s.assetsTotal ?? s.assets.reduce((a, x) => a + x.value, 0)), sub: null, tone: 'neutral' },
    ...(owe > 0 ? [{ key: 'owe', label: 'You owe', value: `-${usd(owe)}`, sub: null, tone: 'negative' as const }] : []),
  ];
}

/** "Handled while you pay down the card", under a journey row the plan funds, naming the part of the plan that does it. */
export function phaseHandlesLine(phaseTitle: string): string {
  return `Handled while you ${lowerFirst(phaseTitle)}`;
}

function joinTitles(t: readonly string[]): string {
  const l = t.map((x, i) => (i === 0 ? x : lowerFirst(x)));
  return l.length === 1 ? l[0]! : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`;
}

/** The later journey rows whose own figures already meet their targets, by name. The journey finishes them once it reaches them. */
export function aheadLine(rows: readonly PlanProgressRow[]): string | null {
  const ahead = rows.filter((r) => r.status === 'upcoming' && r.met).map((r) => r.title);
  if (ahead.length === 0) return null;
  return ahead.length === 1
    ? `${ahead[0]} already meets its target, so it is done once you reach it.`
    : `${joinTitles(ahead)} already meet their targets, so they are done once you reach them.`;
}

export function goalsFinding(goals: readonly PlanGoalLine[]): string | null {
  const dated = goals.filter((g) => g.wantedBy && g.reachMonth);
  if (dated.length === 0) return null;
  const onTime = dated.filter((g) => g.onTrack).length;
  const late = dated.find((g) => g.onTrack === false);
  if (dated.length === 1) {
    const g = dated[0]!;
    return g.onTrack ? `${g.name} lands on time.` : g.onTrack === false ? `${g.name} is ${goalStatus(g).text}.` : `${g.name} is ready about ${monthLabel(g.reachMonth!)}.`;
  }
  const head = `${onTime} of ${plural(dated.length, 'goal', 'goals')} ${onTime === 1 ? 'lands' : 'land'} on time.`;
  return late ? `${head} ${late.name} is ${goalStatus(late).text}.` : head;
}

/**
 * The Risks finding, by what it counts: the risks the plan covers, the ones it
 * does not cover yet, and the notes to watch (a model watchout tied to no step).
 */
export function risksFinding(risks: readonly PlanRisk[]): string {
  const covered = risks.filter((r) => r.covered === true).length;
  const open = risks.filter((r) => r.covered === false).length;
  const notes = risks.filter((r) => r.covered === null).length;
  const out: string[] = [];
  if (covered) out.push(`The plan covers ${plural(covered, 'risk', 'risks')}.`);
  if (open) out.push(covered ? `${open} more it does not cover yet.` : `${plural(open, 'risk', 'risks')} the plan does not cover yet.`);
  if (notes) out.push(`${notes} ${covered || open ? 'more ' : ''}to watch.`);
  return out.length ? out.join(' ') : 'Nothing major the plan does not cover.';
}

/**
 * What to do now's finding: how many steps, and when this part of the plan
 * ends, naming what comes next ("Around Mar 2029 the plan moves on to save the
 * down payment."), never a phase number.
 */
export function nowFinding(steps: readonly PlanNowStep[], phase: Pick<PlanPhaseView, 'endsMonth'>, nextTitle: string | null, live: boolean): string {
  if (steps.length === 0) return NOW_EMPTY;
  const head = live ? `${plural(steps.length, 'step', 'steps')} this month` : `${plural(steps.length, 'move', 'moves')} this month would start this plan`;
  if (!phase.endsMonth) return `${head}.`;
  return nextTitle
    ? `${head}. Around ${monthLabel(phase.endsMonth)} the plan moves on to ${lowerFirst(nextTitle)}.`
    : `${head}, until about ${monthLabel(phase.endsMonth)}.`;
}

export function readinessFinding(r: Pick<RetirementReadinessSection, 'verdict' | 'successRate' | 'planThroughAge' | 'retirementAge' | 'targetSuccess'>): string {
  return `${VERDICT_LABEL[r.verdict]}. ${r.successRate}% odds your money lasts to ${r.planThroughAge}, retiring at ${r.retirementAge}. The target is ${r.targetSuccess}%.`;
}

export interface Takeaway { token: string; tone: 'positive' | 'negative' | 'caution' | 'brand' | 'neutral'; text: string; section: PlanSectionKey; meter: number | null }

const VERDICT_TONE: Record<ReadinessVerdict, Takeaway['tone']> = { on_track: 'brand', needs_attention: 'caution', at_risk: 'negative' };

/** The Summary's three numbered takeaways, all from code: the odds, the first goal's date, and how long the money lasts (or the open risks). */
/**
 * The Summary's risks takeaway, led by what its big number counts: the risks
 * the plan does not cover yet, else the ones to watch. Null when neither exists.
 */
export function risksTakeaway(risks: readonly PlanRisk[]): { token: string; text: string } | null {
  const covered = risks.filter((r) => r.covered === true).length;
  const open = risks.filter((r) => r.covered === false).length;
  const notes = risks.filter((r) => r.covered === null).length;
  const also = covered ? ` The plan covers ${covered}.` : '';
  if (open) return { token: String(open), text: `${plural(open, 'risk', 'risks')} the plan does not cover yet.${also}${notes ? ` ${notes} more to watch.` : ''}` };
  if (notes) return { token: String(notes), text: `${plural(notes, 'risk', 'risks')} to watch.${also}` };
  return null;
}

/** A funded purpose's drill link: its step, its goal, saving a goal the plan proposes, or the Protection checklist. */
export function purposeDrillLabel(g: Pick<PlanGroup, 'kind' | 'step'>): string {
  if (g.kind === 'stage') return SEE_IN_JOURNEY;
  if (g.kind === 'goal') return 'Open goal';
  if (g.kind === 'new-goal') return SAVE_AS_GOAL;
  return 'Open Protection';
}

/** "$2.7M", "$640K": a balance in a takeaway. */
function compactMoney(v: number): string {
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (v >= 1e3) return `$${Math.round(v / 1e3)}K`;
  return usd(v);
}

/** A balance as it is shown ("$5.1M", "$640K"), so a difference between two shown balances is worked out from the shown figures. */
export function shownBalance(v: number): number {
  if (v >= 1e6) return Math.round(v / 1e5) * 1e5;
  if (v >= 1e3) return Math.round(v / 1e3) * 1e3;
  return Math.round(v);
}

/** The difference between two shown balances, from the figures as shown: "$300K less", or null when they show the same. */
export function balanceDiff(now: number, was: number): { amount: string; less: boolean } | null {
  const d = shownBalance(now) - shownBalance(was);
  if (d === 0) return null;
  return { amount: compactMoney(Math.abs(d)), less: d < 0 };
}

/**
 * The Summary's three numbered takeaways, all from code. The Default leads
 * with its odds, then its first dated goal, then how long the money lasts (or
 * the open risks). A what-if leads with its own goal's date (the reason it
 * exists), then what it does to retirement against the Default: the odds when
 * they move, the balance at retirement when it moves, then how long the money lasts.
 */
export function takeaways(
  v: Pick<ScenarioVersionView, 'plan' | 'headline' | 'retirement'>,
  defaultHeadline: Pick<ScenarioHeadline, 'successRate'> & Partial<Pick<ScenarioHeadline, 'balanceAtRetirement'>> | null,
  isDefault: boolean,
): Takeaway[] {
  const r = v.retirement && !v.retirement.notComputable ? v.retirement.readiness : null;
  let odds: Takeaway | null = null;
  if (r) {
    const d = !isDefault ? defaultHeadline?.successRate ?? null : null;
    const diff = d === null ? null : r.successRate - d;
    const text = diff === null
      ? r.successRate >= r.targetSuccess
        ? `${VERDICT_LABEL[r.verdict]}, ${plural(r.successRate - r.targetSuccess, 'point', 'points')} above the ${r.targetSuccess}% target.`
        : `${VERDICT_LABEL[r.verdict]}, ${plural(r.targetSuccess - r.successRate, 'point', 'points')} under the ${r.targetSuccess}% target.`
      : diff === 0 ? null
      : `Retirement odds ${diff > 0 ? 'rise' : 'drop'} ${plural(Math.abs(diff), 'point', 'points')} against the Default.`;
    if (text) odds = { token: `${r.successRate}%`, tone: VERDICT_TONE[r.verdict], text, section: 'readiness', meter: r.successRate };
  }
  const goals = v.plan?.goals ?? [];
  const g = (!isDefault ? goals.find((x) => x.kind === 'new-goal' && x.reachMonth) : undefined) ?? goals.find((x) => x.reachMonth);
  let goal: Takeaway | null = null;
  if (g) {
    const s = goalStatus(g);
    goal = {
      token: monthLabel(g.reachMonth!), tone: s.tone === 'negative' ? 'negative' : 'neutral', section: 'goals', meter: null,
      text: g.onTrack === false ? `${g.name} lands ${s.text}.` : g.onTrack ? `${g.name} is ready on time.` : `${g.name} is ready about ${monthLabel(g.reachMonth!)}.`,
    };
  }
  let balance: Takeaway | null = null;
  const b = v.headline.balanceAtRetirement;
  const db = !isDefault ? defaultHeadline?.balanceAtRetirement ?? null : null;
  if (r && b !== null && db !== null && db > 0 && Math.abs(b - db) / db >= 0.05) {
    balance = {
      token: compactMoney(b), tone: b < db ? 'negative' : 'positive', section: 'readiness', meter: null,
      text: `At retirement, ${balanceDiff(b, db)?.amount ?? compactMoney(Math.abs(b - db))} ${b < db ? 'less' : 'more'} than the Default.`,
    };
  }
  const lasts = v.headline.cautiousLastsToAge;
  const rt = risksTakeaway(v.plan?.risks ?? []);
  const last: Takeaway | null = r && lasts !== null
    ? { token: String(lasts), tone: 'negative', text: (v.headline.weakMarketsLastsToAge ?? lasts) === lasts ? `Money runs out at ${lasts} in weak markets.` : `Money runs out at ${lasts} once tax is counted.`, section: 'readiness', meter: null }
    : rt ? { ...rt, tone: 'caution', section: 'risks', meter: null } : null;
  const order = isDefault ? [odds, goal, last] : [goal, odds ?? balance, odds ? balance : null, last];
  return order.filter((x): x is Takeaway => x !== null).slice(0, 3);
}

/**
 * Which Actions row each "What to do now" step shows (slice 7c): the row the
 * engine wrote for its seed (`seedKey` is the step's key), one at most. A row
 * written before 7c has no seed and falls back to the first step it serves by
 * purpose, never a data gap. A row with a seed never falls back.
 */
export function rowsForSteps<R extends { id: string; pathStepKey: string | null; seedKey?: string | null }>(
  steps: readonly Pick<PlanNowStep, 'key' | 'purpose' | 'source'>[],
  rows: readonly R[],
): Map<string, R> {
  const out = new Map<string, R>();
  const keys = new Set(steps.map((s) => s.key));
  for (const r of rows) if (r.seedKey && keys.has(r.seedKey) && !out.has(r.seedKey)) out.set(r.seedKey, r);
  const used = new Set<string>();
  for (const s of steps) {
    if (out.has(s.key) || s.source === 'data-gap') continue;
    const r = rows.find((x) => !x.seedKey && x.pathStepKey === s.purpose && !used.has(x.id));
    if (r) {
      out.set(s.key, r);
      used.add(r.id);
    }
  }
  return out;
}

/** Where a now-step with no live action leads: its step page, the Protection checklist, or the field the plan is missing. */
export function nowStepLink(step: Pick<PlanNowStep, 'key' | 'source'>, group: Pick<PlanGroup, 'kind' | 'purpose' | 'title' | 'totalMonthly' | 'newGoal' | 'step'> | undefined): { label: string; href: string } | null {
  if (step.source === 'data-gap') {
    return step.key === 'gap:employer-match' ? { label: 'Add match details', href: '/profile#financial' } : { label: 'Open Debt', href: '/debt' };
  }
  if (group) {
    const label = group.kind === 'stage' ? SEE_IN_JOURNEY : group.kind === 'new-goal' ? SAVE_AS_GOAL : group.kind === 'goal' ? 'Open goal' : 'Open Protection';
    return { label, href: groupHref(group) };
  }
  if (step.source === 'protection') return { label: 'Open Protection', href: '/financial-level?section=protection' };
  if (step.source === 'spending') return { label: 'Open Spending', href: '/spending' };
  return null;
}

/** The small label beside a now-step's figure: what kind of purpose it is. A journey item's title says what it is, so it has none. */
export function nowStepTag(step: Pick<PlanNowStep, 'source'>, group: Pick<PlanGroup, 'kind' | 'step'> | undefined): string | null {
  if (group) return group.kind === 'stage' ? null : group.kind === 'protection' ? 'Protection' : 'Goal';
  return step.source === 'protection' ? 'Protection' : null;
}

/** A takeaway's month token as the Summary sets it: "Nov 2028" reads "Nov ’28" so it fits its column. */
export function shortToken(token: string): string {
  return /^[A-Z][a-z]{2} \d{4}$/.test(token) ? `${token.slice(0, 4)}’${token.slice(-2)}` : token;
}

/** "7 steps this month", the header and rail link to section 2 (Default only). Steps, not actions: tick-only items are steps too. */
export function stepsThisMonth(n: number): string {
  return `${stepsCount(n)} this month`;
}

/** "7 steps", where "this month" is already said (the iOS meta row's label). */
export function stepsCount(n: number): string {
  return plural(n, 'step', 'steps');
}

/** The current phase's one link to section 2, so its steps are listed once. Not all of them come from this phase, so it says see, not creates. */
export function seeStepsLine(n: number, live: boolean): string {
  return `See the ${plural(n, 'step', 'steps')} in ${live ? NOW_TITLE : NOW_TITLE_WHATIF}`;
}

// ── Phases: the glance strip, the stage screens (slice 7b) ─────

/** Each purpose's colour (a vizVar index from 1) across the whole plan, in the order it is first funded, so a lane and its rows match in every phase. */
export function purposeColors(phases: readonly Pick<PlanPhaseView, 'groups'>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of phases) for (const g of p.groups) if (g.totalMonthly > 0 && !out.has(g.purpose)) out.set(g.purpose, out.size + 1);
  return out;
}

type GlancePhase = Pick<PlanPhaseView, 'title' | 'startsMonth' | 'endsMonth' | 'endsWhen'> & { groups?: PlanPhaseView['groups'] };

/** The plan at a glance (the summary strip and the Default card): a rail of phases by length, the current one marked, and one line. */
export function phaseGlance(phases: readonly GlancePhase[], current: number): { segments: Array<{ flex: number; current: boolean }>; label: string } {
  if (phases.length === 0) return { segments: [], label: '' };
  const last = phases[phases.length - 1]!;
  const hi = Math.max(monthIndex(last.startsMonth) + 24, last.endsMonth ? monthIndex(last.endsMonth) : 0);
  const segments = phases.map((p, i) => {
    const to = i + 1 < phases.length ? monthIndex(phases[i + 1]!.startsMonth) : hi;
    return { flex: Math.max(1, to - monthIndex(p.startsMonth)), current: i === current };
  });
  const p = phases[current];
  return { segments, label: p ? `Now: ${phaseTitle({ ...p, groups: p.groups ?? [] })}${p.endsMonth ? `, until ${monthLabel(p.endsMonth)}` : ''}` : '' };
}

/** The stage screens' line for a stage a later phase starts (content design §2). */
export function stageStartLine(start: { month: string; monthly: number }): string {
  return `Starts about ${monthLabel(start.month)}, ${usd(start.monthly)} a month`;
}

/** Every fixed string above, for the copy-rule test. */
export function allCopyForTest(): string[] {
  return [
    ...Object.values(WAITING_COPY).flatMap((c) => [c.title, c.body]),
    CREATE_BLOCKED, EMPTY_LIST.title, EMPTY_LIST.body, LOAD_ERROR_BODY, NOT_FOUND.title, NOT_FOUND.body, NOT_FOUND.action,
    NO_MONTHLY, NOT_COMPUTABLE.body, NOT_COMPUTABLE.action, DELETED_TOAST, DELETE_FAILED_TOAST, START_FAILED_RETRY,
    ...(['new', 'fork', 'feedback'] as const).flatMap((m) => Object.values(writeCopy(m, 4, 3)).filter((x): x is string => !!x)),
    limitLine('2026-11-28T14:05:00Z'), writingAlert(1).body,
    WHERE_YOU_ARE, MONEY_TODAY, TYPICAL_MONTH, YOUR_PROGRESS, ...Object.values(PROGRESS_STATUS), phaseHandlesLine('Build the cushion'), standFinding({ takeHomeMonthly: 1, freeCashMonthly: -1 })!,
    ...[[4], [4, 5], [4, 5, 7]].map((n) => aheadLine(n.map((order) => ({ key: '', order, title: 'Invest more', status: 'upcoming' as const, evidence: '', bar: null, met: true, phase: null })))!),
    SEE_IN_JOURNEY,
    NOW_TITLE, NOW_TITLE_WHATIF, WHATIF_ACTIONS_LINE, OLD_ACTIONS_LINE, NOW_EMPTY, GOALS_EMPTY, LEGACY_LINE, AS_OF_TODAY, CONTENTS, OPEN_ACTIONS, NOT_RIGHT, SAVE_AS_GOAL,
    ...Object.values(DIVE_TITLES),
    ...Object.values(DESTINATION), stageStartLine({ month: '2027-06', monthly: 600 }),
  ];
}

// ── Goal dates geometry (web GoalDates and iOS GoalDates draw from this) ──────

export interface GoalDatesGeometry {
  height: number;
  /** Narrow: each name sits above its line and the axis spans the full width. */
  labelsAbove: boolean;
  /** Where the axis begins. */
  left: number;
  /** Today's line, or null when today is off the axis. */
  nowX: number | null;
  years: Array<{ x: number; label: string }>;
  rows: Array<{ key: string; name: string; labelY: number; y: number; wantX: number | null; reachX: number; late: boolean; ghostX: number | null }>;
}

/**
 * A row per goal with both a wanted-by date and a date the plan reaches, its wanted ring and projected
 * dot on one axis. Wide: names in a left column, the axis from this month.
 * Narrow (under 480): names above their lines and the axis spanning the goals'
 * own dates, so nothing is clipped or crowded. At most about six year labels.
 */
export function goalDatesGeometry(
  goals: ReadonlyArray<Pick<PlanGoalLine, 'key' | 'name' | 'wantedBy' | 'reachMonth' | 'onTrack'>>,
  now: string,
  width: number,
  /** The comparison's reach month per goal key (Compare with), drawn as a dashed ring. */
  ghost: ReadonlyMap<string, string> = new Map(),
): GoalDatesGeometry {
  // Only goals with both dates: the chart answers "on time or late", and a goal with no wanted-by date has nothing to compare.
  const dated = goals.filter((g) => g.reachMonth && g.wantedBy);
  const narrow = width < 480;
  const ghostOf = (key: string) => ghost.get(key) ?? null;
  const months = dated.flatMap((g) => [monthIndex(g.reachMonth!), ...(g.wantedBy ? [monthIndex(g.wantedBy)] : []), ...(ghostOf(g.key) ? [monthIndex(ghostOf(g.key)!)] : [])]);
  const today = monthIndex(now);
  let lo = narrow && months.length ? Math.min(...months) - 3 : today;
  let hi = (months.length ? Math.max(...months) : today) + (narrow ? 3 : 6);
  if (hi - lo < 12) { const pad = (12 - (hi - lo)) / 2; lo -= pad; hi += pad; }
  const left = narrow ? 8 : 160;
  const right = 16;
  const x = (m: number) => left + ((m - lo) / (hi - lo)) * (width - left - right);
  const rowH = narrow ? 46 : 38;
  const top = 8;
  const step = Math.max(narrow ? 3 : 2, Math.ceil((hi - lo) / 12 / 6));
  const years: GoalDatesGeometry['years'] = [];
  for (let y = Math.floor(lo / 12) + 1; y * 12 <= hi; y += step) years.push({ x: x(y * 12), label: String(y) });
  // The axis always ends on the year of the last date, replacing a tick too close before it.
  const final = months.length ? Math.floor(Math.max(...months) / 12) : null;
  if (final !== null && final * 12 >= lo && years.at(-1)?.label !== String(final)) {
    if (years.length > 0 && final - Number(years.at(-1)!.label) < step / 2 + 0.5) years.pop();
    years.push({ x: x(final * 12), label: String(final) });
  }
  return {
    height: top + dated.length * rowH + 24,
    labelsAbove: narrow,
    left,
    nowX: today >= lo && today <= hi ? x(today) : null,
    years,
    rows: dated.map((g, i) => {
      const rowTop = top + i * rowH;
      return {
        key: g.key,
        name: g.name,
        labelY: narrow ? rowTop + 13 : rowTop + rowH / 2 + 4,
        y: narrow ? rowTop + 31 : rowTop + rowH / 2,
        wantX: g.wantedBy ? x(monthIndex(g.wantedBy)) : null,
        reachX: x(monthIndex(g.reachMonth!)),
        late: g.onTrack === false,
        ghostX: ghostOf(g.key) ? x(monthIndex(ghostOf(g.key)!)) : null,
      };
    }),
  };
}

// ── Compare with (slice 7e) ──────────────────────────────────────────────────

/** The TOC dot's tip. */
export function differsTip(name: string): string {
  return `Differs from ${name}`;
}

/** Section 6 when the comparison has no retirement figures (an old or not computable version). */
export function noRetirementToCompare(name: string): string {
  return `${name} has no retirement figures to compare with.`;
}

/** The contents' one line that says what the dots mean. */
export function differsKey(name: string): string {
  return `A dot marks what differs from ${name}.`;
}

/** The control's tip while a version is written. */
export function compareWaitTip(version: number): string {
  return `Available when version ${version} is ready`;
}

/** Each section whose figures differ from the comparison, for the contents dots. Where you are is live on both, so never. */
export function sectionDiffers(shown: ScenarioVersionView, base: ScenarioVersionView): Set<PlanSectionKey> {
  const out = new Set<PlanSectionKey>();
  const p = shown.plan;
  const b = base.plan;
  const J = (x: unknown) => JSON.stringify(x);
  if (p && b) {
    if (J(p.nowSteps.map((s) => [s.title, s.amountMonthly])) !== J(b.nowSteps.map((s) => [s.title, s.amountMonthly]))) out.add('now');
    if (J(p.goals.map((g) => [g.key, g.reachMonth])) !== J(b.goals.map((g) => [g.key, g.reachMonth]))) out.add('goals');
    const phases = (x: typeof p) => x.phases.map((ph) => [ph.startsMonth, ph.endsMonth, ph.groups.map((g) => [g.purpose, g.totalMonthly])]);
    if (J(phases(p)) !== J(phases(b))) out.add('phases');
    if (J(p.dives.map((d) => d.kind)) !== J(b.dives.map((d) => d.kind))) out.add('dives');
    if (J(p.risks.map((r) => r.key)) !== J(b.risks.map((r) => r.key))) out.add('risks');
    if (J(p.assumptions.map((a) => [a.key, a.value])) !== J(b.assumptions.map((a) => [a.key, a.value]))) out.add('assumptions');
  }
  const r = shown.retirement && !shown.retirement.notComputable ? shown.retirement.readiness : null;
  const br = base.retirement && !base.retirement.notComputable ? base.retirement.readiness : null;
  const atRetirement = (h: ScenarioVersionView['headline']) => h.balanceAtRetirement ?? 0;
  // A comparison with no retirement figures has nothing to differ by: section 6 says so instead of a dot.
  if ((r && br && (r.successRate !== br.successRate || r.retirementAge !== br.retirementAge || shown.headline.cautiousLastsToAge !== base.headline.cautiousLastsToAge
    || Math.abs(atRetirement(shown.headline) - atRetirement(base.headline)) >= 5_000))) {
    out.add('readiness');
  }
  return out;
}

export interface GoalCompareRow { key: string; name: string; now: string | null; was: string | null; change: string; tone: 'positive' | 'negative' | 'neutral' }

/** One row per goal in either plan, this plan's order first: when each plan reaches it, and the difference in words. */
export function goalCompareRows(goals: readonly PlanGoalLine[], base: readonly PlanGoalLine[], baseName: string): GoalCompareRow[] {
  const keys = [...goals.map((g) => g.key), ...base.map((g) => g.key).filter((k) => !goals.some((g) => g.key === k))];
  return keys.map((key) => {
    const g = goals.find((x) => x.key === key);
    const b = base.find((x) => x.key === key);
    const name = (g ?? b)!.name;
    const now = g?.reachMonth ?? null;
    const was = b?.reachMonth ?? null;
    if (!b) return { key, name, now, was, change: `Not in ${baseName}`, tone: 'neutral' as const };
    if (!g) return { key, name, now, was, change: 'Not in this plan', tone: 'neutral' as const };
    if (!now || !was) return { key, name, now, was, change: now === was ? 'Same' : now ? 'Reached here only' : `Reached in ${baseName} only`, tone: now ? 'positive' as const : now === was ? 'neutral' as const : 'negative' as const };
    const d = monthIndex(now) - monthIndex(was);
    if (d === 0) return { key, name, now, was, change: 'Same', tone: 'neutral' as const };
    return { key, name, now, was, change: `${plural(Math.abs(d), 'month', 'months')} ${d > 0 ? 'later' : 'sooner'}`, tone: d > 0 ? 'negative' as const : 'positive' as const };
  });
}

export interface TimelineRow { label: string; segments: Array<{ title: string; left: number; width: number; current: boolean }> }

/**
 * The phases of this plan and the comparison's on one month axis (percent of
 * the width), from this month to two years past the last phase start, and the
 * year ticks under them. An ongoing phase runs to the axis's end.
 */
export function phaseTimeline(
  rows: ReadonlyArray<{ label: string; phases: ReadonlyArray<Pick<PlanPhaseView, 'title' | 'endsWhen' | 'groups' | 'startsMonth' | 'endsMonth'>>; current: number }>,
): { rows: TimelineRow[]; ticks: Array<{ left: number; label: string }> } {
  const all = rows.flatMap((r) => r.phases);
  if (all.length === 0) return { rows: [], ticks: [] };
  const lo = Math.min(...all.map((p) => monthIndex(p.startsMonth)));
  const hi = Math.max(...all.map((p) => monthIndex(p.startsMonth) + 24), ...all.filter((p) => p.endsMonth).map((p) => monthIndex(p.endsMonth!) + 6));
  const pct = (m: number) => ((Math.min(hi, Math.max(lo, m)) - lo) / (hi - lo)) * 100;
  const ticks: Array<{ left: number; label: string }> = [];
  const step = Math.max(1, Math.ceil((hi - lo) / 12 / 6));
  for (let y = Math.floor(lo / 12) + 1; y * 12 <= hi; y += step) ticks.push({ left: pct(y * 12), label: String(y) });
  return {
    rows: rows.map((r) => ({
      label: r.label,
      segments: r.phases.map((p, i) => {
        const start = monthIndex(p.startsMonth);
        const end = p.endsMonth ? monthIndex(p.endsMonth) : hi;
        return { title: phaseTitle(p), left: pct(start), width: Math.max(1.5, pct(end) - pct(start)), current: i === r.current };
      }),
    })),
    ticks,
  };
}

export type ChangeBar =
  | { kind: 'money'; label: string; now: number; was: number | null }
  | { kind: 'date'; label: string; now: string; was: string }
  | { kind: 'text'; line: string };

/** A What changed line as its picture: money as was-to-now bars, a date as was-to-now, anything else as words. */
export function changeBar(line: string): ChangeBar {
  const amt = (s: string) => Number(s.replace(/[$,]/g, ''));
  let m = /^([^:]+): (\$[\d,]+) a month, (?:was (\$[\d,]+)|new)$/.exec(line);
  if (m) return { kind: 'money', label: m[1]!, now: amt(m[2]!), was: m[3] ? amt(m[3]) : null };
  m = /^([^:]+): none, was (\$[\d,]+) a month$/.exec(line);
  if (m) return { kind: 'money', label: m[1]!, now: 0, was: amt(m[2]!) };
  m = /^([^:]+): ([A-Z][a-z]+ \d{4}), was ([A-Z][a-z]+ \d{4})$/.exec(line);
  if (m) return { kind: 'date', label: m[1]!, now: m[2]!, was: m[3]! };
  return { kind: 'text', line };
}
