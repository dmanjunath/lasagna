import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import {
  Wallet, RefreshCw, Plus,
  Lock, ChevronDown, ChevronRight, Pencil,
  DollarSign, Banknote,
} from 'lucide-react';
import { api, type AccountFacts } from '../lib/api';
import { useCategoryDisplay } from '../lib/taxonomy';
import { cn, stripAccountMask, exactSyncTime } from '../lib/utils';
import { HIDDEN_AMOUNT, isAmountsHidden } from '../lib/hide-amounts';
import { safeStorage } from '../lib/safe-storage';
import { HiddenAmount } from '../components/uikit';
import { Alert, Badge, Button, SegmentedControl, EmptyState, PageMeta, PageMetaItem, PageMetaSkeleton, Skeleton, TextLink, useToast, Tooltip } from '../components/uikit';
import { ValueSourceBadge } from '../components/common/ValueSourceBadge';
import { CategoryPicker } from '../components/common/CategoryPicker';
import { CreateRuleBar, TxnRow } from '../components/transactions/TransactionList';
import { RulesPanel } from '../components/rules/RulesPanel';
import { TransactionDetail } from '../components/transactions/TransactionDetail';
import { NetWorthTrendCard } from '../components/common/NetWorthTrendCard';
import { type TrendPoint } from '../components/ds';
import { faviconUrl, institutionDomainFor } from '../components/ds/institutions';
import { PageTitle } from '../components/ds/PageTitle';
import { HeaderAction } from '../components/layout/app-header';
import { CONNECT_CHOICES_WIDTH, useAccountConnections } from '../components/accounts/useAccountConnections';
import { isNativeApp } from '../lib/native';
import { useIsMobile } from '../lib/hooks/use-mobile';
import { RowMenu } from '../components/common/row-menu';
import { useMobileHeader } from '../lib/mobile-header';
import { SuggestionStrip } from '../components/suggestions/SuggestionStrip';
import { SuggestionTag } from '../components/suggestions/SuggestionTag';
import { SuggestionModeToggle } from '../components/suggestions/SuggestionModeToggle';

interface Item {
  id: string;
  institutionId: string | null;
  institutionName: string | null;
  status: string;
  lastSyncedAt: string | null;
  accounts: Array<{
    id: string;
    name: string;
    type: string;
    subtype: string | null;
    mask: string | null;
    balance: string | null;
    currency: string;
    excludeFromNetWorth?: boolean;
    excludeTransactions?: boolean;
    invertBalance?: boolean;
    frozen?: boolean;
    propertyAccountId?: string | null;
    valueSource?: 'synced' | 'estimated' | 'manual';
    metadata?: Record<string, unknown> | null;
  }>;
}
interface Transaction {
  id: string; date: string; name: string; merchantName: string | null;
  amount: string; categoryId: string; excludedAt: string | null;
  notes?: string | null; accountId?: string | null; accountName?: string | null;
}

type GroupBy = 'category' | 'institution';
const GROUP_BY_KEY = 'lasagna-money-group-by';

const fmtUsd = (n: number, frac = 0) =>
  isAmountsHidden()
    ? HIDDEN_AMOUNT
    : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: frac, minimumFractionDigits: frac });

// Balance with the user's invert override applied — used everywhere a balance
// feeds a total or a row value so the UI matches the server's net-worth math.
const effectiveBalance = (a: { balance: string | null; invertBalance?: boolean }) =>
  (a.invertBalance ? -1 : 1) * parseFloat(a.balance ?? '0');

export function SimpleMoney() {
  const displayOf = useCategoryDisplay();
  const toast = useToast();
  const [items, setItems] = useState<Item[]>([]);
  const [history, setHistory] = useState<TrendPoint[]>([]);
  // The history request failed. Swallowed, an empty array is indistinguishable
  // from a new account, and the card tells the reader they have too little
  // history when in fact we could not ask. Home already tracks this.
  const [historyFailed, setHistoryFailed] = useState(false);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  // The account count and net worth, from the server, so this page states the
  // same figures Home and chat do. Null when the request failed.
  const [facts, setFacts] = useState<AccountFacts | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [detailTx, setDetailTx] = useState<Transaction | null>(null);
  // After an inline recategorize: the offer under the row, then the rule panel it opens.
  const [rulePrompt, setRulePrompt] = useState<{ txId: string; merchantText: string; category: string } | null>(null);
  const [ruleSeed, setRuleSeed] = useState<{ merchantText: string; category: string } | null>(null);
  // The "Moved to" toast: one at a time, and gone once its rule sheet opens.
  const movedToast = useRef<(() => void) | null>(null);
  // How the account lists are grouped: by asset category (default) or by the
  // institution they're connected through. Persisted so the choice survives.
  const [groupBy, setGroupBy] = useState<GroupBy>(() => {
    if (typeof window === 'undefined') return 'category';
    return safeStorage.get(GROUP_BY_KEY) === 'institution' ? 'institution' : 'category';
  });
  const setGroupByPersisted = (g: GroupBy) => {
    setGroupBy(g);
    try { window.localStorage.setItem(GROUP_BY_KEY, g); } catch { /* ignore */ }
  };

  useEffect(() => {
    Promise.all([
      api.getItems().catch(() => ({ items: [] as Item[] })),
      api.getNetWorthHistory().catch(() => { setHistoryFailed(true); return { history: [] as TrendPoint[] }; }),
      api.getTransactions({ limit: 8 }).catch(() => ({ transactions: [] as Transaction[] })),
      api.getFacts().catch(() => null),
    ]).then(([itemsData, historyData, txData, factsData]) => {
      setItems(itemsData.items);
      setFacts(factsData);
      setHistory(historyData.history || []);
      setTransactions(txData.transactions);
    }).finally(() => setLoading(false));
  }, []);

  const [syncingAll, setSyncingAll] = useState(false);

  async function handleSyncAll() {
    setSyncingAll(true);
    setSyncError(null);
    try {
      const results = await Promise.all(
        items.map((item) => api.syncItem(item.id).then(() => true, () => false)),
      );
      if (results.includes(false)) setSyncError('Some accounts failed to sync. Try again.');
      const fresh = await api.getItems();
      setItems(fresh.items);
      reloadFacts();
    } catch {
      setSyncError('Some accounts failed to sync. Try again.');
    }
    setSyncingAll(false);
  }

  // Refetch items — used when a background value estimate resolves so the new
  // property value replaces the "Estimating…" pill, and after any connection
  // changes (a bank added, accounts added to one, one disconnected).
  const reloadItems = () => {
    api.getItems().then((d) => setItems(d.items)).catch(() => {});
    reloadFacts();
  };
  // A rule may have recategorized the recent rows.
  const reloadTransactions = () => {
    api.getTransactions({ limit: 8 }).then((d) => setTransactions(d.transactions)).catch(() => {});
  };
  // Balances moved, so the count and net worth may have too.
  const reloadFacts = () => {
    api.getFacts().then(setFacts).catch(() => setFacts(null));
  };

  // Adding and updating connections: the add dialog, Plaid's flows, and the
  // deep links other pages send here (?autoLink, ?reconnect, ?add&link).
  const connections = useAccountConnections({ onChanged: reloadItems });
  const isMobile = useIsMobile();

  // Syncing in any form: Sync all, or the wait for a just-linked bank's
  // accounts to arrive, which otherwise ran up to 20 seconds with no sign.
  const busy = syncingAll || connections.syncing;

  // One institution's sync, from its menu.
  const [syncingItemId, setSyncingItemId] = useState<string | null>(null);
  async function handleSyncOne(item: Item) {
    setSyncingItemId(item.id);
    setSyncError(null);
    try {
      await api.syncItem(item.id);
      reloadItems();
    } catch {
      setSyncError(`Couldn't sync ${item.institutionName ?? 'this institution'}. Try again.`);
    } finally {
      setSyncingItemId(null);
    }
  }

  // Page-local optimistic category edit (same shape as the transactions and
  // spending surfaces): capture prev → optimistic patch → PATCH → success toast
  // with undo, revert on failure. `newCatId` is a category id (uuid).
  async function handleCategoryEdit(tx: Transaction, newCatId: string) {
    if (newCatId === tx.categoryId) return;
    const prevCatId = tx.categoryId;
    setEditError(null);
    setTransactions((prev) => prev.map((t) => (t.id === tx.id ? { ...t, categoryId: newCatId } : t)));
    try {
      await api.updateTransactionCategory(tx.id, newCatId);
      setRulePrompt({ txId: tx.id, merchantText: tx.merchantName || tx.name, category: newCatId });
      const undo = async () => {
        setTransactions((prev) => prev.map((t) => (t.id === tx.id ? { ...t, categoryId: prevCatId } : t)));
        setRulePrompt(null);
        try {
          await api.updateTransactionCategory(tx.id, prevCatId);
          toast({ tone: 'info', title: 'Change undone' });
        } catch {
          setTransactions((prev) => prev.map((t) => (t.id === tx.id ? { ...t, categoryId: newCatId } : t)));
          setEditError("Couldn't undo. Try again.");
        }
      };
      movedToast.current?.();
      movedToast.current = toast({
        tone: 'positive',
        title: `Moved to ${displayOf({ categoryId: newCatId }).label}`,
        duration: 6000,
        action: prevCatId ? { label: 'Undo', onClick: () => { void undo(); } } : undefined,
      });
    } catch (err) {
      console.error(err);
      setTransactions((prev) => prev.map((t) => (t.id === tx.id ? { ...t, categoryId: prevCatId } : t)));
      setEditError("Couldn't update the category, so the change was undone. Try again.");
    }
  }

  // ── Totals from items ──
  // Account types: depository, investment, real_estate, alternative, credit, loan.
  // Real estate + alternative (cars, crypto, watches, etc.) count as assets too —
  // dropping them silently understates net worth and the composition ribbon.
  const allAccounts = items.flatMap((i) => i.accounts);
  const cashAccounts = allAccounts.filter((a) => a.type === 'depository');
  const investAccounts = allAccounts.filter((a) => a.type === 'investment');
  const realEstateAccounts = allAccounts.filter((a) => a.type === 'real_estate');
  const altAccounts = allAccounts.filter((a) => a.type === 'alternative');
  const debtAccounts = allAccounts.filter((a) => a.type === 'credit' || a.type === 'loan');
  // Subtotals skip accounts the user excluded from net worth and respect the
  // invert override, the same rules as the server's facts, so they add up to
  // the net worth figure above them.
  const sumBalances = (arr: typeof allAccounts) =>
    arr.filter((a) => !a.excludeFromNetWorth).reduce((s, a) => s + effectiveBalance(a), 0);
  const cashTotal = sumBalances(cashAccounts);
  const investTotal = sumBalances(investAccounts);
  const realEstateTotal = sumBalances(realEstateAccounts);
  const altTotal = sumBalances(altAccounts);
  const debtTotal = debtAccounts
    .filter((a) => !a.excludeFromNetWorth)
    .reduce((s, a) => s + Math.abs(effectiveBalance(a)), 0);
  // Gross assets = the asset base shared with the Home composition ribbon.
  // Section shares are expressed against this (not net worth) so the same
  // account reads at the same % on both pages and the slices sum to 100%.
  const grossAssets = facts?.netWorth.assets ?? 0;

  // Every account, and how many of them the user keeps out of net worth.
  const notCounted = facts ? facts.accountsConnected - facts.accountsCounted : 0;
  const accountCountText = facts
    ? `${facts.accountsConnected} account${facts.accountsConnected === 1 ? '' : 's'}` +
      (notCounted > 0 ? ` (${notCounted} not counted in net worth)` : '')
    : null;
  const lastSynced = useMemo(() => {
    const stamps = items.map((i) => i.lastSyncedAt).filter(Boolean) as string[];
    if (stamps.length === 0) return null;
    return stamps.reduce((a, b) => (new Date(a) > new Date(b) ? a : b));
  }, [items]);

  const hasMoney = !loading && allAccounts.length > 0;

  // On a phone, the header's two actions live in the top bar.
  useMobileHeader(hasMoney ? {
    actions: (
      <>
        <HeaderAction label={busy ? 'Syncing' : 'Sync all'} onClick={handleSyncAll} disabled={busy}>
          <RefreshCw size={20} className={busy ? 'animate-spin' : ''} />
        </HeaderAction>
        <HeaderAction label="Add account" onClick={connections.openAdd} disabled={connections.linking}>
          <Plus size={20} />
        </HeaderAction>
      </>
    ),
  } : null);

  return (
    <div className="mx-auto max-w-[1180px] px-3 sm:px-11 pt-4 md:pt-9 pb-6 sm:pb-28 text-content">
      {/* ── Page header ── */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <PageTitle>Accounts</PageTitle>
            <SuggestionModeToggle surface="accounts" className="hidden md:inline-flex" />
          </div>
          {/* Desktop only. On a phone the title is in the top bar, which left
              this line as the first thing on the page; there the same facts
              sit with the account list they describe (see the toggle row). */}
          <PageMeta className="hidden md:flex md:mt-1.5">
            {loading ? (
              <PageMetaSkeleton widths={['w-20', 'w-[109px]']} />
            ) : (
              hasMoney && (
                <>
                  {accountCountText && (
                    <PageMetaItem className="ui-tnum">{accountCountText}</PageMetaItem>
                  )}
                  {lastSynced && (
                    exactSyncTime(lastSynced) ? (
                      <Tooltip content={exactSyncTime(lastSynced)!} side="bottom">
                        {/* The dotted underline is the only thing separating
                            this run from the inert one beside it, so without it
                            the tooltip is undiscoverable. It is gated behind a
                            hover-capable pointer: the tooltip cannot open on
                            touch, and advertising an affordance a phone cannot
                            deliver is worse than showing none. */}
                        <PageMetaItem
                          tabIndex={0}
                          aria-label={`Last synced ${exactSyncTime(lastSynced)}`}
                          className="ui-tnum ui-focus rounded-ui-sm -mx-0.5 px-0.5 [@media(hover:hover)]:cursor-help [@media(hover:hover)]:underline [@media(hover:hover)]:decoration-dotted [@media(hover:hover)]:underline-offset-[3px]"
                        >
                          Synced {relativeTime(lastSynced)}
                        </PageMetaItem>
                      </Tooltip>
                    ) : (
                      <PageMetaItem className="ui-tnum">Synced {relativeTime(lastSynced)}</PageMetaItem>
                    )
                  )}
                </>
              )
            )}
          </PageMeta>
        </div>
        {hasMoney && (
          <div className="hidden gap-2.5 md:flex">
            <Button
              variant="neutral"
              size="sm"
              className="flex-1 sm:flex-none"
              onClick={handleSyncAll}
              disabled={busy}
              leadingIcon={<RefreshCw size={15} className={busy ? 'animate-spin' : ''} />}
            >
              {busy ? 'Syncing…' : 'Sync all'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              className="flex-1 sm:flex-none"
              onClick={connections.openAdd}
              disabled={connections.linking}
              leadingIcon={<Plus size={15} />}
            >
              Add account
            </Button>
          </div>
        )}
      </header>

      {connections.banners}
      {connections.modal}

      {/* ── Sync error banner (dismissible) ── */}
      {syncError && (
        <Alert
          tone="negative"
          className="mt-6"
          title={syncError}
          action={<Button size="sm" variant="neutral" onClick={() => setSyncError(null)}>Dismiss</Button>}
        />
      )}

      {/* ── Loading skeleton — reserves the chart card + two group footprints ── */}
      {loading && (
        <>
          <div className="mt-6 rounded-ui-xl border border-line bg-panel shadow-ui-sm px-3.5 py-4 sm:p-7">
            <div className="flex items-start justify-between gap-4">
              <div>
                <Skeleton className="h-3 w-20" />
                <Skeleton className="mt-3 h-12 w-60" />
                <Skeleton className="mt-3 h-7 w-40 rounded-full" />
              </div>
              <Skeleton className="h-9 w-48 rounded-ui-md" />
            </div>
            <Skeleton className="mt-6 h-[200px] w-full rounded-ui-md" />
          </div>
          {[0, 1].map((g) => (
            <div key={g} className="mt-5 rounded-ui-xl border border-line bg-panel shadow-ui-sm">
              <div className="flex items-center gap-3 px-5 py-4">
                <Skeleton className="h-[11px] w-[11px] rounded-[3.5px]" />
                <Skeleton className="h-4 w-28" />
                <Skeleton className="ml-auto h-4 w-24" />
              </div>
              <div className="border-t border-line">
                {[0, 1].map((r) => (
                  <div key={r} className="flex items-center gap-3.5 border-t border-line px-5 py-3.5 first:border-t-0">
                    <Skeleton className="h-10 w-10 rounded-ui-md" />
                    <div className="flex-1">
                      <Skeleton className="h-3.5 w-32" />
                      <Skeleton className="mt-2 h-3 w-44" />
                    </div>
                    <Skeleton className="h-4 w-20" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </>
      )}

      {/* ── Net-worth + chart card ── */}
      {hasMoney && !facts && (
        <Alert
          tone="negative"
          className="mt-2 md:mt-6"
          title="Couldn't load your net worth"
          action={<Button size="sm" variant="neutral" onClick={reloadFacts}>Try again</Button>}
        />
      )}
      {hasMoney && facts && (
        <NetWorthTrendCard
          history={history}
          historyError={historyFailed}
          netWorth={facts.netWorth.netWorth}
          className="mt-2 md:mt-6"
          // A label over the figure, not a heading competing with it.
          titleClassName="text-[14px] font-semibold text-content-muted"
        />
      )}

      {/* ── Empty state ── */}
      {!loading && allAccounts.length === 0 && (
        <div className="mt-7">
          <EmptyState
            icon={<Wallet size={24} />}
            title="No accounts connected"
            description="Link a bank, card or brokerage to see your accounts here."
            action={<div className={CONNECT_CHOICES_WIDTH}>{connections.choices}</div>}
          />
        </div>
      )}

      {/* ── Grouping toggle — group the account lists by asset category or by
             the institution they're connected through. ── */}
      {hasMoney && (
        // No heading: it said "Accounts" again under the page title of the same
        // name. On a phone the row also carries the page's count and sync
        // time, which sit under the title on desktop.
        <div className="mt-7 flex items-center justify-between gap-3 px-1 md:justify-end">
          <span className="min-w-0 text-[13px] font-medium text-content-muted ui-tnum md:hidden">
            {accountCountText}
            {lastSynced && `${accountCountText ? ', synced' : 'Synced'} ${relativeTime(lastSynced)}`}
            {/* A phone's pill rides with the count, as the desktop one sits under the title. */}
            <SuggestionModeToggle surface="accounts" variant="chip" className="mt-1.5 flex w-fit" />
          </span>
          <SegmentedControl
            // Its own width on a phone too, so the count beside it has room,
            // and compact there. Desktop matches the range picker's size.
            stretch={false}
            size={isMobile ? 'sm' : 'md'}
            aria-label="Group accounts by"
            value={groupBy}
            onChange={(g) => setGroupByPersisted(g as GroupBy)}
            options={[
              { value: 'category', label: 'Type' },
              { value: 'institution', label: 'Institution' },
            ]}
          />
        </div>
      )}

      {/* ── Account sections, grouped by asset category ── */}
      {groupBy === 'category' && (
        <>
          {cashAccounts.length > 0 && (
            <GroupSection
              title="Cash" viz={1} count={cashAccounts.length}
              caption={grossAssets > 0 ? `${Math.round((cashTotal / grossAssets) * 100)}% of assets, ready to deploy` : 'ready to deploy'}
              total={cashTotal} items={items} onReconnect={connections.addAccountsTo} filterType="depository"
            />
          )}
          {investAccounts.length > 0 && (
            <GroupSection
              title="Investments" viz={2} count={investAccounts.length}
              caption={grossAssets > 0 ? `${Math.round((investTotal / grossAssets) * 100)}% of assets, long-term growth` : 'long-term growth'}
              total={investTotal} items={items} onReconnect={connections.addAccountsTo} filterType="investment"
            />
          )}
          {realEstateAccounts.length > 0 && (
            <GroupSection
              title="Property" viz={5} count={realEstateAccounts.length}
              caption={grossAssets > 0 ? `${Math.round((realEstateTotal / grossAssets) * 100)}% of assets, real estate` : 'real estate'}
              total={realEstateTotal} items={items} onReconnect={connections.addAccountsTo} filterType="real_estate"
              onEstimateResolved={reloadItems}
            />
          )}
          {altAccounts.length > 0 && (
            <GroupSection
              title="Other assets" viz={5} count={altAccounts.length} unit="item"
              caption={grossAssets > 0 ? `${Math.round((altTotal / grossAssets) * 100)}% of assets, alternative holdings` : 'alternative holdings'}
              total={altTotal} items={items} onReconnect={connections.addAccountsTo} filterType="alternative"
            />
          )}
          {debtAccounts.length > 0 && (
            <GroupSection
              title="Debt" viz={4} count={debtAccounts.length}
              caption={grossAssets > 0 ? `${Math.round((debtTotal / grossAssets) * 100)}% debt-to-assets` : 'reduces net worth'}
              total={debtTotal} totalNeg items={items} onReconnect={connections.addAccountsTo} filterType={['credit', 'loan']}
            />
          )}
        </>
      )}

      {/* ── Account sections, grouped by institution ── */}
      {groupBy === 'institution' && (
        <div className="mt-5 space-y-[18px]">
          {items.map((item) => (
            <InstitutionSection
              key={item.id}
              item={item}
              items={items}
              onEstimateResolved={reloadItems}
              syncing={syncingItemId === item.id}
              onSync={() => handleSyncOne(item)}
              onAddAccounts={() => connections.addAccountsTo(item)}
              onDisconnect={() => connections.disconnect(item)}
            />
          ))}
        </div>
      )}

      {/* ── Recent activity ── */}
      {transactions.length > 0 && (
        <section className="mt-8">
          <div className="flex items-baseline justify-between gap-3 whitespace-nowrap px-1 pb-3">
            <h2 className="font-editorial text-[19px] font-bold tracking-[-0.018em]">Recent activity</h2>
            <TextLink href="/spending">View spending</TextLink>
          </div>
          {editError && (
            <p role="alert" className="mb-3 px-1 text-[12.5px] font-medium text-negative">{editError}</p>
          )}
          <div className="rounded-ui-xl border border-line bg-panel shadow-ui-sm">
            {transactions.map((t) => {
              const amount = parseFloat(t.amount);
              const isIncome = amount < 0;
              const display = displayOf({ categoryId: t.categoryId });
              return (
                <React.Fragment key={t.id}>
                {/* Row click opens the drawer, as on /transactions. TxnRow is the
                    wrapper's first child, so the wrapper carries the border. */}
                <div
                  onClick={() => setDetailTx(t)}
                  className="cursor-pointer border-t border-line transition-colors first:border-t-0 first:rounded-t-ui-xl last:rounded-b-ui-xl hover:bg-canvas-sunken/60"
                >
                <TxnRow
                  merchant={t.merchantName || t.name}
                  onOpenDetail={() => setDetailTx(t)}
                  icon={display.icon ?? (isIncome ? <DollarSign size={15} /> : <Banknote size={15} />)}
                  isIncome={isIncome}
                  categoryNode={
                    <CategoryPicker
                      variant="inline"
                      value={t.categoryId ?? ''}
                      currentLabel={display.label}
                      onChange={(newCatId) => handleCategoryEdit(t, newCatId)}
                    />
                  }
                  date={t.date}
                  amount={amount}
                  excluded={t.excludedAt != null}
                />
                </div>
                {rulePrompt?.txId === t.id && (
                  <CreateRuleBar
                    merchantText={rulePrompt.merchantText}
                    category={rulePrompt.category}
                    onCreate={() => {
                      movedToast.current?.();
                      setRuleSeed({ merchantText: rulePrompt.merchantText, category: rulePrompt.category });
                      setRulePrompt(null);
                    }}
                    onDismiss={() => setRulePrompt(null)}
                  />
                )}
                </React.Fragment>
              );
            })}
          </div>
        </section>
      )}

      <RulesPanel open={ruleSeed !== null} seed={ruleSeed} onClose={() => setRuleSeed(null)} onChanged={reloadTransactions} />

      <TransactionDetail
        open={detailTx !== null}
        tx={detailTx}
        onClose={() => setDetailTx(null)}
        onRuleChanged={reloadTransactions}
        onSaved={(patch) => {
          if (!detailTx) return;
          setTransactions((prev) => prev.map((t) => (t.id === detailTx.id ? {
            ...t,
            ...(patch.merchantName !== undefined ? { merchantName: patch.merchantName } : {}),
            ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
            ...(patch.notes !== undefined ? { notes: patch.notes.trim() === '' ? null : patch.notes } : {}),
            ...(patch.excluded !== undefined ? { excludedAt: patch.excluded ? new Date().toISOString() : null } : {}),
          } : t)));
        }}
      />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Account group section — collapsible header (dot + title + caption + total)
// over a card of account rows.
// ─────────────────────────────────────────────────────────────────────────

function GroupSection({
  title, viz, count, caption, unit = 'account', total, totalNeg, items, filterType, onEstimateResolved, onReconnect,
}: {
  title: string;
  viz: number;
  count: number;
  caption: string;
  unit?: string;
  total: number;
  totalNeg?: boolean;
  items: Item[];
  filterType: string | string[];
  onEstimateResolved?: () => void;
  /** Plaid's update mode on a connection that needs to reconnect. */
  onReconnect: (item: Item) => void;
}) {
  const [, setLocation] = useLocation();
  const [collapsed, setCollapsed] = useState(false);

  const types = Array.isArray(filterType) ? filterType : [filterType];
  const accounts = items.flatMap((item) =>
    item.accounts.filter((a) => types.includes(a.type)).map((a) => ({ ...a, item })),
  );
  // Resolve the property↔mortgage link so rows can show "linked to X", as /accounts does.
  const allAccts = items.flatMap((i) => i.accounts);
  const linkNameOf = (a: { name: string; mask: string | null }) =>
    titleCase(stripAccountMask(a.name, a.mask));
  const nameById = new Map(allAccts.map((a) => [a.id, linkNameOf(a)] as const));
  const mortgageByProperty = new Map<string, string>();
  for (const a of allAccts) {
    if (a.propertyAccountId) mortgageByProperty.set(a.propertyAccountId, linkNameOf(a));
  }
  const errorItems = items.filter(
    (item) =>
      (item.status === 'error' || item.status === 'item_login_required') &&
      item.accounts.some((a) => types.includes(a.type)),
  );

  return (
    <div className="mt-5">
      {errorItems.map((item) => (
        <Alert
          key={item.id}
          tone="caution"
          className="mb-2.5"
          title={`${item.institutionName || 'This institution'} needs to reconnect`}
          // Plaid cannot run inside the iOS app yet, so the alert only informs there.
          action={isNativeApp() ? undefined : <TextLink onClick={() => onReconnect(item)}>Reconnect</TextLink>}
        >
          Balances and transactions stop updating until you reconnect.{isNativeApp() && ' Reconnect from the web and they\'ll sync here.'}
        </Alert>
      ))}

      <section className="rounded-ui-xl border border-line bg-panel shadow-ui-sm">
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-expanded={!collapsed}
          className={cn(
            'ui-focus flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-brand-softer sm:px-5 sm:py-4 rounded-ui-xl',
            !collapsed && 'rounded-b-none',
          )}
        >
          <span className="h-[11px] w-[11px] shrink-0 rounded-[3.5px]" style={{ background: `var(--ui-viz-${viz})` }} />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="shrink-0 font-editorial text-[16.5px] font-bold tracking-[-0.01em]">{title}</span>
              <span className="shrink-0 text-[12.5px] font-medium text-content-muted">{count} {unit}{count === 1 ? '' : 's'}</span>
            </div>
            <div className="mt-0.5 hidden truncate text-[12px] font-medium text-content-faint sm:block">{caption}</div>
          </div>
          <span className={cn('ml-3 shrink-0 font-editorial text-[16.5px] font-extrabold tracking-[-0.015em] ui-tnum', totalNeg && 'text-negative')}>
            {/* Under the Debt label the balance is owed by definition, so it is
                red and carries no sign. */}
            {isAmountsHidden() ? <HiddenAmount /> : fmtUsd(total)}
          </span>
          <span className="grid h-[26px] w-[26px] shrink-0 place-items-center text-content-faint">
            <ChevronDown
              size={18}
              className={cn('transition-transform duration-200 ease-ui', collapsed && '-rotate-90')}
            />
          </span>
        </button>

        {!collapsed && (
          <div className="border-t border-line">
            {accounts.map((acct) => {
              const bal = effectiveBalance(acct);
              const institution = acct.item.institutionName || 'Manual';
              const synced = acct.item.lastSyncedAt ? relativeTime(acct.item.lastSyncedAt) : null;
              const frozen = acct.frozen === true;
              const isManual = acct.item.institutionId === 'manual';
              const metaSegs: string[] = [institution];
              if (acct.subtype) metaSegs.push(titleCase(acct.subtype));
              const linkedName = acct.propertyAccountId
                ? nameById.get(acct.propertyAccountId) ?? null
                : acct.type === 'real_estate'
                  ? mortgageByProperty.get(acct.id) ?? null
                  : null;
              if (linkedName) metaSegs.push(`linked to ${linkedName}`);
              const badges: string[] = [];
              if (acct.excludeFromNetWorth) badges.push('Not counted');
              if (acct.invertBalance) badges.push('Inverted');
              return (
                <AcctRow
                  key={acct.id}
                  accountId={acct.id}
                  institution={institution}
                  name={titleCase(stripAccountMask(acct.name, acct.mask))}
                  mask={acct.mask}
                  metaSegs={metaSegs}
                  badges={badges}
                  value={bal}
                  owed={totalNeg}
                  frozen={frozen}
                  syncTime={synced}
                  syncIso={acct.item.lastSyncedAt}
                  valueSource={acct.valueSource}
                  metadata={acct.metadata}
                  onEstimateResolved={onEstimateResolved}
                  onSettings={() => setLocation('/accounts/' + acct.id)}
                />
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Institution section — collapsible header (icon + name + status + net total)
// over the accounts connected through it. Its menu manages the connection:
// sync it, add accounts to it (Plaid update mode), or disconnect it.
// ─────────────────────────────────────────────────────────────────────────

function InstitutionSection({
  item, items, onEstimateResolved, syncing, onSync, onAddAccounts, onDisconnect,
}: {
  item: Item;
  items: Item[];
  onEstimateResolved?: () => void;
  syncing: boolean;
  onSync: () => void;
  onAddAccounts: () => void;
  onDisconnect: () => void;
}) {
  const [, setLocation] = useLocation();
  const [collapsed, setCollapsed] = useState(false);

  const institution = item.institutionName || 'Manual';
  const isManual = item.institutionId === 'manual';
  const isError = item.status === 'error' || item.status === 'item_login_required';
  const synced = item.lastSyncedAt ? relativeTime(item.lastSyncedAt) : null;
  const statusLabel = isManual
    ? 'Manual entry'
    : isError
      ? 'Needs attention'
      : synced ? `synced ${synced}` : 'Synced';

  // Property↔mortgage link resolution (shared with the category grouping) so a
  // row can read "linked to X".
  const allAccts = items.flatMap((i) => i.accounts);
  const linkNameOf = (a: { name: string; mask: string | null }) =>
    titleCase(stripAccountMask(a.name, a.mask));
  const nameById = new Map(allAccts.map((a) => [a.id, linkNameOf(a)] as const));
  const mortgageByProperty = new Map<string, string>();
  for (const a of allAccts) {
    if (a.propertyAccountId) mortgageByProperty.set(a.propertyAccountId, linkNameOf(a));
  }

  // Net total across the institution — debts reduce, everything else adds
  // (respecting the invert override, matching the net-worth math).
  const total = item.accounts
    .filter((a) => !a.excludeFromNetWorth)
    .reduce((sum, a) => {
      const v = effectiveBalance(a);
      return a.type === 'credit' || a.type === 'loan' ? sum - Math.abs(v) : sum + v;
    }, 0);
  const totalNeg = total < 0;

  return (
    <section className={cn(
      'overflow-hidden rounded-ui-xl border bg-panel shadow-ui-sm',
      isError ? 'border-caution/40' : 'border-line',
    )}>
      <div className={cn('flex items-center', !collapsed && 'border-b border-line')}>
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        aria-expanded={!collapsed}
        className={cn(
          'ui-focus flex min-w-0 flex-1 items-center gap-3 py-3.5 pl-4 text-left transition-colors hover:bg-brand-softer sm:pl-5',
          isManual ? 'pr-4 sm:pr-5' : 'pr-2',
        )}
      >
        <InstIcon institution={institution} isManual={isManual} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-editorial text-[16.5px] font-bold leading-tight tracking-[-0.01em]" title={institution}>
            {institution}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[12.5px] text-content-muted">
            <span className={cn('whitespace-nowrap font-medium', isError && 'text-caution')}>{statusLabel}</span>
            <span className="whitespace-nowrap">{item.accounts.length} account{item.accounts.length === 1 ? '' : 's'}</span>
          </div>
        </div>
        <span className={cn('ml-3 shrink-0 font-editorial text-[16px] font-extrabold tracking-[-0.015em] ui-tnum', totalNeg && 'text-negative')}>
          {isAmountsHidden() ? <HiddenAmount /> : `${totalNeg ? '−' : ''}${fmtUsd(Math.abs(total))}`}
        </span>
        <span className="grid h-[26px] w-[26px] shrink-0 place-items-center text-content-faint">
          <ChevronDown size={18} className={cn('transition-transform duration-200 ease-ui', collapsed && '-rotate-90')} />
        </span>
      </button>
      {/* Manual accounts have no connection to manage: each one is edited or
          deleted from its own page. */}
      {!isManual && (
        <div className="shrink-0 pr-2.5 sm:pr-3.5">
          <RowMenu
            label={`Manage ${institution}`}
            items={[
              { label: syncing ? 'Syncing…' : 'Sync now', onSelect: onSync, disabled: syncing },
              // Plaid cannot run inside the iOS app yet, so neither can update mode.
              ...(isNativeApp() ? [] : [{ label: isError ? 'Reconnect' : 'Add accounts', onSelect: onAddAccounts }]),
              { label: 'Disconnect', onSelect: onDisconnect, tone: 'danger' as const },
            ]}
          />
        </div>
      )}
      </div>

      {/* The same notice the Type grouping shows above its rows, here in the
          card it concerns, so a broken connection says so in both views. */}
      {isError && (
        <Alert
          tone="caution"
          className="m-3 sm:m-4"
          title={`${institution} needs to reconnect`}
          // Plaid cannot run inside the iOS app yet, so there the alert says where to go.
          action={isNativeApp() ? undefined : <TextLink onClick={onAddAccounts}>Reconnect</TextLink>}
        >
          Balances and transactions stop updating until you reconnect.{isNativeApp() && ' Reconnect from the web and they\'ll sync here.'}
        </Alert>
      )}

      {!collapsed && (
        <div>
          {item.accounts.map((acct) => {
            const bal = effectiveBalance(acct);
            const frozen = acct.frozen === true;
            const metaSegs: string[] = [];
            if (acct.subtype) metaSegs.push(titleCase(acct.subtype));
            else metaSegs.push(titleCase(acct.type.replace(/_/g, ' ')));
            const linkedName = acct.propertyAccountId
              ? nameById.get(acct.propertyAccountId) ?? null
              : acct.type === 'real_estate'
                ? mortgageByProperty.get(acct.id) ?? null
                : null;
            if (linkedName) metaSegs.push(`linked to ${linkedName}`);
            const badges: string[] = [];
            if (acct.excludeFromNetWorth) badges.push('Not counted');
            if (acct.invertBalance) badges.push('Inverted');
            const isDebt = acct.type === 'credit' || acct.type === 'loan';
            return (
              <AcctRow
                key={acct.id}
                accountId={acct.id}
                institution={institution}
                name={titleCase(stripAccountMask(acct.name, acct.mask))}
                mask={acct.mask}
                metaSegs={metaSegs}
                badges={badges}
                value={bal}
                negative={isDebt}
                frozen={frozen}
                syncTime={synced}
                syncIso={item.lastSyncedAt}
                valueSource={acct.valueSource}
                metadata={acct.metadata}
                onEstimateResolved={onEstimateResolved}
                onSettings={() => setLocation('/accounts/' + acct.id)}
                hideIcon
              />
            );
          })}
        </div>
      )}
    </section>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Account row — institution icon · name/meta · balance · status · chevron.
// The whole row navigates to the account detail page (edit/sync/delete live
// there) — same pattern as /accounts.
// ─────────────────────────────────────────────────────────────────────────

function AcctRow({
  accountId, institution, name, mask, metaSegs, badges, value, negative, owed, frozen, syncTime, syncIso,
  valueSource, metadata, onEstimateResolved, onSettings, hideIcon,
}: {
  accountId: string;
  institution: string;
  name: string;
  mask?: string | null;
  metaSegs: string[];
  badges: string[];
  value: number;
  negative?: boolean;
  /** A debt row under the Debt label: red, with no sign. */
  owed?: boolean;
  frozen: boolean;
  syncTime: string | null;
  /** Raw last-sync ISO — feeds the exact date+time hover tooltip. */
  syncIso?: string | null;
  valueSource?: 'synced' | 'estimated' | 'manual';
  metadata?: Record<string, unknown> | null;
  onEstimateResolved?: () => void;
  onSettings: () => void;
  hideIcon?: boolean;
}) {
  const showNeg = owed || negative || value < 0;
  const formatted = fmtUsd(Math.abs(value));

  // Property whose value estimate is still pending → "Estimating…" pill; poll
  // it in the background (mirrors the /accounts row) so a value that lands later
  // replaces the pill.
  const veStatus = (metadata?.valueEstimate as { status?: string } | undefined)?.status;
  const [estimating, setEstimating] = useState(veStatus === 'pending');
  useEffect(() => {
    setEstimating(veStatus === 'pending');
    if (veStatus !== 'pending') return;
    let cancelled = false;
    const deadline = Date.now() + 5 * 60 * 1000;
    const tick = async () => {
      if (cancelled || Date.now() > deadline) { if (!cancelled) setEstimating(false); return; }
      try {
        const res = await api.getValueEstimate(accountId);
        if (cancelled) return;
        if (res.status === 'ready') { setEstimating(false); onEstimateResolved?.(); return; }
        if (res.status === 'failed' || res.status === 'none') { setEstimating(false); return; }
      } catch { /* transient — keep polling until the cap */ }
      if (!cancelled) setTimeout(tick, 10_000);
    };
    const t = setTimeout(tick, 10_000);
    return () => { cancelled = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [veStatus, accountId]);
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`View ${name}`}
      onClick={onSettings}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSettings(); } }}
      className={cn(
        'ui-focus group flex cursor-pointer flex-wrap items-center gap-3.5 border-t border-line px-4 py-3 transition-colors first:border-t-0 last:rounded-b-ui-xl hover:bg-brand-softer sm:px-5',
        frozen && 'opacity-70',
      )}
    >
      {!hideIcon && <InstIcon institution={institution} />}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[14.5px] font-bold leading-tight" title={name}>{name}</span>
          {badges.map((b) => (
            <Badge key={b} size="sm" className="hidden shrink-0 sm:inline-flex">{b}</Badge>
          ))}
          <SuggestionTag entityIds={[accountId]} surface="accounts" className="hidden sm:inline-flex" />
          {estimating && (
            <Badge tone="info" size="sm" className="shrink-0">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-info" aria-hidden />
              Estimating…
            </Badge>
          )}
        </div>
        <div className="mt-0.5 flex min-w-0 items-baseline gap-2 text-[12.5px] text-content-muted">
          <span className="truncate">{metaSegs.join(', ')}</span>
          {mask && <span className="shrink-0 ui-tnum">••{mask}</span>}
        </div>
        {/* A phone has no room beside the badges: the tag gets its own line. */}
        <SuggestionTag entityIds={[accountId]} surface="accounts" className="mt-1 w-fit sm:hidden" />
      </div>

      <div className="flex shrink-0 items-center gap-3 sm:gap-4">
        <div className="text-right">
          <div className={cn('font-editorial text-[15.5px] font-extrabold tracking-[-0.015em] ui-tnum', showNeg && 'text-negative')}>
            {isAmountsHidden() ? <HiddenAmount /> : `${showNeg && !owed ? '−' : ''}${formatted}`}
          </div>
          {frozen ? (
            <Badge tone="info" size="sm" className="mt-1 gap-1">
              <Lock size={10} strokeWidth={2.2} aria-hidden="true" /> Frozen
            </Badge>
          ) : estimating ? null : valueSource ? (
            <span className="mt-1 inline-flex">
              <ValueSourceBadge source={valueSource} syncedAt={syncIso ?? undefined} onActivate={onSettings} />
            </span>
          ) : syncTime ? (
            syncIso && exactSyncTime(syncIso) ? (
              <Tooltip content={exactSyncTime(syncIso)!}>
                <div
                  tabIndex={0}
                  aria-label={`Last synced ${exactSyncTime(syncIso)}`}
                  // The tooltip trigger swallows the row's bubbling click, so run
                  // the row's navigation directly to keep the whole row clickable.
                  onClick={onSettings}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSettings(); } }}
                  className="ui-focus mt-0.5 hidden rounded-ui-xs text-[12px] text-content-muted ui-tnum sm:block"
                >
                  {syncTime}
                </div>
              </Tooltip>
            ) : (
              <div className="mt-0.5 hidden text-[12px] text-content-muted ui-tnum sm:block">{syncTime}</div>
            )
          ) : null}
        </div>
        <ChevronRight size={16} className="shrink-0 text-content-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
      </div>
      {/* Suggestion mode: the answer across the whole row, under it, never squeezed beside the badges. */}
      <SuggestionStrip entityIds={[accountId]} surface="accounts" className="basis-full" />
    </div>
  );
}

function InstIcon({ institution, isManual }: { institution: string; isManual?: boolean }) {
  const url = isManual ? null : faviconUrl(institutionDomainFor(institution), 64);
  const mono = (institution || '?').trim().charAt(0).toUpperCase();
  const [err, setErr] = useState(false);
  return (
    <div className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-ui-md border border-line bg-canvas-sunken text-[13px] font-bold text-content-secondary">
      {url && !err ? (
        <img src={url} alt="" className="h-6 w-6 rounded-[5px]" onError={() => setErr(true)} />
      ) : isManual ? (
        <Pencil size={16} className="text-content-muted" />
      ) : (
        mono
      )}
    </div>
  );
}


// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function titleCase(raw: string): string {
  return raw.split(/\s+/).map((w) =>
    w.length <= 3 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
  ).join(' ');
}

