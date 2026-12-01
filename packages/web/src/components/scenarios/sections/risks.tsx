import type { ScenarioVersionView } from '../../../lib/api';
import { SECTION_ID, risksFinding } from '../../../lib/scenarios';
import { Badge, MaskedText, TextLink } from '../../uikit';
import { PlanSection } from '../plan-section';
import { goToSection } from '../plan-contents';

/**
 * Section 8 (content design §1 row 8): what could go wrong, from flags, each
 * marked covered or not and linked to where it is handled. A model note tied
 * to no step wears a neutral "To watch" badge, so every row has one shape. "Not covered" is
 * an outlined caution badge so it reads as a gap, not an error.
 */
export function RisksSection({ number, shown }: { number: number; shown: ScenarioVersionView }) {
  const risks = shown.plan?.risks ?? [];
  return (
    <PlanSection id={SECTION_ID.risks} number={number} title="Risks" finding={risksFinding(risks)}>
      {risks.length > 0 && (
        <ul className="mt-4 rounded-ui-md border border-line bg-panel px-3.5 py-1">
          {risks.map((r) => (
            <li key={r.key} className="grid grid-cols-[8px_minmax(0,1fr)] gap-3 border-t border-line px-2 py-3 first:border-t-0">
              <span className="mt-[7px] h-2 w-2 rounded-full" style={{ background: r.covered === null ? 'rgb(var(--ui-content-faint))' : r.covered ? 'rgb(var(--ui-positive))' : `rgb(var(--ui-${r.severity}))` }} aria-hidden />
              <div className="min-w-0">
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <b className="text-[14.5px] font-bold leading-[1.4] text-content"><MaskedText text={r.title} /></b>
                  {r.covered === true && <Badge tone="positive">Covered</Badge>}
                  {r.covered === false && <Badge className="border-[rgb(var(--ui-caution)/0.45)] bg-transparent text-caution">Not covered</Badge>}
                  {r.covered === null && <Badge>To watch</Badge>}
                </div>
                <p className="mt-0.5 max-w-[62ch] text-[13.5px] leading-[1.5] text-content-secondary"><MaskedText text={r.detail} /></p>
                {r.link && (
                  <div className="plan-print-hide mt-1">
                    {r.link.href ? (
                      <TextLink href={r.link.href}>{r.link.label}</TextLink>
                    ) : r.link.section ? (
                      <TextLink onClick={() => goToSection(SECTION_ID[r.link!.section!])}>{r.link.label}</TextLink>
                    ) : null}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </PlanSection>
  );
}
