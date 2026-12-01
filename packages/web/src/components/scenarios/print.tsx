import type { PlanAssumptions } from "../../lib/types";
import { BrandMark } from "../common/BrandMark";
import { formatMoney } from "../../lib/utils";

// Print the plan document to PDF. Dark mode is a `.dark` class on <html>; the
// report must print on white with the light palette, so we drop `.dark` for the
// duration of the print and restore it after (the print CSS is the safety net).
// `window.print()` blocks until the dialog resolves in most browsers, but we
// also listen for `afterprint` so the theme is restored even when it doesn't.
export function printPlanToPdf() {
  const root = document.documentElement;
  const wasDark = root.classList.contains("dark");
  if (wasDark) root.classList.remove("dark");
  const restore = () => {
    if (wasDark) root.classList.add("dark");
    window.removeEventListener("afterprint", restore);
  };
  window.addEventListener("afterprint", restore);
  window.print();
  // Fallback for browsers where print() returns before `afterprint` fires.
  setTimeout(restore, 0);
}

// Branded cover block, print-only. Reads like the first page of a consulting
// report: a masthead lockup at the top, the plan title set large in the
// editorial face over a thin brand accent rule in the vertical middle of the
// page, then "Prepared for {name}" + the date, and a quiet confidentiality
// line pinned to the foot. `.plan-print-cover` owns A4 page 1 alone (the print
// CSS forces the flex column to the full page height + the page break after).
export function PrintCover({
  title,
  preparedFor,
  dateLabel,
  assumptions,
  soldProperties,
}: {
  title: string;
  preparedFor: string | null;
  dateLabel: string;
  assumptions?: PlanAssumptions | null;
  soldProperties?: { id: string; name: string; netEquity: number }[];
}) {
  const assumptionNote = assumptionLabels(assumptions ?? null, soldProperties);
  return (
    <div className="plan-print-only plan-print-cover">
      {/* Masthead lockup */}
      <div className="plan-cover-mast flex items-center gap-3">
        <BrandMark size={30} />
        <span className="font-editorial text-[17px] font-semibold leading-none tracking-[-0.01em] text-content">
          LasagnaFi
        </span>
      </div>

      {/* Title block, vertically centered on the page */}
      <div className="plan-cover-body">
        <h1 className="font-editorial text-[52px] font-bold leading-[1.02] tracking-[-0.03em] text-content">
          {title}
        </h1>
        {/* Thin brand accent rule */}
        <div className="plan-cover-rule mt-8" />
        {preparedFor && (
          <p className="mt-8 text-[16px] font-semibold text-content-secondary">
            Prepared for {preparedFor}
          </p>
        )}
        <p className="mt-1.5 text-[13px] font-semibold text-content-muted ui-tnum">
          {dateLabel}
        </p>
        {/* Assumptions applied — discloses the basis of the printed figures so a
            saved PDF states its scenario. Only renders when assumptions are set. */}
        {assumptionNote.length > 0 && (
          <div className="mt-8">
            <div className="text-[12.5px] font-semibold text-content-muted">
              Assumptions
            </div>
            <ul className="mt-2 space-y-1">
              {assumptionNote.map(({ key, label }) => (
                <li key={key} className="text-[13.5px] font-semibold text-content-secondary ui-tnum">
                  {label}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Foot: quiet confidentiality line */}
      <div className="plan-cover-foot text-[12px] font-medium text-content-faint">
        Prepared privately for the named recipient
      </div>
    </div>
  );
}

// One applied-assumption chip. `remove` is what the × sends to the assumptions
// PATCH to clear THIS chip: a scalar field cleared to null, or a specific sold
// property removed from the soldPropertyAccountIds list. `key` is a stable React
// key (also the pending-state token). Single-sourced so the on-screen chips and
// the print-only cover note read identically.
export type AssumptionChip = {
  key: string;
  label: string;
  remove:
    | { [K in keyof PlanAssumptions]?: PlanAssumptions[K] | null }
    | { unsellPropertyAccountId: string };
};

// The active plan-change assumptions as chips. `soldProperties` (name + net
// equity, resolved server-side and carried on the snapshot) supplies the sold-
// property labels; assumptions alone only carry account ids.
export function assumptionLabels(
  assumptions: PlanAssumptions | null,
  soldProperties: { id: string; name: string; netEquity: number }[] = [],
): AssumptionChip[] {
  if (!assumptions) return [];
  const chips: AssumptionChip[] = [];
  if (assumptions.includeSocialSecurity === false)
    chips.push({ key: "includeSocialSecurity", label: "Social Security excluded", remove: { includeSocialSecurity: null } });
  if (assumptions.retirementAge !== undefined)
    chips.push({ key: "retirementAge", label: `Retirement age ${assumptions.retirementAge}`, remove: { retirementAge: null } });
  if (assumptions.expectedReturn !== undefined)
    chips.push({
      key: "expectedReturn",
      label: `Assumes ${(assumptions.expectedReturn * 100).toFixed(assumptions.expectedReturn * 100 % 1 === 0 ? 0 : 1)}% returns`,
      remove: { expectedReturn: null },
    });
  if (assumptions.monthlySpend !== undefined)
    chips.push({ key: "monthlySpend", label: `Spending ${formatMoney(assumptions.monthlySpend, true)}/mo`, remove: { monthlySpend: null } });
  for (const p of soldProperties)
    chips.push({
      key: `sold:${p.id}`,
      label: `Sold ${p.name} (~${formatMoney(p.netEquity, true)} reinvested)`,
      remove: { unsellPropertyAccountId: p.id },
    });
  return chips;
}
