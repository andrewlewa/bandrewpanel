import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { Dialog as RDialog, DropdownMenu as RMenu, Tooltip as RTooltip, Switch as RSwitch, Tabs as RTabs } from 'radix-ui';
import { AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Loader2, Search, X } from 'lucide-react';
import { cn, copyText, type Tone } from '../lib/utils';

/* ───────────────────────── buttons ───────────────────────── */

const buttonVariants = {
  primary: 'bg-primary text-primary-foreground hover:bg-primary-hover',
  secondary: 'bg-surface-2 text-foreground border border-border hover:bg-surface-3 hover:border-border-strong',
  ghost: 'text-muted hover:text-foreground hover:bg-surface-2',
  danger: 'bg-danger-soft text-danger border border-danger/25 hover:bg-danger/20',
  outline: 'border border-border-strong text-foreground hover:bg-surface-2',
  subtle: 'bg-primary-soft text-primary hover:bg-primary/20',
};

const buttonSizes = {
  sm: 'h-8 px-3 text-[13px] gap-1.5 rounded-lg',
  md: 'h-10 px-4 text-sm gap-2 rounded-lg',
  lg: 'h-11 px-5 text-sm gap-2 rounded-xl',
  icon: 'h-10 w-10 rounded-lg',
  'icon-sm': 'h-8 w-8 rounded-lg',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof buttonVariants;
  size?: keyof typeof buttonSizes;
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'primary', size = 'md', loading, icon, children, disabled, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cn(
        'relative inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-all duration-150 active:scale-[0.985] disabled:pointer-events-none disabled:opacity-50',
        buttonVariants[variant],
        buttonSizes[size],
        className,
      )}
      {...props}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
});

/* ───────────────────────── surfaces ───────────────────────── */

export function Card({ className, children, ...props }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('card-surface rounded-xl', className)} {...props}>
      {children}
    </div>
  );
}

export function CardHeader({ className, children, action }: { className?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={cn('flex items-center justify-between gap-3 border-b border-border px-5 py-4', className)}>
      <div className="min-w-0">{children}</div>
      {action}
    </div>
  );
}

export function CardTitle({ children, subtitle }: { children: ReactNode; subtitle?: ReactNode }) {
  return (
    <div>
      <h3 className="truncate text-[15px] font-semibold tracking-[-0.01em]">{children}</h3>
      {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
    </div>
  );
}

export function CardBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('p-5', className)}>{children}</div>;
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-end justify-between gap-3">
      <h2 className="text-[13px] font-semibold uppercase tracking-[0.08em] text-muted">{children}</h2>
      {action}
    </div>
  );
}

/* ───────────────────────── badges ───────────────────────── */

const tones: Record<Tone, string> = {
  neutral: 'bg-surface-3 text-muted border-border',
  primary: 'bg-primary-soft text-primary border-primary/20',
  success: 'bg-success-soft text-success border-success/20',
  warning: 'bg-warning-soft text-warning border-warning/25',
  danger: 'bg-danger-soft text-danger border-danger/25',
  info: 'bg-surface-3 text-muted border-border',
};

export function Badge({ tone = 'neutral', children, className, dot }: { tone?: Tone; children: ReactNode; className?: string; dot?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium', tones[tone], className)}>
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

export function Dot({ tone = 'neutral', className }: { tone?: Tone; className?: string }) {
  const color = tone === 'success' ? 'bg-success' : tone === 'warning' ? 'bg-warning' : tone === 'danger' ? 'bg-danger' : tone === 'primary' ? 'bg-primary' : 'bg-muted';
  return <span className={cn('inline-block h-2 w-2 rounded-full', color, className)} />;
}

/* ───────────────────────── forms ───────────────────────── */

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(function Input(
  { className, invalid, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cn(
        'h-10 w-full rounded-lg border border-border bg-surface-2/70 px-3 text-sm text-foreground outline-none transition placeholder:text-muted',
        'focus:border-primary/60 focus:bg-surface focus:ring-4 focus:ring-primary/10',
        invalid && 'border-danger/60 focus:border-danger focus:ring-danger/10',
        className,
      )}
      {...props}
    />
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(
        'w-full rounded-lg border border-border bg-surface-2/70 px-3 py-2.5 text-sm text-foreground outline-none transition placeholder:text-muted',
        'focus:border-primary/60 focus:bg-surface focus:ring-4 focus:ring-primary/10',
        className,
      )}
      {...props}
    />
  );
});

export const Select = forwardRef<HTMLSelectElement, Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & { size?: 'sm' | 'md' }>(function Select(
  { className, children, size = 'md', ...props },
  ref,
) {
  return (
    <div className="relative">
      <select
        ref={ref}
        className={cn(
          'w-full appearance-none rounded-lg border border-border bg-surface-2/70 pl-3 pr-9 text-sm text-foreground outline-none transition',
          'focus:border-primary/60 focus:bg-surface focus:ring-4 focus:ring-primary/10',
          size === 'sm' ? 'h-8 text-[13px]' : 'h-10',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
    </div>
  );
});

export function Field({ label, hint, error, children, required, className }: { label?: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; required?: boolean; className?: string }) {
  return (
    <div className={cn('space-y-1.5', className)}>
      {label && (
        <label className="flex items-center gap-1 text-[13px] font-medium text-foreground">
          {label} {required && <span className="text-danger">*</span>}
        </label>
      )}
      {children}
      {error ? <p className="text-xs text-danger">{error}</p> : hint ? <p className="text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

export function Switch({ checked, onCheckedChange, disabled, label }: { checked: boolean; onCheckedChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5 text-sm">
      <RSwitch.Root
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className={cn(
          'relative h-[22px] w-[38px] shrink-0 rounded-full border border-transparent bg-surface-3 transition-colors data-[state=checked]:bg-primary',
          disabled && 'opacity-50',
        )}
      >
        <RSwitch.Thumb className="block h-[18px] w-[18px] translate-x-[2px] rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-[18px]" />
      </RSwitch.Root>
      {label && <span className="text-muted">{label}</span>}
    </label>
  );
}

export function SearchInput({ value, onChange, placeholder = 'Search…', className }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return (
    <div className={cn('relative', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft" />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="pl-9" />
      {value && (
        <button onClick={() => onChange('')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:bg-surface-3 hover:text-foreground" aria-label="Clear search">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/* ───────────────────────── dialogs ───────────────────────── */

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  const width = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' }[size];
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[3px] data-[state=open]:animate-in data-[state=open]:fade-in" />
        <RDialog.Content
          className={cn(
            'fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-border bg-surface shadow-[var(--shadow-pop)] outline-none',
            width,
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b border-border px-6 py-4">
            <div className="min-w-0">
              <RDialog.Title className="text-base font-semibold tracking-[-0.01em]">{title}</RDialog.Title>
              {description && <RDialog.Description className="mt-0.5 text-[13px] text-muted">{description}</RDialog.Description>}
            </div>
            <RDialog.Close className="rounded-lg p-1.5 text-muted transition hover:bg-surface-2 hover:text-foreground">
              <X className="h-4 w-4" />
            </RDialog.Close>
          </div>
          <div className="max-h-[calc(90vh-9rem)] overflow-y-auto px-6 py-5">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-border bg-surface-2/50 px-6 py-3.5">{footer}</div>}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirm',
  tone = 'danger',
  onConfirm,
  loading,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  tone?: 'danger' | 'primary';
  onConfirm: () => void | Promise<void>;
  loading?: boolean;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={
        <span className="flex items-center gap-2">
          <span className={cn('grid h-7 w-7 place-items-center rounded-full', tone === 'danger' ? 'bg-danger-soft text-danger' : 'bg-primary-soft text-primary')}>
            <AlertTriangle className="h-4 w-4" />
          </span>
          {title}
        </span>
      }
      description={description}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} loading={loading} onClick={() => void onConfirm()}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-sm text-muted">This action is recorded in the audit log.</p>
    </Modal>
  );
}

/* ───────────────────────── menus / tooltips / tabs ───────────────────────── */

export function Menu({ trigger, children, align = 'end' }: { trigger: ReactNode; children: ReactNode; align?: 'start' | 'end' }) {
  return (
    <RMenu.Root>
      <RMenu.Trigger asChild>{trigger}</RMenu.Trigger>
      <RMenu.Portal>
        <RMenu.Content
          align={align}
          sideOffset={6}
          className="z-50 min-w-[190px] overflow-hidden rounded-xl border border-border bg-surface p-1 shadow-[var(--shadow-pop)]"
        >
          {children}
        </RMenu.Content>
      </RMenu.Portal>
    </RMenu.Root>
  );
}

export function MenuItem({ children, onSelect, danger, icon, disabled }: { children: ReactNode; onSelect?: () => void; danger?: boolean; icon?: ReactNode; disabled?: boolean }) {
  return (
    <RMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        'flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] outline-none transition',
        danger ? 'text-danger focus:bg-danger-soft' : 'text-foreground focus:bg-surface-2',
        disabled && 'pointer-events-none opacity-40',
      )}
    >
      {icon && <span className="text-muted">{icon}</span>}
      {children}
    </RMenu.Item>
  );
}

export function MenuSeparator() {
  return <RMenu.Separator className="my-1 h-px bg-border" />;
}

export function Tooltip({ content, children, side = 'top' }: { content: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <RTooltip.Provider delayDuration={300}>
      <RTooltip.Root>
        <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
        <RTooltip.Portal>
          <RTooltip.Content side={side} sideOffset={6} className="z-50 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-foreground shadow-lg">
            {content}
            <RTooltip.Arrow className="fill-[var(--surface)]" />
          </RTooltip.Content>
        </RTooltip.Portal>
      </RTooltip.Root>
    </RTooltip.Provider>
  );
}

export const Tabs = RTabs;

/* ───────────────────────── page archetypes ───────────────────────── */

export function PageTabs<T extends string>({
  items,
  value,
  onChange,
  className,
}: {
  items: Array<{ value: T; label: ReactNode }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const id = useId();
  const move = (direction: 1 | -1) => {
    const index = items.findIndex((item) => item.value === value);
    const next = (index + direction + items.length) % items.length;
    if (items[next]) onChange(items[next].value);
  };

  return (
    <div
      role="tablist"
      aria-label="Page sections"
      className={cn('flex max-w-full gap-1 overflow-x-auto rounded-lg border border-border bg-surface-2/70 p-1', className)}
    >
      {items.map((item, index) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            id={`${id}-${index}`}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault();
                move(1);
              } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault();
                move(-1);
              } else if (event.key === 'Home') {
                event.preventDefault();
                const first = items[0];
                if (first) onChange(first.value);
              } else if (event.key === 'End') {
                event.preventDefault();
                const last = items[items.length - 1];
                if (last) onChange(last.value);
              }
            }}
            className={cn(
              'flex h-10 items-center whitespace-nowrap rounded-md px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
              active ? 'bg-primary-soft text-primary font-semibold' : 'text-muted hover:text-foreground',
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function CodeSurface({
  children,
  className,
  as = 'pre',
  ...props
}: {
  children: ReactNode;
  className?: string;
  as?: 'pre' | 'div';
} & React.HTMLAttributes<HTMLElement>) {
  const Tag = as;
  return (
    <Tag
      className={cn(
        'overflow-auto rounded-xl border border-border bg-[var(--code-surface)] p-4 font-mono text-[11px] leading-relaxed text-[var(--code-foreground)]',
        className,
      )}
      {...props}
    >
      {children}
    </Tag>
  );
}

/* ───────────────────────── data display ───────────────────────── */

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('skeleton rounded-lg', className)} />;
}

export function EmptyState({ icon, title, description, action, className }: { icon?: ReactNode; title: string; description?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 px-6 py-14 text-center', className)}>
      {icon && <div className="grid h-12 w-12 place-items-center rounded-2xl border border-border bg-surface-2 text-muted">{icon}</div>}
      <div>
        <p className="text-sm font-medium">{title}</p>
        {description && <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function ProgressBar({ value, tone = 'primary', className, showLabel }: { value: number; tone?: Tone; className?: string; showLabel?: boolean }) {
  const clamped = Math.max(0, Math.min(100, value));
  const color = tone === 'danger' ? 'bg-danger' : tone === 'warning' ? 'bg-warning' : tone === 'success' ? 'bg-success' : 'bg-primary';
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
        <div className={cn('h-full rounded-full transition-all duration-500', color)} style={{ width: `${clamped}%` }} />
      </div>
      {showLabel && <span className="tabular w-10 text-right text-[11px] text-muted">{clamped.toFixed(0)}%</span>}
    </div>
  );
}

export function StatCard({ label, value, sub, icon, tone = 'primary', className }: { label: string; value: ReactNode; sub?: ReactNode; icon?: ReactNode; tone?: Tone; className?: string }) {
  const tint = tone === 'danger' ? 'text-danger bg-danger-soft' : tone === 'warning' ? 'text-warning bg-warning-soft' : tone === 'success' ? 'text-success bg-success-soft' : tone === 'neutral' ? 'text-muted bg-surface-3' : tone === 'info' ? 'text-accent bg-accent/10' : 'text-primary bg-primary-soft';
  return (
    <Card className={cn('relative overflow-hidden p-5', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[12px] font-medium uppercase tracking-[0.06em] text-muted">{label}</p>
          <p className="tabular mt-2 text-[26px] font-semibold leading-none tracking-[-0.03em]">{value}</p>
          {sub && <div className="mt-2 text-xs text-muted">{sub}</div>}
        </div>
        {icon && <div className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl', tint)}>{icon}</div>}
      </div>
    </Card>
  );
}

export function ProgressRing({ value, size = 88, stroke = 7, label, sublabel }: { value: number; size?: number; stroke?: number; label: ReactNode; sublabel?: ReactNode }) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, value));
  const offset = circumference - (clamped / 100) * circumference;
  const tone = clamped >= 90 ? 'var(--danger)' : clamped >= 75 ? 'var(--warning)' : 'var(--primary)';
  return (
    <div className="flex items-center gap-3">
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={radius} stroke="var(--surface-3)" strokeWidth={stroke} fill="none" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke={tone}
            strokeWidth={stroke}
            fill="none"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            style={{ transition: 'stroke-dashoffset 700ms cubic-bezier(0.22,1,0.36,1)' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="tabular text-lg font-semibold">{label}</span>
          {sublabel && <span className="text-[10px] text-muted">{sublabel}</span>}
        </div>
      </div>
    </div>
  );
}

export function Sparkline({ values, width = 120, height = 34, tone = 'var(--primary)' }: { values: number[]; width?: number; height?: number; tone?: string }) {
  if (!values.length) return <div className="h-[34px] w-[120px] rounded bg-surface-2" />;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const points = values
    .map((v, i) => `${(i / Math.max(1, values.length - 1)) * width},${height - ((v - min) / range) * (height - 4) - 2}`)
    .join(' ');
  return (
    <svg width={width} height={height} className="overflow-visible">
      <polyline points={points} fill="none" stroke={tone} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/* ───────────────────────── page scaffolding ───────────────────────── */

export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-balance text-[26px] font-semibold leading-tight tracking-[-0.03em]">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Pagination({ page, pages, total, onPage, className }: { page: number; pages: number; total: number; onPage: (p: number) => void; className?: string }) {
  return (
    <div className={cn('flex items-center justify-between gap-3 border-t border-border px-5 py-3 text-xs text-muted', className)}>
      <span className="tabular">
        Page {page} of {Math.max(1, pages)} · {total} total
      </span>
      <div className="flex gap-1">
        <Button size="icon-sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button size="icon-sm" variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      icon={copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
      onClick={async () => {
        await copyText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? 'Copied' : label}
    </Button>
  );
}

export function LoadingBlock({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2.5 p-5">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-9 w-full" />
      ))}
    </div>
  );
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <div className="grid h-10 w-10 place-items-center rounded-full bg-danger-soft text-danger">
        <AlertTriangle className="h-5 w-5" />
      </div>
      <p className="max-w-md text-sm text-muted">{message}</p>
      {onRetry && (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function KeyValue({ label, value, mono }: { label: ReactNode; value: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <span className="shrink-0 text-[13px] text-muted">{label}</span>
      <span className={cn('min-w-0 break-words text-right text-[13px] font-medium', mono && 'font-mono text-xs')}>{value}</span>
    </div>
  );
}
