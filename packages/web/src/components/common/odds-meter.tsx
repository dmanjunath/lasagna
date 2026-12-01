import type { ReadinessVerdict } from '../../lib/types';
import { cn } from '../../lib/utils';

const FILL: Record<ReadinessVerdict, string> = {
  on_track: 'rgb(var(--ui-brand))',
  needs_attention: 'rgb(var(--ui-caution))',
  at_risk: 'rgb(var(--ui-negative))',
};

/** Retirement odds as a track: verdict-tone fill, the target as a tick, a comparison as a hollow ring (the mockup's `.meter`). */
export function OddsMeter({ value, target, verdict, baseline, baselineName, compact = false }: {
  value: number; target: number; verdict: ReadinessVerdict; baseline?: number | null; baselineName?: string; compact?: boolean;
}) {
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  const label = `${value}% retirement odds, target ${target}%${baseline != null && baselineName ? `, ${baselineName} ${baseline}%` : ''}`;
  return (
    <div role="img" aria-label={label} className={cn('relative rounded-full bg-[rgb(var(--ui-content)/0.08)]', compact ? 'h-[5px]' : 'h-2')}>
      <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${clamp(value)}%`, background: FILL[verdict] }} />
      <div className={cn('absolute w-0.5 -ml-px rounded-[1px] bg-content-secondary', compact ? '-top-[3px] -bottom-[3px]' : '-top-[5px] -bottom-[5px]')} style={{ left: `${clamp(target)}%` }} />
      {baseline != null && !compact && (
        <div className="absolute top-1/2 h-3 w-3 -ml-1.5 -mt-1.5 rounded-full border-2 border-content-secondary bg-panel" style={{ left: `${clamp(baseline)}%` }} />
      )}
    </div>
  );
}
