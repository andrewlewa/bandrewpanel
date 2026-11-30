import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ScrollText, ShieldCheck, ShieldX } from 'lucide-react';
import { api } from '../lib/api';
import { formatDate, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardHeader, CardTitle, Input, PageHeader, Pagination, Skeleton } from '../components/ui';

interface AuditRow { id: string; action: string; actor_email: string | null; actor_role: string | null; actor_ip: string | null; target_type: string | null; target_id: string | null; account_domain: string | null; metadata: Record<string, unknown>; hash: string; created_at: string }

export function AuditPage() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [action, setAction] = useState('');
  const [verify, setVerify] = useState<{ ok: boolean; checked: number; brokenAt: string | null } | null>(null);
  const [verifying, setVerifying] = useState(false);

  const data = useQuery({
    queryKey: ['audit', page, q, action],
    queryFn: () => api<{ items: AuditRow[]; total: number; pages: number }>('/audit', { query: { page, per_page: 30, q: q || undefined, action: action || undefined } }),
  });

  const runVerify = async () => {
    setVerifying(true);
    try {
      setVerify(await api('/audit/verify'));
    } finally {
      setVerifying(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Append-only, hash-chained records of every sensitive operation."
        actions={<Button variant="secondary" loading={verifying} onClick={() => void runVerify()} icon={<ShieldCheck className="h-4 w-4" />}>Verify chain</Button>}
      />

      {verify && (
        <div className={`mb-4 flex items-center gap-2 rounded-xl border px-4 py-3 text-[12px] ${verify.ok ? 'border-success/25 bg-success-soft text-success' : 'border-danger/25 bg-danger-soft text-danger'}`}>
          {verify.ok ? <CheckCircle2 className="h-4 w-4" /> : <ShieldX className="h-4 w-4" />}
          {verify.ok ? `Chain verified across ${verify.checked} records.` : `Chain break detected at record ${verify.brokenAt}.`}
        </div>
      )}

      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Search action, user or target…" className="sm:max-w-sm" />
        <Input value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} placeholder="Filter action (e.g. account.)" className="sm:max-w-xs" />
        <div className="flex-1" />
        <span className="flex items-center gap-1.5 text-[11px] text-muted"><ScrollText className="h-3.5 w-3.5" /> {data.data?.total ?? 0} entries</span>
      </div>

      <Card className="overflow-hidden">
        <CardHeader><CardTitle subtitle="Newest first · SHA-256 linked">Activity trail</CardTitle></CardHeader>
        {data.isLoading ? <div className="space-y-2 p-5">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div> : (
          <div className="divide-y divide-border">
            {data.data?.items.map((row) => (
              <div key={row.id} className="flex flex-col gap-1 px-5 py-2.5 lg:flex-row lg:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-surface-2 text-[10px] text-muted">{row.actor_email?.slice(0, 2).toUpperCase() ?? 'SY'}</span>
                  <div className="min-w-0">
                    <p className="truncate text-[12px]"><span className="font-medium">{titleCase(row.action.replace(/\./g, ' '))}</span> <span className="text-muted">by {row.actor_email ?? 'system'}</span></p>
                    <p className="truncate font-mono text-[10px] text-muted-soft">{row.target_type ?? '—'} {row.target_id ?? ''} · {row.actor_ip ?? 'local'} · hash {row.hash.slice(0, 12)}…</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 pl-10 lg:pl-0">
                  {row.account_domain && <Badge tone="neutral">{row.account_domain}</Badge>}
                  {row.actor_role && <Badge tone="primary">{row.actor_role}</Badge>}
                  <span className="w-32 text-right text-[10px] text-muted">{formatDate(row.created_at)}</span>
                </div>
              </div>
            ))}
            {!data.data?.items.length && <p className="px-5 py-12 text-center text-sm text-muted">No audit entries match.</p>}
          </div>
        )}
        <Pagination page={page} pages={data.data?.pages ?? 1} total={data.data?.total ?? 0} onPage={setPage} />
      </Card>
    </>
  );
}
