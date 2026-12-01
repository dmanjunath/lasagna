import { useEffect, useRef, useState } from 'react';
import type { PlanGoalLine } from '../../lib/api';
import { goalDatesGeometry } from '../../lib/scenarios';
import { Legend } from '../uikit';

/** The container's width, for a chart drawn in pixels (retirement-v2.tsx's idiom). */
export function useMeasuredWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(Math.max(280, el.clientWidth || fallback));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, width] as const;
}

function clip(name: string, max: number): string {
  return name.length <= max ? name : `${name.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Goal dates (UX design §3.2): one row per goal on a shared date axis from
 * now, a hollow ring at the date it is wanted by and a solid dot at the date
 * the plan reaches it, joined by a segment in negative ink when late and
 * positive when on time. Hovering a row lights it here and in the list.
 */
export function GoalDates({ goals, now, lit, onLit, narrow, ghost = null }: {
  goals: ReadonlyArray<Pick<PlanGoalLine, 'key' | 'name' | 'wantedBy' | 'reachMonth' | 'onTrack'>>;
  /** This month, "2026-11". */
  now: string;
  lit: string | null;
  onLit: (key: string | null) => void;
  narrow: boolean;
  /** Compare with: the comparison's name and its reach month per goal key, drawn as a dashed ring. */
  ghost?: { name: string; months: ReadonlyMap<string, string> } | null;
}) {
  const [ref, width] = useMeasuredWidth(narrow ? 330 : 680);
  const g = goalDatesGeometry(goals, now, width, ghost?.months);
  if (g.rows.length === 0) return null;
  const label = g.rows.map((r) => {
    const goal = goals.find((x) => x.key === r.key)!;
    return `${goal.name}: ${goal.wantedBy ? `wanted ${goal.wantedBy}, ` : ''}projected ${goal.reachMonth}`;
  }).join('. ');
  return (
    <div ref={ref}>
      <svg width={width} height={g.height} viewBox={`0 0 ${width} ${g.height}`} role="img" aria-label={`Goal dates, projected against wanted. ${label}`} className="block max-w-full">
        {g.years.map((y) => (
          <g key={y.label}>
            <line x1={y.x} x2={y.x} y1={8} y2={g.height - 20} style={{ stroke: 'var(--ui-line)', strokeDasharray: '2 4' }} />
            <text x={y.x} y={g.height - 6} textAnchor="middle" style={{ fill: 'rgb(var(--ui-content-muted))', fontSize: 11 }}>{y.label}</text>
          </g>
        ))}
        {g.nowX !== null && <line x1={g.nowX} x2={g.nowX} y1={8} y2={g.height - 20} style={{ stroke: 'rgb(var(--ui-content-faint))' }} />}
        {g.rows.map((r) => {
          const ink = r.late ? 'rgb(var(--ui-negative))' : 'rgb(var(--ui-positive))';
          return (
            <g
              key={r.key}
              data-goal={r.key}
              onPointerEnter={(e) => { if (e.pointerType !== 'touch') onLit(r.key); }}
              onPointerLeave={() => onLit(null)}
              style={{ opacity: lit && lit !== r.key ? 0.35 : 1, transition: 'opacity 150ms' }}
            >
              <rect x={0} y={r.labelY - 14} width={width} height={r.y - r.labelY + 22} fill="transparent" />
              <text x={g.labelsAbove ? g.left : 0} y={r.labelY} style={{ fill: 'rgb(var(--ui-content))', fontSize: 12.5, fontWeight: 600 }}>
                {clip(r.name, g.labelsAbove ? 44 : 22)}
              </text>
              {r.wantX !== null && <line x1={Math.min(r.wantX, r.reachX)} x2={Math.max(r.wantX, r.reachX)} y1={r.y} y2={r.y} style={{ stroke: ink, strokeWidth: 3 }} />}
              {r.wantX !== null && <circle cx={r.wantX} cy={r.y} r={6} style={{ fill: 'rgb(var(--ui-panel))', stroke: 'rgb(var(--ui-content-secondary))', strokeWidth: 2 }} />}
              {r.ghostX !== null && <circle data-ghost cx={r.ghostX} cy={r.y} r={5} style={{ fill: 'rgb(var(--ui-panel))', stroke: 'rgb(var(--ui-content-muted))', strokeWidth: 1.5, strokeDasharray: '2 2' }} />}
              <circle cx={r.reachX} cy={r.y} r={5} style={{ fill: ink }} />
            </g>
          );
        })}
      </svg>
      <Legend
        className="mt-2.5"
        items={[
          { key: 'projected', label: 'Projected', color: 'rgb(var(--ui-positive))', swatchStyle: { borderRadius: '50%' } },
          { key: 'wanted', label: 'Wanted by', color: 'transparent', swatchStyle: { borderRadius: '50%', border: '2px solid rgb(var(--ui-content-secondary))' } },
          ...(ghost && g.rows.some((r) => r.ghostX !== null)
            ? [{ key: 'ghost', label: ghost.name, color: 'transparent', swatchStyle: { borderRadius: '50%', border: '1.5px dashed rgb(var(--ui-content-muted))' } }]
            : []),
        ]}
      />
    </div>
  );
}
