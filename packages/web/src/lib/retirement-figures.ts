import type { ScenarioLever } from './api';
import type { RetirementGrowthPoint, ScheduleBucketKey, ScheduleFlags, ScheduleRow, ScheduleSection } from './types';
import { usd } from './scenarios';

/**
 * The plan document's "In retirement" figures (slice 7e), pure and shared with
 * iOS: the projected balance (a linear fan), paying for each year (stacked
 * year bars, their markers and the year card) and what moves the odds. All
 * copy is code-written from the stored readiness run and schedule, so a
 * stored version needs nothing new.
 */

/** Draw order, and each bucket's chart color (`--ui-viz-N`), as the mockup sets them. */
export const BUCKETS: readonly ScheduleBucketKey[] = ['taxable', 'deferred', 'roth', 'hsa'];
// Taxable is the third color, not the fifth: in Noodle the fifth is a lighter shade of the second (tax-deferred).
export const BUCKET_VIZ: Record<ScheduleBucketKey, number> = { taxable: 3, deferred: 2, roth: 1, hsa: 6 };
export const SS_VIZ = 8;
/** Guaranteed income other than Social Security: rent from a property, and other income (a pension). */
export const INCOME_VIZ = { rental: 7, other: 5 } as const;
export type YearPartKey = ScheduleBucketKey | 'ss' | 'rental' | 'other';
/** A part's chart color slot (`--ui-viz-N`). */
export function partViz(k: YearPartKey): number {
  return k === 'ss' ? SS_VIZ : k === 'rental' || k === 'other' ? INCOME_VIZ[k] : BUCKET_VIZ[k];
}
const INCOME_LABEL = { ss: 'Social Security', rental: 'Rent', other: 'Other income' } as const;
export const BUCKET_LABEL: Record<ScheduleBucketKey, string> = { taxable: 'Taxable', deferred: 'Tax-deferred', roth: 'Roth', hsa: 'HSA' };
const SOURCE: Record<YearPartKey, string> = {
  rental: 'your rent', other: 'other income',
  taxable: 'your taxable accounts', deferred: 'your tax-deferred accounts', roth: 'your Roth accounts', hsa: 'your HSA', ss: 'Social Security',
};

/** "A", "A and B", "A, B and C". */
function joinAnd(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "$1.2M", "$640K", "$900": the charts' short money. */
export function shortMoney(v: number): string {
  const trim = (s: string) => s.replace(/\.0$/, '');
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (a >= 1e9) return `${sign}$${trim((a / 1e9).toFixed(1))}B`;
  if (a >= 1e6) return `${sign}$${trim((a / 1e6).toFixed(1))}M`;
  if (a >= 1e3) return `${sign}$${Math.round(a / 1e3)}K`;
  return `${sign}$${Math.round(a)}`;
}

/** A round axis step that gives about `ticks` gridlines up to `max` (1, 2, 2.5 or 5 times a power of ten). */
export function niceStep(max: number, ticks = 4): number {
  if (!(max > 0)) return 1;
  const raw = max / ticks;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

/** The axis's top and its gridlines from $0. */
export function axisTicks(max: number, ticks = 4): number[] {
  const step = niceStep(max, ticks);
  const top = Math.max(step, Math.ceil(max / step) * step);
  const out: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) out.push(v);
  return out;
}

/** Ages under the chart: the first and last, every tenth year between (desktop), or the retirement age alone (phone). */
export function ageTicks(start: number, end: number, retire: number, narrow: boolean): number[] {
  if (narrow) return [...new Set([start, retire, end])].filter((a) => a >= start && a <= end).sort((a, b) => a - b);
  const out = [start];
  for (let a = Math.ceil((start + 5) / 10) * 10; a <= end - 4; a += 10) out.push(a);
  out.push(end);
  return out;
}

/** The fan's caption: what half of market paths hold late in life, and how weak markets end. */
export function fanFinding(growth: readonly RetirementGrowthPoint[], cautiousLastsTo: number | null, planThroughAge: number): string | null {
  if (growth.length < 2) return null;
  const at = Math.min(90, planThroughAge);
  const p = growth.find((g) => g.age === at);
  if (!p) return null;
  const half = p.median > 0 ? `Half of market paths still hold ${shortMoney(p.median)} at ${at}.` : `Half of market paths run out before ${at}.`;
  return `${half} ${cautiousLastsTo !== null ? `In weak markets money runs out at ${cautiousLastsTo}.` : `Even weak markets last past ${planThroughAge}.`}`;
}

/** The scrubbed age's readout: the age and its calendar year, the median, the middle half, and the baseline's median. */
export function fanReadout(
  growth: readonly RetirementGrowthPoint[],
  age: number,
  year0: number,
  currentAge: number,
  baseline: { name: string; growth: readonly RetirementGrowthPoint[] } | null,
): { title: string; lines: string[] } | null {
  const p = growth.find((g) => g.age === age);
  if (!p) return null;
  const lines = [`Median ${shortMoney(p.median)}`, `Range ${shortMoney(p.p25)} to ${shortMoney(p.p75)}`];
  const b = baseline?.growth.find((g) => g.age === age);
  if (b) lines.push(`${baseline!.name} ${shortMoney(b.median)}`);
  return { title: `Age ${age}, ${year0 + (age - currentAge)}`, lines };
}

// ── Paying for each year ─────────────────────────────────────────────────────

/** Below this a year's shortfall is rounding. */
const SHORT_FLOOR = 100;

export interface YearRow {
  age: number;
  year: number;
  /** What pays for the year, in draw order after Social Security: each part's dollars. */
  parts: Array<{ key: YearPartKey; value: number }>;
  socialSecurity: number;
  rental: number;
  other: number;
  withdrawal: number;
  tax: number;
  short: number;
  need: number;
  left: number;
  requiredDistribution: number;
  accounts: Array<{ name: string; bucket: ScheduleBucketKey; withdrawal: number; end: number }>;
  /** Each bucket's balance at the year's end (to say when one runs out). */
  ends: Record<ScheduleBucketKey, number>;
}

/** One row per year of retirement. A row's `year` is stored as years from the schedule's own year. */
export function yearRows(schedule: Pick<ScheduleSection, 'rows' | 'generatedAt'>): YearRow[] {
  const base = new Date(schedule.generatedAt).getUTCFullYear();
  return schedule.rows
    .filter((r) => r.phase === 'retirement')
    .map((r: ScheduleRow & { requiredDistribution?: number }) => ({
      age: r.age,
      year: base + r.year,
      parts: [
        ...(r.guaranteedIncome.socialSecurity > 0 ? [{ key: 'ss' as const, value: r.guaranteedIncome.socialSecurity }] : []),
        ...(r.guaranteedIncome.rental > 0 ? [{ key: 'rental' as const, value: r.guaranteedIncome.rental }] : []),
        ...(r.guaranteedIncome.other > 0 ? [{ key: 'other' as const, value: r.guaranteedIncome.other }] : []),
        ...BUCKETS.filter((b) => r.buckets[b].withdrawal > 0).map((b) => ({ key: b, value: r.buckets[b].withdrawal })),
      ],
      socialSecurity: r.guaranteedIncome.socialSecurity,
      rental: r.guaranteedIncome.rental,
      other: r.guaranteedIncome.other,
      withdrawal: r.portfolioWithdrawal,
      tax: r.estimatedTax,
      // A shortfall of a few dollars is the engine's rounding, not money running out.
      short: r.shortfall >= SHORT_FLOOR ? r.shortfall : 0,
      need: r.spendTarget,
      left: r.totalPortfolio,
      requiredDistribution: r.requiredDistribution ?? 0,
      accounts: (r.accounts ?? [])
        .filter((a) => !a.earmarked && (a.withdrawal > 0 || a.end > 0))
        .map((a) => ({ name: a.name, bucket: a.bucket, withdrawal: a.withdrawal, end: a.end })),
      ends: Object.fromEntries(BUCKETS.map((b) => [b, r.buckets[b].end])) as Record<ScheduleBucketKey, number>,
    }));
}

export interface YearMarker {
  /** Fractional ages are allowed (59.5). */
  age: number;
  label: string;
  tone: 'brand' | 'muted' | 'ss' | 'negative';
}

/** The events the bars mark, in age order. */
export function yearMarkers(
  rows: readonly YearRow[],
  flags: Pick<ScheduleFlags, 'firstShortfallAge'> | null,
  mortgage: ReadonlyArray<Pick<ScheduleRow, 'age' | 'realEstate'>> = [],
): YearMarker[] {
  if (rows.length === 0) return [];
  const retire = rows[0]!.age;
  const out: YearMarker[] = [{ age: retire, label: `Retire at ${retire}`, tone: 'brand' }];
  if (retire < 59) out.push({ age: 59.5, label: 'Bridge to 59½ ends', tone: 'muted' });
  const ss = rows.find((r) => r.socialSecurity > 0);
  if (ss && ss.age > retire) out.push({ age: ss.age, label: `Social Security at ${ss.age}`, tone: 'ss' });
  const paid = mortgage.find((r, i) => i > 0 && (mortgage[i - 1]!.realEstate?.mortgage ?? 0) > 0 && (r.realEstate?.mortgage ?? 0) === 0);
  if (paid && paid.age >= retire) out.push({ age: paid.age, label: `Mortgage paid off at ${paid.age}`, tone: 'muted' });
  const rmd = rows.find((r) => r.requiredDistribution > 0);
  if (rmd) out.push({ age: rmd.age, label: `First RMD at ${rmd.age}`, tone: 'muted' });
  // The first year really short (the flag counts rounding too, so it only places the marker when that year is short).
  const flagged = flags?.firstShortfallAge != null ? rows.find((r) => r.age >= flags.firstShortfallAge! && r.short > 0) : undefined;
  const short = (flagged ?? rows.find((r) => r.short > 0))?.age ?? null;
  if (short !== null) out.push({ age: short, label: `Runs out at ${short}`, tone: 'negative' });
  return out.sort((a, b) => a.age - b.age);
}

/** The first age the year-by-year schedule is really short, or null. */
export function yearsRunOutAge(rows: readonly YearRow[]): number | null {
  return rows.find((r) => r.short > 0)?.age ?? null;
}

/**
 * The bars' caption when the schedule runs out. "Money lasts to" is the
 * earlier of this taxed age and the weak-markets age (owner decision
 * 2026-12-01), so the caption says which path set it and why the other differs.
 */
export function yearsCaption(rows: readonly YearRow[], weakMarketsAge: number | null): string | null {
  const at = yearsRunOutAge(rows);
  if (at === null) return null;
  const head = `Counting tax, at the average return, savings run out at ${at}`;
  if (weakMarketsAge === at) return `${head}.`;
  if (weakMarketsAge === null) return `${head}, the age Money lasts to shows. Weak markets alone last longer, because the projection leaves tax out.`;
  if (weakMarketsAge > at) return `${head}. That is the age Money lasts to shows, earlier than the weak-markets ${weakMarketsAge} in the projection, which leaves tax out.`;
  return `${head}. In weak markets they run out sooner, at ${weakMarketsAge}, the age Money lasts to shows.`;
}

export interface YearLegendItem { key: YearPartKey; n: number | null; label: string; balance: number | null }

/**
 * The year bars' legend: every account type that pays in some year (the
 * drawdown order first, numbered as it is drawn, an account type not held
 * today by its account's own name), then each income that pays.
 */
export function yearLegend(rows: readonly YearRow[], order: ReadonlyArray<{ bucket: ScheduleBucketKey; label: string; balance: number }>): YearLegendItem[] {
  const used = new Set(rows.flatMap((r) => r.parts.map((p) => p.key)));
  const buckets = [...order.map((u) => u.bucket), ...BUCKETS.filter((b) => !order.some((u) => u.bucket === b))].filter((b) => used.has(b) || order.some((u) => u.bucket === b));
  const out: YearLegendItem[] = buckets.map((b, i) => {
    const held = order.find((u) => u.bucket === b);
    if (held) return { key: b, n: i + 1, label: held.label, balance: held.balance };
    const names = [...new Set(rows.flatMap((r) => r.accounts.filter((a) => a.bucket === b).map((a) => a.name)))];
    return { key: b, n: i + 1, label: names.length === 1 ? names[0]! : BUCKET_LABEL[b], balance: null };
  });
  for (const k of ['ss', 'rental', 'other'] as const) if (used.has(k)) out.push({ key: k, n: null, label: INCOME_LABEL[k], balance: null });
  return out;
}

export interface PlacedLabel { row: number; end: boolean; left: number; right: number }

/**
 * Rows for the markers' labels under the bars, so no marker's dashed line
 * crosses another marker's label and no two labels overlap. Each marker is a
 * line from the axis down to its own label row. `x` is the marker's position,
 * `w` its label's width, and a label that would run past `width` hangs to the
 * left of its line.
 */
export function placeMarkerLabels(marks: ReadonlyArray<{ x: number; w: number }>, width: number): PlacedLabel[] {
  const out: Array<PlacedLabel & { x: number }> = new Array(marks.length);
  // Right to left: a marker further right takes a row nearer the axis, so the lines to its left pass beside its label.
  const order = marks.map((_, i) => i).sort((a, b) => marks[b]!.x - marks[a]!.x);
  for (const i of order) {
    const { x, w } = marks[i]!;
    const end = x + w > width;
    const left = end ? x - w : x;
    const right = end ? x : x + w;
    const placed = out.filter(Boolean);
    let row = 0;
    const clash = (r: number) =>
      placed.some((p) =>
        (p.row === r && left < p.right + 4 && p.left - 4 < right) // overlaps a label in this row
        || (p.row < r && x > p.left - 3 && x < p.right + 3) // this line would cross a label above
        || (p.row > r && p.x > left - 3 && p.x < right + 3)); // a line further down would cross this label
    while (clash(row)) row++;
    out[i] = { row, end, left, right, x };
  }
  return out.map(({ row, end, left, right }) => ({ row, end, left, right }));
}

/** Ages to print under the bars: each once, none where a marker (which names its own age) sits within `gap` years. */
export function axisAges(candidates: readonly number[], markerAges: readonly number[], gap: number): number[] {
  return [...new Set(candidates)].filter((a) => !markerAges.some((m) => Math.abs(m - a) <= gap));
}

/** The year card's sentence: what happens this year, who pays, and what tax takes. */
export function yearSay(rows: readonly YearRow[], i: number): string {
  const r = rows[i];
  if (!r) return '';
  const prev = i > 0 ? rows[i - 1] : undefined;
  let event = '';
  if (r.short > 0) event = `Savings run out. You are short ${usd(r.short)} of the ${usd(r.need)} you need.`;
  else if (i === 0) event = 'Your first year of retirement.';
  else if (r.socialSecurity > 0 && !(prev && prev.socialSecurity > 0)) event = `Social Security starts and covers ${Math.round((r.socialSecurity / Math.max(1, r.need)) * 100)}% of spending.`;
  else if (r.requiredDistribution > 0 && !(prev && prev.requiredDistribution > 0)) event = `First year your tax-deferred accounts must pay out, at least ${usd(r.requiredDistribution)}.`;
  else {
    const gone = prev ? BUCKETS.find((b) => prev.ends[b] > 0 && r.ends[b] <= 0) : undefined;
    if (gone) event = `${SOURCE[gone].replace(/^your/, 'Your')} run out this year.`;
  }
  const sources = r.parts.map((p) => SOURCE[p.key]);
  const pay = sources.length ? `Paid by ${joinAnd(sources)}.` : '';
  const tax = r.withdrawal > 0 ? (r.tax > 0 ? ` Tax takes ${Math.round((r.tax / r.withdrawal) * 100)}% of withdrawals.` : ' No tax this year.') : '';
  return [event, `${pay}${tax}`.trim()].filter(Boolean).join(' ');
}

// ── What moves your odds ─────────────────────────────────────────────────────

export interface LeverRow { key: string; label: string; odds: number; base: boolean; detail: string | null; direction: 'gain' | 'loss' | 'same' }

/** "A", "A or B", "A, B or C". */
function joinOr(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

/**
 * The dot plot's rows ("As planned" first, then each lever with odds), the
 * levers said in words (the draw order), and `same`: when no lever moves the
 * odds at all, one sentence says so instead of a plot of identical dots.
 */
export function leverFigure(successRate: number, levers: readonly ScenarioLever[] | undefined): { rows: LeverRow[]; notes: Array<{ label: string; detail: string }>; same: string | null } | null {
  const list = levers ?? [];
  const odds = list.filter((l) => l.successRate !== null);
  const notes = list.filter((l) => l.successRate === null && l.detail).map((l) => ({ label: l.label, detail: l.detail! }));
  if (odds.length === 0 && notes.length === 0) return null;
  if (odds.length > 0 && odds.every((l) => l.successRate === successRate)) {
    const what = odds.map((l) => l.label.charAt(0).toLowerCase() + l.label.slice(1));
    // A lever's own detail still says what it does (the mortgage's payoff age).
    const details = odds.filter((l) => l.detail).map((l) => ({ label: l.label, detail: l.detail! }));
    return { rows: [], notes: [...details, ...notes], same: `Your odds stay at ${successRate}% if you ${joinOr(what)}.` };
  }
  const rows = odds.map((l) => ({ key: l.key, label: l.label, odds: l.successRate!, base: false, detail: l.detail, direction: (l.successRate! > successRate ? 'gain' : l.successRate! < successRate ? 'loss' : 'same') as LeverRow['direction'] }));
  return { rows: rows.length ? [{ key: 'base', label: 'As planned', odds: successRate, base: true, detail: null, direction: 'same' as const }, ...rows] : [], notes, same: null };
}

/** "+3 pts", "-7 pts", or "Same as Default". */
export function pointsDelta(now: number, was: number, name: string): string {
  const d = Math.round(now - was);
  if (d === 0) return `Same as ${name}`;
  return `${d > 0 ? '+' : '-'}${Math.abs(d)} pts against ${name}`;
}
