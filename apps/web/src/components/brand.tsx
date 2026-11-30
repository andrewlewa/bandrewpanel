import { cn } from '../lib/utils';

export function BrandMark({ size = 34, className }: { size?: number; className?: string }) {
  return (
    <div
      className={cn('relative grid shrink-0 place-items-center overflow-hidden rounded-[11px] text-white shadow-[0_6px_18px_-6px_rgba(79,124,255,0.65)]', className)}
      style={{
        width: size,
        height: size,
        background: 'linear-gradient(145deg, #6f9bff 0%, #4f7cff 45%, #7c5cff 100%)',
      }}
    >
      <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M6 5.5h7.2a4 4 0 0 1 0 8H6" stroke="white" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" opacity="0.95" />
        <path d="M6 13.5h8.1a3.25 3.25 0 0 1 0 6.5H6" stroke="white" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" opacity="0.65" />
      </svg>
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_80%_at_20%_0%,rgba(255,255,255,0.35),transparent_55%)]" />
    </div>
  );
}

export function BrandWordmark({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-baseline gap-1.5', className)}>
      <span className="text-[17px] font-semibold tracking-[-0.03em]">BPanel</span>
      <span className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.08em] text-muted">v1</span>
    </div>
  );
}
