import { cn } from '../lib/utils';

export function BrandMark({ size = 34, className }: { size?: number; className?: string }) {
  return (
    <div
      className={cn('relative grid shrink-0 place-items-center rounded-[10px] bg-primary text-primary-foreground', className)}
      style={{ width: size, height: size }}
    >
      <span className="font-semibold leading-none" style={{ fontSize: size * 0.5 }} aria-hidden>B</span>
    </div>
  );
}

export function BrandWordmark({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-baseline gap-1.5', className)}>
      <span className="text-[17px] font-semibold tracking-[-0.03em]">BPanel</span>
      <span className="rounded border border-border bg-surface-2 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-[0.08em] text-muted">v1</span>
    </div>
  );
}
