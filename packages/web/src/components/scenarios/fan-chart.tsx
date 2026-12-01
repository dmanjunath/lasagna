import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { RetirementGrowthPoint } from '../../lib/types';
import { HIDDEN_AMOUNT, useAmountsHidden } from '../../lib/hide-amounts';
import { ageTicks, axisTicks, fanReadout, shortMoney } from '../../lib/retirement-figures';

const PT = 18;
const PB = 26;
const PR = 14;

/** The box's width, so labels draw at their real size at any column width. */
export function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setW(el.clientWidth || fallback);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return { ref, width: w };
}

/**
 * "Projected balance" (mockup `fanChart`, slice 7e): the median and the middle
 * half of market paths by age on a linear money axis, the retirement age, the
 * age weak markets run out at, and the comparison's median dashed. Scrub with
 * a pointer, or focus it and use the arrow keys. With amounts hidden the money
 * labels mask and the shapes stay.
 */
export function FanChart({ growth, currentAge, retirementAge, runsOutAge, year0, baseline }: {
  growth: readonly RetirementGrowthPoint[];
  currentAge: number;
  retirementAge: number;
  /** The age the cautious path runs out at, or null when it lasts. */
  runsOutAge: number | null;
  /** The calendar year at `currentAge`. */
  year0: number;
  baseline: { name: string; growth: readonly RetirementGrowthPoint[] } | null;
}) {
  const hidden = useAmountsHidden();
  const { ref, width: W } = useWidth(720);
  const [age, setAge] = useState<number | null>(null);
  if (growth.length < 2) return null;
  const narrow = W < 480;
  const Ht = narrow ? 200 : 250;
  const PL = hidden ? 12 : narrow ? 42 : 50;
  const first = growth[0]!.age;
  const last = growth[growth.length - 1]!.age;
  const money = (v: number) => (hidden ? HIDDEN_AMOUNT : shortMoney(v));
  const base = baseline?.growth.filter((p) => p.age >= first && p.age <= last) ?? [];
  const ticks = axisTicks(Math.max(...growth.map((p) => p.p75), ...base.map((p) => p.median), 1));
  const yMax = ticks[ticks.length - 1]!;
  const cw = W - PL - PR;
  const ch = Ht - PT - PB;
  const x = (a: number) => PL + ((a - first) / Math.max(1, last - first)) * cw;
  const y = (v: number) => PT + ch - (Math.max(0, v) / yMax) * ch;
  const path = (pts: readonly RetirementGrowthPoint[], k: 'median' | 'p25' | 'p75') => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.age).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
  const band = `${path(growth, 'p75')}${growth.slice().reverse().map((p) => `L${x(p.age).toFixed(1)},${y(p.p25).toFixed(1)}`).join('')}Z`;
  const showRetire = retirementAge > first && retirementAge < last;
  const runsOut = runsOutAge !== null && runsOutAge > first && runsOutAge <= last ? runsOutAge : null;
  const readout = age !== null ? fanReadout(growth, age, year0, currentAge, baseline) : null;
  const point = age !== null ? growth.find((p) => p.age === age) : undefined;
  const ghost = age !== null ? base.find((p) => p.age === age) : undefined;
  const hiddenLines = (lines: string[]) => (hidden ? lines.map((l) => l.replace(/-?\$[\d.]+[KMB]?/g, HIDDEN_AMOUNT)) : lines);

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    setAge(Math.max(first, Math.min(last, Math.round(first + ((px - PL) / cw) * (last - first)))));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const at = age ?? retirementAge;
    const next = e.key === 'Home' ? first : e.key === 'End' ? last : at + (e.key === 'ArrowRight' ? 1 : -1);
    setAge(Math.max(first, Math.min(last, next)));
  };
  const text = (X: number, Y: number, s: string, anchor: 'start' | 'middle' | 'end' = 'start', fill = 'rgb(var(--ui-content-muted))', weight = 500) => (
    <text x={X} y={Y} textAnchor={anchor} fontSize={11} fontWeight={weight} fill={fill} style={{ fontVariantNumeric: 'tabular-nums' }}>{s}</text>
  );
  const boxW = 156;
  const lines = readout ? hiddenLines(readout.lines) : [];
  const bx = age !== null && x(age) + 12 + boxW > W ? x(age) - 12 - boxW : (age !== null ? x(age) : 0) + 12;

  return (
    <div
      ref={ref}
      tabIndex={0}
      role="img"
      aria-label={`Projected balance by age, the median and the middle half of market paths.${readout ? ` ${readout.title}. ${lines.join('. ')}.` : ''} Arrow keys move through ages.`}
      onKeyDown={onKey}
      onFocus={() => setAge((a) => a ?? retirementAge)}
      onBlur={() => setAge(null)}
      className="ui-focus relative touch-pan-y select-none rounded-ui-sm"
    >
      <svg viewBox={`0 0 ${W} ${Ht}`} width="100%" style={{ display: 'block', overflow: 'visible' }} onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAge(null)}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PL} x2={W - PR} y1={y(v)} y2={y(v)} stroke="var(--ui-line)" strokeDasharray={v ? '2 4' : undefined} />
            {!hidden && text(PL - 8, y(v) + 4, v ? shortMoney(v) : '$0', 'end')}
          </g>
        ))}
        <path d={band} fill="var(--ui-viz-2)" fillOpacity={0.18} />
        <path d={path(growth, 'median')} fill="none" stroke="var(--ui-viz-2)" strokeWidth={2.25} strokeLinejoin="round" />
        {base.length > 1 && <path data-baseline d={path(base, 'median')} fill="none" stroke="rgb(var(--ui-content-muted))" strokeWidth={1.75} strokeDasharray="5 4" />}
        {showRetire && (
          <>
            <line x1={x(retirementAge)} x2={x(retirementAge)} y1={PT - 4} y2={PT + ch} stroke="rgb(var(--ui-brand))" strokeDasharray="3 3" />
            {text(x(retirementAge) + 5, PT + 6, `Retire ${retirementAge}`, 'start', 'rgb(var(--ui-brand-ink))', 700)}
          </>
        )}
        {runsOut !== null && (
          <g data-runs-out>
            <line x1={x(runsOut)} x2={x(runsOut)} y1={PT + ch * 0.35} y2={PT + ch} stroke="rgb(var(--ui-negative))" strokeDasharray="3 3" />
            <circle cx={x(runsOut)} cy={y(0)} r={4} fill="rgb(var(--ui-negative))" />
            {text(x(runsOut) - 6, PT + ch * 0.35 + 10, `Weak markets run out at ${runsOut}`, 'end', 'rgb(var(--ui-negative))', 700)}
          </g>
        )}
        {ageTicks(first, last, retirementAge, narrow).map((a) => (
          <g key={a}>{text(x(a), Ht - 6, a === first ? `Age ${a}` : String(a), a === first ? 'start' : a === last ? 'end' : 'middle')}</g>
        ))}
        {age !== null && point && (
          <g data-scrub>
            <line x1={x(age)} x2={x(age)} y1={PT} y2={PT + ch} stroke="rgb(var(--ui-content-secondary))" />
            <circle cx={x(age)} cy={y(point.median)} r={4.5} fill="var(--ui-viz-2)" stroke="rgb(var(--ui-panel))" strokeWidth={2} />
            {ghost && <circle cx={x(age)} cy={y(ghost.median)} r={4} fill="rgb(var(--ui-panel))" stroke="rgb(var(--ui-content-muted))" strokeWidth={2} />}
            {readout && (
              <g>
                <rect x={bx} y={PT + 2} width={boxW} height={14 + (lines.length + 1) * 16} rx={8} fill="rgb(var(--ui-panel-raised))" stroke="var(--ui-line)" />
                {[readout.title, ...lines].map((l, i) => (
                  <text key={i} x={bx + 10} y={PT + 22 + i * 16} fontSize={12} fontWeight={i === 0 ? 700 : 500} fill={i === 0 ? 'rgb(var(--ui-content))' : 'rgb(var(--ui-content-secondary))'} style={{ fontVariantNumeric: 'tabular-nums' }}>{l}</text>
                ))}
              </g>
            )}
          </g>
        )}
      </svg>
    </div>
  );
}

/** The fan's key: the median, the middle half, and the comparison's median when there is one. */
export function FanLegend({ baselineName }: { baselineName: string | null }) {
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] font-semibold text-content-muted">
      <span className="inline-flex items-center gap-1.5"><span className="h-0 w-3.5 border-t-2 border-[var(--ui-viz-2)]" aria-hidden />Median</span>
      <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-3 rounded-sm bg-[var(--ui-viz-2)] opacity-30" aria-hidden />25th to 75th percentile</span>
      {baselineName && <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t-2 border-dashed border-content-muted" aria-hidden />{baselineName}</span>}
    </div>
  );
}
