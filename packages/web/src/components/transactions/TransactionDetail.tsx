import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useAccountsIndex } from '../../lib/use-accounts-index';
import { cn, formatStoredDate } from '../../lib/utils';
import { HIDDEN_AMOUNT, isAmountsHidden } from '../../lib/hide-amounts';
import { HiddenAmount, Badge, Button, Field, Modal, Textarea, useToast } from '../uikit';
import { InstIcon } from '../common/InstIcon';
import { CategoryPicker } from '../common/CategoryPicker';
import { MerchantNameInput } from './MerchantNameInput';
import { useCategoryDisplay } from '../../lib/taxonomy';
import { RulesPanel } from '../rules/RulesPanel';
import { SuggestionPanel } from '../suggestions/SuggestionPanel';

// ---------------------------------------------------------------------------
// TransactionDetail — modal opened by clicking a transaction row. Merchant,
// category, and notes are editable; amount/date/account/original description
// are read-only. Save PATCHes only the changed fields.
// ---------------------------------------------------------------------------

export interface DetailTx {
  id: string;
  name: string;
  merchantName: string | null;
  amount: string;
  categoryId: string;
  date: string;
  notes?: string | null;
  excludedAt?: string | null;
  accountId?: string | null;
  accountName?: string | null;
  pending?: number;
}

function formatCurrencyExact(value: number): string {
  if (isAmountsHidden()) return HIDDEN_AMOUNT;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function longDate(iso: string): string {
  return formatStoredDate(iso, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}

export function TransactionDetail({ open, tx, onClose, onSaved, onRuleChanged }: {
  open: boolean;
  tx: DetailTx | null;
  onClose: () => void;
  onSaved: (patch: { merchantName?: string; categoryId?: string; notes?: string; excluded?: boolean }) => void;
  /** A rule made from the save's "Create rule" was saved or applied. */
  onRuleChanged?: () => void;
}) {
  const toast = useToast();
  // A new category can become a rule for the merchant, offered from the save's toast.
  const [ruleSeed, setRuleSeed] = useState<{ merchantText: string; category: string } | null>(null);
  const [merchant, setMerchant] = useState('');
  // Holds the category ID (uuid) — the server dual-accepts it in `category`.
  const [category, setCategory] = useState('');
  const [notes, setNotes] = useState('');
  const [excluded, setExcluded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const displayOf = useCategoryDisplay();
  // Account identity (institution + name + mask) for the read-only meta row.
  const { byId: accountsById } = useAccountsIndex();
  const acct = tx?.accountId ? accountsById.get(tx.accountId) : undefined;

  useEffect(() => {
    if (!open || !tx) return;
    // Seed only the cleaned merchant, never the raw bank description — the raw
    // string shows as a placeholder hint instead of a pre-filled edit value.
    setMerchant(tx.merchantName ?? '');
    setCategory(tx.categoryId ?? '');
    setNotes(tx.notes ?? '');
    setExcluded(tx.excludedAt != null);
    setError(null);
    setSaving(false);
  }, [open, tx]);

  const handleSave = async () => {
    if (!tx) return;
    const body: { merchantName?: string; category?: string; notes?: string; excluded?: boolean } = {};
    // The field seeds to the cleaned merchant only (tx.merchantName ?? ''), with
    // tx.name shown as a placeholder hint. Send a merchant edit only when the
    // trimmed value is non-empty AND differs from that seed — comparing against
    // the seed (not tx.name) avoids a spurious empty-string PATCH (which the API
    // 400s) when merchantName is null and the user didn't touch the field.
    const trimmedMerchant = merchant.trim();
    if (trimmedMerchant && trimmedMerchant !== (tx.merchantName ?? '')) body.merchantName = trimmedMerchant;
    if (category !== (tx.categoryId ?? '')) body.category = category;
    if (notes !== (tx.notes ?? '')) body.notes = notes;
    if (excluded !== (tx.excludedAt != null)) body.excluded = excluded;
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.updateTransaction(tx.id, body);
      onSaved({
        ...(body.merchantName !== undefined ? { merchantName: body.merchantName } : {}),
        ...(body.category !== undefined ? { categoryId: body.category } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(body.excluded !== undefined ? { excluded: body.excluded } : {}),
      });
      onClose();
      if (body.category) {
        const seed = { merchantText: body.merchantName ?? (tx.merchantName || tx.name), category: body.category };
        const label = displayOf({ categoryId: body.category }).label;
        toast({
          tone: 'positive',
          title: `Moved to ${label}`,
          description: `Always categorize “${seed.merchantText}” as ${label}?`,
          duration: 6000,
          action: { label: 'Create rule', onClick: () => setRuleSeed(seed) },
        });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const amount = tx ? parseFloat(tx.amount) : 0;
  const isIncome = amount < 0;

  return (
    <>
      <Modal
        open={open && tx !== null}
        onClose={onClose}
        initialFocus="close"
        title="Transaction details"
        footer={
          <>
            <Button variant="neutral" size="sm" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button variant="primary" size="sm" onClick={() => void handleSave()} loading={saving}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        {tx && (
          <div className="space-y-5">
            {/* Read-only stack */}
            <div>
              <div className="flex items-center gap-2.5">
                <span className={cn('font-editorial text-[28px] font-extrabold tracking-[-0.02em] ui-tnum', isIncome && !isAmountsHidden() && 'text-positive')}>
                  {isAmountsHidden() ? <HiddenAmount /> : `${isIncome ? '+' : ''}${formatCurrencyExact(Math.abs(amount))}`}
                </span>
                {tx.pending === 1 && <Badge tone="neutral">Pending</Badge>}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 text-[13px] text-content-muted">
                <span className="ui-tnum">{longDate(tx.date)}</span>
                {!acct && tx.accountName && <span>{tx.accountName}</span>}
              </div>
              {acct && (
                <div className="mt-2 flex items-center gap-2">
                  <InstIcon institution={acct.institution} isManual={acct.isManual} size="sm" />
                  <span className="min-w-0 truncate text-[13px] text-content-muted">
                    {acct.institution}, {acct.name}{acct.mask ? ` ••${acct.mask}` : ''}
                  </span>
                </div>
              )}
              <div className="mt-1.5 text-[12px] text-content-muted">
                Original description: <span className="text-content-secondary">{tx.name}</span>
              </div>
            </div>

            <SuggestionPanel entityIds={[tx.id]} surface="transactions" onApproved={onClose} />
            {/* Editable fields */}
            <Field label="Merchant">
              <MerchantNameInput
                value={merchant}
                onChange={setMerchant}
                placeholder={tx?.name ?? 'Merchant name'}
              />
            </Field>
            <Field label="Category">
              <CategoryPicker
                variant="field"
                value={category}
                currentLabel={displayOf(tx).label}
                onChange={setCategory}
              />
            </Field>
            <Field label="Notes">
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={2000}
                placeholder="Add a note…"
              />
            </Field>
            <ExcludeToggle checked={excluded} onChange={setExcluded} />
            {error && <p className="text-[12.5px] font-medium text-negative">{error}</p>}
          </div>
        )}
      </Modal>
      <RulesPanel open={ruleSeed !== null} seed={ruleSeed} onClose={() => setRuleSeed(null)} onChanged={() => onRuleChanged?.()} />
    </>
  );
}

// Mirrors the house Toggle pattern (see account-detail's Toggle).
function ExcludeToggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="Exclude from spending"
      onClick={() => onChange(!checked)}
      className="ui-focus flex w-full items-start gap-3 border-t border-line py-3.5 text-left"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-semibold text-content">Exclude from spending</span>
        <span className="mt-0.5 block text-[12.5px] leading-relaxed text-content-muted">
          Excluded transactions don&rsquo;t count toward spending, income, or charts.
        </span>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          'relative mt-0.5 h-[22px] w-[38px] shrink-0 rounded-full transition-colors duration-150 ease-ui',
          checked ? 'bg-brand' : 'bg-line-strong',
        )}
      >
        <span
          className="absolute top-[2px] h-[18px] w-[18px] rounded-full bg-panel shadow-ui-sm transition-[left] duration-150 ease-ui"
          style={{ left: checked ? 18 : 2 }}
        />
      </span>
    </button>
  );
}
