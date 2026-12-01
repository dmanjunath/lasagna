import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Loader2 } from 'lucide-react';
import type { ScenarioVersionSummary } from '../../lib/api';
import { reasonLine } from '../../lib/scenarios';
import { cn, formatInstant } from '../../lib/utils';
import { Button, MaskedText, Modal } from '../uikit';
import { usePopover } from '../common/use-popover';

const fullDate = (iso: string) => formatInstant(iso, { month: 'short', day: 'numeric', year: 'numeric' });

export function VersionTrigger({ label, open, onClick, busy = false }: { label: string; open: boolean; onClick: () => void; busy?: boolean }) {
  return (
    <Button
      variant="neutral"
      size="sm"
      // The mockup's picker is a quiet bordered control on the panel color, not a filled button.
      className="bg-panel border-line-strong shadow-ui-sm font-semibold"
      aria-haspopup="listbox"
      aria-expanded={open}
      onClick={onClick}
      leadingIcon={busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-content-muted" aria-hidden /> : undefined}
      trailingIcon={<ChevronDown className="h-4 w-4 text-content-muted" aria-hidden />}
    >
      {label}
    </Button>
  );
}

/**
 * The versions, newest first: "Version 3", its date, why it was written and
 * its first change, with a check on the one shown. A version being written or
 * one that failed is listed but cannot be opened.
 */
export function VersionRows({
  versions,
  shown,
  sourceTitle,
  onPick,
}: {
  versions: ScenarioVersionSummary[];
  shown: number;
  sourceTitle: string | null;
  onPick: (version: number) => void;
}) {
  return (
    <div role="listbox" aria-label="Versions" className="flex flex-col gap-0.5">
      {versions.map((v) => {
        const ready = v.status === 'ready';
        const selected = ready && v.version === shown;
        return (
          <button
            key={v.version}
            type="button"
            role="option"
            aria-selected={selected}
            aria-disabled={ready ? undefined : true}
            onClick={() => ready && onPick(v.version)}
            className={cn(
              'flex w-full items-start gap-2.5 rounded-ui-md px-3 py-2.5 text-left transition-colors',
              'focus:outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ui-brand-ring)]',
              ready ? 'hover:bg-brand-softer' : 'cursor-default',
              selected && 'bg-brand-softer',
            )}
          >
            <span className="mt-0.5 w-4 shrink-0 text-brand-ink">{selected && <Check className="h-4 w-4" aria-hidden />}</span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-[14px] font-semibold text-content">Version {v.version}</span>
                {ready && <span className="text-[12.5px] text-content-muted ui-tnum">{fullDate(v.writtenAt)}</span>}
              </span>
              {v.status === 'writing' ? (
                <span className="mt-0.5 flex items-center gap-1.5 text-[13px] text-content-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  Writing
                </span>
              ) : v.status === 'failed' ? (
                <span className="mt-0.5 block text-[13px] text-negative">Couldn't be written</span>
              ) : (
                <>
                  <span className="mt-0.5 block text-[13px] leading-[1.45] text-content-secondary">
                    <MaskedText text={reasonLine(v, sourceTitle)} />
                  </span>
                  {v.firstChange && (
                    <span className="mt-0.5 block text-[12.5px] leading-[1.45] text-content-muted ui-tnum">
                      <MaskedText text={v.firstChange} />
                    </span>
                  )}
                </>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * "Version 3 of 3": a popover of the versions at 640px and up (RowMenu's
 * positioning, through usePopover), a tray below it. Picking one opens it.
 */
export function VersionPicker({
  label,
  busy,
  versions,
  shown,
  sourceTitle,
  onPick,
}: {
  label: string;
  busy?: boolean;
  versions: ScenarioVersionSummary[];
  shown: number;
  sourceTitle: string | null;
  onPick: (version: number) => void;
}) {
  const est = Math.min(versions.length * 84 + 12, 480);
  const { pos, open, toggle, close, wrapRef, menuRef } = usePopover(est, '[role="option"]:not([aria-disabled])');
  const [tray, setTray] = useState(false);
  // The trigger's width, read when it is clicked (never during render), to anchor the popover to its left edge.
  const [anchorW, setAnchorW] = useState(0);
  const pick = (v: number) => {
    close();
    setTray(false);
    onPick(v);
  };
  return (
    <div ref={wrapRef} className="relative inline-block">
      <VersionTrigger
        label={label}
        busy={busy}
        open={open || tray}
        onClick={() => {
          setAnchorW(wrapRef.current?.offsetWidth ?? 0);
          if (window.matchMedia('(min-width: 640px)').matches) toggle();
          else setTray(true);
        }}
      />
      {pos &&
        createPortal(
          <div
            ref={menuRef}
            // Anchored to the trigger's left edge: the popover opens rightward, under the label.
            // .ui-root paints the canvas, so the panel color is set inline (as Modal does).
            style={{ top: pos.top, left: pos.left - anchorW, transform: pos.up ? 'translateY(-100%)' : undefined, backgroundColor: 'rgb(var(--ui-panel))' }}
            className="ui-root fixed z-[80] w-[360px] max-w-[calc(100vw-2rem)] max-h-[min(480px,calc(100vh-2rem))] overflow-y-auto overscroll-contain rounded-ui-lg border border-line-strong bg-panel p-1.5 shadow-ui-lg"
          >
            <VersionRows versions={versions} shown={shown} sourceTitle={sourceTitle} onPick={pick} />
          </div>,
          document.body,
        )}
      <Modal variant="sheet" open={tray} onClose={() => setTray(false)} title="Versions">
        <div className="-mx-3 -my-2">
          <VersionRows versions={versions} shown={shown} sourceTitle={sourceTitle} onPick={pick} />
        </div>
      </Modal>
    </div>
  );
}
