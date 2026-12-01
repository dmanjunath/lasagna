import { phaseGlance } from '../../lib/scenarios';

/** The plan at a glance (mockup `phaseRailMini`): the phases as a rail by length, the current one ringed, and where they are now. */
export function PhaseGlance({ phases, current }: { phases: Parameters<typeof phaseGlance>[0]; current: number }) {
  const g = phaseGlance(phases, current);
  return (
    <span className="flex flex-wrap items-center gap-3">
      <span className="flex h-2 w-[140px] shrink-0 gap-[3px]" aria-hidden>
        {g.segments.map((s, i) => (
          <span
            key={i}
            data-seg={s.current ? 'cur' : 'seg'}
            className="rounded-full"
            style={{
              flex: s.flex,
              // A phase of a month or two still shows as a segment, never a dot.
              minWidth: 12,
              background: s.current ? 'rgb(var(--ui-brand))' : 'rgb(var(--ui-content) / 0.15)',
              boxShadow: s.current ? '0 0 0 2px rgb(var(--ui-panel)), 0 0 0 4px var(--ui-brand-ring)' : undefined,
            }}
          />
        ))}
      </span>
      <span className="text-[13px] font-semibold text-content-secondary">{g.label}</span>
    </span>
  );
}
