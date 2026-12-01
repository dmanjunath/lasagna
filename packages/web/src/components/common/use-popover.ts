import { useEffect, useRef, useState } from 'react';
import { useBodyScrollLock } from '../../lib/hooks/use-body-scroll-lock';

export interface PopoverPosition {
  top: number;
  left: number;
  up: boolean;
}

/**
 * Where a fixed popover anchored to a trigger's right edge goes: 4px below
 * it, or 4px above it when `estHeight` would run past the viewport's bottom.
 */
export function popoverPosition(
  rect: Pick<DOMRect, 'top' | 'bottom' | 'right'>,
  estHeight: number,
  viewportHeight: number,
): PopoverPosition {
  const up = rect.bottom + estHeight + 8 > viewportHeight;
  return { top: up ? rect.top - 4 : rect.bottom + 4, left: rect.right, up };
}

/** A scroll closes the popover unless it is the popover's own list scrolling (a long one is capped and scrolls). */
export function scrollCloses(target: EventTarget | null, menu: Node | null): boolean {
  return !(menu && target && (target === menu || menu.contains(target as Node)));
}

/**
 * A portaled, fixed popover's open state and behavior (RowMenu, the scenario
 * version picker): it flips upward near the bottom of the viewport, moves
 * focus into itself on open (the selected item first) and back on close,
 * moves between `itemSelector` items with the arrow keys, Home and End, and
 * closes on Escape, an outside click, any scroll or a resize. The page does
 * not scroll under it.
 */
export function usePopover(estHeight: number, itemSelector = '[role="menuitem"]') {
  const [pos, setPos] = useState<PopoverPosition | null>(null);
  useBodyScrollLock(pos !== null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = pos !== null;
  const close = () => setPos(null);

  const toggle = () => {
    if (open) {
      setPos(null);
      return;
    }
    setPos(popoverPosition(wrapRef.current!.getBoundingClientRect(), estHeight, window.innerHeight));
  };

  useEffect(() => {
    if (!open) return;
    // Move focus into the portaled menu (it lives at the end of <body>, so Tab
    // from the trigger would otherwise never reach it) and restore on close.
    const trigger = document.activeElement as HTMLElement | null;
    (menuRef.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? menuRef.current?.querySelector('button'))?.focus();
    const close = () => setPos(null);
    // role="menu" and role="listbox" promise arrow keys, so they move between the items.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(); return; }
      const stops = [...(menuRef.current?.querySelectorAll<HTMLElement>(itemSelector) ?? [])];
      if (stops.length === 0) return;
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const go = (i: number) => { e.preventDefault(); stops[(i + stops.length) % stops.length].focus(); };
      if (e.key === 'ArrowDown') go(at + 1);
      else if (e.key === 'ArrowUp') go(at - 1);
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(stops.length - 1);
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!wrapRef.current?.contains(t) && !menuRef.current?.contains(t)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    // The menu is fixed-positioned — close rather than drift on any page scroll.
    const onScroll = (e: Event) => {
      if (scrollCloses(e.target, menuRef.current)) close();
    };
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
      trigger?.focus?.();
    };
  }, [open, itemSelector]);

  return { pos, open, toggle, close, wrapRef, menuRef };
}
