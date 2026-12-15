import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Activity,
  Check,
  Cpu,
  Database,
  Globe2,
  HardDrive,
  Mail,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Server,
  ServerCog,
  ShieldCheck,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip as ChartTooltip } from 'recharts';
import { api, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatBytes, pct, relativeTime, statusTone, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, CodeSurface, ConfirmDialog, CopyButton, EmptyState, Field, Input, Modal, PageHeader, PageTabs, ProgressBar, Select, Skeleton, Switch, Textarea } from '../components/ui';
import { StatusBadge } from '../components/data-table';

interface NodeRow {
  id: string;
  name: string;
  hostname: string;
  address: string;
  agent_port: number;
  scheme: string;
  status: string;
  roles: string[];
  capabilities: Record<string, unknown>;
  version: string | null;
  os: string | null;
  is_default: boolean;
  max_accounts: number;
  last_heartbeat_at: string | null;
  metrics: Record<string, number | string>;
  notes: string | null;
  account_count: number;
}

interface CreatedNode extends NodeRow { secret: string; install: string }

const ROLE_ICONS: Record<string, typeof Globe2> = { web: Globe2, mail: Mail, dns: Wifi, db: Database, backup: HardDrive };

export function NodesPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [created, setCreated] = useState<CreatedNode | null>(null);
  const [detail, setDetail] = useState<NodeRow | null>(null);
  const [deleting, setDeleting] = useState<NodeRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState<string | null>(null);
  const [pmaBusy, setPmaBusy] = useState<string | null>(null);

  const nodes = useQuery({ queryKey: ['nodes'], queryFn: () => api<{ items: NodeRow[] }>('/nodes'), refetchInterval: 30_000 });

  if (session?.user.role !== 'admin') {
    return <Card className="p-10 text-center text-sm text-muted">Only administrators can manage nodes.</Card>;
  }

  const probe = async (node: NodeRow) => {
    setProbing(node.id);
    try {
      const res = await api<{ ok: boolean; error?: string; health?: { hostname: string } }>(`/nodes/${node.id}/probe`, { method: 'POST' });
      if (res.ok) toast.success(`${node.name} is online`, { description: res.health?.hostname });
      else toast.error(`${node.name} is unreachable`, { description: res.error });
      await queryClient.invalidateQueries({ queryKey: ['nodes'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setProbing(null);
    }
  };

  // Admin action: install phpMyAdmin on a node. The agent owns the system
  // changes; the panel only triggers them and reports the resulting URL.
  const enablePma = async (node: NodeRow) => {
    setPmaBusy(node.id);
    try {
      const res = await api<{ enabled?: boolean; url?: string; warning?: string }>(`/nodes/${node.id}/pma`, { method: 'POST' });
      if (res.url) {
        toast.success('phpMyAdmin is ready', { description: res.url });
      } else {
        toast.warning('phpMyAdmin installed without a public hostname', { description: res.warning ?? 'Set the panel domain on the node, then re-run.' });
      }
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setPmaBusy(null);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/nodes/${deleting.id}`, { method: 'DELETE' });
      toast.success('Node removed');
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['nodes'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const reboot = async (node: NodeRow) => {
    if (!window.confirm(`Reboot ${node.name}? All sites on this node will be briefly unavailable.`)) return;
    try {
      await api(`/nodes/${node.id}/reboot`, { method: 'POST' });
      toast.success(`Reboot requested for ${node.name}`);
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  return (
    <>
      <PageHeader
        title="Fleet"
        description="Every node runs a signed Rust agent. The control plane never shells into a server directly."
        actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>Add node</Button>}
      />

      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        {nodes.data?.items.map((node) => {
          const cpu = Number(node.metrics.cpu_percent ?? 0);
          const memUsed = Number(node.metrics.mem_used_bytes ?? 0);
          const memTotal = Number(node.metrics.mem_total_bytes ?? 0);
          const diskUsed = Number(node.metrics.disk_used_bytes ?? 0);
          const diskTotal = Number(node.metrics.disk_total_bytes ?? 0);
          return (
            <Card key={node.id} className="group overflow-hidden transition-colors hover:border-border-strong">
              <CardBody>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className={`grid h-10 w-10 place-items-center rounded-xl border ${node.status === 'online' ? 'border-success/20 bg-success-soft text-success' : node.status === 'degraded' ? 'border-warning/25 bg-warning-soft text-warning' : 'border-border bg-surface-2 text-muted'}`}>
                      <Server className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-[15px] font-semibold">{node.name}</h3>
                        {node.is_default && <Badge tone="primary">default</Badge>}
                      </div>
                      <p className="truncate text-[11px] text-muted">{node.address}:{node.agent_port} · {node.hostname}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <StatusBadge status={node.status} />
                    <Button variant="ghost" size="icon-sm" onClick={() => setDetail(node)}><MoreHorizontal className="h-4 w-4" /></Button>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-1.5">
                  {node.roles.map((role) => {
                    const Icon = ROLE_ICONS[role] ?? ServerCog;
                    return <Badge key={role} tone="neutral"><Icon className="h-3 w-3" /> {role}</Badge>;
                  })}
                  <Badge tone="neutral">{node.account_count}/{node.max_accounts} accounts</Badge>
                </div>

                <div className="mt-5 grid grid-cols-3 gap-3">
                  <Metric label="CPU" value={cpu} display={`${cpu.toFixed(0)}%`} />
                  <Metric label="Memory" value={pct(memUsed, memTotal)} display={`${formatBytes(memUsed)} / ${formatBytes(memTotal)}`} />
                  <Metric label="Disk" value={pct(diskUsed, diskTotal)} display={`${formatBytes(diskUsed)} / ${formatBytes(diskTotal)}`} />
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-[11px] text-muted">
                  <span>Heartbeat {relativeTime(node.last_heartbeat_at)}</span>
                  <span>Agent {node.version ?? '—'}</span>
                </div>

                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="secondary" className="flex-1" loading={probing === node.id} onClick={() => void probe(node)} icon={<RefreshCw className="h-3.5 w-3.5" />}>Probe</Button>
                  <Button size="sm" variant="secondary" className="flex-1" loading={pmaBusy === node.id} onClick={() => void enablePma(node)} icon={<Database className="h-3.5 w-3.5" />}>phpMyAdmin</Button>
                  <Button size="sm" variant="secondary" className="flex-1" onClick={() => setDetail(node)}>Manage</Button>
                </div>
              </CardBody>
            </Card>
          );
        })}
        {nodes.isLoading && Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-[280px] rounded-2xl" />)}
        {!nodes.isLoading && !nodes.data?.items.length && (
          <Card className="col-span-full">
            <EmptyState icon={<Server className="h-4 w-4" />} title="No nodes connected" description="Install the agent on a server and add it to your fleet." />
          </Card>
        )}
      </div>

      <AddNodeModal open={createOpen} onOpenChange={setCreateOpen} onCreated={(node) => { setCreated(node); setCreateOpen(false); void queryClient.invalidateQueries({ queryKey: ['nodes'] }); }} />

      <Modal open={Boolean(created)} onOpenChange={(v) => !v && setCreated(null)} title="Node created" description="Install the agent on the server using the configuration below." size="lg" footer={<Button onClick={() => setCreated(null)}>Done</Button>}>
        {created && (
          <div className="space-y-4">
            <div className="rounded-xl border border-warning/25 bg-warning-soft px-3.5 py-3 text-[12px] text-warning">
              The secret is shown once. Store the configuration securely on the node.
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Agent secret</p>
                <CopyButton value={created.secret} />
              </div>
              <code className="block break-all rounded-lg border border-border bg-surface-2 px-3 py-2 font-mono text-[11px]">{created.secret}</code>
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Install command</p>
                <CopyButton value={created.install} label="Copy install" />
              </div>
              <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-surface-2 p-3 font-mono text-[10.5px] leading-relaxed">{created.install}</pre>
            </div>
          </div>
        )}
      </Modal>

      <NodeDetail node={detail} onClose={() => setDetail(null)} onDelete={(n) => { setDetail(null); setDeleting(n); }} onReboot={reboot} />
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title={`Remove ${deleting?.name}?`} description="Nodes with active accounts cannot be removed. This does not uninstall the agent." confirmLabel="Remove node" loading={busy} onConfirm={remove} />
    </>
  );
}

function Metric({ label, value, display }: { label: string; value: number; display: string }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[10px] text-muted"><span>{label}</span><span className="tabular">{value.toFixed(0)}%</span></div>
      <ProgressBar value={value} tone={value > 90 ? 'danger' : value > 75 ? 'warning' : 'primary'} />
      <p className="mt-1 truncate text-[9px] text-muted-soft">{display}</p>
    </div>
  );
}

function AddNodeModal({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; onCreated: (n: CreatedNode) => void }) {
  const [form, setForm] = useState({ name: '', hostname: '', address: '', agent_port: 8443, scheme: 'http', roles: ['web', 'mail', 'dns', 'db'], is_default: false, max_accounts: 500, notes: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleRole = (role: string) => setForm((f) => ({ ...f, roles: f.roles.includes(role) ? f.roles.filter((r) => r !== role) : [...f.roles, role] }));

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const node = await api<CreatedNode>('/nodes', { json: form });
      onCreated(node);
      setForm({ name: '', hostname: '', address: '', agent_port: 8443, scheme: 'http', roles: ['web', 'mail', 'dns', 'db'], is_default: false, max_accounts: 500, notes: '' });
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Add node" description="Register a server and get its agent configuration." size="lg" footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.name || !form.address} icon={<Check className="h-4 w-4" />}>Create node</Button></>}>
      <div className="space-y-4">
        {error && <div className="rounded-xl border border-danger/25 bg-danger-soft px-3 py-2.5 text-[12px] text-danger">{error}</div>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Node name" hint="Lowercase identifier, e.g. web-01." required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} placeholder="web-01" /></Field>
          <Field label="Hostname (FQDN)"><Input value={form.hostname} onChange={(e) => setForm({ ...form, hostname: e.target.value })} placeholder="web-01.example.com" /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Address" hint="Private IP or DNS name." required className="sm:col-span-2"><Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="10.0.0.12" /></Field>
          <Field label="Agent port"><Input type="number" value={form.agent_port} onChange={(e) => setForm({ ...form, agent_port: Number(e.target.value) })} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Transport">
            <Select value={form.scheme} onChange={(e) => setForm({ ...form, scheme: e.target.value })}>
              <option value="http">HTTP (private network)</option>
              <option value="https">HTTPS (TLS terminator)</option>
            </Select>
          </Field>
          <Field label="Max accounts"><Input type="number" value={form.max_accounts} onChange={(e) => setForm({ ...form, max_accounts: Number(e.target.value) })} /></Field>
        </div>
        <Field label="Roles">
          <div className="flex flex-wrap gap-2">
            {['web', 'mail', 'dns', 'db', 'backup'].map((role) => (
              <button key={role} type="button" onClick={() => toggleRole(role)} className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12px] capitalize transition ${form.roles.includes(role) ? 'border-primary/30 bg-primary-soft text-primary' : 'border-border bg-surface-2 text-muted hover:text-foreground'}`}>
                {form.roles.includes(role) && <Check className="h-3 w-3" />}{role}
              </button>
            ))}
          </div>
        </Field>
        <div className="flex items-center gap-6">
          <Switch checked={form.is_default} onCheckedChange={(v) => setForm({ ...form, is_default: v })} label="Use as default node" />
        </div>
        <Field label="Notes"><Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Optional location, provider, maintenance window…" /></Field>
      </div>
    </Modal>
  );
}

function NodeDetail({ node, onClose, onDelete, onReboot }: { node: NodeRow | null; onClose: () => void; onDelete: (n: NodeRow) => void; onReboot: (n: NodeRow) => void }) {
  const [tab, setTab] = useState<'overview' | 'services' | 'processes' | 'logs'>('overview');
  const queryClient = useQueryClient();
  const [logSource, setLogSource] = useState('openlitespeed');
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const history = useQuery({
    queryKey: ['node-metrics', node?.id],
    queryFn: () => api<{ items: Array<{ captured_at: string; cpu_percent: number }> }>(`/nodes/${node!.id}/metrics`, { query: { hours: 24 } }),
    enabled: Boolean(node) && tab === 'overview',
  });

  const services = useQuery({
    queryKey: ['node-services', node?.id],
    queryFn: () => api<{ items: Array<{ name: string; display_name: string; status: string; enabled: boolean; present: boolean }> }>(`/nodes/${node!.id}/services`),
    enabled: Boolean(node) && tab === 'services',
  });

  const processes = useQuery({
    queryKey: ['node-processes', node?.id],
    queryFn: () => api<{ items: Array<{ pid: number; name: string; user: string; cpu_percent: number; memory_bytes: number; command: string }> }>(`/nodes/${node!.id}/processes`),
    enabled: Boolean(node) && tab === 'processes',
    refetchInterval: 15_000,
  });

  const logs = useQuery({
    queryKey: ['node-logs', node?.id, logSource],
    queryFn: () => api<{ source: string; lines: string }>(`/nodes/${node!.id}/logs`, {
      query: logSource === 'openlitespeed' || logSource === 'openlitespeed-access'
        ? { file: logSource === 'openlitespeed' ? '/usr/local/lsws/logs/error.log' : '/usr/local/lsws/logs/access.log', lines: 250 }
        : { unit: logSource, lines: 250 },
    }),
    enabled: Boolean(node) && tab === 'logs',
  });

  useEffect(() => {
    if (!node) setTab('overview');
  }, [node]);

  const serviceAction = async (service: string, action: string) => {
    setActionBusy(`${service}:${action}`);
    try {
      await api(`/nodes/${node!.id}/services/action`, { method: 'POST', json: { service, action } });
      toast.success(`${service}: ${action} requested`);
      await queryClient.invalidateQueries({ queryKey: ['node-services', node!.id] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const chart = useMemo(() => (history.data?.items ?? []).map((p) => ({ time: new Date(p.captured_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), cpu: p.cpu_percent })), [history.data]);

  if (!node) return null;
  const nodePhpVersions = Array.isArray(node.capabilities.php_versions)
    ? node.capabilities.php_versions.filter((value): value is string => typeof value === 'string')
    : [];
  const cpu = Number(node.metrics.cpu_percent ?? 0);
  const memUsed = Number(node.metrics.mem_used_bytes ?? 0);
  const memTotal = Number(node.metrics.mem_total_bytes ?? 0);
  const diskUsed = Number(node.metrics.disk_used_bytes ?? 0);
  const diskTotal = Number(node.metrics.disk_total_bytes ?? 0);

  return (
    <Modal open={Boolean(node)} onOpenChange={(v) => !v && onClose()} title={<span className="flex items-center gap-2">{node.name}<StatusBadge status={node.status} /></span>} description={`${node.address}:${node.agent_port} · ${node.os ?? 'Linux'} · agent ${node.version ?? 'unknown'}`} size="xl" footer={<><Button variant="ghost" onClick={onClose}>Close</Button><Button variant="secondary" onClick={() => onReboot(node)}>Reboot node</Button><Button variant="danger" onClick={() => onDelete(node)}><Trash2 className="h-4 w-4" /> Remove</Button></>}>
      <PageTabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'overview', label: 'Overview' },
          { value: 'services', label: 'Services' },
          { value: 'processes', label: 'Processes' },
          { value: 'logs', label: 'Logs' },
        ]}
      />

      {tab === 'overview' && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-border bg-surface-2/40 p-4"><p className="text-[10px] uppercase tracking-wide text-muted">CPU</p><p className="mt-1 text-2xl font-semibold">{cpu.toFixed(0)}%</p><ProgressBar value={cpu} className="mt-2" /></div>
            <div className="rounded-xl border border-border bg-surface-2/40 p-4"><p className="text-[10px] uppercase tracking-wide text-muted">Memory</p><p className="mt-1 text-2xl font-semibold">{formatBytes(memUsed)}</p><p className="text-[10px] text-muted">of {formatBytes(memTotal)}</p><ProgressBar value={pct(memUsed, memTotal)} className="mt-2" /></div>
            <div className="rounded-xl border border-border bg-surface-2/40 p-4"><p className="text-[10px] uppercase tracking-wide text-muted">Disk</p><p className="mt-1 text-2xl font-semibold">{formatBytes(diskUsed)}</p><p className="text-[10px] text-muted">of {formatBytes(diskTotal)}</p><ProgressBar value={pct(diskUsed, diskTotal)} className="mt-2" /></div>
          </div>
          <div className="h-52 rounded-xl border border-border bg-surface-2/30 p-3">
            {chart.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chart}>
                  <defs><linearGradient id="nodeCpu" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--primary)" stopOpacity={0.35} /><stop offset="100%" stopColor="var(--primary)" stopOpacity={0} /></linearGradient></defs>
                  <ChartTooltip contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 11 }} />
                  <Area type="monotone" dataKey="cpu" stroke="var(--primary)" strokeWidth={1.6} fill="url(#nodeCpu)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            ) : <div className="flex h-full items-center justify-center text-xs text-muted">Metrics will appear after the next poll.</div>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-border p-4">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted">Capabilities</p>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(node.capabilities ?? {}).slice(0, 20).map(([k, v]) => (
                  <Badge key={k} tone={v ? 'success' : 'neutral'}>{k}{Array.isArray(v) ? `: ${v.join(', ')}` : ''}</Badge>
                ))}
                {!Object.keys(node.capabilities ?? {}).length && <span className="text-xs text-muted">Probe the node to discover capabilities.</span>}
              </div>
            </div>
            <div className="rounded-xl border border-border p-4 text-[12px]">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted">Details</p>
              <div className="space-y-1.5 text-muted">
                <p>Hostname: <span className="text-foreground">{node.hostname}</span></p>
                <p>Roles: <span className="text-foreground">{node.roles.join(', ')}</span></p>
                <p>Accounts: <span className="text-foreground">{node.account_count} / {node.max_accounts}</span></p>
                <p>Heartbeat: <span className="text-foreground">{relativeTime(node.last_heartbeat_at)}</span></p>
                {node.notes && <p>Notes: <span className="text-foreground">{node.notes}</span></p>}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'services' && (
        <div className="divide-y divide-border rounded-xl border border-border">
          {services.isLoading && <div className="p-4 text-xs text-muted">Loading services…</div>}
          {services.data?.items.map((s) => (
            <div key={s.name} className="flex items-center gap-3 px-4 py-2.5">
              <span className={`h-2 w-2 rounded-full ${s.status === 'active' ? 'bg-success' : s.status === 'inactive' ? 'bg-muted' : 'bg-danger'}`} />
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] font-medium">{s.display_name}</p>
                <p className="text-[10px] text-muted">{s.name} · {s.status}{s.enabled ? ' · enabled' : ''}</p>
              </div>
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" loading={actionBusy === `${s.name}:restart`} onClick={() => void serviceAction(s.name, 'restart')}>Restart</Button>
                <Button size="sm" variant="ghost" loading={actionBusy === `${s.name}:reload`} onClick={() => void serviceAction(s.name, 'reload')}>Reload</Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'processes' && (
        <div className="max-h-[420px] overflow-auto rounded-xl border border-border">
          <table className="w-full text-left text-[11.5px]">
            <thead className="sticky top-0 bg-surface-2"><tr><th className="px-3 py-2">PID</th><th className="px-3 py-2">Process</th><th className="px-3 py-2">User</th><th className="px-3 py-2 text-right">CPU</th><th className="px-3 py-2 text-right">Memory</th></tr></thead>
            <tbody>
              {processes.data?.items.map((p) => (
                <tr key={p.pid} className="border-t border-border/60">
                  <td className="px-3 py-1.5 font-mono text-muted">{p.pid}</td>
                  <td className="max-w-[240px] truncate px-3 py-1.5">{p.name}</td>
                  <td className="px-3 py-1.5 text-muted">{p.user}</td>
                  <td className="px-3 py-1.5 text-right tabular">{p.cpu_percent.toFixed(1)}%</td>
                  <td className="px-3 py-1.5 text-right tabular">{formatBytes(p.memory_bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'logs' && (
        <div className="space-y-3">
          <div className="flex gap-2">
            <Select value={logSource} onChange={(e) => setLogSource(e.target.value)} size="sm" className="w-64">
              <option value="openlitespeed">OpenLiteSpeed error</option>
              <option value="openlitespeed-access">OpenLiteSpeed access</option>
              <option value="nginx">nginx (legacy)</option>
              {nodePhpVersions.map((v) => <option key={v} value={`php${v}-fpm`}>PHP {v} FPM</option>)}
              <option value="postfix">postfix</option>
              <option value="dovecot">dovecot</option>
              <option value="named">named</option>
              <option value="postgresql">postgresql</option>
            </Select>
            <Button size="sm" variant="secondary" onClick={() => void logs.refetch()} icon={<RefreshCw className="h-3.5 w-3.5" />}>Refresh</Button>
          </div>
          <CodeSurface className="max-h-[420px] text-[10.5px]">{logs.isLoading ? 'Loading…' : logs.data?.lines || 'No log lines.'}</CodeSurface>
        </div>
      )}
    </Modal>
  );
}
