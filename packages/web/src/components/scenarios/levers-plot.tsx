import { verdictFor } from '@lasagna/core/retirement-verdict';
import type { ReadinessVerdict } from '../../lib/types';
import type { LeverRow } from '../../lib/retirement-figures';
import { MaskedText } from '../uikit';
import { useWidth } from './fan-chart';

const DIRECTION_FILL: Record<LeverRow['direction'], string> = {
  gain: 'rgb(var(--ui-positive))',
  loss: 'rgb(var(--ui-negative))',
  same: 'rgb(var(--ui-content-muted))',
};

const VERDICT_FILL: Record<ReadinessVerdict, string> = {
  on_track: 'rgb(var(--ui-brand))',
  needs_attention: 'rgb(var(--ui-caution))',
  at_risk: 'rgb(var(--ui-negative))',
};

/**
 * "What moves your odds" (mockup `oddsPlot`, slice 7e): one row per rerun on a
 * shared 0 to 100 odds scale, the plan's own odds first, each lever's dot in
 * its direction (a gain, a loss, no change) with a line back to the plan's odds,
 * any detail under its label, and the target dashed.
 * A lever measured in tax, not odds, is said in words under the plot.
 */
export function LeversPlot({ rows, notes, target }: { rows: LeverRow[]; notes: Array<{ label: string; detail: string }>; target: number }) {
  const { ref, width } = useWidth(680);
  const narrow = width < 480;
  const W = width;
  // On a phone each label sits above its track, so a long label never runs into the dots. A detail ("Paid off at 64, not 72.") gets its own line.
  const L = narrow ? 6 : 230;
  // Room for "100%" after the track.
  const R = 50;
  const heights = rows.map((r) => (narrow ? 42 : 28) + (r.detail ? 16 : 0));
  const tops = heights.map((_, i) => heights.slice(0, i).reduce((a, b) => a + b, 0));
  const track = (i: number) => (narrow ? tops[i]! + 30 : tops[i]! + (rows[i]!.detail ? 13 : 14));
  const Ht = heights.reduce((a, b) => a + b, 0) + 24;
  const x = (v: number) => L + (Math.max(0, Math.min(100, v)) / 100) * (W - L - R);
  const base = rows.find((r) => r.base)?.odds ?? 0;
  return (
    <div ref={ref}>
      {rows.length > 1 && (
        <svg viewBox={`0 0 ${W} ${Ht}`} width="100%" style={{ display: 'block' }} role="img" aria-label={`What moves your odds. ${rows.map((r) => `${r.label}, ${r.odds}%${r.detail ? `, ${r.detail}` : ''}`).join('. ')}.`}>
          <line x1={x(target)} x2={x(target)} y1={0} y2={Ht - 20} stroke="rgb(var(--ui-content-secondary))" strokeDasharray="3 3" />
          <text x={x(target)} y={Ht - 6} textAnchor="middle" fontSize={11} fill="rgb(var(--ui-content-muted))">{`Target ${target}%`}</text>
          {[0, 50, 100].filter((v) => Math.abs(x(v) - x(target)) > 48).map((v) => (
            <text key={v} x={x(v)} y={Ht - 6} textAnchor={v === 0 ? 'start' : v === 100 ? 'end' : 'middle'} fontSize={11} fill="rgb(var(--ui-content-faint))">{`${v}%`}</text>
          ))}
          {rows.map((r, i) => {
            const yy = track(i);
            // The plan's own dot in its verdict tone. A lever by which way it moves the odds: never red for a gain.
            const fill = r.base ? VERDICT_FILL[verdictFor(r.odds)] : DIRECTION_FILL[r.direction];
            const labelY = narrow ? yy - 12 : r.detail ? yy - 2 : yy + 4;
            return (
              <g key={r.key} data-lever={r.key}>
                <text x={0} y={labelY} fontSize={narrow ? 13 : 12.5} fontWeight={r.base ? 700 : 500} fill={r.base ? 'rgb(var(--ui-content))' : 'rgb(var(--ui-content-secondary))'}>{r.label}</text>
                {r.detail && <text data-lever-detail x={0} y={narrow ? yy + 20 : yy + 12} fontSize={11.5} fill="rgb(var(--ui-content-muted))">{r.detail}</text>}
                <line x1={x(0)} x2={x(100)} y1={yy} y2={yy} stroke="var(--ui-line)" />
                {!r.base && <line x1={x(base)} x2={x(r.odds)} y1={yy} y2={yy} stroke={fill} strokeWidth={2} />}
                <circle cx={x(r.odds)} cy={yy} r={r.base ? 6 : 5} fill={fill} />
                <text x={x(100) + 8} y={yy + 4} fontSize={12.5} fontWeight={700} fill="rgb(var(--ui-content))" style={{ fontVariantNumeric: 'tabular-nums' }}>{`${r.odds}%`}</text>
              </g>
            );
          })}
        </svg>
      )}
      {notes.length > 0 && (
        <ul className="mt-2 space-y-1">
          {notes.map((n) => (
            <li key={n.label} className="text-[13.5px] leading-[1.5] text-content-secondary">
              <span className="font-semibold text-content">{n.label}:</span> <MaskedText text={n.detail} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
