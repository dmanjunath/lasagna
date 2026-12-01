import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { differsKey, differsTip, type PlanSectionEntry } from '../../lib/scenarios';
import type { PlanSectionKey } from '../../lib/api';
import { cn } from '../../lib/utils';
import { ITEM_CLASS } from '../common/OptionMenu';
import { usePopover } from '../common/use-popover';

/** Scroll to a section's anchor, clearing the mobile header (the sections carry scroll-mt). */
export function goToSection(id: string) {
  document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  history.replaceState(null, '', `#${id}`);
}

/**
 * Which section is being read: the last one whose top has crossed 30% of the
 * viewport, or the last section once it is fully on screen (the page bottoms
 * out before a short closing section can reach that line). Read on any scroll,
 * since the app scrolls an inner container.
 */
export function useScrollSpy(ids: readonly string[]): string | null {
  const [current, setCurrent] = useState<string | null>(ids[0] ?? null);
  useEffect(() => {
    const els = ids.map((id) => document.getElementById(id)).filter((e): e is HTMLElement => !!e);
    if (els.length === 0) return;
    let frame = 0;
    const pick = () => {
      frame = 0;
      const line = window.innerHeight * 0.3;
      let at = els[0]!.id;
      for (const el of els) if (el.getBoundingClientRect().top <= line) at = el.id;
      const last = els[els.length - 1]!.getBoundingClientRect();
      if (els.length > 1 && last.top > 0 && last.bottom <= window.innerHeight + 2) at = els[els.length - 1]!.id;
      setCurrent(at);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(pick); };
    pick();
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onScroll);
    };
  }, [ids.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  return current;
}

/** The sections that differ from the comparison (Compare with), and its name for the dot's tip. */
export interface ContentsDiffers { keys: ReadonlySet<PlanSectionKey>; name: string }

/** The small brand dot after a section that differs from the comparison (UX design §2b). */
function DiffersDot({ name }: { name: string }) {
  return (
    <>
      <span data-differs title={differsTip(name)} aria-hidden className="ml-auto h-1.5 w-1.5 shrink-0 self-center rounded-full bg-brand" />
      <span className="sr-only">{`, ${differsTip(name).toLowerCase()}`}</span>
    </>
  );
}

/** Said once, under the list: what the dots mean. */
function DiffersKey({ name, className }: { name: string; className?: string }) {
  return (
    <p data-differs-key className={cn('flex items-center gap-2 text-[12px] leading-[1.35] text-content-muted', className)}>
      <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
      {differsKey(name)}
    </p>
  );
}

/** The sticky rail at 1280 and up (UX design §2b). The only progress device is the line on its left edge. */
export function PlanContents({ sections, current, actionsLink, differs = null }: { sections: readonly PlanSectionEntry[]; current: string | null; actionsLink: string | null; differs?: ContentsDiffers | null }) {
  const at = Math.max(0, sections.findIndex((s) => s.id === current));
  const fill = sections.length > 1 ? `${(at / (sections.length - 1)) * 100}%` : '0%';
  return (
    <nav aria-label="Contents" className="plan-print-hide sticky top-5 flex flex-col gap-0.5 self-start pl-3">
      <span aria-hidden className="absolute bottom-1 left-0 top-1 w-0.5 rounded-sm bg-[var(--ui-line)]">
        <span className="absolute left-0 top-0 w-0.5 rounded-sm bg-brand transition-[height] duration-200" style={{ height: fill }} />
      </span>
      {sections.map((s) => (
        <div key={s.id} className="flex flex-col gap-0.5">
          <a
            href={`#${s.id}`}
            onClick={(e) => { e.preventDefault(); goToSection(s.id); }}
            aria-current={s.id === current ? 'location' : undefined}
            className={cn(
              'ui-focus flex items-baseline gap-2 rounded-ui-md px-2.5 py-[7px] text-[13.5px] leading-[1.3] transition-colors',
              s.id === current ? 'bg-brand-soft font-bold text-[rgb(var(--ui-brand-ink))]' : 'text-content-secondary hover:bg-canvas-sunken',
            )}
          >
            <span className="ui-tnum text-content-muted">{s.number}</span>
            <span>{s.title}</span>
            {differs?.keys.has(s.key) && <DiffersDot name={differs.name} />}
          </a>
          {s.subs.map((d) => (
            <a key={d.id} href={`#${d.id}`} onClick={(e) => { e.preventDefault(); goToSection(d.id); }}
              className="ui-focus flex items-baseline gap-2 rounded-ui-md py-[7px] pl-[22px] pr-2.5 text-[12.5px] leading-[1.3] text-content-secondary hover:bg-canvas-sunken">
              <span className="ui-tnum text-content-muted">{d.number}</span>
              <span>{d.title}</span>
            </a>
          ))}
        </div>
      ))}
      {differs && differs.keys.size > 0 && <DiffersKey name={differs.name} className="ml-2.5 mt-2.5 pr-2" />}
      {actionsLink && (
        <a href="#now" onClick={(e) => { e.preventDefault(); goToSection('now'); }} className="ui-focus ml-3 mt-3.5 rounded-ui-sm text-[13px] font-bold text-[rgb(var(--ui-brand-ink))]">
          {actionsLink}
        </a>
      )}
    </nav>
  );
}

/** The same list in the Contents menu (below 1280, and the 390 mobile header). */
export function ContentsList({ sections, onPick, differs = null }: { sections: readonly PlanSectionEntry[]; onPick: (id: string) => void; differs?: ContentsDiffers | null }) {
  return (
    <div role="menu" aria-label="Contents" className="py-1">
      {sections.flatMap((s) => [
        <button key={s.id} role="menuitem" type="button" className={cn(ITEM_CLASS, 'flex w-full gap-2.5')} onClick={() => onPick(s.id)}>
          <span className="ui-tnum w-4 text-content-muted">{s.number}</span>
          <span>{s.title}</span>
          {differs?.keys.has(s.key) && <DiffersDot name={differs.name} />}
        </button>,
        ...s.subs.map((d) => (
          <button key={d.id} role="menuitem" type="button" className={cn(ITEM_CLASS, 'flex w-full gap-2.5 pl-8 text-[12.5px]')} onClick={() => onPick(d.id)}>
            <span className="ui-tnum text-content-muted">{d.number}</span>
            <span>{d.title}</span>
          </button>
        )),
      ])}
      {differs && differs.keys.size > 0 && <DiffersKey name={differs.name} className="border-t border-line px-3 pb-1.5 pt-2.5 mt-1" />}
    </div>
  );
}

/**
 * The "Contents" menu: a trigger (a header button, or the mobile header icon)
 * and the numbered list in the RowMenu popover idiom (usePopover: portaled,
 * focus moves in, arrow keys, closes on Escape, outside click and scroll).
 * Picking a section closes it and scrolls there, once the menu has handed
 * focus back to its trigger (which would otherwise scroll the page back up).
 */
export function ContentsMenu({ sections, trigger, differs = null }: {
  sections: readonly PlanSectionEntry[];
  differs?: ContentsDiffers | null;
  trigger: (p: { open: boolean; toggle: () => void }) => ReactNode;
}) {
  const { pos, open, toggle, close, wrapRef, menuRef } = usePopover(sections.length * 40 + 12 + (differs && differs.keys.size > 0 ? 44 : 0));
  return (
    <div ref={wrapRef} className="plan-print-hide relative inline-block">
      {trigger({ open, toggle })}
      {pos &&
        createPortal(
          <div
            ref={menuRef}
            style={{ top: pos.top, left: pos.left, transform: `translateX(-100%)${pos.up ? ' translateY(-100%)' : ''}` }}
            className="ui-root fixed z-[80] min-w-[240px] rounded-ui-md border border-line bg-panel-raised p-1 shadow-ui-xl"
          >
            <ContentsList sections={sections} differs={differs} onPick={(id) => { close(); setTimeout(() => goToSection(id), 60); }} />
          </div>,
          document.body,
        )}
    </div>
  );
}
