import { useEffect, useRef } from 'react';
import { Button } from '../uikit';
import { cn } from '../../lib/utils';
import { useSuggestions, type DecideTarget } from '../../hooks/useSuggestions';
import { answerAria, answerLabels, decidedLine, type SuggestionSurface } from '../../lib/suggestions';
import { ChangeLine } from './ChangeLine';

/**
 * Yes and No for one suggestion. Yes is the brand tint (a forward action that
 * is not the page's one primary), No the neutral housekeeping button. Both
 * hold while the call runs, and the row keeps its tag until it lands.
 */
export function SuggestionAnswer({ target, ids, aria, onApproved, className }: {
  target: DecideTarget;
  ids: readonly string[];
  /** Who the answer is about, for the buttons' accessible names. */
  aria?: { subject: string; to?: string; rows?: string };
  onApproved?: () => void;
  className?: string;
}) {
  const s = useSuggestions();
  const busy = s.isBusy(ids);
  const labels = answerLabels(ids.length);
  return (
    <div className={cn('flex shrink-0 items-center gap-2', className)}>
      <Button
        variant="secondary"
        size="sm"
        loading={busy}
        aria-label={aria ? answerAria('approve', aria) : undefined}
        onClick={async () => { if (await s.approve(target)) onApproved?.(); }}
      >
        {labels.yes}
      </Button>
      <Button variant="neutral" size="sm" disabled={busy} aria-label={aria ? answerAria('dismiss', aria) : undefined} onClick={() => void s.dismiss(target)}>
        {labels.no}
      </Button>
    </div>
  );
}

/**
 * The opened row's suggestion (a transaction's detail, an account's page): the
 * question, why, and Yes and No. One block per pending item on the row.
 */
export function SuggestionPanel({ entityIds, surface, fields, onApproved, scrollOnArrival, className }: {
  /** The opened row. Absent on a page that lists every one of its surface (Spending), where each names its row. */
  entityIds?: readonly string[];
  surface?: SuggestionSurface;
  /** Only suggestions on these fields (a form shows each under its own field). */
  fields?: readonly string[];
  /** After a Yes, for a form whose fields the answer just changed. */
  onApproved?: () => void;
  /** The page was opened from a suggestion's link: bring the panel into view once it shows. */
  scrollOnArrival?: boolean;
  className?: string;
}) {
  const s = useSuggestions();
  const ref = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  const all = !s.loaded ? [] : entityIds ? s.itemsFor(entityIds, surface) : s.items.filter((i) => i.surface === surface);
  const items = fields ? all.filter((i) => fields.includes(i.field)) : all;
  const shows = items.length > 0;
  useEffect(() => {
    if (!scrollOnArrival || !shows || scrolled.current || !ref.current) return;
    scrolled.current = true;
    ref.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [scrollOnArrival, shows]);
  if (!shows) return null;
  return (
    <div ref={ref} id={scrollOnArrival ? 'suggestions' : undefined} className={cn('flex flex-col gap-2', className)}>
      {items.map((item) => {
        const caption = decidedLine('pending', s.mode);
        return (
          <div
            key={item.id}
            role="group"
            aria-label={item.change}
            className="flex flex-col gap-3 rounded-ui-md border border-brand/30 bg-brand-softer px-4 py-3 sm:flex-row sm:items-center"
          >
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <div className="min-w-0">
                {/* On the row's own page the row is named already, so the change leads. */}
                {!entityIds && <p className="text-[14px] font-semibold text-content">{item.subject}</p>}
                <ChangeLine item={item} className={entityIds ? 'text-[14px]' : 'mt-0.5'} />
                <p className="mt-0.5 text-[13px] leading-relaxed text-content-secondary">{item.reason}</p>
                {caption && <p className="mt-0.5 text-[12.5px] font-medium text-content-muted">{caption}</p>}
              </div>
            </div>
            <SuggestionAnswer target={{ kind: 'item', item }} ids={[item.id]} aria={{ subject: item.name ?? item.subject, to: item.to }} onApproved={onApproved}  />
          </div>
        );
      })}
    </div>
  );
}
