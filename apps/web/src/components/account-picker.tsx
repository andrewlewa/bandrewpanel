import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ChevronsUpDown, Server, UserRound } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { cn } from '../lib/utils';
import { Select } from './ui';

export interface AccountOption {
  id: string;
  username: string;
  domain: string;
  status: string;
  package_id: string | null;
  package_name?: string;
  node_id: string;
  node_name?: string;
}

export function useAccounts() {
  const { session } = useAuth();
  return useQuery({
    queryKey: ['accounts', 'picker', session?.user.role],
    queryFn: () => api<{ items: AccountOption[]; total: number }>('/accounts', { query: { per_page: 100, status: 'active' } }),
    enabled: Boolean(session),
    staleTime: 60_000,
  });
}

export function useSelectedAccount() {
  const [params, setParams] = useSearchParams();
  const accounts = useAccounts();
  const requested = params.get('account') ?? '';
  const items = accounts.data?.items ?? [];
  const selected = useMemo(() => items.find((a) => a.id === requested) ?? items[0] ?? null, [items, requested]);
  const setAccount = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('account', id);
    setParams(next, { replace: true });
  };
  return { accounts: items, selected, accountId: selected?.id ?? requested, setAccount, loading: accounts.isLoading };
}

export function AccountPicker({ className, value, onChange }: { className?: string; value?: string; onChange?: (id: string) => void }) {
  const { session } = useAuth();
  const { accounts, selected, setAccount, loading } = useSelectedAccount();
  const [open, setOpen] = useState(false);
  if (session?.user.role === 'client' || accounts.length <= 1) return null;
  const current = accounts.find((a) => a.id === (value ?? selected?.id)) ?? selected;
  return (
    <div className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-9 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-[12px] transition hover:border-border-strong"
      >
        <UserRound className="h-3.5 w-3.5 text-muted" />
        <span className="max-w-[180px] truncate font-medium">{loading ? 'Loading accounts…' : current?.domain ?? 'Select account'}</span>
        <ChevronsUpDown className="h-3 w-3 text-muted" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-40 mt-1.5 max-h-72 w-64 overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-[var(--shadow-pop)]">
            {accounts.map((a) => (
              <button
                key={a.id}
                onClick={() => {
                  onChange ? onChange(a.id) : setAccount(a.id);
                  setOpen(false);
                }}
                className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] transition hover:bg-surface-2', a.id === current?.id && 'bg-primary-soft text-primary')}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{a.domain}</span>
                  <span className="block truncate text-[10px] text-muted">{a.username} · {a.package_name ?? 'no plan'}</span>
                </span>
                <Server className="h-3 w-3 opacity-40" />
              </button>
            ))}
            {!accounts.length && <p className="px-3 py-4 text-center text-xs text-muted">No active accounts.</p>}
          </div>
        </>
      )}
    </div>
  );
}

export function NodeSelect({ nodes, value, onChange, className }: { nodes: Array<{ id: string; name: string; status: string }>; value: string; onChange: (v: string) => void; className?: string }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} className={className} size="sm">
      <option value="">Auto-select node</option>
      {nodes.map((n) => (
        <option key={n.id} value={n.id}>{n.name} ({n.status})</option>
      ))}
    </Select>
  );
}
