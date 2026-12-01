import type { PlanAssumption } from '../../lib/api';
import { Badge, MaskedText, TextLink } from '../uikit';
import { cn } from '../../lib/utils';
import { useSuggestions } from '../../hooks/useSuggestions';
import { decidedLine, hrefLabel, liveGuessStatus, surfaceOfHref, type PlanGuess } from '../../lib/suggestions';
import { SuggestionAnswer } from './SuggestionPanel';

/**
 * One suggestion as a row, the same on the plan's Assumptions and the Actions
 * list (spec §7.2, §7.3): marked as a guess with Yes and No while it waits.
 * After Yes it reads as a plain line. After No, or once its field moved, it is
 * not counted and says so. A decided row stays where it was, with Undo.
 */
export function SuggestionRow({ subject, change, reason, href, guess }: {
  subject: string;
  change: string;
  reason: string | null;
  href: string | null;
  guess: PlanGuess;
}) {
  const s = useSuggestions();
  const status = liveGuessStatus(guess, s);
  const pending = s.loaded ? guess.itemIds.filter((id) => s.pendingIds.has(id)) : guess.pendingItemIds;
  const decidedHere = guess.itemIds.filter((id) => s.decided[id]);
  const undoIds = decidedHere.length > 0 ? decidedHere : guess.itemIds;
  const caption = decidedLine(status, guess.mode);
  const counted = status === 'pending' || status === 'approved';
  const decided = status === 'approved' || status === 'dismissed';
  return (
    <li className="flex flex-col gap-3 border-t border-line px-2 py-3 first:border-t-0 sm:flex-row sm:items-start sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[12.5px] font-semibold text-content-muted"><MaskedText text={subject} /></span>
          {status === 'pending' && <Badge tone="brand" size="sm">A guess</Badge>}
        </div>
        <p className={cn('mt-0.5 text-[14.5px] font-bold text-content ui-tnum', !counted && 'text-content-muted line-through decoration-content-faint')}>
          <MaskedText text={change} />
        </p>
        {status === 'pending' && reason && (
          <p className="mt-0.5 max-w-[62ch] text-[13.5px] leading-[1.5] text-content-secondary"><MaskedText text={reason} /></p>
        )}
        {caption && <p className="mt-0.5 text-[13px] font-medium text-content-secondary">{caption}</p>}
        {((href && counted) || decided) && (
          <div className="plan-print-hide mt-1 flex flex-wrap items-center gap-x-4">
            {href && counted && (
              // A category's link lands on its month, scrolled to the suggestion.
              <TextLink href={surfaceOfHref(href) === 'categories' ? `${href}#suggestions` : href} className="max-sm:min-w-[44px]">{hrefLabel(surfaceOfHref(href))}</TextLink>
            )}
            {decided && (
              <TextLink onClick={() => void s.undo(undoIds)} chevron={false} className="max-sm:min-w-[44px]">Undo</TextLink>
            )}
          </div>
        )}
      </div>
      {status === 'pending' && pending.length > 0 && (
        <SuggestionAnswer
          className="plan-print-hide"
          target={{ kind: 'suggestion', suggestionId: guess.suggestionId, ids: pending, subject, change, done: guess.done }}
          ids={pending}
        />
      )}
    </li>
  );
}

/** A plan Assumptions line the plan writer suggested. */
export function SuggestionGuessLine({ line, guess }: { line: PlanAssumption; guess: PlanGuess }) {
  return <SuggestionRow subject={line.label} change={line.value} reason={line.info} href={line.href} guess={guess} />;
}

/** An observation the plan used, as a plain note. */
export function PlanNoteLine({ line }: { line: PlanAssumption }) {
  return (
    <li className="border-t border-line px-2 py-3 first:border-t-0">
      <span className="text-[12.5px] font-semibold text-content-muted">{line.label}</span>
      <p className="mt-0.5 max-w-[62ch] text-[14px] leading-[1.5] text-content"><MaskedText text={line.value} /></p>
    </li>
  );
}
