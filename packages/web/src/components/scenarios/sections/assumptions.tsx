import type { ScenarioVersionView } from '../../../lib/api';
import { SECTION_ID } from '../../../lib/scenarios';
import { MaskedText, TextLink } from '../../uikit';
import { InfoPopover } from '../../common/InfoPopover';
import { LegalDisclaimer } from '../../common/legal-disclaimer';
import { PlanSection } from '../plan-section';
import { PlanNoteLine, SuggestionGuessLine } from '../../suggestions/SuggestionGuessLine';

/**
 * Section 9 (content design §1 row 9): what the projection ran on, as a
 * definition grid. The ones the household sets carry a Change link to their
 * Profile field. The projections disclaimer closes the document.
 */
export function AssumptionsSection({ number, shown }: { number: number; shown: ScenarioVersionView }) {
  const all = shown.plan?.assumptions ?? [];
  // The plan writer's guesses and observations read as a list under the grid,
  // since a guess carries its reason and Yes and No.
  const lines = all.filter((a) => !a.guess && !a.note);
  const extras = all.filter((a) => a.guess || a.note);
  return (
    <>
      {all.length > 0 && (
        <PlanSection id={SECTION_ID.assumptions} number={number} title="Assumptions">
          {lines.length > 0 && <dl className="mt-4 grid gap-x-8 gap-y-3.5 rounded-ui-md bg-canvas-sunken/50 px-[18px] py-4 sm:grid-cols-2">
            {lines.map((a) => (
              <div key={a.key} className="flex items-end justify-between gap-3">
                <div className="min-w-0">
                  <dt className="text-[12.5px] font-semibold text-content-muted">{a.label}</dt>
                  <dd className="mt-0.5 flex items-center gap-1 text-[14.5px] font-bold text-content ui-tnum">
                    <MaskedText text={a.value} />
                    {a.info && <InfoPopover label={`About ${a.label.toLowerCase()}`} triggerClassName="max-sm:-my-3 max-sm:min-h-touch max-sm:min-w-touch">{a.info}</InfoPopover>}
                  </dd>
                </div>
                {a.href && <span className="plan-print-hide shrink-0"><TextLink href={a.href} chevron={false}>Change</TextLink></span>}
              </div>
            ))}
          </dl>}
          {extras.length > 0 && (
            <ul className="mt-3 rounded-ui-md border border-line bg-panel px-3.5 py-1">
              {extras.map((a) => (a.guess ? <SuggestionGuessLine key={a.key} line={a} guess={a.guess} /> : <PlanNoteLine key={a.key} line={a} />))}
            </ul>
          )}
          {extras.some((a) => a.guess) && (
            <p className="plan-print-hide mt-2"><TextLink href="/suggestions">See all suggestions</TextLink></p>
          )}
        </PlanSection>
      )}
      <div className="mt-3">
        <LegalDisclaimer variant="projections" />
      </div>
    </>
  );
}
