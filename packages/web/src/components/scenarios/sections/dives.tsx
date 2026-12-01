import { useState } from 'react';
import type { PlanDive, ScenarioDetailResponse, ScenarioVersionView } from '../../../lib/api';
import { SECTION_ID, diveTitle } from '../../../lib/scenarios';
import { Badge, MaskedText } from '../../uikit';
import { NextLink, PlanSection } from '../plan-section';

function Recommendation({ r }: { r: PlanDive['recommendations'][number] }) {
  return (
    <div className="mt-3.5 max-w-[62ch] rounded-r-ui-md border-l-[3px] border-brand bg-brand-softer px-4 py-3">
      <b className="block text-[14.5px] font-bold leading-[1.4] text-content"><MaskedText text={r.title} /></b>
      <p className="mt-1 text-[13.5px] leading-[1.5] text-content-secondary"><MaskedText text={r.detail} /></p>
      {r.quantifiedImpact && <p className="mt-1 text-[13.5px] font-semibold leading-[1.5] text-content"><MaskedText text={r.quantifiedImpact} /></p>}
      {r.when && <Badge className="mt-2">{r.when}</Badge>}
    </div>
  );
}

function Dive({ d, number, scenarioTitle, onAsk }: { d: PlanDive; number: string; scenarioTitle: string; onAsk: (prompt: string) => void }) {
  const [more, setMore] = useState(false);
  const title = diveTitle(d);
  // One recommendation shown (the sentence rule), the rest with the ideas behind More.
  const rest = d.recommendations.slice(1);
  return (
    <PlanSection id={`dive-${d.kind}`} number={number} title={title} sub>
      {d.analysis && <p className="mt-2.5 max-w-[62ch] text-[15px] leading-[1.5] text-content"><MaskedText text={d.analysis} /></p>}
      {d.recommendations.slice(0, 1).map((r, i) => <Recommendation key={i} r={r} />)}
      {(rest.length > 0 || d.ideas.length > 0) && (
        <>
          <button
            type="button"
            aria-expanded={more}
            onClick={() => setMore((v) => !v)}
            className="plan-print-hide ui-focus mt-3 inline-flex items-center rounded-ui-xs text-[13.5px] font-semibold text-content-secondary max-sm:min-h-touch [@media(hover:hover)]:hover:text-content"
          >
            {more ? 'Less' : 'More'}
          </button>
          {more && (
            <>
              {rest.map((r, i) => <Recommendation key={i} r={r} />)}
              {d.ideas.length > 0 && (
                <ul className="mt-3 max-w-[62ch] space-y-2">
                  {d.ideas.map((x, i) => (
                    <li key={i} className="text-[13.5px] leading-[1.5] text-content-secondary">
                      <span className="font-semibold text-content"><MaskedText text={x.title} /></span>{' '}
                      <MaskedText text={x.detail} />
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
      <NextLink onClick={() => onAsk(`Tell me more about ${title} in ${scenarioTitle}.`)}>Ask about this</NextLink>
    </PlanSection>
  );
}

/**
 * Section 7 (UX design §3.5): the topics the numbers raise, each its own
 * sub-section with a way to ask about it. In 7a only a healed strategy, drawn
 * as the design's fallback (finding, recommendations, ideas behind More).
 */
export function DivesSection({ number, detail, shown, onAsk }: {
  number: number;
  detail: ScenarioDetailResponse;
  shown: ScenarioVersionView;
  onAsk: (prompt: string) => void;
}) {
  const dives = shown.plan?.dives ?? [];
  if (dives.length === 0) return null;
  return (
    <PlanSection
      id={SECTION_ID.dives}
      number={number}
      title="Deep dives"
      finding={dives.length > 1 ? `${dives.length} topics your numbers raise.` : null}
    >
      <div className="mt-4">
        {dives.map((d, j) => <Dive key={d.kind} d={d} number={`${number}.${j + 1}`} scenarioTitle={detail.title} onAsk={onAsk} />)}
      </div>
    </PlanSection>
  );
}
