import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, Play, RefreshCw, Server, Square } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { relativeTime } from '../lib/utils';
import { Badge, Button, Card, CardHeader, CardTitle, PageHeader, Select, Skeleton } from '../components/ui';
import { StatusBadge } from '../components/data-table';

export function ServicesPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [nodeId, setNodeId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const nodes = useQuery({ queryKey: ['nodes'], queryFn: () => api<{ items: Array<{ id: string; name: string; status: string }> }>('/nodes'), enabled: session?.user.role === 'admin' });
  const selected = nodeId || nodes.data?.items[0]?.id;
  const services = useQuery({
    queryKey: ['services', selected],
    queryFn: () => api<{ items: Array<{ name: string; display_name: string; status: string; enabled: boolean; present: boolean }> }>(`/nodes/${selected}/services`),
    enabled: Boolean(selected) && session?.user.role === 'admin',
  });

  if (session?.user.role !== 'admin') return <Card className="p-10 text-center text-sm text-muted">Service management is restricted to administrators.</Card>;

  const act = async (service: string, action: 'start' | 'stop' | 'restart' | 'reload') => {
    setBusy(`${service}:${action}`);
    try {
      await api(`/nodes/${selected}/services/action`, { method: 'POST', json: { service, action } });
      toast.success(`${service}: ${action} complete`);
      await queryClient.invalidateQueries({ queryKey: ['services', selected] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader
        title="Services"
        description="systemd units managed through the node agent."
        actions={<div className="flex items-center gap-2"><Select value={selected} onChange={(e) => setNodeId(e.target.value)} size="sm" className="w-44">{nodes.data?.items.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}</Select><Button size="sm" variant="secondary" onClick={() => void services.refetch()} icon={<RefreshCw className="h-3.5 w-3.5" />}>Refresh</Button></div>}
      />

      <Card className="overflow-hidden">
        <CardHeader action={<Badge tone="neutral">{services.data?.items.filter((s) => s.present).length ?? 0} units</Badge>}><CardTitle subtitle={nodes.data?.items.find((n) => n.id === selected)?.name}>Installed services</CardTitle></CardHeader>
        {services.isLoading ? <div className="space-y-2 p-5">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div> : (
          <div className="divide-y divide-border">
            {services.data?.items.map((s) => (
              <div key={s.name} className="flex items-center gap-3 px-5 py-3">
                <span className={`grid h-8 w-8 place-items-center rounded-lg ${s.status === 'active' ? 'bg-success-soft text-success' : s.present ? 'bg-danger-soft text-danger' : 'bg-surface-2 text-muted'}`}><Server className="h-3.5 w-3.5" /></span>
                <div className="min-w-0 flex-1"><p className="text-[12.5px] font-medium">{s.display_name}</p><p className="text-[10px] text-muted">{s.name} · {s.enabled ? 'enabled at boot' : 'disabled at boot'}</p></div>
                {s.present ? <StatusBadge status={s.status} /> : <Badge tone="neutral">not installed</Badge>}
                {s.present && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" loading={busy === `${s.name}:restart`} onClick={() => void act(s.name, 'restart')} icon={<RefreshCw className="h-3 w-3" />} aria-label="Restart" />
                    {s.status === 'active' ? <Button size="sm" variant="ghost" loading={busy === `${s.name}:stop`} onClick={() => void act(s.name, 'stop')} icon={<Square className="h-3 w-3" />} aria-label="Stop" /> : <Button size="sm" variant="ghost" loading={busy === `${s.name}:start`} onClick={() => void act(s.name, 'start')} icon={<Play className="h-3 w-3" />} aria-label="Start" />}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
      <p className="mt-3 flex items-center gap-1.5 text-[11px] text-muted"><Activity className="h-3 w-3" /> Service status is read live from systemd on every refresh.</p>
    </>
  );
}
