import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Database,
  FolderOpen,
  Globe2,
  HardDrive,
  Inbox,
  Mail,
  Plus,
  Server,
  ShieldCheck,
  TriangleAlert,
  Users,
  Zap,
} from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatBytes, formatDate, mbToBytes, pct, relativeTime, statusTone, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Dot, EmptyState, ErrorBlock, PageHeader, ProgressBar, ProgressRing, Skeleton, StatCard } from '../components/ui';
import { StatusBadge } from '../components/data-table';

interface ClientAccount {
  id: string;
  username: string;
  domain: string;
  status: string;
  home_dir: string;
  disk_used_mb: number;
  bandwidth_used_mb: number;
  inodes_used: number;
  package_name: string | null;
  disk_mb: number;
  bandwidth_mb: number;
  max_email: number;
  max_databases: number;
  max_ftp: number;
  max_domains: number;
  max_cron: number;
  cpu_percent: number;
  memory_mb: number;
  max_processes: number;
  node_name: string | null;
  node_status: string | null;
}

interface ClientDashboard {
  account: ClientAccount | null;
  counts: Record<string, number>;
  recent: Array<{ action: string; target_type: string | null; metadata: Record<string, unknown>; created_at: string }>;
  notices: Array<{ id: string; severity: string; title: string; body: string | null; created_at: string }>;
  ssl: Array<{ domain: string; status: string; expires_at: string | null }>;
  domains: Array<{ name: string; type: string; ssl_status: string }>;
  bandwidth: Array<{ day: string; bytes_in: number; bytes_out: number }>;
}

interface AdminNode {
  id: string;
  name: string;
  status: string;
  roles: string[];
  metrics: Record<string, number | string>;
  last_heartbeat_at: string | null;
  version: string | null;
}

interface AdminDashboard {
  totals: Record<string, number>;
  nodes: AdminNode[];
  recent_jobs: Array<{ id: string; type: string; status: string; error: string | null; created_at: string; domain: string | null; username: string | null }>;
  security: Array<{ id: string; type: string; severity: string; ip: string | null; created_at: string }>;
  top_accounts: Array<{ id: string; username: string; domain: string; disk_used_mb: number; disk_mb: number; disk_percent: number; bandwidth_used_mb: number }>;
  service_issues: Array<{ node_id: string; name: string; status: string; last_checked_at: string }>;
  accounts: Array<{ id: string; username: string; domain: string; status: string; package_name: string | null; node_name: string | null; owner_email: string | null; created_at: string }>;
}

interface ResellerDashboard {
  totals: Record<string, number>;
  nodes: AdminNode[];
  recent_jobs: Array<{ id: string; type: string; status: string; error: string | null; created_at: string; domain: string | null; username: string | null }>;
  top_accounts: Array<{ id: string; username: string; domain: string; disk_used_mb: number; disk_mb: number; disk_percent: number }>;
  accounts: Array<{ id: string; username: string; domain: string; status: string; package_name: string | null; node_name: string | null; owner_email: string | null; created_at: string; suspended_at: string | null }>;
}

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return 'Good night';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

function AdminDashboardView({ data, name }: { data: AdminDashboard; name: string }) {
  const navigate = useNavigate();
  const online = data.totals.nodes_online ?? 0;
  const totalNodes = data.totals.nodes ?? 0;
  const issues = data.service_issues ?? [];
  const healthTone: 'success' | 'danger' | 'warning' | 'neutral' =
    totalNodes === 0 ? 'neutral' : online === totalNodes && issues.length === 0 ? 'success' : online === 0 ? 'danger' : 'warning';
  const healthLabel = totalNodes === 0 ? 'No nodes' : issues.length ? 'Degraded' : healthTone === 'success' ? 'Operational' : 'Degraded';
  const firstName = name.trim().split(/\s+/)[0] || 'admin';
  const primaryNode = data.nodes[0];
  const { data: history } = useQuery({
    queryKey: ['node-history', primaryNode?.id],
    queryFn: () => api<{ items: Array<{ captured_at: string; cpu_percent: number; mem_used_bytes: number; net_rx_bytes: number; net_tx_bytes: number }> }>(`/nodes/${primaryNode!.id}/metrics`, { query: { hours: 12 } }),
    enabled: Boolean(primaryNode?.id),
    refetchInterval: 120_000,
  });

  const chartData = useMemo(
    () =>
      (history?.items ?? []).map((p) => ({
        ts: new Date(p.captured_at).getTime(),
        time: new Date(p.captured_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        cpu: Number(p.cpu_percent?.toFixed(1) ?? 0),
      })),
    [history],
  );

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${firstName}.`}
        description="A live view of your fleet, customers and the work BPanel is doing."
        actions={
          <>
            <Button variant="secondary" icon={<Server className="h-4 w-4" />} onClick={() => navigate('/nodes')}>
              Manage fleet
            </Button>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/accounts?create=1')}>
              New account
            </Button>
          </>
        }
      />

      <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Active accounts" value={data.totals.accounts_active ?? 0} sub={`${data.totals.accounts_suspended ?? 0} suspended · ${data.totals.accounts_pending ?? 0} pending`} icon={<Users className="h-4 w-4" />} />
        <StatCard label="Fleet health" value={`${online}/${totalNodes}`} sub={totalNodes === 0 ? 'Add your first node' : issues.length ? `${issues.length} service issue${issues.length === 1 ? '' : 's'}` : healthTone === 'success' ? 'All agents responding' : 'Attention required'} icon={<Server className="h-4 w-4" />} tone={healthTone} />
        <StatCard label="Domains managed" value={data.totals.domains ?? 0} sub={`${data.totals.zones ?? 0} DNS ${Number(data.totals.zones ?? 0) === 1 ? 'zone' : 'zones'}`} icon={<Globe2 className="h-4 w-4" />} tone="info" />
        <StatCard label="Mailboxes" value={data.totals.mailboxes ?? 0} sub={`${data.totals.mail_domains ?? 0} mail ${Number(data.totals.mail_domains ?? 0) === 1 ? 'domain' : 'domains'} · ${data.totals.clients ?? 0} ${Number(data.totals.clients ?? 0) === 1 ? 'customer' : 'customers'}`} icon={<Mail className="h-4 w-4" />} tone="info" />
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[1.65fr_1fr]">
        <Card className="flex flex-col overflow-hidden">
          <CardHeader action={<Badge tone={healthTone} dot>{healthLabel}</Badge>}>
            <CardTitle subtitle="CPU, memory and storage across every node">Fleet</CardTitle>
          </CardHeader>
          <div className="flex-1 divide-y divide-border">
            {data.nodes.map((node) => {
              const cpu = Number(node.metrics.cpu_percent ?? 0);
              const memUsed = Number(node.metrics.mem_used_bytes ?? 0);
              const memTotal = Number(node.metrics.mem_total_bytes ?? 0);
              const diskUsed = Number(node.metrics.disk_used_bytes ?? 0);
              const diskTotal = Number(node.metrics.disk_total_bytes ?? 0);
              return (
                <div key={node.id} className="group flex flex-col gap-3 px-5 py-4 transition hover:bg-surface-2/40 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className={`grid h-9 w-9 place-items-center rounded-xl border ${node.status === 'online' ? 'border-success/20 bg-success-soft text-success' : 'border-warning/25 bg-warning-soft text-warning'}`}>
                      <Server className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Link to="/nodes" className="truncate text-[13px] font-medium hover:text-primary">{node.name}</Link>
                        <StatusBadge status={node.status} />
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-muted">
                        {node.roles.join(' · ')} {node.version ? `· agent ${node.version}` : ''}
                      </p>
                      <p className="truncate text-[10px] text-muted-soft">heartbeat {relativeTime(node.last_heartbeat_at)}</p>
                    </div>
                  </div>
                  <div className="grid w-full grid-cols-3 gap-3 sm:w-[330px]">
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[10px] text-muted"><span>CPU</span><span className="tabular">{cpu.toFixed(0)}%</span></div>
                      <ProgressBar value={cpu} tone={cpu > 85 ? 'danger' : cpu > 65 ? 'warning' : 'primary'} />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[10px] text-muted"><span>Memory</span><span className="tabular">{pct(memUsed, memTotal).toFixed(0)}%</span></div>
                      <ProgressBar value={pct(memUsed, memTotal)} tone={pct(memUsed, memTotal) > 85 ? 'danger' : 'primary'} />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[10px] text-muted"><span>Disk</span><span className="tabular">{pct(diskUsed, diskTotal).toFixed(0)}%</span></div>
                      <ProgressBar value={pct(diskUsed, diskTotal)} tone={pct(diskUsed, diskTotal) > 85 ? 'danger' : 'primary'} />
                    </div>
                  </div>
                </div>
              );
            })}
            {!data.nodes.length && <EmptyState icon={<Server className="h-4 w-4" />} title="No nodes yet" description="Add your first node to start provisioning accounts." action={<Button size="sm" variant="secondary" onClick={() => navigate('/nodes')}>Manage nodes</Button>} />}
          </div>
          {data.nodes.length > 0 && (
            <div className="mt-auto flex items-center justify-between border-t border-border px-5 py-3 text-[11px] text-muted">
              <span>{online}/{totalNodes} agent{totalNodes === 1 ? '' : 's'} online</span>
              <Link to="/nodes" className="inline-flex items-center gap-1 text-muted transition hover:text-foreground">
                Manage nodes <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          )}
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHeader action={<Activity className="h-4 w-4 text-muted" />}>
              <CardTitle subtitle={primaryNode ? `${primaryNode.name} · last 12 hours` : 'No node data'}>CPU load</CardTitle>
            </CardHeader>
            <div className="h-[180px] px-2 pb-2 pt-4">
              {chartData.length > 1 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 4, right: 10, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="var(--border)" strokeDasharray="2 4" vertical={false} />
                    <XAxis dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tick={{ fill: 'var(--muted)', fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={30} tickFormatter={(v) => new Date(Number(v)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} />
                    <YAxis domain={[0, 100]} tick={{ fill: 'var(--muted)', fontSize: 10 }} tickLine={false} axisLine={false} width={34} tickMargin={4} tickFormatter={(v) => `${v}%`} />
                    <ChartTooltip labelFormatter={(v) => new Date(Number(v)).toLocaleString()} contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 11 }} />
                    <Area type="monotone" dataKey="cpu" stroke="var(--primary)" strokeWidth={1.7} fill="var(--primary)" fillOpacity={0.12} isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-full items-center justify-center gap-2 text-xs text-muted">
                  <Skeleton className="h-2 w-2 rounded-full" /> Waiting for metrics…
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>

      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[1.65fr_1fr]">
        <Card className="overflow-hidden">
          <CardHeader action={<Link to="/accounts" className="text-[11px] font-medium text-muted transition hover:text-foreground">All accounts</Link>}>
            <CardTitle subtitle="Highest storage consumption">Top accounts</CardTitle>
          </CardHeader>
          <div className="divide-y divide-border">
            {data.top_accounts.map((a) => (
              <div key={a.id} className="flex items-center gap-3 px-5 py-3">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-surface-2 text-[11px] font-semibold text-muted">{a.username.slice(0, 2).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{a.domain}</p>
                  <p className="truncate text-[11px] text-muted">{a.username} · {formatBytes(mbToBytes(a.disk_used_mb))} of {formatBytes(mbToBytes(a.disk_mb))}</p>
                </div>
                <div className="w-28">
                  <ProgressBar value={a.disk_percent} tone={a.disk_percent > 90 ? 'danger' : a.disk_percent > 75 ? 'warning' : 'primary'} showLabel />
                </div>
              </div>
            ))}
            {!data.top_accounts.length && <EmptyState icon={<Users className="h-4 w-4" />} title="No active accounts yet" description="Create an account to see storage consumption here." action={<Button size="sm" variant="secondary" onClick={() => navigate('/accounts?create=1')}>New account</Button>} />}
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader action={<Link to="/monitoring" className="text-[11px] font-medium text-muted transition hover:text-foreground">Activity</Link>}>
            <CardTitle subtitle="Latest control-plane operations">Recent jobs</CardTitle>
          </CardHeader>
          <div className="divide-y divide-border">
            {data.recent_jobs.slice(0, 6).map((job) => (
              <div key={job.id} className="flex items-start gap-2.5 px-5 py-3">
                <Dot tone={statusTone(job.status)} className="mt-1.5" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12.5px] font-medium">{titleCase(job.type)}</p>
                  <p className="truncate text-[11px] text-muted">{job.domain ?? job.username ?? 'System'} · {relativeTime(job.created_at)}</p>
                </div>
                <Badge tone={statusTone(job.status)}>{titleCase(job.status)}</Badge>
              </div>
            ))}
            {!data.recent_jobs.length && (
              <div className="flex items-center gap-2 px-5 py-4 text-[12.5px] text-muted">
                <Activity className="h-4 w-4 text-muted-soft" /> No jobs have run yet.
                <Link to="/monitoring" className="ml-auto text-[11px] font-medium text-muted transition hover:text-foreground">View activity</Link>
              </div>
            )}
          </div>
        </Card>
      </div>

      <div className="mt-5">
        <Card>
          <CardHeader action={issues.length || data.security.length ? <Link to="/security" className="text-[11px] font-medium text-muted transition hover:text-foreground">Open</Link> : undefined}>
            <CardTitle subtitle="Events that may need a human">Attention</CardTitle>
          </CardHeader>
          <div className="divide-y divide-border">
            {issues.slice(0, 3).map((issue) => (
              <div key={`${issue.node_id}-${issue.name}`} className="flex items-start gap-2.5 px-5 py-3">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <div className="min-w-0">
                  <p className="text-[13px] font-medium">{issue.name} is {issue.status}</p>
                  <p className="text-[11px] text-muted">Service check {relativeTime(issue.last_checked_at)}</p>
                </div>
              </div>
            ))}
            {data.security.slice(0, 2).map((event) => (
              <div key={event.id} className="flex items-start gap-2.5 px-5 py-3">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium">{titleCase(event.type)}</p>
                  <p className="text-[11px] text-muted">{event.ip ?? 'Unknown source'} · {relativeTime(event.created_at)}</p>
                </div>
              </div>
            ))}
            {!issues.length && !data.security.length && (
              <div className="flex items-center gap-2 px-5 py-6 text-[13px] text-muted">
                <CheckCircle2 className="h-4 w-4 text-success" /> Everything looks healthy.
              </div>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}

function ResellerDashboardView({ data, name }: { data: ResellerDashboard; name: string }) {
  const navigate = useNavigate();
  const firstName = name.trim().split(/\s+/)[0] || 'reseller';
  const active = data.totals.accounts_active ?? 0;
  const suspended = data.totals.accounts_suspended ?? 0;
  const nodes = data.nodes ?? [];
  return (
    <>
      <PageHeader
        title={`${greeting()}, ${firstName}.`}
        description={`${active} active ${active === 1 ? 'customer' : 'customers'} across ${nodes.length} ${nodes.length === 1 ? 'node' : 'nodes'} in your reseller scope.`}
        actions={<Button onClick={() => navigate('/accounts?create=1')} icon={<Plus className="h-4 w-4" />}>New customer</Button>}
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Active accounts" value={active} sub={`${suspended} suspended · ${data.totals.accounts_pending ?? 0} pending`} icon={<Users className="h-4 w-4" />} />
        <StatCard label="Domains" value={data.totals.domains ?? 0} sub={`${data.totals.zones ?? 0} DNS ${data.totals.zones === 1 ? 'zone' : 'zones'}`} icon={<Globe2 className="h-4 w-4" />} />
        <StatCard label="Mailboxes" value={data.totals.mailboxes ?? 0} sub="Across customer domains" icon={<Mail className="h-4 w-4" />} />
        <StatCard label="Nodes" value={nodes.length} sub={`${nodes.filter((node) => node.status === 'online').length} online`} icon={<Server className="h-4 w-4" />} tone={nodes.length && nodes.every((node) => node.status === 'online') ? 'success' : 'neutral'} />
      </div>

      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[1.45fr_1fr]">
        <Card className="overflow-hidden">
          <CardHeader action={<Link to="/accounts" className="text-[11px] font-medium text-muted transition hover:text-foreground">All customers</Link>}>
            <CardTitle subtitle="Accounts in your reseller scope">Customers</CardTitle>
          </CardHeader>
          <div className="divide-y divide-border">
            {data.accounts.slice(0, 8).map((account) => (
              <div key={account.id} className="flex items-center gap-3 px-5 py-3">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-[11px] font-semibold text-muted">{account.username.slice(0, 2).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{account.domain}</p>
                  <p className="truncate text-[11px] text-muted">{account.owner_email ?? account.username} · {account.package_name ?? 'Custom plan'} · {account.node_name ?? 'Unassigned'}</p>
                </div>
                <StatusBadge status={account.status} />
              </div>
            ))}
            {!data.accounts.length && <EmptyState icon={<Users className="h-4 w-4" />} title="No customers yet" description="Accounts you create will appear here." action={<Button size="sm" variant="secondary" onClick={() => navigate('/accounts?create=1')}>New customer</Button>} />}
          </div>
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHeader action={<Link to="/monitoring" className="text-[11px] font-medium text-muted transition hover:text-foreground">Monitor</Link>}>
              <CardTitle subtitle="Nodes in your scope">Infrastructure</CardTitle>
            </CardHeader>
            <div className="divide-y divide-border">
              {nodes.slice(0, 4).map((node) => (
                <div key={node.id} className="flex items-center gap-3 px-5 py-3">
                  <Dot tone={statusTone(node.status)} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-medium">{node.name}</p>
                    <p className="truncate text-[11px] text-muted">{node.roles.join(', ') || 'No roles assigned'}</p>
                  </div>
                  <StatusBadge status={node.status} />
                </div>
              ))}
              {!nodes.length && <div className="px-5 py-4 text-[12.5px] text-muted">No nodes are assigned to your scope yet.</div>}
            </div>
          </Card>

          <Card>
            <CardHeader action={<Link to="/monitoring" className="text-[11px] font-medium text-muted transition hover:text-foreground">View activity</Link>}>
              <CardTitle subtitle="Recent customer operations">Jobs</CardTitle>
            </CardHeader>
            <div className="divide-y divide-border">
              {data.recent_jobs.slice(0, 5).map((job) => (
                <div key={job.id} className="flex items-center gap-2.5 px-5 py-3">
                  <Dot tone={statusTone(job.status)} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-medium">{titleCase(job.type)}</p>
                    <p className="truncate text-[11px] text-muted">{job.domain ?? job.username ?? 'System'} · {relativeTime(job.created_at)}</p>
                  </div>
                  <StatusBadge status={job.status} />
                </div>
              ))}
              {!data.recent_jobs.length && <div className="px-5 py-4 text-[12.5px] text-muted">No jobs have run in your scope yet.</div>}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

function ClientDashboardView({ data, name }: { data: ClientDashboard; name: string }) {
  const navigate = useNavigate();
  const account = data.account;
  if (!account) {
    return (
      <>
        <PageHeader title={`${greeting()}, ${name}.`} description="Your hosting account is being prepared." />
        <Card className="p-10 text-center">
          <Inbox className="mx-auto mb-3 h-8 w-8 text-muted" />
          <p className="text-sm font-medium">No hosting account is linked to your login yet.</p>
          <p className="mt-1 text-[13px] text-muted">Please contact your hosting provider to have an account created.</p>
        </Card>
      </>
    );
  }

  const diskPct = pct(account.disk_used_mb, account.disk_mb);
  const bwPct = pct(account.bandwidth_used_mb, account.bandwidth_mb);
  const counts = data.counts;
  const sslSoon = data.ssl.filter((s) => s.expires_at && new Date(s.expires_at).getTime() - Date.now() < 30 * 86400_000);

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${name.split(' ')[0]}.`}
        description={`${formatDate(new Date().toISOString(), false)} · Here is how your hosting is doing today.`}
        actions={
          <>
            <Button variant="secondary" icon={<FolderOpen className="h-4 w-4" />} onClick={() => navigate('/files')}>
              File manager
            </Button>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/mail')}>
              Create mailbox
            </Button>
          </>
        }
      />

      <div className="mb-5 overflow-hidden rounded-xl border border-border bg-surface">
        <div className="relative p-6 lg:p-7">
          <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0">
              <div className="mb-2 flex items-center gap-2">
                <Badge tone={statusTone(account.status)} dot>{titleCase(account.status)}</Badge>
                <span className="text-[11px] text-muted">on {account.node_name ?? 'node'}</span>
              </div>
              <h2 className="truncate text-[28px] font-semibold tracking-[-0.035em]">{account.domain}</h2>
              <p className="mt-1 text-[12px] text-muted">
                {account.package_name ?? 'Custom plan'} · {account.home_dir} · <span className="font-mono">{account.username}</span>
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link to="/files" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 text-[12px] font-medium text-foreground transition hover:bg-surface-3">
                  <FolderOpen className="h-3.5 w-3.5" /> Files
                </Link>
                <Link to="/domains" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 text-[12px] font-medium text-foreground transition hover:bg-surface-3">
                  <Globe2 className="h-3.5 w-3.5" /> Domains
                </Link>
                <Link to="/security" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 text-[12px] font-medium text-foreground transition hover:bg-surface-3">
                  <ShieldCheck className="h-3.5 w-3.5" /> Security
                </Link>
              </div>
            </div>
            <div className="flex gap-5 sm:gap-7">
              <div className="text-center">
                <ProgressRing value={diskPct} size={96} label={`${diskPct.toFixed(0)}%`} sublabel="disk" />
                <p className="mt-1 text-[10px] text-muted">{formatBytes(mbToBytes(account.disk_used_mb))} / {formatBytes(mbToBytes(account.disk_mb))}</p>
              </div>
              <div className="text-center">
                <ProgressRing value={bwPct} size={96} label={`${bwPct.toFixed(0)}%`} sublabel="bandwidth" />
                <p className="mt-1 text-[10px] text-muted">{formatBytes(mbToBytes(account.bandwidth_used_mb))} / {formatBytes(mbToBytes(account.bandwidth_mb))}</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Domains" value={counts.domains ?? 0} sub={`Limit ${account.max_domains}`} icon={<Globe2 className="h-4 w-4" />} />
        <StatCard label="Mailboxes" value={counts.emails ?? 0} sub={`Limit ${account.max_email}`} icon={<Mail className="h-4 w-4" />} tone="info" />
        <StatCard label="Databases" value={counts.databases ?? 0} sub={`Limit ${account.max_databases}`} icon={<Database className="h-4 w-4" />} tone="warning" />
        <StatCard label="SSL certificates" value={data.ssl.length} sub={sslSoon.length ? `${sslSoon.length} expiring soon` : 'All certificates healthy'} icon={<ShieldCheck className="h-4 w-4" />} tone={sslSoon.length ? 'warning' : 'success'} />
      </div>

      <div className="grid gap-5 xl:grid-cols-[1.45fr_1fr]">
        <Card>
          <CardHeader action={<Link to="/monitoring" className="text-[11px] font-medium text-muted transition hover:text-foreground">Details</Link>}>
            <CardTitle subtitle="Your plan limits and current consumption">Resource usage</CardTitle>
          </CardHeader>
          <CardBody className="space-y-4">
            {[
              { label: 'Disk storage', used: mbToBytes(account.disk_used_mb), total: mbToBytes(account.disk_mb), value: diskPct, format: 'bytes' as const },
              { label: 'Monthly bandwidth', used: mbToBytes(account.bandwidth_used_mb), total: mbToBytes(account.bandwidth_mb), value: bwPct, format: 'bytes' as const },
              { label: 'Inodes', used: account.inodes_used, total: 100000, value: pct(account.inodes_used, 100000), format: 'number' as const },
            ].map((row) => (
              <div key={row.label}>
                <div className="mb-1.5 flex items-center justify-between text-[12px]">
                  <span className="text-muted">{row.label}</span>
                  <span className="tabular font-medium">
                    {row.format === 'bytes' ? formatBytes(row.used) : row.used.toLocaleString()}
                    <span className="text-muted-soft"> / {row.format === 'bytes' ? formatBytes(row.total) : row.total.toLocaleString()}</span>
                  </span>
                </div>
                <ProgressBar value={row.value} tone={row.value > 90 ? 'danger' : row.value > 75 ? 'warning' : 'primary'} />
              </div>
            ))}
            <div className="grid grid-cols-3 gap-3 border-t border-border pt-4">
              <div>
                <p className="text-[10px] uppercase tracking-[0.08em] text-muted">CPU limit</p>
                <p className="mt-1 text-sm font-medium">{account.cpu_percent}%</p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-[0.08em] text-muted">Memory</p>
                <p className="mt-1 text-sm font-medium">{account.memory_mb} MB</p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-[0.08em] text-muted">Processes</p>
                <p className="mt-1 text-sm font-medium">{account.max_processes}</p>
              </div>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader action={<Link to="/domains" className="text-[11px] font-medium text-muted transition hover:text-foreground">Manage</Link>}>
            <CardTitle subtitle="Domains on this account">Websites</CardTitle>
          </CardHeader>
          <div className="divide-y divide-border">
            {data.domains.slice(0, 5).map((d) => (
              <div key={d.name} className="flex items-center gap-3 px-5 py-3">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-surface-2">
                  <Globe2 className="h-3.5 w-3.5 text-muted" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{d.name}</p>
                  <p className="text-[11px] capitalize text-muted">{d.type}</p>
                </div>
                <Badge tone={d.ssl_status === 'active' ? 'success' : d.ssl_status === 'failed' ? 'danger' : 'neutral'}>
                  {d.ssl_status === 'active' ? 'HTTPS' : titleCase(d.ssl_status || 'no ssl')}
                </Badge>
              </div>
            ))}
            {!data.domains.length && <div className="px-5 py-8 text-center text-sm text-muted">No domains yet.</div>}
          </div>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle subtitle="What changed recently">Activity</CardTitle>
          </CardHeader>
          <div className="px-5 py-3">
            {data.recent.length ? (
              <ol className="relative space-y-3.5 border-l border-border pl-4">
                {data.recent.slice(0, 6).map((r, i) => (
                  <li key={`${r.created_at}-${i}`} className="relative">
                    <span className="absolute -left-[21px] top-1 h-2 w-2 rounded-full border border-background bg-primary" />
                    <p className="text-[12.5px] font-medium">{titleCase(r.action.replace(/\./g, ' '))}</p>
                    <p className="text-[11px] text-muted">{relativeTime(r.created_at)}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="py-6 text-center text-sm text-muted">No activity yet.</p>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader action={<Badge tone="primary">Quick actions</Badge>}>
            <CardTitle subtitle="Common hosting tasks">Shortcuts</CardTitle>
          </CardHeader>
          <div className="grid grid-cols-2 gap-2 p-4 sm:grid-cols-3">
            {[
              { label: 'Upload files', to: '/files', icon: FolderOpen },
              { label: 'New mailbox', to: '/mail', icon: Mail },
              { label: 'New database', to: '/databases', icon: Database },
              { label: 'DNS records', to: '/dns', icon: Globe2 },
              { label: 'SSL / TLS', to: '/ssl', icon: ShieldCheck },
              { label: 'Backups', to: '/backups', icon: HardDrive },
            ].map((a) => (
              <Link key={a.to} to={a.to} className="flex flex-col gap-2 rounded-xl border border-border bg-surface-2/40 p-3 text-[12px] font-medium transition hover:border-primary/30 hover:bg-primary-soft/50">
                <a.icon className="h-4 w-4 text-primary" />
                {a.label}
              </Link>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}

export function DashboardPage() {
  const { session } = useAuth();
  const displayName = session?.user.full_name ?? session?.user.username ?? 'admin';
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api<ClientDashboard & AdminDashboard>('/dashboard'),
    refetchInterval: 60_000,
  });

  if (isLoading) {
    return (
      <>
        <PageHeader title="Dashboard" description="Loading your hosting overview…" />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-[120px] rounded-xl" />
          ))}
        </div>
        <Skeleton className="mt-5 h-[340px] rounded-xl" />
      </>
    );
  }

  if (error || !data) {
    return (
      <>
        <PageHeader title="Dashboard" description="The hosting overview could not be loaded." />
        <Card>
          <ErrorBlock message="The dashboard could not be loaded. Check the API connection and try again." onRetry={() => void refetch()} />
        </Card>
      </>
    );
  }

  if (session?.user.role === 'client') {
    return <ClientDashboardView data={data} name={displayName} />;
  }
  if (session?.user.role === 'reseller') {
    return <ResellerDashboardView data={data as unknown as ResellerDashboard} name={displayName} />;
  }
  return <AdminDashboardView data={data} name={displayName} />;
}
