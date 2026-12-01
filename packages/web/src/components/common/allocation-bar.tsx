import { formatMoney } from '../../lib/utils';
import { MaskedText } from '../uikit';

/** One segment of the bar. `tip` replaces the default "label, share, amount" accessible name. `inert` segments do not drill. */
export interface AllocationSlice { key: string; label: string; value: number; color: string; tip?: string; inert?: boolean }

// Percent formatter for the bar's accessible names: never "0.0%" noise, and
// anything below a tenth of a percent reads "<0.1%" so tiny slivers stay honest.
export function fmtPct(p: number): string {
  if (p <= 0) return '0%';
  if (p < 0.1) return '<0.1%';
  return `${p.toFixed(1)}%`;
}

// ---------------------------------------------------------------------------
// Full-width allocation bar, the single at-a-glance chart (Portfolio, and the
// plan document's phase split). Segments grow to their value, and hovering
// one dims the rest and echoes into the breakdown below. Click drills (when
// not already drilled).
//
// Segments carry NO text of their own. Naming a slice inside its own fill means
// picking an ink that reads on every colour in the palette, and there is none.
// Measured against the light palette: white is 2.49:1 on teal and 4.47:1 on
// periwinkle, both under 4.5:1, while black is 4.39:1 on slate. Which of the
// two wins also FLIPS between light and dark, and the gloss gradient over each
// segment moves the background under the text again. The breakdown directly
// below is the legend, and it already spells out swatch, name, value and share
// for every segment, at full contrast, on every screen, including the slivers
// too narrow to have ever held a label.
//
// `unassigned` appends the money nothing is assigned to as a hatched segment
// (the plan document's "Not assigned"). Its muted ink reads on the hatch, so it
// is the one segment that carries its amount.
// ---------------------------------------------------------------------------

export function AllocationBar({
  slices,
  hovered,
  onHover,
  onSliceClick,
  unassigned,
}: {
  slices: AllocationSlice[];
  hovered: string | null;
  onHover: (key: string | null) => void;
  onSliceClick?: (key: string) => void;
  unassigned?: number;
}) {
  const segs = slices.filter((s) => s.value > 0);
  const rest = unassigned && unassigned > 0 ? unassigned : 0;
  const sum = segs.reduce((s, x) => s + x.value, 0) || 1;
  if (segs.length === 0 && rest === 0) return null;
  const last = rest > 0 ? segs.length : segs.length - 1;

  return (
    <div
      className="flex h-[56px] gap-[3px] overflow-hidden rounded-[14px]"
      style={{ boxShadow: 'var(--ui-shadow-sm), inset 0 1.5px 0 rgba(255,255,255,0.28)' }}
      role="img"
      aria-label="Allocation breakdown bar"
    >
      {segs.map((s, i) => {
        const pct = (s.value / sum) * 100;
        const active = hovered === null || hovered === s.key;
        const drillable = !!onSliceClick && !s.inert;
        const tip = s.tip ?? `${s.label}, ${fmtPct(pct)}, ${formatMoney(s.value, true)}`;
        return (
          <button
            key={`${s.key}-${i}`}
            type="button"
            onClick={() => { if (drillable) onSliceClick?.(s.key); }}
            onMouseEnter={() => onHover(s.key)}
            onMouseLeave={() => onHover(null)}
            // Focus previews the segment exactly as a pointer hover does. The
            // ring says "you are here"; the breakdown row it lights says WHICH
            // one, and that is the only thing that can: the segments carry no
            // text, and past seven slices the palette repeats, so a drilled bar
            // has two indigo segments and two teal ones.
            onFocus={() => onHover(s.key)}
            onBlur={() => onHover(null)}
            // Focus ring, drawn INWARD and in two tones. Inward because the
            // track above is `overflow-hidden` (load-bearing: slivers pinned to
            // minWidth can overrun it), which clips a descendant's outward ring
            // to almost nothing. Two tones because the thing behind the ring is
            // a different saturated colour on every segment, and no single ink
            // clears 3:1 on all of them: the brand ring alone vanished on teal
            // in dark, and the panel colour alone is near-invisible on lime in
            // light. Paired, whichever one the fill swallows, the other shows.
            // Without any of this a focused segment fell back to the browser's
            // own blue (orange on iOS) — three untokened colours, and the only
            // marker a segment has now that it carries no text.
            className="h-full transition-opacity duration-150 focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_2px_rgb(var(--ui-panel)),inset_0_0_0_4px_var(--ui-brand-ring)]"
            style={{
              flexGrow: s.value,
              minWidth: 5,
              background: s.color,
              backgroundImage:
                'linear-gradient(170deg, rgba(255,255,255,0.30), rgba(255,255,255,0) 52%, rgba(0,0,0,0.10))',
              borderRadius:
                i === 0 ? '11px 4px 4px 11px' : i === last ? '4px 11px 11px 4px' : '4px',
              opacity: active ? 1 : 0.38,
              cursor: drillable ? 'pointer' : 'default',
            }}
            // The segment's accessible name, not a `title`: a title hangs an
            // unstyled native tooltip off every segment about a second after
            // the pointer lands, saying what the breakdown row it already
            // highlights says, in the browser's chrome instead of ours.
            aria-label={tip}
          />
        );
      })}
      {rest > 0 && (
        <span
          data-unassigned
          aria-label={`Not assigned, ${formatMoney(rest, true)}`}
          className="flex h-full min-w-[5px] items-center overflow-hidden whitespace-nowrap px-2 text-[12px] font-bold text-content-muted ui-tnum"
          style={{
            flexGrow: rest,
            background: 'repeating-linear-gradient(135deg, rgb(var(--ui-content)/.07) 0 6px, rgb(var(--ui-content)/.12) 6px 12px)',
            borderRadius: segs.length === 0 ? '11px' : '4px 11px 11px 4px',
          }}
        >
          <MaskedText text={formatMoney(rest, true)} />
        </span>
      )}
    </div>
  );
}
