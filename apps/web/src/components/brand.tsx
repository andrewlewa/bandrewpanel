import { useEffect, useState } from 'react';
import { cn } from '../lib/utils';

export function BrandMark({
  size = 34,
  className,
  src,
  name = 'BPanel',
}: {
  size?: number;
  className?: string;
  src?: string | null;
  name?: string;
}) {
  if (src) {
    return (
      <img
        src={src}
        alt={`${name} logo`}
        className={cn('shrink-0 rounded-[10px] object-contain', className)}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <div
      className={cn('relative grid shrink-0 place-items-center rounded-[10px] bg-primary text-primary-foreground', className)}
      style={{ width: size, height: size }}
    >
      <span className="font-semibold leading-none" style={{ fontSize: size * 0.5 }} aria-hidden>B</span>
    </div>
  );
}

export function BrandWordmark({ className, name = 'BPanel' }: { className?: string; name?: string }) {
  return (
    <div className={cn('flex items-baseline gap-1.5', className)}>
      <span className="text-[17px] font-semibold tracking-[-0.03em]">{name || 'BPanel'}</span>
      <span className="rounded border border-border bg-surface-2 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-[0.08em] text-muted">v1</span>
    </div>
  );
}

export function BrandLogo({
  src,
  name = 'BPanel',
  size = 32,
  className,
  showWordmark = true,
}: {
  src?: string | null;
  name?: string;
  size?: number;
  className?: string;
  showWordmark?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (src && !failed) {
    return (
      <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
        <img
          src={src}
          alt={`${name || 'BPanel'} logo`}
          className="shrink-0 object-contain"
          style={{ height: size, maxWidth: size * (showWordmark ? 3 : 5), width: 'auto' }}
          onError={() => setFailed(true)}
        />
        {showWordmark && <BrandWordmark name={name} />}
      </div>
    );
  }
  return (
    <>
      <BrandMark size={size} />
      {showWordmark && <BrandWordmark name={name} />}
    </>
  );
}
