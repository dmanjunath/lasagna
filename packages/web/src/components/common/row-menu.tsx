import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';
import { cn } from '../../lib/utils';
import { usePopover } from './use-popover';

export interface RowMenuItem {
  label: string;
  onSelect: () => void;
  tone?: 'default' | 'danger';
  disabled?: boolean;
  disabledReason?: string;
}

/**
 * ⋯ overflow menu for a row or a card header (admin tables, the Accounts
 * page's institutions). Rendered through a portal with fixed
 * positioning so the table's overflow container can't clip it; flips upward
 * near the bottom of the viewport. Closes on Escape, outside click, scroll,
 * or selection.
 */
export function RowMenu({ items, label }: { items: RowMenuItem[]; label: string }) {
  // Rough menu height: 36px per item, ~16px extra for two-line disabled items.
  const estHeight = items.length * 36 + items.filter((i) => i.disabled && i.disabledReason).length * 16 + 12;
  const { pos, open, toggle, close, wrapRef, menuRef } = usePopover(estHeight);

  return (
    <div ref={wrapRef} className="relative inline-block" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
        className="ui-focus touch-target grid place-items-center w-8 h-8 rounded-ui-sm text-content-muted hover:bg-canvas-sunken hover:text-content transition-colors"
      >
        <MoreHorizontal size={16} />
      </button>
      {pos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            // Portal events still bubble through the React tree to the wrapper's
            // stopPropagation, so row-click navigation stays shielded.
            onClick={(e) => e.stopPropagation()}
            style={{ top: pos.top, left: pos.left, transform: `translateX(-100%)${pos.up ? ' translateY(-100%)' : ''}` }}
            className="ui-root fixed z-[80] min-w-[190px] rounded-ui-md border border-line bg-panel-raised shadow-ui-xl py-1"
          >
            {items.map((it) => (
              <button
                key={it.label}
                role="menuitem"
                type="button"
                // aria-disabled keeps the item focusable so keyboard/SR users can
                // still discover it (native `disabled` removes it from tab order).
                aria-disabled={it.disabled || undefined}
                onClick={() => { if (it.disabled) return; close(); it.onSelect(); }}
                className={cn(
                  // A full 44px row on touch, the compact row with a mouse.
                  'w-full text-left px-3.5 py-2 text-[13px] font-medium transition-colors [@media(pointer:coarse)]:min-h-touch',
                  // The sidebar's menu idiom. An inset ring, not `ui-focus`:
                  // this sits in a clipped popup, where an outward shadow is cut
                  // off by the padding box. Without it the item took Chrome's
                  // default blue, the one thing the design system replaces.
                  'focus:outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ui-brand-ring)]',
                  it.tone === 'danger' ? 'text-negative' : 'text-content',
                  it.disabled ? 'opacity-45 cursor-not-allowed' : 'hover:bg-canvas-sunken',
                )}
              >
                {it.label}
                {it.disabled && it.disabledReason && (
                  <span className="block text-[11px] font-normal text-content-muted mt-0.5">{it.disabledReason}</span>
                )}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
