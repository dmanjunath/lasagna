import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { RetirementDrawdownOrderUnit, ScheduleSection } from '../../lib/types';
import { useAmountsHidden } from '../../lib/hide-amounts';
import { formatMoney, cn } from '../../lib/utils';
import { axisAges, axisTicks, partViz, placeMarkerLabels, shortMoney, yearLegend, yearMarkers, yearRows, yearSay, type YearLegendItem, type YearPartKey, type YearRow } from '../../lib/retirement-figures';
import { MaskedText, vizVar } from '../uikit';
import { useWidth } from './fan-chart';

type Series = YearPartKey | 'tax';
const PT = 14;
const PR = 10;
const color = (k: YearPartKey) => vizVar(partViz(k));
const MARKER_INK = { brand: 'rgb(var(--ui-brand-ink))', muted: 'rgb(var(--ui-content-muted))', ss: color('ss'), negative: 'rgb(var(--ui-negative))' } as const;

/**
 * "Paying for each year" (mockup `yearBars`, `yearLegend`, `yearCard`, slice
 * 7e): one bar per year of retirement, stacked by what pays for it (Social
 * Security, then each account type in draw order), the tax share hatched,
 * a shortfall hatched in negative ink, the spending need as a step line, and
 * the comparison's totals dashed. Markers name the events. A year is picked by
 * pointer or arrow keys and read in the card under the chart. The legend is
 * the drawdown order, and each item hides its series.
 */
export function PayingEachYear({ schedule, drawdownOrder, baseline }: {
  schedule: ScheduleSection;
  drawdownOrder: readonly RetirementDrawdownOrderUnit[];
  baseline: { name: string; schedule: ScheduleSection | null } | null;
}) {
  const rows = useMemo(() => yearRows(schedule), [schedule]);
  const markers = useMemo(() => yearMarkers(rows, schedule.flags, schedule.rows), [rows, schedule]);
  const [sel, setSel] = useState(0);
  const [hidden, setHidden] = useState<Set<Series>>(new Set());
  if (rows.length === 0) return null;
  const toggle = (k: Series) => setHidden((h) => {
    const next = new Set(h);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    return next;
  });
  const ghost = baseline?.schedule ? yearRows(baseline.schedule) : [];
  return (
    <>
      <YearBars rows={rows} markers={markers} sel={Math.min(sel, rows.length - 1)} onSel={setSel} hidden={hidden} ghost={ghost} />
      <YearLegend items={yearLegend(rows, drawdownOrder)} hidden={hidden} onToggle={toggle} baselineName={ghost.length > 0 ? baseline!.name : null} />
      <YearCard rows={rows} i={Math.min(sel, rows.length - 1)} />
    </>
  );
}

function YearBars({ rows, markers, sel, onSel, hidden, ghost }: {
  rows: YearRow[];
  markers: ReturnType<typeof yearMarkers>;
  sel: number;
  onSel: (i: number) => void;
  hidden: ReadonlySet<Series>;
  ghost: YearRow[];
}) {
  const amountsHidden = useAmountsHidden();
  const pid = useId().replace(/:/g, '');
  const { ref, width: W } = useWidth(720);
  const narrow = W < 480;
  const PL = amountsHidden ? 12 : narrow ? 42 : 50;
  const ch = narrow ? 150 : 190;
  const cw = W - PL - PR;
  const n = rows.length;
  const slot = cw / n;
  const bw = Math.max(2, slot * 0.72);
  const gmap = new Map(ghost.map((g) => [g.age, g.socialSecurity + g.withdrawal]));
  const totals = rows.map((r) => r.parts.reduce((s, p) => s + p.value, 0) + r.short);
  const ticks = axisTicks(Math.max(...totals, ...rows.map((r) => r.need), ...gmap.values(), 1), narrow ? 3 : 4);
  const yMax = ticks[ticks.length - 1]!;
  const y = (v: number) => PT + ch - (v / yMax) * ch;
  const h = (v: number) => (v / yMax) * ch;
  const xL = (i: number) => PL + i * slot + (slot - bw) / 2;
  const first = rows[0]!.age;
  const mx = (a: number) => PL + (a - first + 0.5) * slot;
  const axisY = PT + ch + 16;

  // Marker labels in rows: no two overlap, and no marker's line crosses another's label.
  const rowsOf = placeMarkerLabels(markers.map((m) => ({ x: mx(m.age), w: m.label.length * 6.1 + 6 })), W);
  const placed = markers.map((m, i) => ({ ...m, X: mx(m.age), row: rowsOf[i]!.row, end: rowsOf[i]!.end }));
  const Ht = axisY + 18 + (Math.max(0, ...placed.map((p) => p.row)) + 1) * 15 + 2;

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    onSel(Math.max(0, Math.min(n - 1, Math.floor((px - PL) / slot))));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    onSel(e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : Math.max(0, Math.min(n - 1, sel + step)));
  };
  let need = '';
  rows.forEach((r, i) => { need += `${i ? 'L' : 'M'}${PL + i * slot},${y(r.need)}L${PL + (i + 1) * slot},${y(r.need)}`; });
  let gline = '';
  let open = false;
  rows.forEach((r, i) => {
    const gv = gmap.get(r.age);
    if (gv === undefined) { open = false; return; }
    gline += `${open ? 'L' : 'M'}${PL + i * slot},${y(gv)}L${PL + (i + 1) * slot},${y(gv)}`;
    open = true;
  });
  // Each age once, and none under a marker, which names its own age.
  const ageLabels = axisAges(narrow ? [first, 80, rows[n - 1]!.age] : [first, 70, 80, 90, rows[n - 1]!.age], markers.map((m) => m.age), narrow ? 3 : 1.5);
  const t = (X: number, Y: number, s: string, anchor: 'start' | 'middle' | 'end' = 'middle', fill = 'rgb(var(--ui-content-muted))', weight = 500) => (
    <text x={X} y={Y} textAnchor={anchor} fontSize={11} fontWeight={weight} fill={fill} style={{ fontVariantNumeric: 'tabular-nums' }}>{s}</text>
  );
  const r = rows[sel]!;
  return (
    <div
      ref={ref}
      tabIndex={0}
      role="img"
      aria-label={`Paying for each year, stacked by source. ${r.year}, age ${r.age}. Arrow keys move between years.`}
      onKeyDown={onKey}
      className="ui-focus relative mt-1 touch-pan-y select-none rounded-ui-sm"
    >
      <svg viewBox={`0 0 ${W} ${Ht}`} width="100%" style={{ display: 'block', overflow: 'visible' }} onPointerMove={pick} onPointerDown={pick}>
        <defs>
          <pattern id={`${pid}h`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="rgb(var(--ui-panel))" />
            <line x1="0" y1="0" x2="0" y2="5" stroke="rgb(var(--ui-content-muted))" strokeWidth="2" />
          </pattern>
          <pattern id={`${pid}n`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="var(--ui-negative-soft)" />
            <line x1="0" y1="0" x2="0" y2="5" stroke="rgb(var(--ui-negative))" strokeWidth="1.5" />
          </pattern>
        </defs>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PL} x2={W - PR} y1={y(v)} y2={y(v)} stroke="var(--ui-line)" strokeDasharray={v ? '2 4' : undefined} />
            {!amountsHidden && t(PL - 8, y(v) + 4, v ? shortMoney(v) : '$0', 'end')}
          </g>
        ))}
        {markers.some((m) => m.label.startsWith('Bridge')) && <rect x={PL} y={PT} width={Math.max(0, mx(59.5) - PL)} height={ch} fill="rgb(var(--ui-content) / 0.05)" />}
        {placed.map((m) => {
          const Y = axisY + 18 + m.row * 15;
          const ink = MARKER_INK[m.tone];
          return (
            <g key={`${m.label}-${m.age}`}>
              <line x1={m.X} x2={m.X} y1={PT + ch} y2={Y - 10} stroke={ink} strokeWidth={1.25} strokeDasharray="2 2" />
              <circle cx={m.X} cy={PT + ch} r={3} fill={ink} />
              {t(m.X + (m.end ? -3 : 3), Y, m.label, m.end ? 'end' : 'start', ink, 700)}
            </g>
          );
        })}
        {rows.map((row, i) => {
          let acc = 0;
          const parts = row.parts
            .filter((p) => !hidden.has(p.key))
            .map((p) => {
              const el = <rect key={p.key} x={xL(i)} y={y(acc + p.value)} width={bw} height={h(p.value)} fill={color(p.key)} />;
              acc += p.value;
              return el;
            });
          const on = i === sel;
          return (
            <g key={row.age} data-year={row.age} opacity={on ? 1 : 0.55}>
              {parts}
              {row.tax > 0 && !hidden.has('tax') && acc > 0 && <rect x={xL(i)} y={y(acc)} width={bw} height={h(Math.min(row.tax, acc))} fill={`url(#${pid}h)`} />}
              {row.short > 0 && <rect data-short x={xL(i)} y={y(acc + row.short)} width={bw} height={h(row.short)} fill={`url(#${pid}n)`} stroke="rgb(var(--ui-negative))" />}
              {on && <rect x={xL(i) - 1.5} y={y(acc + row.short) - 1.5} width={bw + 3} height={h(acc + row.short) + 3} rx={2} fill="none" stroke="rgb(var(--ui-content))" strokeWidth={1.5} />}
            </g>
          );
        })}
        <path d={need} fill="none" stroke="rgb(var(--ui-content))" strokeWidth={1.5} />
        {gline && <path data-baseline d={gline} fill="none" stroke="rgb(var(--ui-content-muted))" strokeWidth={1.75} strokeDasharray="4 3" />}
        {ageLabels.map((a) => {
          const i = rows.findIndex((row) => row.age === a);
          return i < 0 ? null : <g key={a}>{t(PL + (i + 0.5) * slot, PT + ch + 14, String(a))}</g>;
        })}
      </svg>
      <span className="sr-only" aria-live="polite">{`${r.year}, age ${r.age}`}</span>
    </div>
  );
}

function YearLegend({ items, hidden, onToggle, baselineName }: {
  items: YearLegendItem[];
  hidden: ReadonlySet<Series>;
  onToggle: (k: Series) => void;
  baselineName: string | null;
}) {
  const item = (k: Series, swatch: ReactNode, label: ReactNode) => (
    <button
      key={k}
      type="button"
      aria-pressed={!hidden.has(k)}
      onClick={() => onToggle(k)}
      className={cn('ui-focus -mx-1.5 -my-1 inline-flex items-center gap-1.5 rounded-ui-xs px-1.5 py-1 max-sm:min-h-touch [@media(hover:hover)]:hover:bg-canvas-sunken', hidden.has(k) && 'line-through opacity-45')}
    >
      {swatch}
      {label}
    </button>
  );
  const box = (bg: string) => <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: bg }} aria-hidden />;
  return (
    // A grid of chips: even columns at any width, so no item sits alone on a line or one to a row on a phone.
    <div data-years-legend className="mt-2.5 grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-center gap-x-3 sm:gap-x-4 gap-y-1.5 text-[12px] font-semibold text-content-muted [&>*]:mx-0 [&>*]:justify-self-start">
      {items.map((u) =>
        item(u.key, box(color(u.key)), (
          <span className="min-w-0 text-left">
            {u.n !== null && <span className="mr-1 font-extrabold text-content-secondary">{u.n}</span>}
            <MaskedText text={u.label} />
            {u.balance !== null && <span className="ml-1 ui-tnum"><MaskedText text={formatMoney(u.balance, true)} /></span>}
          </span>
        )),
      )}
      {item('tax', <span className="h-2.5 w-2.5 rounded-[3px] border border-line" style={{ background: 'repeating-linear-gradient(135deg, rgb(var(--ui-content-muted)) 0 1.5px, transparent 1.5px 4px)' }} aria-hidden />, 'Tax')}
      <span className="inline-flex items-center gap-1.5"><span className="h-0 w-3.5 border-t-2 border-content" aria-hidden />Spending</span>
      {baselineName && <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t-2 border-dashed border-content-muted" aria-hidden />{baselineName} total</span>}
    </div>
  );
}

function YearCard({ rows, i }: { rows: YearRow[]; i: number }) {
  const r = rows[i]!;
  const money = (v: number) => formatMoney(v, true);
  const stat = (k: string, v: string, tone = '') => (
    <div className="min-w-0">
      <div className="text-[12px] font-semibold text-content-muted">{k}</div>
      <div className={cn('font-editorial text-[16px] font-bold ui-tnum', tone)}><MaskedText text={v} /></div>
    </div>
  );
  return (
    <div data-yearcard aria-live="polite" className="mt-3.5 rounded-ui-md border border-line bg-canvas-sunken/60 px-4 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <b className="font-editorial text-[16px] font-bold text-content">{r.year}, age {r.age}</b>
        {r.short > 0 && <span className="text-[12px] font-semibold text-negative"><MaskedText text={`Short ${money(r.short)}`} /></span>}
      </div>
      <p className="mt-1.5 max-w-[66ch] text-[13.5px] leading-[1.5] text-content-secondary"><MaskedText text={yearSay(rows, i)} /></p>
      <div className="mt-2.5 grid grid-cols-2 gap-x-3.5 gap-y-2 sm:flex sm:gap-x-5 sm:[&>*]:flex-1">
        {stat('Withdrawal', money(r.withdrawal))}
        {stat('Tax', money(r.tax))}
        {stat('Social Security', money(r.socialSecurity))}
        {r.rental > 0 && stat('Rent', money(r.rental))}
        {r.other > 0 && stat('Other income', money(r.other))}
        {stat('Left', money(r.left), r.left <= 0 ? 'text-negative' : 'text-content')}
      </div>
      {r.accounts.length > 0 && (
        <ul className="mt-3 grid gap-y-1.5 border-t border-line pt-2.5 text-[13px]">
          {r.accounts.slice(0, 6).map((a, k) => (
            <li key={`${a.name}-${k}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-2.5 gap-y-0.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <span className="flex min-w-0 items-center gap-1.5 text-content-secondary">
                <span className="mt-[3px] h-2.5 w-2.5 shrink-0 self-start rounded-[3px]" style={{ background: color(a.bucket) }} aria-hidden />
                <span className="min-w-0 break-words"><MaskedText text={a.name} /></span>
              </span>
              <span className="whitespace-nowrap pl-4 font-semibold ui-tnum sm:pl-0">
                <MaskedText text={a.withdrawal > 0 ? `-${money(a.withdrawal)}` : '$0'} />
                <em className="ml-2 font-medium not-italic text-content-muted"><MaskedText text={`${money(a.end)} left`} /></em>
              </span>
            </li>
          ))}
        </ul>
      )}
      {r.requiredDistribution > 0 && <p className="mt-2.5 text-[12.5px] text-content-secondary"><MaskedText text={`Required withdrawal ${money(r.requiredDistribution)}`} /></p>}
    </div>
  );
}

