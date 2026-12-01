import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
  Receipt,
} from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { motion } from 'framer-motion';
import { api } from '../lib/api';
import { cn, formatStoredMonth } from '../lib/utils';
import { HIDDEN_AMOUNT, isAmountsHidden, isMasked } from '../lib/hide-amounts';
import { HiddenAmount } from '../components/uikit';
import { useAuth } from '../lib/auth';
import { usePageContext } from '../lib/page-context';
import { useTaxonomy, taxonomyIcon } from '../lib/taxonomy';
import { PageActions } from '../components/common/page-actions';
import { Badge, Button, EmptyState, SegmentedControl, Skeleton } from '../components/uikit';
import { PageTitle } from '../components/ds/PageTitle';
import { HeaderAction } from '../components/layout/app-header';
import { useMobileHeader } from '../lib/mobile-header';
import { CashflowBars, isCurrentPeriod, type CashflowPeriod } from '../components/charts/CashflowBars';
import { TransactionList } from '../components/transactions/TransactionList';
import { ChipBadge, transactionsHref } from '../components/transactions/TransactionFilters';
import { OptionMenu } from '../components/common/OptionMenu';
import { RulesPanel } from '../components/rules/RulesPanel';
import { RankedBreakdown, type Side as BreakdownSide } from '../components/spending/RankedBreakdown';
import { SuggestionPanel } from '../components/suggestions/SuggestionPanel';
import { SuggestionTag } from '../components/suggestions/SuggestionTag';
import { SuggestionModeToggle } from '../components/suggestions/SuggestionModeToggle';
import { useSuggestionMode } from '../hooks/useSuggestionMode';
import { useSuggestionDecisions } from '../hooks/useSuggestions';
import { rankWithMoneyBackLast, signedTotal } from '../lib/money-back';
import { useActiveTheme } from '../components/uikit/design';
import { CategoryMultiSelect, scopeChipProps, useCategoryChips } from '../components/common/CategoryMultiSelect';
import {
  EMPTY_SPEND_FILTER,
  isActive as isSpendFilterActive,
  spendFilterAllows,
  spendFilterFromQuery,
  spendFilterToSearchParams,
  type SpendFilter,
} from '../lib/spending-filters';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatCurrency(value: number): string {
  if (isAmountsHidden()) return HIDDEN_AMOUNT;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value);
}

// Takes the `YYYY-MM-01` the month query is built from, not a Date, so the
// label names the month the query covers.
function monthLabel(monthStart: string): string {
  return formatStoredMonth(monthStart, { month: 'long' });
}

function startOfMonth(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

function endOfMonth(d: Date): string {
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, '0')}-${String(last.getDate()).padStart(2, '0')}T23:59:59`;
}

const DEFAULT_SORT: { key: 'label' | 'amount'; dir: 'asc' | 'desc' } = { key: 'amount', dir: 'desc' };
const SORT_OPTIONS = [
  { value: 'amount:desc', label: 'Largest' },
  { value: 'amount:asc', label: 'Smallest' },
  { value: 'label:asc', label: 'A to Z' },
  { value: 'label:desc', label: 'Z to A' },
];

export interface RollupRow {
  key: string | null;
  label: string;
  total: number;
  /** The row's usual month (category mode), for the pace marker. */
  usual?: number | null;
  children: Array<{ key: string | null; label: string; total: number; usual?: number | null }>;
}

// Single source of truth for the category⇄group rollup. Category mode: one row
// per category (key = category id, null for uncategorized). Group mode: reduced
// by groupId, carrying the child categories for the expandable rows. Rows and
// children are sorted largest first. Used by the donut and by both sides
// (income + expenses) of the breakdown table. Totals are signed as Spent counts
// them: money back is negative, so the rows add up to the hero.
function buildRollupRows(cats: SpendingCategory[], rollup: 'category' | 'group'): RollupRow[] {
  if (rollup === 'category') {
    return cats
      .map((c) => ({ key: c.id, label: c.name, total: signedTotal(c), usual: c.usual ?? null, children: [] as RollupRow['children'] }))
      .sort((a, b) => b.total - a.total);
  }
  const byGroup = new Map<string | null, RollupRow>();
  for (const c of cats) {
    const child = { key: c.id, label: c.name, total: signedTotal(c), usual: c.usual ?? null };
    const existing = byGroup.get(c.groupId);
    if (existing) {
      existing.total += child.total;
      existing.children.push(child);
    } else {
      byGroup.set(c.groupId, { key: c.groupId, label: c.groupName || 'Other', total: child.total, children: [child] });
    }
  }
  const rows = [...byGroup.values()];
  for (const r of rows) r.children.sort((a, b) => b.total - a.total);
  return rows.sort((a, b) => b.total - a.total);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface SpendingCategory {
  // Uncategorized transactions come back with a null id (name "Other") and a
  // null groupId; those rows render but are inert (no filter to apply).
  id: string | null;
  name: string;
  systemKey: string | null;
  groupId: string | null;
  groupName: string;
  groupType: 'income' | 'expense' | 'transfer';
  total: number;
  count: number;
  percentage: number;
  /** The category's usual month (median of the three before), on a one-month window with enough history. */
  usual?: number | null;
  /** Refunds exceeded spending in the window: counts negative toward Spent and lists last as money back. */
  moneyBack?: boolean;
}

// ---------------------------------------------------------------------------
// Stat cell (Income / Net flow / Savings rate) — sits inline at the top of the
// hero beside the Spent block, instead of three separate boxy cards.
// ---------------------------------------------------------------------------

function StatCell({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: 'pos' | 'neg' }) {
  // A masked figure sheds its tone AND the sign baked into its string: both
  // would still say which way the number went. The savings-rate cell is a
  // percentage, is never masked, and keeps both.
  const masked = isMasked(value);
  return (
    <div>
      <div className="text-[12px] font-semibold text-content-muted">{label}</div>
      <div className={cn(
        'mt-1.5 font-editorial text-[20px] sm:text-[25px] font-extrabold leading-none tracking-[-0.02em] ui-tnum',
        !masked && tone === 'pos' && 'text-[rgb(var(--ui-brand-ink))]',
        !masked && tone === 'neg' && 'text-negative',
      )}>{masked ? <HiddenAmount /> : value}</div>
      <div className="mt-1.5 text-[11.5px] font-semibold text-content-muted">{sub}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// BreakdownSection — one titled section (Income / Expenses) rendered as a ranked
// list of proportional bars. Each row IS a bar: its width encodes the row's
// magnitude relative to the section's largest row (so the top row fills the
// track and the rest read relative to it), tinted brand-green for income and
// coral for expenses. An icon + label ride on the bar; the amount is pinned
// right. Group rows expand to child bars; clicking a row opens the transactions
// behind it, filtered.
// ---------------------------------------------------------------------------

function BreakdownSection({
  title,
  rows,
  rollup,
  tone,
  openGroups,
  toggleGroup,
  onDrill,
  sort,
}: {
  title: string;
  rows: RollupRow[];
  rollup: 'category' | 'group';
  tone: 'income' | 'expense';
  openGroups: Set<string | null>;
  toggleGroup: (key: string | null) => void;
  // Navigate to the transactions behind a row, filtered to these category ids.
  onDrill: (categoryIds: string[]) => void;
  sort: { key: 'label' | 'amount'; dir: 'asc' | 'desc' };
}) {
  const { byId } = useTaxonomy();
  // Bar width normalizes to the section's LARGEST row, so the top row fills the
  // track and the rest read relative to it (a ranked-bar chart). A tiny nonzero
  // row still shows a minimum nub so it never vanishes.
  const maxTotal = rows.reduce((m, r) => Math.max(m, r.total), 0) || 1;
  // A design can set its own share fill (--ui-share-in/out) where the soft tints are too pale to read.
  const fill = tone === 'income' ? 'var(--ui-share-in, var(--ui-brand-soft))' : 'var(--ui-share-out, var(--ui-negative-soft))';

  // Resolve a glyph, reusing the app's taxonomy icons. Category rows resolve by
  // id; group rows have no glyph of their own, so they borrow their largest
  // child category's icon (children are pre-sorted largest first) rather than
  // fall back to a generic receipt.
  const iconFor = (row: RollupRow): React.ReactNode => {
    const catKey = rollup === 'category' ? row.key : row.children[0]?.key ?? null;
    const entry = catKey ? byId.get(catKey) : undefined;
    return entry ? taxonomyIcon(entry) : <Receipt size={15} />;
  };

  // The category ids a row filters transactions by: the group's children in
  // group mode, the category itself in category mode. Uncategorized has none.
  const idsFor = (row: RollupRow): string[] =>
    rollup === 'group'
      ? row.children.map((c) => c.key).filter((k): k is string => k !== null)
      : row.key !== null ? [row.key] : [];

  const sorted = rankWithMoneyBackLast(rows, sort);

  return (
    <div className="p-3 sm:p-4">
      <h3 className="px-2 pb-2 text-[13px] font-bold text-content">{title}</h3>
      <div className="flex flex-col gap-1">
        {sorted.map((row) => {
          // Null key = uncategorized ("Other"): inert, no transactions to filter.
          const expandable = rollup === 'group' && row.key !== null && row.children.length > 1;
          const isOpen = expandable && openGroups.has(row.key);
          const ids = idsFor(row);
          const drillable = ids.length > 0;
          // Money back (a negative total) draws no share bar and reads as money back.
          const back = row.total < 0;
          const barPct = back ? 0 : (row.total / maxTotal) * 100;
          // Expandable group rows toggle on row-click (mouse) with a real
          // chevron button for keyboard/AT — so the row is NOT itself a button
          // and the trailing drill button never nests inside another control.
          // Non-expandable drillable rows ARE the single action, so the whole
          // row is one button that opens the transactions behind it.
          const rowProps = expandable
            ? { onClick: () => toggleGroup(row.key) }
            : drillable
              ? {
                  role: 'button' as const,
                  tabIndex: 0,
                  onClick: () => onDrill(ids),
                  onKeyDown: (e: React.KeyboardEvent) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onDrill(ids); }
                  },
                  'aria-label': `View ${row.label} transactions`,
                }
              : {};
          return (
            <React.Fragment key={row.key ?? `uncategorized-${title}`}>
              <div
                {...rowProps}
                className={cn(
                  'ui-focus group relative flex h-11 items-center gap-2.5 rounded-ui-md px-3 text-content',
                  (expandable || drillable) && 'cursor-pointer',
                )}
              >
                {/* Hover wash over the whole row. */}
                <span aria-hidden className="pointer-events-none absolute inset-y-1 inset-x-0 rounded-ui-md bg-content/[0.03] opacity-0 transition-opacity group-hover:opacity-100" />
                {/* Icon leads every row on PLAIN background — never inside the
                     bar — so a small partial fill can't look like it's boxing the
                     icon. The expand chevron (group mode) sits between it and the
                     bar so the icon column stays flush left across modes. */}
                <span className="relative z-[1] grid h-5 w-5 shrink-0 place-items-center text-content-muted [&>svg]:h-[15px] [&>svg]:w-[15px]" aria-hidden>
                  {iconFor(row)}
                </span>
                {expandable ? (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); toggleGroup(row.key); }}
                    aria-label={isOpen ? `Collapse ${row.label}` : `Expand ${row.label}`}
                    aria-expanded={isOpen}
                    className="ui-focus relative z-[1] grid h-6 w-6 shrink-0 place-items-center rounded-ui-sm text-content-muted transition-colors hover:text-content"
                  >
                    <ChevronDown size={15} className={cn('transition-transform', isOpen && 'rotate-180')} aria-hidden />
                  </button>
                ) : rollup === 'group' ? (
                  <span className="w-6 shrink-0" aria-hidden />
                ) : null}
                {/* Bar track — the proportional fill starts AFTER the icon and
                     carries the label + amount on top. A minimum width keeps a
                     tiny row's bar visible without ever touching the icon. */}
                <span className="relative z-[1] flex min-w-0 flex-1 items-center self-stretch">
                  <span
                    aria-hidden
                    className="absolute inset-y-1 left-0 rounded-ui-md transition-[width] duration-500 ease-ui"
                    style={{ width: `${barPct}%`, minWidth: row.total > 0 ? '1.75rem' : 0, background: fill }}
                  />
                  <span className="relative z-[1] min-w-0 flex-1 truncate pl-2.5 text-[13.5px] font-semibold" title={row.label}>{row.label}</span>
                  <SuggestionTag entityIds={ids} surface="categories" className="relative z-[1] ml-2" />
                  <span className={cn('relative z-[1] ui-tnum shrink-0 pl-2 text-[13.5px] font-bold tabular-nums', back && 'text-positive')}>
                    {back ? `${formatCurrency(-row.total)} back` : formatCurrency(row.total)}
                  </span>
                </span>
                {expandable && drillable ? (
                  // Group header: row-click toggles, so the drill needs its own
                  // real button.
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onDrill(ids); }}
                    aria-label={`View ${row.label} transactions`}
                    className="ui-focus touch-target relative z-[1] grid h-6 w-6 shrink-0 place-items-center rounded-ui-sm text-content-muted transition-[color,transform] duration-150 hover:scale-125 hover:text-brand"
                  >
                    <ArrowRight size={14} aria-hidden />
                  </button>
                ) : drillable ? (
                  // Whole row IS the drill button (category rows, single-category
                  // groups), so the arrow is a decorative affordance cue — not a
                  // nested control — that grows and greens on row hover.
                  <span
                    aria-hidden
                    className="relative z-[1] grid h-6 w-6 shrink-0 place-items-center text-content-muted transition-[color,transform] duration-150 group-hover:scale-125 group-hover:text-brand"
                  >
                    <ArrowRight size={14} aria-hidden />
                  </span>
                ) : (
                  // Inert (uncategorized) rows still reserve the slot so amounts
                  // stay column-aligned with the rows that show an arrow.
                  <span className="w-6 shrink-0" aria-hidden />
                )}
              </div>
              {isOpen && row.children.map((child) => {
                const childDrillable = child.key !== null;
                // Disambiguate a child that shares its parent group's name (the
                // group's own direct category) so it doesn't read as a dup row.
                const childLabel = child.label === row.label ? `${child.label} (general)` : child.label;
                const childPct = (child.total / maxTotal) * 100;
                return (
                  <div
                    key={child.key ?? `uncategorized-child-${title}`}
                    role={childDrillable ? 'button' : undefined}
                    tabIndex={childDrillable ? 0 : undefined}
                    onClick={childDrillable ? () => onDrill([child.key as string]) : undefined}
                    onKeyDown={childDrillable
                      ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onDrill([child.key as string]); } }
                      : undefined}
                    aria-label={childDrillable ? `View ${childLabel} transactions` : undefined}
                    className={cn(
                      'ui-focus group relative flex h-9 items-center gap-2.5 rounded-ui-md px-3 text-content',
                      childDrillable && 'cursor-pointer',
                    )}
                  >
                    <span aria-hidden className="pointer-events-none absolute inset-y-1 inset-x-0 rounded-ui-md bg-content/[0.03] opacity-0 transition-opacity group-hover:opacity-100" />
                    {/* Indent gutter — mirrors the parent's icon + chevron slots so
                         the child bar starts UNDER the parent bar (nested) and its
                         amount aligns in the same column. */}
                    <span className="w-5 shrink-0" aria-hidden />
                    <span className="w-6 shrink-0" aria-hidden />
                    <span className="relative z-[1] flex min-w-0 flex-1 items-center self-stretch">
                      <span
                        aria-hidden
                        className="absolute inset-y-1 left-0 rounded-ui-md opacity-70 transition-[width] duration-500 ease-ui"
                        style={{ width: `${childPct}%`, minWidth: child.total > 0 ? '1.5rem' : 0, background: fill }}
                      />
                      <span className="relative z-[1] min-w-0 flex-1 truncate pl-2.5 text-[13px] font-medium text-content-secondary" title={childLabel}>{childLabel}</span>
                      {child.key && <SuggestionTag entityIds={[child.key]} surface="categories" className="relative z-[1] ml-2" />}
                      <span className="relative z-[1] ui-tnum shrink-0 pl-2 text-[13px] font-semibold tabular-nums">{formatCurrency(child.total)}</span>
                    </span>
                    {childDrillable ? (
                      // Whole child row drills, so the arrow is a decorative cue
                      // (matches the parent rows); it also holds the column so
                      // child amounts stay aligned with the parent's.
                      <span
                        aria-hidden
                        className="relative z-[1] grid h-6 w-6 shrink-0 place-items-center text-content-muted transition-[color,transform] duration-150 group-hover:scale-125 group-hover:text-brand"
                      >
                        <ArrowRight size={14} aria-hidden />
                      </span>
                    ) : (
                      <span className="w-6 shrink-0" aria-hidden />
                    )}
                  </div>
                );
              })}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Spending Page
// ---------------------------------------------------------------------------

export function Spending() {
  const { setPageContext } = usePageContext();
  const { user } = useAuth();
  const [, navigate] = useLocation();

  // The scope the address bar arrived with. A shared link has to reproduce both
  // halves of what the sender was looking at — the categories AND the period —
  // or the recipient reads the right filter over the wrong month.
  const arrived = useMemo(() => spendFilterFromQuery(window.location.search), []);
  // A suggestion's link ends in #suggestions. Read it now: the address bar is rewritten below.
  const arrivedForSuggestion = useMemo(() => window.location.hash === '#suggestions', []);
  // A suggestion's link opens the page in suggestion mode: its categories with Approve and Deny on top.
  const suggestionMode = useSuggestionMode();
  const enterSuggestionMode = suggestionMode.set;
  useEffect(() => { if (arrivedForSuggestion) enterSuggestionMode(true); }, [arrivedForSuggestion, enterSuggestionMode]);

  // Period navigation. The granularity is the period string's length, the way
  // the chart already derives it; no second parameter to disagree with it.
  const [currentMonth, setCurrentMonth] = useState(() => {
    const p = arrived.period;
    if (p && p.length === 7) return new Date(+p.slice(0, 4), +p.slice(5, 7) - 1, 1);
    // The current month, the same month Home's "this month" cards count, so
    // every way into this page lands on the same figure.
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [granularity, setGranularity] = useState<'month' | 'year'>(
    arrived.period?.length === 4 ? 'year' : 'month',
  );
  const [currentYear, setCurrentYear] = useState(() =>
    arrived.period?.length === 4 ? Number(arrived.period) : new Date().getFullYear(),
  );

  // Category scope. Stored as ids only, in two disjoint lists, and the UI keeps
  // exactly one of them populated: "include or exclude", one mode at a time.
  const [filter, setFilter] = useState<SpendFilter>(arrived.filter);
  const [filterMode, setFilterMode] = useState<'include' | 'exclude'>(
    arrived.filter.exclude.length > 0 ? 'exclude' : 'include',
  );
  const filterActive = isSpendFilterActive(filter);
  // The signature the trend fetch and its delta are keyed on.
  const scopeKey = `${filter.include.join(',')}|${filter.exclude.join(',')}`;
  // Checked means "named by the filter" in BOTH modes — the checkbox art never
  // inverts. Flipping the mode keeps the set and flips its meaning.
  const selectedIds = filterMode === 'exclude' ? filter.exclude : filter.include;
  const setSelectedIds = useCallback((ids: string[]) => {
    setFilter(filterMode === 'exclude' ? { include: [], exclude: ids } : { include: ids, exclude: [] });
  }, [filterMode]);
  const handleModeChange = useCallback((m: 'include' | 'exclude') => {
    setFilterMode(m);
    setFilter((cur) => {
      const ids = cur.exclude.length > 0 ? cur.exclude : cur.include;
      return m === 'exclude' ? { include: [], exclude: ids } : { include: ids, exclude: [] };
    });
  }, []);
  const clearFilter = useCallback(() => setFilter(EMPTY_SPEND_FILTER), []);
  const { chips: filterChips } = useCategoryChips(selectedIds, setSelectedIds);

  // Data state
  const [categories, setCategories] = useState<SpendingCategory[]>([]);
  const [totalSpending, setTotalSpending] = useState(0);
  const [totalIncome, setTotalIncome] = useState(0);
  const [netCashFlow, setNetCashFlow] = useState(0);
  const [periods, setPeriods] = useState<CashflowPeriod[]>([]);
  // Which category scope the bars above currently describe. The summary is
  // filtered in this file and so moves in the same paint; the trend is a fetch,
  // and pairing its old scope with the new chips is the one stale frame here.
  const [trendScope, setTrendScope] = useState<string | null>(null);

  // Linked account detection
  const [hasLinkedAccounts, setHasLinkedAccounts] = useState(false);
  const [creditCardTotal, setCreditCardTotal] = useState(0);


  // Trend-chart hover index (bubbles up to swap the hero value).
  const [chartHover, setChartHover] = useState<number | null>(null);

  // Sync
  const [syncing, setSyncing] = useState(false);

  // Rules panel (optionally seeded from a transaction's "Create rule" prompt)
  const [rulesPanel, setRulesPanel] = useState<{ open: boolean; seed: { merchantText: string; category: string } | null }>({ open: false, seed: null });

  // Loading
  const [loadingSummary, setLoadingSummary] = useState(true);
  // The summary fetch failed — show a Retry card instead of the "connect an
  // account" empty state, so a network blip doesn't look like no data.
  const [summaryError, setSummaryError] = useState(false);
  // First-load gate: the big skeleton renders only before the FIRST summary
  // resolves. Later period switches keep stale content mounted (dimmed) so the
  // page doesn't flash to skeletons on every bar click.
  const [hasLoadedSummary, setHasLoadedSummary] = useState(false);
  // Which period the totals above actually describe, plus the caption and the
  // granularity the page gave it. `loadingSummary` can't answer that on the
  // render right after a selection: the refetch effect sets it in a passive
  // effect, one paint LATER, so for one frame the page would pair the previous
  // period's total with the new caption. The label and granularity ride along
  // because a Month/Year switch moves all three at once, and the figures still
  // on screen have to keep their OWN caption and their own "vs last month/year"
  // wording until their replacements land.
  const [loadedPeriod, setLoadedPeriod] = useState<{ period: string; label: string; granularity: 'month' | 'year' } | null>(null);

  // Refresh counter
  const [refreshKey, setRefreshKey] = useState(0);

  const loadData = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);
  // A Yes, No or Undo moves categories and transactions this page totals.
  useSuggestionDecisions(loadData);

  // Detect linked accounts and credit card balances, from the server's facts
  // so the card total skips excluded accounts and respects the invert override.
  useEffect(() => {
    api.getFacts()
      .then((facts) => {
        setHasLinkedAccounts(facts.accountsConnected > 0);
        setCreditCardTotal(facts.netWorth.byType.creditCards.total);
      })
      .catch(() => {});
  }, []);

  // Selected period — 'YYYY-MM' in month mode, 'YYYY' in year mode — plus the
  // date range everything below the chart (summary, donut, transactions) uses.
  const selectedPeriod = granularity === 'month'
    ? `${currentMonth.getFullYear()}-${String(currentMonth.getMonth() + 1).padStart(2, '0')}`
    : String(currentYear);
  const periodStart = granularity === 'month' ? startOfMonth(currentMonth) : `${currentYear}-01-01`;
  const periodEnd = granularity === 'month' ? endOfMonth(currentMonth) : `${currentYear}-12-31T23:59:59`;
  const periodDisplayLabel = granularity === 'month' ? monthLabel(periodStart) : String(currentYear);

  // Keep the address bar on the scope that is actually on screen, so a filtered
  // view can be copied out and pasted back, and a reload lands where it left.
  // Replace rather than push: Back still leaves the page, as it does today.
  const scopeQuery = spendFilterToSearchParams(filter, selectedPeriod);
  useEffect(() => {
    const next = scopeQuery ? `/spending?${scopeQuery}` : '/spending';
    if (`${window.location.pathname}${window.location.search}` !== next) {
      navigate(next, { replace: true });
    }
  }, [scopeQuery, navigate]);

  // Fetch spending summary
  useEffect(() => {
    let active = true;
    setLoadingSummary(true);
    api.getSpendingSummary({ startDate: periodStart, endDate: periodEnd })
      .then((data) => {
        if (!active) return;
        setSummaryError(false);
        setCategories(data.categories);
        setTotalSpending(data.totalSpending);
        setTotalIncome(data.totalIncome);
        setNetCashFlow(data.netCashFlow);
      })
      .catch(() => {
        if (!active) return;
        setSummaryError(true);
        setCategories([]);
        setTotalSpending(0);
        setTotalIncome(0);
        setNetCashFlow(0);
      })
      .finally(() => { if (active) { setLoadingSummary(false); setHasLoadedSummary(true); setLoadedPeriod({ period: selectedPeriod, label: periodDisplayLabel, granularity }); } });
    return () => { active = false; };
  }, [periodStart, periodEnd, selectedPeriod, periodDisplayLabel, granularity, refreshKey]);

  // Clear the skip-animation flag after the render that consumed it.
  useEffect(() => {
    skipHeroAnimRef.current = false;
  }, [selectedPeriod]);

  // Fetch cashflow periods — powers the bar chart + prior-period delta.
  useEffect(() => {
    let active = true;
    // The same scope the summary rows are filtered by below, so the bars and the
    // delta pill describe the same money the hero does.
    const scope = {
      categories: filter.include.length > 0 ? filter.include : undefined,
      excludeCategories: filter.exclude.length > 0 ? filter.exclude : undefined,
    };
    api.getTrend(granularity === 'month' ? { granularity: 'month', limit: 13, ...scope } : { granularity: 'year', ...scope })
      // Guard the shape: a 200 with an unexpected body (e.g. an API/frontend version
      // skew that omits `periods`) must not set `undefined` — every consumer does
      // periods.find/.length and would hard-crash the page. Default to [].
      .then((data) => { if (!active) return; setPeriods(data?.periods ?? []); setTrendScope(scopeKey); })
      .catch(() => { if (!active) return; setPeriods([]); setTrendScope(scopeKey); });
    return () => { active = false; };
  }, [granularity, refreshKey, filter, scopeKey]);

  // The first year with any spending or income, unfiltered. It is the floor
  // for the period stepper: before it there is nothing to show.
  // undefined while loading, null when there are no transactions at all.
  const [earliestYear, setEarliestYear] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    api.getTrend({ granularity: 'year' })
      .then((data) => {
        if (!active) return;
        const years = (data?.periods ?? []).filter((p) => p.income || p.expenses).map((p) => Number(p.period));
        setEarliestYear(years.length > 0 ? Math.min(...years) : null);
      })
      .catch(() => { if (active) setEarliestYear(undefined); });
    return () => { active = false; };
  }, [refreshKey]);

  // Page context for chat
  useEffect(() => {
    setPageContext({
      pageId: 'spending',
      pageTitle: 'Spending',
      description: 'Spending breakdown by month or year, category analysis, and transaction history.',
    });
  }, [setPageContext]);

  // The filter is applied ONCE, here, upstream of everything the page states.
  // Every total, row and bar below reads one filtered array, so there is no
  // second implementation of "what is in scope" to drift from this one.
  const filteredCategories = useMemo(
    () => (filterActive ? categories.filter((c) => spendFilterAllows(c.id, filter)) : categories),
    [categories, filter, filterActive],
  );

  const spendingCategories = useMemo(
    () => filteredCategories.filter((c) => c.groupType !== 'income' && c.groupType !== 'transfer'),
    [filteredCategories],
  );

  const incomeCategories = useMemo(
    () => filteredCategories.filter((c) => c.groupType === 'income'),
    [filteredCategories],
  );

  // Re-summed ONLY while a filter is active. /spending-summary emits each row as
  // abs(total) with `moneyBack` on a refund-heavy expense category, which counts
  // negative; summing the signed rows reproduces its figures.
  // Unfiltered, the server's own values are used verbatim — the page then renders
  // byte-for-byte what it renders today, with no Σ round(row) vs round(Σ) drift.
  const scopedTotals = useMemo(() => {
    if (!filterActive) return { spending: totalSpending, income: totalIncome, net: netCashFlow };
    const cents = (rows: SpendingCategory[]) =>
      Math.round(rows.reduce((sum, c) => sum + signedTotal(c), 0) * 100) / 100;
    const spending = cents(spendingCategories);
    const income = cents(incomeCategories);
    return { spending, income, net: Math.round((income - spending) * 100) / 100 };
  }, [filterActive, totalSpending, totalIncome, netCashFlow, spendingCategories, incomeCategories]);

  // Derived. While the summary refetches after a period switch, the chart data
  // already holds the NEW period's totals — drive the hero from it so the old
  // period's numbers never flash under the new caption. The handoff to the
  // fetched summary is value-for-value: /monthly-trend and /spending-summary
  // net each category over the period and count the positive ones, on the same
  // exclusions, so they report the same figure for the same window.
  const selPeriodData = periods.find((p) => p.period === selectedPeriod) ?? null;
  // Whether the bars on screen describe the scope the chips claim. A scope
  // change is a refetch, so for one beat `periods` still holds the old scope.
  const trendFresh = trendScope === scopeKey;
  // The instant path reads the hero off the TREND during a period switch. Under
  // a filter that hands the headline back to a figure the chips contradict, so
  // it is off while filtered and the hero waits for its own filtered summary.
  const instant = !filterActive && loadedPeriod?.period !== selectedPeriod && selPeriodData !== null;
  // Neither source describes the selection yet: the summary is in flight AND
  // the chart doesn't carry this period — Month → Year, where the year's total
  // is absent from a month `periods` array. The figures on screen are still the
  // last loaded period's, so caption them as that period and swap the pair
  // together when the summary lands.
  const stale = loadedPeriod !== null && loadedPeriod.period !== selectedPeriod && !instant;
  const heroPeriod = stale ? loadedPeriod.period : selectedPeriod;
  const heroGranularity = stale ? loadedPeriod.granularity : granularity;
  // While hovering a trend bar, the WHOLE hero (spent + income/net/savings)
  // reflects the hovered period, so the KPIs can never contradict the big
  // number. Off-hover, it's the selected period's totals.
  const hoveredPeriod = chartHover !== null && trendFresh ? periods[chartHover] ?? null : null;
  const baseSpending = instant && selPeriodData ? selPeriodData.expenses : scopedTotals.spending;
  const baseIncome = instant && selPeriodData ? selPeriodData.income : scopedTotals.income;
  const baseNet = instant && selPeriodData ? selPeriodData.net : scopedTotals.net;
  const displaySpending = hoveredPeriod ? hoveredPeriod.expenses : baseSpending;
  const displayIncome = hoveredPeriod ? hoveredPeriod.income : baseIncome;
  const displayNet = hoveredPeriod ? hoveredPeriod.net : baseNet;
  // The hero's tint (under a design that tints heroes) follows the selected period's net, not the
  // spend role: basil when money in covers money out, else sauce (owner, 2026-11-24). Hovering a
  // bar changes the figures, not the tint, so the card never flickers.
  const savingsRate = displayIncome > 0 ? ((displayIncome - displaySpending) / displayIncome) * 100 : null;
  // No money either way in the scope on screen. "+$0 surplus" in positive green
  // claims a surplus out of nothing, so Net flow says what the savings rate
  // already says in the same case: there is nothing to report.
  const noFlow = displayIncome === 0 && displaySpending === 0;
  // The insights strip describes recent activity (the default landing period).
  // Hide it when browsing history so its month-specific copy never contradicts
  // the period in view.
  // Recent = this month (where the page opens) or the last full month (the
  // month the advice is written about).
  const recentMonthPeriods = useMemo(() => {
    const d = new Date();
    return [0, 1].map((back) => {
      const m = new Date(d.getFullYear(), d.getMonth() - back, 1);
      return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
    });
  }, []);
  const onDefaultPeriod = granularity === 'month' && recentMonthPeriods.includes(selectedPeriod);

  const prevMonth = useCallback(() => {
    setCurrentMonth((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1));
  }, []);
  // The current calendar month is the ceiling — no stepping into the future.
  const atCurrentMonth = useMemo(() => {
    const now = new Date();
    return currentMonth.getFullYear() === now.getFullYear() && currentMonth.getMonth() === now.getMonth();
  }, [currentMonth]);
  const nextMonth = useCallback(() => {
    setCurrentMonth((d) => {
      const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
      return next > new Date() ? d : next;
    });
  }, []);
  // Year mode steps years the same way, with the same ceiling.
  const atCurrentYear = currentYear >= new Date().getFullYear();
  const prevPeriod = granularity === 'month' ? prevMonth : () => setCurrentYear((y) => y - 1);
  const nextPeriod = granularity === 'month'
    ? nextMonth
    : () => setCurrentYear((y) => Math.min(y + 1, new Date().getFullYear()));
  const atLatestPeriod = granularity === 'month' ? atCurrentMonth : atCurrentYear;
  const atEarliestPeriod = earliestYear === null || (earliestYear !== undefined && (
    granularity === 'month'
      ? currentMonth.getFullYear() * 12 + currentMonth.getMonth() <= earliestYear * 12
      : currentYear <= earliestYear
  ));
  // Only one period has data, so there is nothing to step to.
  const onlyPeriod = atEarliestPeriod && atLatestPeriod;

  // Clicking a bar selects that period.
  // When the clicked bar is the one already hovered, its value is ALREADY on
  // screen — re-animating the same number on selection is just distraction.
  // Stepper/auto-page selections (value genuinely changes) still animate.
  const skipHeroAnimRef = useRef(false);
  const handleSelectPeriod = useCallback((p: string) => {
    if (chartHover !== null && periods[chartHover]?.period === p) {
      skipHeroAnimRef.current = true;
    }
    if (granularity === 'month') {
      setCurrentMonth(new Date(+p.slice(0, 4), +p.slice(5, 7) - 1, 1));
    } else {
      setCurrentYear(+p);
    }
  }, [granularity, chartHover, periods]);

  // Switching granularity keeps the selection sensible: to year → year of the
  // month in view; back to month → currentMonth is untouched.
  const handleGranularityChange = useCallback((g: 'month' | 'year') => {
    setGranularity(g);
    setChartHover(null);
    if (g === 'year') setCurrentYear(currentMonth.getFullYear());
  }, [currentMonth]);

  // Breakdown table - its own Category/Group toggle, plus a sort shared by both
  // the income and expense sections (default: largest amount first).
  const [tableRollup, setTableRollup] = useState<'category' | 'group'>('category');
  const [sort, setSort] = useState<{ key: 'label' | 'amount'; dir: 'asc' | 'desc' }>(DEFAULT_SORT);
  const incomeRows = useMemo(
    () => buildRollupRows(incomeCategories, tableRollup),
    [incomeCategories, tableRollup],
  );
  const expenseRows = useMemo(
    () => buildRollupRows(spendingCategories, tableRollup),
    [spendingCategories, tableRollup],
  );

  // Group-mode expansion for the table (group id → open). All collapsed by
  // default; resets on the table's rollup toggle and on period change.
  const [openGroups, setOpenGroups] = useState<Set<string | null>>(() => new Set());
  useEffect(() => {
    setOpenGroups(new Set());
  }, [selectedPeriod, tableRollup]);
  const toggleGroup = useCallback((key: string | null) => {
    setOpenGroups((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const handleTableRollupChange = useCallback((r: 'category' | 'group') => {
    setTableRollup(r);
  }, []);
  // Drill from a breakdown row to the transactions behind it: the category ids
  // the row covers, AND the period the row's figure was counted over. The
  // window handed over is periodStart/periodEnd themselves — the same strings
  // the summary fetch above used — so the landed page cannot be scoped to a
  // second, separately-derived span that disagrees with the number clicked.
  const drillToTransactions = useCallback((categoryIds: string[]) => {
    if (categoryIds.length === 0) return;
    navigate(transactionsHref({ startDate: periodStart, endDate: periodEnd, categories: categoryIds }));
  }, [navigate, periodStart, periodEnd]);
  // "View all" carries the whole scope its own count was counted under: the
  // period, and both halves of the category filter. Handing over less widened
  // the destination past the count the link itself prints.
  // The app's ranked breakdown where the design draws it so (Noodle), else the web's own bars.
  // It has a Money in side whenever there is income, as native does.
  const ranked = useActiveTheme()?.skin.breakdown === 'ranked';
  // Under Noodle a non-default order shows as a chip, as the app's does.
  const sortChip =
    ranked && (sort.key !== DEFAULT_SORT.key || sort.dir !== DEFAULT_SORT.dir)
      ? SORT_OPTIONS.find((o) => o.value === `${sort.key}:${sort.dir}`)?.label ?? null
      : null;
  // Under the ranked breakdown (Noodle) the Recent transactions and their See all follow the side on show, as native does.
  const [breakdownSide, setBreakdownSide] = useState<BreakdownSide>('expenses');
  // Money in lists what the Income row counts: the income categories, so a card
  // refund (money back on a spending category) is not counted twice over.
  const recentIncome = ranked && breakdownSide === 'income';
  const recentDirection = ranked && !recentIncome ? 'debit' : undefined;
  const recentCategories = recentIncome ? incomeCategories.flatMap((c) => (c.id ? [c.id] : [])) : filter.include;
  const recentExclude = recentIncome ? [] : filter.exclude;
  const viewAllHref = transactionsHref({
    startDate: periodStart,
    endDate: periodEnd,
    categories: recentCategories,
    excludeCategories: recentExclude,
    kind: recentDirection === 'debit' ? 'out' : undefined,
  });

  // Prior-period spending (for Δ%) — from the cashflow periods if present.
  // Keyed off heroPeriod, not the selection: while the figures still describe
  // the previous period the comparison has to describe it too, or the pill
  // blanks out for a frame and the hero says three things about two periods.
  const priorPeriodDelta = useMemo(() => {
    if (!trendFresh || periods.length < 2 || baseSpending === 0) return null;
    const idx = periods.findIndex((p) => p.period === heroPeriod);
    if (idx < 1) return null;
    const prior = periods[idx - 1];
    if (!prior || prior.expenses === 0) return null;
    const pct = ((baseSpending - prior.expenses) / prior.expenses) * 100;
    return Math.round(pct);
  }, [trendFresh, periods, baseSpending, heroPeriod]);

  // The chart renders whatever `periods` currently holds, and that lags a
  // granularity switch by one fetch. Describe it by the data it has rather than
  // by the toggle: told it is in year mode while still holding months, its year
  // branch prints raw 'YYYY-MM' keys across the axis and un-windows all 13
  // columns for the ~90ms until the new trend arrives.
  const chartGranularity: 'month' | 'year' = periods[0]?.period.length === 4 ? 'year' : 'month';
  const chartSelRef = useRef(selectedPeriod);
  if (periods.some((p) => p.period === selectedPeriod)) chartSelRef.current = selectedPeriod;
  // Hold the selection band across that same gap, where the chart is between
  // datasets and about to receive the new selection. A month outside the
  // 13-month window is genuinely not on this chart, so that still shows no band
  // rather than pinning it to a neighbour.
  const chartSelected = chartGranularity === granularity ? selectedPeriod : chartSelRef.current;

  const hasChart = periods.length > 0;

  const heroValue = displaySpending;
  // The month picker already names the selected period, so the label names a
  // period only when the figure is for a different one: a hovered bar, or the
  // last loaded period while a switch is in flight. Long-form on hover so the
  // two read the same.
  const heroCaption = hoveredPeriod && hoveredPeriod.period !== selectedPeriod
    ? (granularity === 'month'
        ? monthLabel(`${hoveredPeriod.period}-01`)
        : hoveredPeriod.period)
    : stale ? loadedPeriod.label : null;
  // Last month is the newest one with every transaction in, and says so.
  const lastMonth = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1);
  const onLastCompleteMonth = granularity === 'month'
    && selectedPeriod === `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, '0')}`;

  // A month with nothing in it. Gated on the filter: "Connect an account" is a
  // catastrophically wrong answer to "you excluded everything that had spending".
  const noData = !loadingSummary && !filterActive && totalSpending === 0 && totalIncome === 0;
  const filteredEmpty =
    filterActive && !loadingSummary && scopedTotals.spending === 0 && scopedTotals.income === 0;
  // Whether the breakdown card has anything to put in it. A single income row
  // just restates the hero's Income KPI and is not a section, so a scope of
  // only that would otherwise render a heading over an empty card.
  const breakdownHasRows = spendingCategories.length > 0 || incomeRows.length > (ranked ? 0 : 1);
  // The scope row appears once there is a taxonomy worth scoping, and stays
  // whenever a filter is on so a shared link is never unexplained.
  const showScopeRow = hasLoadedSummary && !summaryError && (categories.length > 0 || filterActive);
  const spentMore = priorPeriodDelta !== null && priorPeriodDelta > 0;
  // The hero is describing a period that has not finished. A few days' spending
  // set against a whole prior month reports a collapse that has not happened:
  // on the 3rd of the month this line read "−56% less than last month" in
  // positive green, directly under a chart whose newest column is hatched to
  // say exactly the opposite. So the comparison is withheld until there is a
  // whole period to compare, and the line says why the figure is small instead.
  const heroIsPartial = isCurrentPeriod(heroPeriod, heroGranularity);

  const isDemo = import.meta.env.VITE_DEMO_MODE === 'true';
  const canSync = !isDemo && !!user?.isAdmin;
  const handleSync = async () => {
    setSyncing(true);
    await api.triggerSync().catch(console.error);
    setTimeout(() => { loadData(); setSyncing(false); }, 3000);
  };

  // On a phone, the page's actions live in the top bar: Filters (a dot while
  // one applies), and the admin Sync. Filters opens the same category sheet
  // the in-page trigger opens on wider screens.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Below `md`, where the top bar shows: the menu is a sheet there and its
  // in-page trigger hides, so Filters is offered once at every width.
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mql = window.matchMedia('(max-width: 767px)');
    const on = () => setIsPhone(mql.matches);
    mql.addEventListener('change', on);
    return () => mql.removeEventListener('change', on);
  }, []);
  // Closing the sheet hands focus back to the top-bar button that opened it.
  const onFiltersOpenChange = (open: boolean) => {
    setFiltersOpen(open);
    if (!open && isPhone) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('header button[aria-label="Filters"]')?.focus());
    }
  };
  const phoneFilters = showScopeRow && isPhone;
  useMobileHeader(phoneFilters || canSync ? {
    actions: (
      <>
        {phoneFilters && (
          <HeaderAction label="Filters" active={filterActive} expanded={filtersOpen} onClick={() => setFiltersOpen((o) => !o)}>
            <SlidersHorizontal size={19} />
          </HeaderAction>
        )}
        {canSync && (
          <HeaderAction label={syncing ? 'Syncing' : 'Sync'} onClick={handleSync} disabled={syncing}>
            <RefreshCw size={20} className={syncing ? 'animate-spin' : ''} />
          </HeaderAction>
        )}
      </>
    ),
  } : null);

  return (
    <div className="mx-auto max-w-[1180px] px-3 sm:px-11 pt-4 md:pt-9 pb-6 sm:pb-28 text-content">
      {/* ════════ Header — title/lede row, then a single non-wrapping controls
           row (desktop-only Sync keeps it to one line at 390px). */}
      <header className="flex flex-col gap-0 md:gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <PageTitle>Spending</PageTitle>
          {/* A phone's title is in the top bar: there the toggle rides with the breakdown it acts on. */}
          <SuggestionModeToggle surface="categories" className="hidden md:inline-flex" />
        </div>

        {/* Granularity toggle + month stepper (+ sync when admin, desktop only). */}
        {/* On a phone (title in the top bar) the period picker is two rows:
            Month | Year across the width, then the period centred between its
            arrows. From `sm` up the controls are one row under the title, and
            from `xl` they move beside it. The row never wraps: beside a title
            that has to share the width, it broke into floating fragments. */}
        <div data-period-row className="flex flex-col items-stretch gap-1.5 sm:flex-row sm:items-center sm:gap-2 lg:gap-2.5">
          {/* Filters first in the cluster on desktop. Below md its trigger is
              the top bar's, the menu is a sheet, and this wrapper takes no
              space (`contents`). */}
          {showScopeRow && (
            <CategoryMultiSelect
              // Under Noodle the breakdown's sort lives in Filters, as in the app.
              header={ranked ? (
                <div className="mb-3">
                  <div className="mb-1.5 text-[13px] font-semibold text-content">Sort</div>
                  <SegmentedControl
                    aria-label="Sort breakdown"
                    value={`${sort.key}:${sort.dir}`}
                    onChange={(v) => {
                      const [key, dir] = v.split(':') as ['label' | 'amount', 'asc' | 'desc'];
                      setSort({ key, dir });
                    }}
                    stretch={false}
                    options={SORT_OPTIONS}
                  />
                </div>
              ) : undefined}
              variant="filters"
              // The app's order under Noodle: Month / Year, the period, then Filters last.
              className={ranked ? 'max-md:contents md:order-last' : 'max-md:contents'}
              selected={selectedIds}
              onChange={setSelectedIds}
              mode={{ value: filterMode, onChange: handleModeChange }}
              open={filtersOpen}
              onOpenChange={onFiltersOpenChange}
              hideTriggerOnPhone
              sheetBelow="md"
              iconOnlyBelowLg
            />
          )}
          <SegmentedControl
            aria-label="Granularity"
            className={ranked ? 'order-first' : 'xl:order-2'}
            value={granularity}
            onChange={handleGranularityChange}
            options={[
              { value: 'month', label: 'Month' },
              { value: 'year', label: 'Year' },
            ]}
          />
          {/* The period stepper, for a month or a year. With only one
              period of data there is nowhere to step, and the card already names it.
              Beside the title (xl) the row is right-aligned, so there it sits
              before Month/Year: the toggle must not move from under the pointer
              when the stepper goes. */}
          {!onlyPeriod && (
            <div data-period-stepper className="flex items-center justify-center gap-1 sm:inline-flex sm:gap-0.5 sm:rounded-ui-md sm:border sm:border-line sm:bg-canvas-sunken sm:p-0.5 xl:order-1">
              <button
                type="button"
                onClick={prevPeriod}
                disabled={atEarliestPeriod}
                aria-label={granularity === 'month' ? 'Previous month' : 'Previous year'}
                className="ui-focus touch-target grid h-10 w-9 place-items-center rounded-ui-sm text-content-secondary transition-colors hover:bg-canvas-sunken hover:text-content disabled:opacity-35 disabled:hover:bg-transparent sm:h-[30px] sm:w-8 sm:hover:bg-panel"
              >
                <ChevronLeft size={18} />
              </button>
              <span className="ui-tnum min-w-[120px] px-1 text-center text-[15px] font-bold tracking-[-0.01em] text-content sm:min-w-[92px] sm:text-[13.5px]">
                {granularity === 'month' ? formatStoredMonth(periodStart) : currentYear}
              </span>
              <button
                type="button"
                onClick={nextPeriod}
                disabled={atLatestPeriod}
                aria-label={granularity === 'month' ? 'Next month' : 'Next year'}
                className="ui-focus touch-target grid h-10 w-9 place-items-center rounded-ui-sm text-content-secondary transition-colors hover:bg-canvas-sunken hover:text-content disabled:opacity-35 disabled:hover:bg-transparent sm:h-[30px] sm:w-8 sm:hover:bg-panel"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          )}
          {canSync && (
            <Button
              variant="neutral"
              size="sm"
              // Admin only. Between md and lg the column is too narrow for it
              // beside the period controls.
              className="max-lg:hidden xl:order-3"
              disabled={syncing}
              onClick={handleSync}
              leadingIcon={<RefreshCw size={15} className={syncing ? 'animate-spin' : ''} />}
            >
              {syncing ? 'Syncing…' : 'Sync'}
            </Button>
          )}
        </div>
      </header>

      {/* ════════ Category scope — the trigger and the filter it applied, side
           by side. The period controls stay in the header (the hero caption
           names the period); this is the modifier applied on top.

           Each chip names the mode itself. A single "Only"/"Except" word ahead
           of the run did not survive the wrap: on a phone the second line began
           with a bare chip carrying no sign of which mode it was under. The
           vertical gap clears the 44px tap zone each × carries there, so a tap
           between two lines cannot remove the chip on the other one. ════════ */}
      {/* On a phone the trigger is the top bar's Filters, so this row only
          appears there when it has chips to show. */}
      {/* The applied filters, only when there are any. The trigger lives with
          the period controls (or in the top bar below md), so this row never
          stands empty or holds a lone button. */}
      {showScopeRow && (filterChips.length > 0 || sortChip) && (
        <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-4 sm:gap-y-2">
              {filterChips.map((chip) => (
                <ChipBadge
                  key={chip.key}
                  {...scopeChipProps(filterMode, chip)}
                  onClear={chip.remove}
                />
              ))}
              {sortChip && (
                <ChipBadge label={`Sort: ${sortChip}`} removeLabel="Reset the sort" onClear={() => setSort(DEFAULT_SORT)} />
              )}
              {filterChips.length + (sortChip ? 1 : 0) >= 2 && (
                <button
                  type="button"
                  onClick={() => { clearFilter(); setSort(DEFAULT_SORT); }}
                  className="ui-focus touch-target-inline rounded-ui-xs text-[12.5px] font-semibold text-content-muted transition-colors hover:text-content"
                >
                  Clear all
                </button>
              )}
        </div>
      )}

      {/* ════════ Loading skeleton ════════ */}
      {loadingSummary && !hasLoadedSummary && (
        <div className="mt-6 rounded-ui-xl border border-line bg-panel shadow-ui-sm px-3.5 py-4 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
            <div>
              <Skeleton className="h-3 w-24" />
              <Skeleton className="mt-3 h-12 w-56" />
              <Skeleton className="mt-3 h-7 w-44 rounded-full" />
            </div>
            <div className="flex flex-wrap gap-x-8">
              {[0, 1, 2].map((i) => (
                <div key={i}>
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="mt-3 h-6 w-20" />
                  <Skeleton className="mt-3 h-3 w-14" />
                </div>
              ))}
            </div>
          </div>
          <Skeleton className="mt-6 h-[190px] w-full rounded-ui-md" />
        </div>
      )}

      {/* ════════ HERO — the one confident statement: spent + how it compares,
           with the three KPIs (income / net / savings) inline at the top and
           the interactive trend below — a single, complete answer. ════════ */}
      {hasLoadedSummary && !noData && (
        <section data-hero={baseNet >= 0 ? 'income' : 'spend'} className={cn(
          'relative overflow-hidden rounded-ui-xl border border-line bg-panel shadow-ui-sm px-3.5 py-4 sm:p-7',
          showScopeRow ? 'mt-4' : 'mt-6',
        )}>
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(120% 90% at 100% 0%, var(--ui-info-soft), transparent 56%),' +
                'radial-gradient(90% 70% at 0% 4%, var(--ui-brand-softer), transparent 60%)',
            }}
          />
          {/* No loading dim here — the hero derives from already-loaded chart
               data during a refetch, so its numbers are correct immediately. */}
          <div className="relative flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
            <div className="flex flex-col gap-1">
              <div className="text-[14px] font-semibold text-content-muted">
                {heroCaption ? `Spent in ${heroCaption}` : onLastCompleteMonth ? 'Spent in your last complete month' : 'Spent'}
              </div>
              {/* Keyed by period so switching months slides the new figure in;
                   hover swaps stay instant (same key, no re-animation). */}
              <motion.div
                key={heroPeriod}
                initial={hasLoadedSummary && !skipHeroAnimRef.current ? { opacity: 0, y: 6 } : false}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
                className="mt-2 font-editorial text-[40px] sm:text-[54px] font-extrabold leading-[0.98] tracking-[-0.035em] ui-tnum"
              >
                {isAmountsHidden() ? <HiddenAmount /> : formatCurrency(heroValue)}
              </motion.div>
              <div className="mt-3.5 flex min-h-7 flex-wrap items-center gap-2.5">
                {hoveredPeriod ? (
                  // Scrubbing onto the running period has to keep the caveat.
                  // Without this the line swapped to a flat "Total expenses
                  // this month" the moment the pointer landed on the column the
                  // chart hatches, which is the one column whose figure needs
                  // saying twice.
                  <span className="text-[13px] font-medium text-content-muted">
                    {isCurrentPeriod(hoveredPeriod.period, chartGranularity)
                      ? `So far this ${chartGranularity === 'month' ? 'month' : 'year'}`
                      : `Total expenses this ${granularity === 'month' ? 'month' : 'year'}`}
                  </span>
                ) : heroIsPartial ? (
                  <span className="text-[13px] font-medium text-content-muted">
                    So far this {heroGranularity === 'month' ? 'month' : 'year'}
                  </span>
                ) : priorPeriodDelta !== null ? (
                  <>
                    <span
                      className="ui-tnum inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-bold"
                      style={{
                        background: spentMore ? 'var(--ui-negative-soft)' : 'var(--ui-positive-soft)',
                        color: spentMore ? 'rgb(var(--ui-negative))' : 'rgb(var(--ui-positive))',
                      }}
                    >
                      {spentMore
                        ? <TrendingUp size={13} aria-hidden />
                        : <TrendingDown size={13} aria-hidden />}
                      {spentMore ? '+' : '−'}{Math.abs(priorPeriodDelta)}%
                    </span>
                    <span className="text-[13px] font-medium text-content-muted">
                      {spentMore ? 'more than' : 'less than'} last {heroGranularity === 'month' ? 'month' : 'year'}
                    </span>
                  </>
                ) : null}
              </div>
            </div>

            {/* KPI cluster — the three summary numbers beside the Spent figure;
                 right-aligned on the same row on desktop, wrapping below the
                 Spent block on narrow screens. */}
            <div className="flex flex-wrap gap-x-8 gap-y-5 text-left">
              <StatCell label="Money in" value={formatCurrency(displayIncome)} sub="received" />
              <StatCell
                label="Net flow"
                value={noFlow ? '—' : `${displayNet >= 0 ? '+' : ''}${formatCurrency(displayNet)}`}
                sub={noFlow ? '' : displayNet >= 0 ? 'surplus' : 'deficit'}
                tone={noFlow ? undefined : displayNet >= 0 ? 'pos' : 'neg'}
              />
              <StatCell
                label="Savings rate"
                value={savingsRate !== null ? `${savingsRate < 0 ? '−' : ''}${Math.abs(savingsRate).toFixed(0)}%` : '—'}
                sub="of income"
                tone={savingsRate !== null && savingsRate < 0 ? 'neg' : undefined}
              />
            </div>
          </div>

          {hasChart && (
            <div className={cn(
              'relative mt-5 pr-2 sm:pr-0 transition-opacity duration-200',
              !trendFresh && 'opacity-50',
            )}>
              <CashflowBars
                periods={periods}
                granularity={chartGranularity}
                selectedPeriod={chartSelected}
                onSelect={handleSelectPeriod}
                onHoverChange={setChartHover}
                visibleCount={chartGranularity === 'month' ? 6 : undefined}
              />
            </div>
          )}
        </section>
      )}

      {/* ════════ Load error — offer Retry, don't masquerade as an empty month ═══ */}
      {!loadingSummary && summaryError && (
        <div className="mt-7">
          <EmptyState
            icon={<RefreshCw size={22} />}
            title="Couldn't load your spending"
            description="Something went wrong fetching this period. Check your connection and try again."
            action={<Button variant="primary" onClick={loadData}>Retry</Button>}
          />
        </div>
      )}

      {/* ════════ Estimated (linked but no transactions) ════════ */}
      {/* ════════ An empty period for someone who has transactions ════════ */}
      {!loadingSummary && noData && !summaryError && earliestYear != null && (
        <div className="mt-7">
          <EmptyState
            icon={<Receipt size={24} />}
            title={`No spending in ${periodDisplayLabel}`}
          />
          {/* A category suggestion stays answerable in a month with no spending, where no breakdown carries the toggle. */}
          <SuggestionPanel surface="categories" scrollOnArrival={arrivedForSuggestion} className="mt-4" />
        </div>
      )}

      {!loadingSummary && noData && !summaryError && hasLinkedAccounts && earliestYear == null && (
        <section className="mt-6 rounded-ui-xl border border-line bg-panel shadow-ui-sm px-3.5 py-4 sm:p-6">
          <Badge tone="caution">Estimated</Badge>
          <h3 className="mt-1.5 font-editorial text-[19px] font-bold tracking-[-0.018em]">Transaction sync coming soon</h3>
          <p className="mt-2 text-[14px] leading-relaxed text-content-muted">
            For now, your monthly expenses are estimated from your credit card balances.
          </p>
          {creditCardTotal > 0 && (
            <div className="mt-4 flex items-baseline gap-2.5">
              <span className="text-[13px] font-semibold text-content-muted">Est. monthly spend</span>
              <span className="font-editorial text-[22px] font-extrabold tracking-[-0.02em] ui-tnum text-negative">
                {isAmountsHidden() ? <HiddenAmount /> : formatCurrency(creditCardTotal)}
              </span>
            </div>
          )}
        </section>
      )}

      {/* ════════ Empty — no transactions and nothing linked ════════ */}
      {!loadingSummary && noData && !summaryError && !hasLinkedAccounts && earliestYear == null && (
        <div className="mt-7">
          <EmptyState
            icon={<Receipt size={24} />}
            title="No spending to show yet"
            description="Connect a bank or card account to see your monthly spending, categories, and transactions here."
            action={
              <Link href="/accounts">
                <Button variant="primary">Connect an account</Button>
              </Link>
            }
          />
        </div>
      )}

      {/* ════════ Actions — written advice about this page and the savings
           detected in its transactions, in ONE list. Gated on the default
           period so month-specific copy can never contradict the period in
           view. ════════ */}
      {onDefaultPeriod && (
        <section className="mt-10">
          <PageActions types={['spending', 'behavioral']} full />
        </section>
      )}

      {/* ════════ SPENDING BREAKDOWN - one card: an income/expense ledger where
           each row is a ranked, proportional bar (self-labeled, so no separate
           legend). Income bars read green, expenses coral. The Category/Group
           toggle + sort drive both sections; a row click opens the transactions
           behind it, filtered. Income is its own section. ═══ */}
      {hasLoadedSummary && !noData && (breakdownHasRows || filteredEmpty) && (
        <section className="mt-10">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pb-4">
            <div className="flex items-center gap-3">
              <h2 className="font-editorial text-[19px] sm:text-[20px] font-bold tracking-[-0.018em]">Spending breakdown</h2>
              <SuggestionModeToggle surface="categories" variant="chip" className="md:hidden" />
            </div>
            {/* No rows to break down or sort, so the controls for doing that go
                 with them rather than sitting over an explanation. */}
            {!filteredEmpty && (
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl
                aria-label="Break down by"
                value={tableRollup}
                onChange={handleTableRollupChange}
                stretch={false}
                options={[
                  { value: 'category', label: 'Category' },
                  { value: 'group', label: 'Group' },
                ]}
              />
              {/* The same sort control as /transactions. Under Noodle it lives in Filters. */}
              {!ranked && <OptionMenu
                ariaLabel="Sort breakdown"
                // Under Noodle the menu's own label says the order, as the app's sort does.
                prefix={ranked ? undefined : 'Sorted by'}
                toolbar={{ count: 0 }}
                value={`${sort.key}:${sort.dir}`}
                options={[
                  { value: 'amount:desc', label: 'Largest' },
                  { value: 'amount:asc', label: 'Smallest' },
                  { value: 'label:asc', label: 'A to Z' },
                  { value: 'label:desc', label: 'Z to A' },
                ]}
                onChange={(v) => {
                  const [key, dir] = v.split(':') as ['label' | 'amount', 'asc' | 'desc'];
                  setSort({ key, dir });
                }}
                panelClassName="left-auto right-0"
              />}
            </div>
            )}
          </div>
          {suggestionMode.on && <SuggestionPanel surface="categories" scrollOnArrival={arrivedForSuggestion} className="mb-3" />}
          <div className={cn(
            'divide-y divide-line overflow-hidden rounded-ui-xl border border-line bg-panel shadow-ui-sm transition-opacity duration-200',
            loadingSummary && 'opacity-50',
          )}>
            {filteredEmpty && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 p-4 text-[13.5px] text-content-muted">
                <span>No spending matches these filters in {periodDisplayLabel}.</span>
                <button
                  type="button"
                  onClick={clearFilter}
                  className="ui-focus rounded-ui-xs font-semibold text-[rgb(var(--ui-brand-ink))] hover:underline"
                >
                  Clear all
                </button>
              </div>
            )}
            {ranked && !filteredEmpty && (
              <RankedBreakdown
                expenseRows={expenseRows}
                incomeRows={incomeRows}
                rollup={tableRollup}
                sort={sort}
                periodKey={granularity === 'month' ? selectedPeriod : undefined}
                formatAmount={formatCurrency}
                onDrill={drillToTransactions}
                onSideChange={setBreakdownSide}
              />
            )}
            {!ranked && spendingCategories.length > 0 && (
              <BreakdownSection
                title="Money out"
                rows={expenseRows}
                rollup={tableRollup}
                tone="expense"
                openGroups={openGroups}
                toggleGroup={toggleGroup}
                onDrill={drillToTransactions}
                sort={sort}
              />
            )}
            {/* Income breakdown only when it spans multiple sources — a single
                 income row just restates the hero's Income KPI. */}
            {!ranked && incomeRows.length > 1 && (
              <BreakdownSection
                title="Money in"
                rows={incomeRows}
                rollup={tableRollup}
                tone="income"
                openGroups={openGroups}
                toggleGroup={toggleGroup}
                onDrill={drillToTransactions}
                sort={sort}
              />
            )}
          </div>
        </section>
      )}

      {/* ════════ Recent transactions ════════ */}
      <section className="mt-10">
        <TransactionList
          startDate={periodStart}
          endDate={periodEnd}
          categoryIds={recentCategories.length > 0 ? recentCategories : undefined}
          excludeCategoryIds={recentExclude.length > 0 ? recentExclude : undefined}
          refreshKey={refreshKey}
          onDataChanged={loadData}
          onCreateRule={(seed) => setRulesPanel({ open: true, seed })}
          viewAllHref={viewAllHref}
          direction={recentDirection}
          pageSize={5}
          showPagination={false}
          showSearch={false}
          showCategoryFilter={false}
        />
      </section>

      <RulesPanel
        open={rulesPanel.open}
        seed={rulesPanel.seed}
        onClose={() => setRulesPanel({ open: false, seed: null })}
        onChanged={loadData}
      />
    </div>
  );
}
