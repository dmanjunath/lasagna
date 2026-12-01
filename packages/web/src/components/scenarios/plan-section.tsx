import type { ReactNode } from 'react';
import { TextLink } from '../uikit';
import { MaskedText } from '../uikit/MaskedText';
import { cn } from '../../lib/utils';

/**
 * One section of the plan document (UX design §2d, owner decision: boxed in
 * every design). Number and title on one baseline, then the one-line finding,
 * then the figures. The single source for every section on the page, which is
 * why the page has no H2 constants of its own.
 */
export function PlanSection({ id, number, title, finding, sub = false, aside, children, className }: {
  id: string;
  number: number | string;
  title: string;
  finding?: string | null;
  /** A deep dive inside section 7: no box of its own, smaller title. */
  sub?: boolean;
  /** Right of the title (a compare dot from 7e). */
  aside?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      data-plan-section={id}
      className={cn(
        'scroll-mt-[calc(env(safe-area-inset-top)+4rem)] md:scroll-mt-4',
        sub ? 'mt-7 border-t border-dashed border-line pt-6 first:mt-1 first:border-t-0 first:pt-0' : 'mt-[18px] first:mt-0 rounded-ui-xl border border-line bg-panel shadow-ui-sm p-5 sm:p-6',
        className,
      )}
    >
      <div className="flex items-baseline gap-3">
        <span className="ui-tnum text-[14px] font-semibold text-content-muted">{number}</span>
        <h2 id={`${id}-title`} className={cn('font-editorial font-bold leading-[1.2] text-content', sub ? 'text-[17px] tracking-[-0.015em]' : 'text-[22px] tracking-[-0.02em]')}>
          {title}
        </h2>
        {aside}
      </div>
      {finding && (
        <p className="mt-2.5 max-w-[62ch] text-[16px] leading-[1.5] text-content">
          <MaskedText text={finding} />
        </p>
      )}
      {children}
    </section>
  );
}

/** A figure: a muted title (with an optional info popover), an optional one-line caption, and the visual in a sunken well. */
export function Figure({ title, info, caption, children, className }: { title: string; info?: ReactNode; caption?: string | null; children: ReactNode; className?: string }) {
  return (
    <figure className={cn('mt-[22px]', className)}>
      <figcaption className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-content-muted"><MaskedText text={title} />{info}</figcaption>
      {caption && <p className="-mt-0.5 mb-2.5 max-w-[62ch] text-[14px] font-semibold text-content"><MaskedText text={caption} /></p>}
      <div className="rounded-ui-md bg-canvas-sunken/50 px-[18px] py-4">{children}</div>
    </figure>
  );
}

/** The section's next step, right aligned (UX design §2d). */
export function NextLink({ href, onClick, children }: { href?: string; onClick?: () => void; children: ReactNode }) {
  return (
    <div className="plan-print-hide mt-3.5 flex justify-end">
      <TextLink href={href} onClick={onClick}>{children}</TextLink>
    </div>
  );
}
