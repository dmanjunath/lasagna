/** A rounded progress track with a colored fill. */
export function Track({ pct, color, shine = false }: { pct: number; color: string; shine?: boolean }) {
  return (
    <div className="h-[9px] rounded-full bg-canvas-sunken overflow-hidden">
      <div
        className="h-full rounded-full relative"
        style={{
          width: `${Math.max(0, Math.min(100, pct))}%`,
          background: color,
          boxShadow: shine ? 'inset 0 1px 0 rgba(255,255,255,0.4)' : undefined,
        }}
      />
    </div>
  );
}
