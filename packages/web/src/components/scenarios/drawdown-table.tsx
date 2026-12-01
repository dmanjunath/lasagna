import { Fragment, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ScheduleBucketKey, ScheduleSection } from '../../lib/types';
import { selectScheduleRows } from '../../lib/scenarios';
import { cn, formatMoney } from '../../lib/utils';
import { isAmountsHidden } from '../../lib/hide-amounts';
import { Badge, Table, TBody, TD, TH, THead, TR } from '../uikit';

export function toggleAge(prev: ReadonlySet<number>, age: number): Set<number> {
  const next = new Set(prev);
  if (next.has(age)) next.delete(age);
  else next.add(age);
  return next;
}

const BUCKET_COLUMNS: Array<{ key: ScheduleBucketKey; label: string }> = [
  { key: 'taxable', label: 'Taxable' },
  { key: 'deferred', label: '401(k)s' },
  { key: 'roth', label: 'Roth' },
  { key: 'hsa', label: 'HSA' },
];

// The tag beside each account in an opened year.
const ACCOUNT_BUCKET_LABELS: Record<ScheduleBucketKey, string> = {
  taxable: 'Taxable',
  deferred: 'Tax-deferred',
  roth: 'Roth',
  hsa: 'HSA',
};

// "filing jointly", as the caption says it (never the raw enum).
const FILING_LABELS: Record<string, string> = {
  single: 'single',
  married_joint: 'jointly',
  married_separate: 'separately',
  head_of_household: 'as head of household',
};

// The uikit cells' 16px side padding, cut to 6px on a phone so Year, Draw, Tax and Left fit 390px.
const CELL = 'px-1.5 sm:px-4';

/**
 * Age and the bucket columns show only where the whole table fits the page's
 * content box: from 1280px for up to two buckets, from 1536px for three or four.
 * Narrower, the table keeps Year (with the age under it), Draw, Tax and Left,
 * so Left is never scrolled off-screen. Literal class names, for Tailwind.
 */
const WIDE = {
  xl: { cell: 'hidden xl:table-cell', inline: 'hidden xl:inline', badge: 'hidden xl:inline-flex', narrow: 'xl:hidden' },
  '2xl': { cell: 'hidden 2xl:table-cell', inline: 'hidden 2xl:inline', badge: 'hidden 2xl:inline-flex', narrow: '2xl:hidden' },
} as const;
const money = (v: number) => formatMoney(v, true);
// A year with nothing drawn shows a dash, not "$0".
const cell = (v: number) => (v > 0 ? money(v) : '–');

interface Chip { label: string; value: string; hint: string; caution?: boolean }

function chipsFor(flags: ScheduleSection['flags']): Chip[] {
  const chips: Chip[] = [];
  if (flags.bridge) {
    chips.push({
      label: 'Bridge to 59½',
      value: flags.bridge.covered ? 'Covered' : `${money(flags.bridge.shortfallTotal)} short`,
      hint: 'Taxable and cash fund you until retirement accounts unlock.',
      caution: !flags.bridge.covered,
    });
  }
  if (flags.taxFreeCapacityAtRetirement > 0) {
    chips.push({
      label: 'Tax-free withdrawals',
      value: `${money(flags.taxFreeCapacityAtRetirement)}/yr`,
      hint: 'At zero federal tax, with the standard deduction and the 0% gains band.',
    });
  }
  if (flags.rmd) {
    chips.push({
      label: 'First required withdrawal',
      value: `${money(flags.rmd.firstAmount)} at ${flags.rmd.firstAge}`,
      hint: 'The IRS minimum from your 401(k)s. The table takes it each year and reinvests what spending does not use.',
    });
  }
  return chips;
}

/**
 * "Year by year": the deterministic drawdown, in future dollars (the engine
 * grows spending and Social Security with inflation from retirement). Columns are
 * Year, Age, one per account bucket that holds money, then Withdrawal, Tax and
 * Left. The rows are the current year, the retirement year and every year of
 * retirement, as the report showed. Chronological on purpose, so it is not
 * sortable: the year order is the meaning (UX plan, stated for the reviewer).
 * A row opens to the accounts that fund it. How long the money lasts is the
 * headline's (the median path), so no chip here says when it runs out.
 */
export function DrawdownTable({ schedule, expectedReturn }: { schedule: ScheduleSection; expectedReturn: number }) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  return (
    <DrawdownTableView
      schedule={schedule}
      expanded={expanded}
      onToggle={(age) => setExpanded((prev) => toggleAge(prev, age))}
      expectedReturn={expectedReturn}
    />
  );
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** The table with its open years passed in (the tests render it directly). */
export function DrawdownTableView({
  schedule,
  expanded,
  onToggle,
  expectedReturn,
}: {
  schedule: ScheduleSection;
  expanded: ReadonlySet<number>;
  onToggle: (age: number) => void;
  /** The chart's (the simulation's) expected return, which the steady path's rate is said against. */
  expectedReturn: number;
}) {
  const { rows, flags, assumptions } = schedule;
  const shown = selectScheduleRows(rows);
  const retireAge = rows.find((r) => r.phase === 'retirement')?.age ?? null;
  const chips = chipsFor(flags);
  // A bucket that never holds money (no HSA, say) gets no column of dashes.
  const buckets = BUCKET_COLUMNS.filter((b) =>
    rows.some((r) => r.buckets[b.key].end > 0 || r.buckets[b.key].withdrawal > 0 || r.buckets[b.key].contribution > 0),
  );
  const columns = 2 + buckets.length + 3;
  const wide = WIDE[buckets.length >= 3 ? '2xl' : 'xl'];
  // The steady path grows at the expected return less the volatility drag, so
  // it tracks the simulation median the chart shows. Said when the two differ.
  const rate = pct(assumptions.blendedReturn);
  const differs = expectedReturn > 0 && rate !== pct(expectedReturn);
  const hasDetail = rows.some((r) => (r.accounts ?? []).length > 0);
  const hidden = isAmountsHidden();
  // A row's `year` counts from the year the schedule was built (0 is this year).
  const baseYear = new Date(schedule.generatedAt).getUTCFullYear();

  return (
    <div>
      {chips.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {chips.map((c) => (
            <div key={c.label} className="rounded-ui-md bg-canvas-sunken px-3 py-2">
              <div className="text-[12px] font-semibold text-content-muted">{c.label}</div>
              <div className={cn('mt-0.5 ui-tnum text-[14px] font-bold', c.caution ? 'text-negative' : 'text-content')}>{c.value}</div>
              <div className="mt-0.5 text-[12px] leading-[1.45] text-content-muted">{c.hint}</div>
            </div>
          ))}
        </div>
      )}

      <Table className="mt-4 text-[12.5px] sm:text-[13px]">
        <THead>
          <tr className="border-b border-line">
            <TH className={cn(CELL, "pl-0")}>Year</TH>
            <TH numeric className={cn(CELL, wide.cell)}>Age</TH>
            {buckets.map((b) => (
              <TH key={b.key} numeric className={cn(CELL, wide.cell)}>{b.label}</TH>
            ))}
            <TH numeric className={CELL}>
              <span className={wide.narrow}>Draw</span>
              <span className={wide.inline}>Withdrawal</span>
            </TH>
            <TH numeric className={CELL}>Tax</TH>
            <TH numeric className={cn(CELL, "pr-0")}>Left</TH>
          </tr>
        </THead>
        <TBody>
          {shown.map((row, i) => {
            const flows = (row.accounts ?? []).filter((f) => f.withdrawal > 0 || f.contribution > 0 || f.end > 0);
            const canOpen = flows.length > 0;
            const open = expanded.has(row.age);
            const prev = i > 0 ? shown[i - 1] : null;
            const ssStarts = row.guaranteedIncome.socialSecurity > 0 && !!prev && prev.guaranteedIncome.socialSecurity === 0;
            const isRetire = row.age === retireAge;
            return (
              <Fragment key={row.age}>
                <TR
                  data-year={baseYear + row.year}
                  interactive={canOpen}
                  aria-expanded={canOpen ? open : undefined}
                  tabIndex={canOpen ? 0 : undefined}
                  onClick={canOpen ? () => onToggle(row.age) : undefined}
                  onKeyDown={canOpen ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(row.age); }
                  } : undefined}
                  className={cn('group align-top', canOpen && 'ui-focus', open && 'border-b-0')}
                >
                  <TD className={cn(CELL, "pl-0 whitespace-nowrap font-semibold text-content ui-tnum")}>
                    <span className="inline-flex items-center gap-1.5">
                      {canOpen && (
                        <ChevronRight size={12} aria-hidden className={cn('shrink-0 text-content-faint transition-transform', open && 'rotate-90')} />
                      )}
                      {baseYear + row.year}
                      {isRetire && <Badge tone="brand" size="sm" className={wide.badge}>Retire</Badge>}
                    </span>
                    {/* Age, and Retire on a line of its own, so the column stays narrow enough for Left at 390. */}
                    <span className={cn('block text-[12px] font-medium text-content-muted', wide.narrow, canOpen && 'pl-[18px]')}>
                      Age {row.age}
                    </span>
                    {isRetire && <span className={cn('block text-[12px] font-semibold text-[rgb(var(--ui-brand-ink))]', wide.narrow, canOpen && 'pl-[18px]')}>Retire</span>}
                  </TD>
                  <TD numeric className={cn(CELL, wide.cell, "text-content-secondary")}>{row.age}</TD>
                  {buckets.map((b) => (
                    <TD key={b.key} numeric className={cn(CELL, wide.cell, "text-content-secondary")}>{money(row.buckets[b.key].end)}</TD>
                  ))}
                  <TD numeric className={cn(CELL, "text-content-secondary")}>
                    {cell(row.portfolioWithdrawal)}
                    {ssStarts && (
                      <span className={cn('mt-0.5 block text-[12px] font-medium leading-[1.35] text-content-muted', wide === WIDE.xl ? 'xl:whitespace-nowrap' : '2xl:whitespace-nowrap')}>
                        Social Security begins, {money(row.guaranteedIncome.socialSecurity)}
                      </span>
                    )}
                  </TD>
                  <TD numeric className={cn(CELL, "text-content-secondary")}>{cell(row.estimatedTax)}</TD>
                  <TD numeric className={cn(CELL, 'pr-0 font-bold', row.shortfall > 0 && !hidden ? 'text-negative' : 'text-content')}>
                    {money(row.totalPortfolio)}
                  </TD>
                </TR>
                {open && (
                  <tr className="border-b border-line bg-canvas-sunken/60">
                    <td colSpan={columns} className="px-2 py-3 sm:px-3">
                      {/* w-0/min-w-full keeps this cell from widening the table's columns. */}
                      <ul className="w-0 min-w-full grid gap-x-8 gap-y-2 sm:grid-cols-2">
                        {flows.map((f) => (
                          <li key={f.id} className="flex min-w-0 flex-col gap-0.5 text-[12.5px] sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                            <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                              <span className="min-w-0 break-words text-content-secondary sm:truncate" title={f.name}>{f.name}</span>
                              <span className="shrink-0 text-[11.5px] text-content-faint">
                                {f.earmarked ? 'Earmarked, not drawn' : ACCOUNT_BUCKET_LABELS[f.bucket]}
                              </span>
                            </span>
                            <span className="ui-tnum sm:shrink-0 sm:whitespace-nowrap">
                              {f.withdrawal > 0 && <span className="mr-2 font-semibold text-content">{hidden ? '' : '−'}{money(f.withdrawal)}</span>}
                              {f.contribution > 0 && <span className="mr-2 font-semibold text-brand-ink">{hidden ? '' : '+'}{money(f.contribution)}</span>}
                              <span className="text-content-muted">{money(f.end)} left</span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </TBody>
      </Table>

      <p className="mt-3 text-[12px] leading-[1.5] text-content-muted">
        In future dollars, with spending and Social Security rising with inflation from retirement.{' '}
        {hasDetail && (
          <>
            <span className="sm:hidden">Tap</span>
            <span className="hidden sm:inline">Click</span> a year to see which accounts fund it.{' '}
          </>
        )}
        {differs
          ? <>One steady path at {rate} a year (the {pct(expectedReturn)} expected return less the drag of market swings), so its balances differ from the chart's simulated median.</>
          : <>One steady path at {rate} a year.</>}{' '}
        Filing {FILING_LABELS[assumptions.filingStatus] ?? assumptions.filingStatus}. Each year's withdrawals plus guaranteed income cover that
        year's spending and estimated tax, and anything left over is reinvested in taxable accounts. Federal tax estimates ({assumptions.taxYear}), not tax advice.
      </p>
    </div>
  );
}
