import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, Cpu, HardDrive, MemoryStick, RefreshCw, Server, Terminal } from 'lucide-react';
import { Area, AreaChart, Bar, BarChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis } from 'recharts';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatBytes, formatDate, pct, relativeTime, statusTone, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, PageHeader, ProgressBar, Select, Skeleton, StatCard } from '../components/ui';
import { StatusBadge } from '../components/data-table';
import { useSelectedAccount } from '../components/account-picker';

interface AdminMonitoring {
  nodes: Array<{ id: string; name: string; status: string; metrics: Record<string, number>; last_heartbeat_at: string | null; version: string | null }>;
  samples: Array<{ node_id: string; captured_at: string; cpu_percent: number; mem_used_bytes: number; mem_total_bytes: number; disk_used_bytes: number; disk_total_bytes: number; load1: number }>;
  accounts: Array<{ id: string; username: string; domain: string; disk_used_mb: string; disk_mb: number; node_name: string | null }>;
}

export function MonitoringPage() {
  const { session } = useAuth();
  if (session?.user.role !== 'client') return <AdminMonitoring />;
  return <ClientMonitoring />;
}

function AdminMonitoring() {
  const [nodeId, setNodeId] = useState('');
  const [hours, setHours] = useState('24');
  const data = useQuery({ queryKey: ['monitoring'], queryFn: () => api<AdminMonitoring>('/monitoring'), refetchInterval: 30_000 });
  const selected = data.data?.nodes.find((n) => n.id === nodeId) ?? data.data?.nodes[0];
  const samples = useMemo(() => (data.data?.samples ?? []).filter((s) => s.node_id === selected?.id).slice(hours === '1' ? -120 : hours === '6' ? -720 : -2880), [data.data, selected?.id, hours]);
  const chart = useMemo(() => samples.map((s) => ({ time: new Date(s.captured_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), cpu: s.cpu_percent, memory: pct(s.mem_used_bytes, s.mem_total_bytes), load: s.load1 })), [samples]);
  const diskChart = useMemo(() => (data.data?.accounts ?? []).slice(0, 8).map((a) => ({ name: a.username, used: Number(a.disk_used_mb), limit: a.disk_mb })), [data.data]);
  const totalMem = (data.data?.nodes ?? []).reduce((sum, n) => sum + Number(n.metrics.mem_total_bytes ?? 0), 0);
  const usedMem = (data.data?.nodes ?? []).reduce((sum, n) => sum + Number(n.metrics.mem_used_bytes ?? 0), 0);

  return (
    <>
      <PageHeader title="Monitoring" description="Resource history, fleet load and account consumption." actions={<Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} onClick={() => void data.refetch()}>Refresh</Button>} />

      <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Nodes online" value={`${data.data?.nodes.filter((n) => n.status === 'online').length ?? 0}/${data.data?.nodes.length ?? 0}`} icon={<Server className="h-4 w-4" />} />
        <StatCard label="Fleet memory" value={formatBytes(usedMem)} sub={`of ${formatBytes(totalMem)}`} icon={<MemoryStick className="h-4 w-4" />} tone="info" />
        <StatCard label="Samples retained" value={data.data?.samples.length ?? 0} sub="Last 24 hours" icon={<Activity className="h-4 w-4" />} tone="success" />
        <StatCard label="Accounts monitored" value={data.data?.accounts.length ?? 0} icon={<HardDrive className="h-4 w-4" />} tone="warning" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
        <Card>
          <CardHeader
            action={
              <div className="flex gap-2">
                <Select value={nodeId} onChange={(e) => setNodeId(e.target.value)} size="sm" className="w-40">
                  {data.data?.nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                </Select>
                <Select value={hours} onChange={(e) => setHours(e.target.value)} size="sm" className="w-28">
                  <option value="1">1 hour</option>
                  <option value="6">6 hours</option>
                  <option value="24">24 hours</option>
                </Select>
              </div>
            }
          >
            <CardTitle subtitle={selected ? `${selected.name} · ${statusLabel(selected.status)}` : 'Select a node'}>Resource history</CardTitle>
          </CardHeader>
          <CardBody>
            {data.isLoading ? <Skeleton className="h-64" /> : chart.length > 1 ? (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chart}>
                    <defs>
                      <linearGradient id="monCpu" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--primary)" stopOpacity={0.35} /><stop offset="100%" stopColor="var(--primary)" stopOpacity={0} /></linearGradient>
                      <linearGradient id="monMem" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--accent)" stopOpacity={0.25} /><stop offset="100%" stopColor="var(--accent)" stopOpacity={0} /></linearGradient>
                    </defs>
                    <XAxis dataKey="time" tick={{ fontSize: 9, fill: 'var(--muted)' }} tickLine={false} axisLine={false} minTickGap={40} />
                    <ChartTooltip contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 11 }} />
                    <Area type="monotone" dataKey="cpu" name="CPU %" stroke="var(--primary)" strokeWidth={1.6} fill="url(#monCpu)" isAnimationActive={false} />
                    <Area type="monotone" dataKey="memory" name="Memory %" stroke="var(--accent)" strokeWidth={1.4} fill="url(#monMem)" isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : <div className="flex h-64 items-center justify-center text-sm text-muted">No samples yet. The poller records every 30 seconds.</div>}
          </CardBody>
        </Card>

        <Card>
          <CardHeader><CardTitle subtitle="Current node metrics">Snapshot</CardTitle></CardHeader>
          <CardBody className="space-y-4">
            {data.data?.nodes.map((n) => (
              <div key={n.id}>
                <div className="mb-1 flex items-center justify-between text-[11px]"><span className="flex items-center gap-1.5"><span className={`h-1.5 w-1.5 rounded-full ${n.status === 'online' ? 'bg-success' : 'bg-warning'}`} />{n.name}</span><span className="tabular text-muted">{Number(n.metrics.cpu_percent ?? 0).toFixed(0)}% CPU</span></div>
                <ProgressBar value={pct(Number(n.metrics.mem_used_bytes ?? 0), Number(n.metrics.mem_total_bytes ?? 0))} />
                <p className="mt-0.5 text-[9.5px] text-muted">{formatBytes(Number(n.metrics.mem_used_bytes ?? 0))} / {formatBytes(Number(n.metrics.mem_total_bytes ?? 0))} · {relativeTime(n.last_heartbeat_at)}</p>
              </div>
            ))}
          </CardBody>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle subtitle="Top accounts by disk usage">Storage</CardTitle></CardHeader>
          <CardBody>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={diskChart} layout="vertical" margin={{ left: 0, right: 12 }}>
                  <XAxis type="number" hide />
                  <ChartTooltip contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 11 }} />
                  <Bar dataKey="used" fill="var(--primary)" radius={[0, 4, 4, 0]} barSize={14} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader><CardTitle subtitle="Accounts consuming the most storage">Top accounts</CardTitle></CardHeader>
          <div className="divide-y divide-border">
            {data.data?.accounts.slice(0, 6).map((a) => (
              <div key={a.id} className="flex items-center gap-3 px-5 py-2.5">
                <div className="min-w-0 flex-1"><p className="truncate text-[12px] font-medium">{a.domain}</p><p className="text-[10px] text-muted">{a.username} · {a.node_name}</p></div>
                <div className="w-24"><ProgressBar value={pct(Number(a.disk_used_mb), a.disk_mb)} showLabel /></div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}

function ClientMonitoring() {
  const { accountId } = useSelectedAccount();
  const data = useQuery({
    queryKey: ['monitoring-client', accountId],
    queryFn: () => api<{ account: { disk_used_mb: number; bandwidth_used_mb: number; inodes_used: number }; bandwidth: Array<{ day: string; bytes_in: number; bytes_out: number }>; node_processes: Array<{ pid: number; name: string; user: string; cpu_percent: number; memory_bytes: number }>; stats: { disk_bytes: number; inodes: number; processes: number; lastlog: string; quota: unknown } }>('/monitoring'),
    enabled: Boolean(accountId),
    refetchInterval: 60_000,
  });

  const bandwidth = (data.data?.bandwidth ?? []).map((b) => ({ day: new Date(b.day).toLocaleDateString([], { month: 'short', day: 'numeric' }), out: Math.round(b.bytes_out / 1024 / 1024), in: Math.round(b.bytes_in / 1024 / 1024) }));

  return (
    <>
      <PageHeader title="Monitoring" description="Your resource consumption and account activity." />
      <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Disk used" value={formatBytes(data.data?.stats.disk_bytes ?? 0)} icon={<HardDrive className="h-4 w-4" />} />
        <StatCard label="Inodes" value={(data.data?.stats.inodes ?? 0).toLocaleString()} icon={<Activity className="h-4 w-4" />} tone="info" />
        <StatCard label="Processes" value={data.data?.stats.processes ?? 0} icon={<Cpu className="h-4 w-4" />} tone="success" />
        <StatCard label="Quota" value={data.data?.stats.quota ? 'Enforced' : 'Soft'} icon={<HardDrive className="h-4 w-4" />} tone="warning" />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle subtitle="Daily transfer over the last 30 days">Bandwidth</CardTitle></CardHeader>
          <CardBody>
            <div className="h-64">
              {bandwidth.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={bandwidth}>
                    <XAxis dataKey="day" tick={{ fontSize: 9, fill: 'var(--muted)' }} tickLine={false} axisLine={false} />
                    <ChartTooltip contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 11 }} />
                    <Bar dataKey="out" name="Out (MB)" fill="var(--primary)" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="in" name="In (MB)" fill="var(--accent)" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              ) : <div className="flex h-full items-center justify-center text-sm text-muted">No bandwidth samples yet.</div>}
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardHeader><CardTitle subtitle="Live processes owned by your account">Processes</CardTitle></CardHeader>
          <div className="max-h-64 overflow-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="sticky top-0 bg-surface-2"><tr><th className="px-4 py-2">PID</th><th className="px-4 py-2">Name</th><th className="px-4 py-2 text-right">CPU</th><th className="px-4 py-2 text-right">Memory</th></tr></thead>
              <tbody>
                {(data.data?.node_processes ?? []).slice(0, 10).map((p) => (
                  <tr key={p.pid} className="border-t border-border/50"><td className="px-4 py-1.5 font-mono text-muted">{p.pid}</td><td className="px-4 py-1.5">{p.name}</td><td className="px-4 py-1.5 text-right tabular">{p.cpu_percent.toFixed(1)}%</td><td className="px-4 py-1.5 text-right tabular">{formatBytes(p.memory_bytes)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </>
  );
}

function statusLabel(status: string) {
  return status === 'online' ? 'Agent connected' : 'Agent not responding';
}
