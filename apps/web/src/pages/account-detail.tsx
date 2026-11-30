import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  CircleDashed,
  Database,
  Globe2,
  HardDrive,
  KeyRound,
  Mail,
  MoreHorizontal,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Server,
  ShieldCheck,
  SquareArrowOutUpRight,
  Trash2,
  UserCog,
  XCircle,
} from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatBytes, formatDate, mbToBytes, pct, relativeTime, statusTone, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, ConfirmDialog, Field, KeyValue, Menu, MenuItem, MenuSeparator, Modal, PageHeader, ProgressBar, Select, Skeleton } from '../components/ui';

interface AccountDetail {
  id: string;
  username: string;
  domain: string;
  status: string;
  home_dir: string;
  ip: string | null;
  php_version: string | null;
  node_id: string;
  node_name: string | null;
  node_status: string | null;
  node_address: string | null;
  package_id: string | null;
  package_name: string | null;
  disk_used_mb: number | string;
  disk_limit_mb: number | string | null;
  bandwidth_used_mb: number | string;
  bandwidth_limit_mb: number | string | null;
  inodes_used: number | string;
  cpu_percent: number;
  memory_mb: number;
  max_processes: number;
  owner_email: string | null;
  owner_name: string | null;
  suspend_reason: string | null;
  suspended_at: string | null;
  created_at: string;
  provisioned_at: string | null;
  provision_steps: Array<{ step: string; status: string; detail?: string }>;
  domains: Array<{ id: string; name: string; type: string; ssl_status: string; docroot: string }>;
  counts: { emails: number; databases: number; ftp: number; cron: number };
  ssl: Array<{ domain: string; status: string; expires_at: string | null }>;
  system_password_set: boolean;
  owner_account_id?: string;
}

interface PackageRow { id: string; name: string; disk_mb: number }

export function AccountDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'overview' | 'domains' | 'services' | 'activity'>('overview');
  const [confirm, setConfirm] = useState<'suspend' | 'unsuspend' | 'terminate' | null>(null);
  const [packageOpen, setPackageOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const detail = useQuery({
    queryKey: ['account', id],
    queryFn: () => api<AccountDetail>(`/accounts/${id}`),
    enabled: Boolean(id),
  });

  const packages = useQuery({ queryKey: ['packages'], queryFn: () => api<{ items: PackageRow[] }>('/packages') });

  const act = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      if (confirm === 'terminate') await api(`/accounts/${id}/terminate`, { method: 'POST' });
      else await api(`/accounts/${id}/${confirm}`, { method: 'POST', json: {} });
      toast.success(confirm === 'terminate' ? 'Account terminated' : confirm === 'suspend' ? 'Account suspended' : 'Account unsuspended');
      setConfirm(null);
      if (confirm === 'terminate') navigate('/accounts');
      else await queryClient.invalidateQueries({ queryKey: ['account', id] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const loginAs = async () => {
    try {
      await api(`/accounts/${id}/login-as`, { method: 'POST' });
      window.location.href = '/dashboard';
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const reprovision = async () => {
    try {
      const res = await api<{ steps: Array<{ step: string; status: string }> }>(`/accounts/${id}/reprovision`, { method: 'POST' });
      toast.success(`Provisioning finished: ${res.steps.filter((s) => s.status === 'ok').length} steps ok`);
      await queryClient.invalidateQueries({ queryKey: ['account', id] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  if (detail.isLoading) {
    return (
      <>
        <Skeleton className="mb-4 h-8 w-64" />
        <div className="grid gap-4 lg:grid-cols-3">
          <Skeleton className="h-48 lg:col-span-2" />
          <Skeleton className="h-48" />
        </div>
      </>
    );
  }

  if (!detail.data) return <Card className="p-8 text-sm text-muted">Account not found.</Card>;

  const a = detail.data;
  const diskUsed = Number(a.disk_used_mb);
  const diskLimit = Number(a.disk_limit_mb ?? 0);
  const bwUsed = Number(a.bandwidth_used_mb);
  const bwLimit = Number(a.bandwidth_limit_mb ?? 0);
  const diskPct = pct(diskUsed, diskLimit);
  const bwPct = pct(bwUsed, bwLimit);

  return (
    <>
      <button onClick={() => navigate('/accounts')} className="mb-4 inline-flex items-center gap-1.5 text-[12px] text-muted transition hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" /> All accounts
      </button>

      <PageHeader
        eyebrow={a.package_name ?? 'Custom plan'}
        title={<span className="flex flex-wrap items-center gap-2.5">{a.domain}<Badge tone={statusTone(a.status)} dot>{titleCase(a.status)}</Badge></span>}
        description={<span className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="font-mono text-xs">{a.username}</span><span className="h-1 w-1 rounded-full bg-muted-soft" /><span>{a.home_dir}</span><span className="h-1 w-1 rounded-full bg-muted-soft" /><span className="flex items-center gap-1"><Server className="h-3 w-3" />{a.node_name ?? 'node'} ({a.node_status})</span></span>}
        actions={
          <>
            <Menu
              trigger={<Button variant="secondary" size="icon"><MoreHorizontal className="h-4 w-4" /></Button>}
            >
              <MenuItem icon={<SquareArrowOutUpRight className="h-3.5 w-3.5" />} onSelect={() => void loginAs()}>Log in as customer</MenuItem>
              <MenuItem icon={<KeyRound className="h-3.5 w-3.5" />} onSelect={() => setPasswordOpen(true)}>Reset password</MenuItem>
              <MenuItem icon={<UserCog className="h-3.5 w-3.5" />} onSelect={() => setPackageOpen(true)}>Change package</MenuItem>
              <MenuItem icon={<RefreshCw className="h-3.5 w-3.5" />} onSelect={() => void reprovision()}>Re-run provisioning</MenuItem>
              <MenuSeparator />
              <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setConfirm('terminate')}>Terminate account</MenuItem>
            </Menu>
            {a.status === 'suspended' ? (
              <Button icon={<PlayCircle className="h-4 w-4" />} onClick={() => setConfirm('unsuspend')}>Unsuspend</Button>
            ) : (
              <Button variant="danger" icon={<PauseCircle className="h-4 w-4" />} onClick={() => setConfirm('suspend')}>Suspend</Button>
            )}
          </>
        }
      />

      <div className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
        {[
          ['overview', 'Overview'],
          ['domains', 'Domains'],
          ['services', 'Services'],
          ['activity', 'Provisioning'],
        ].map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key as typeof tab)}
            className={`-mb-px border-b-2 px-3.5 pb-2.5 pt-1 text-[13px] font-medium transition ${tab === key ? 'border-primary text-foreground' : 'border-transparent text-muted hover:text-foreground'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid gap-5 xl:grid-cols-[1.5fr_1fr]">
          <div className="space-y-5">
            <Card>
              <CardHeader action={<Badge tone={diskPct > 90 ? 'danger' : diskPct > 75 ? 'warning' : 'primary'}>{diskPct}% used</Badge>}>
                <CardTitle subtitle="Consumption against the assigned package">Resource usage</CardTitle>
              </CardHeader>
              <CardBody className="space-y-4">
                <div>
                  <div className="mb-1.5 flex justify-between text-[12px]"><span className="text-muted">Disk storage</span><span className="tabular font-medium">{formatBytes(mbToBytes(diskUsed))} / {formatBytes(mbToBytes(diskLimit))}</span></div>
                  <ProgressBar value={diskPct} tone={diskPct > 90 ? 'danger' : diskPct > 75 ? 'warning' : 'primary'} />
                </div>
                <div>
                  <div className="mb-1.5 flex justify-between text-[12px]"><span className="text-muted">Bandwidth</span><span className="tabular font-medium">{formatBytes(mbToBytes(bwUsed))} / {formatBytes(mbToBytes(bwLimit))}</span></div>
                  <ProgressBar value={bwPct} tone={bwPct > 90 ? 'danger' : 'warning'} />
                </div>
                <div className="grid grid-cols-2 gap-4 border-t border-border pt-4 sm:grid-cols-4">
                  {[
                    ['Inodes', Number(a.inodes_used).toLocaleString()],
                    ['CPU', `${a.cpu_percent}%`],
                    ['Memory', `${a.memory_mb} MB`],
                    ['Processes', String(a.max_processes)],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <p className="text-[10px] uppercase tracking-[0.08em] text-muted">{label}</p>
                      <p className="mt-1 text-sm font-medium">{value}</p>
                    </div>
                  ))}
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHeader action={<Link to={`/domains?account=${a.id}`} className="text-[11px] font-medium text-primary hover:underline">Manage</Link>}>
                <CardTitle subtitle={`${a.domains.length} domain${a.domains.length === 1 ? '' : 's'} attached`}>Domains</CardTitle>
              </CardHeader>
              <div className="divide-y divide-border">
                {a.domains.map((d) => (
                  <div key={d.id} className="flex items-center gap-3 px-5 py-3">
                    <Globe2 className="h-4 w-4 text-muted" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium">{d.name}</p>
                      <p className="truncate font-mono text-[10px] text-muted">{d.docroot}</p>
                    </div>
                    <Badge tone={d.ssl_status === 'active' ? 'success' : 'neutral'}>{d.ssl_status === 'active' ? 'HTTPS' : titleCase(d.ssl_status)}</Badge>
                  </div>
                ))}
                {!a.domains.length && <p className="px-5 py-8 text-center text-sm text-muted">No domains yet.</p>}
              </div>
            </Card>
          </div>

          <div className="space-y-5">
            <Card>
              <CardHeader><CardTitle subtitle="Identity and placement">Account</CardTitle></CardHeader>
              <CardBody className="divide-y divide-border py-1">
                <KeyValue label="Owner" value={a.owner_name ?? a.owner_email ?? '—'} />
                <KeyValue label="Node" value={a.node_name ?? '—'} />
                <KeyValue label="IP address" value={a.ip ?? '—'} mono />
                <KeyValue label="PHP" value={a.php_version ? `PHP ${a.php_version}` : 'Not set'} />
                <KeyValue label="Created" value={formatDate(a.created_at)} />
                <KeyValue label="Provisioned" value={a.provisioned_at ? relativeTime(a.provisioned_at) : 'Never'} />
                <KeyValue label="System password" value={a.system_password_set ? 'Configured' : 'Not set'} />
              </CardBody>
            </Card>

            <Card>
              <CardHeader action={<ShieldCheck className="h-4 w-4 text-muted" />}><CardTitle subtitle="Counts across hosting services">Services</CardTitle></CardHeader>
              <div className="grid grid-cols-2 gap-px overflow-hidden rounded-b-2xl bg-border">
                {[
                  { label: 'Mailboxes', value: a.counts.emails, icon: Mail, to: `/mail?account=${a.id}` },
                  { label: 'Databases', value: a.counts.databases, icon: Database, to: `/databases?account=${a.id}` },
                  { label: 'FTP accounts', value: a.counts.ftp, icon: HardDrive, to: `/ftp?account=${a.id}` },
                  { label: 'Cron jobs', value: a.counts.cron, icon: Calendar, to: `/cron?account=${a.id}` },
                ].map((s) => (
                  <Link key={s.label} to={s.to} className="bg-surface px-5 py-4 transition hover:bg-surface-2/60">
                    <s.icon className="mb-2 h-4 w-4 text-muted" />
                    <p className="tabular text-xl font-semibold">{s.value}</p>
                    <p className="text-[11px] text-muted">{s.label}</p>
                  </Link>
                ))}
              </div>
            </Card>

            {a.ssl.length > 0 && (
              <Card>
                <CardHeader><CardTitle subtitle="Certificates on this account">SSL</CardTitle></CardHeader>
                <CardBody className="divide-y divide-border py-1">
                  {a.ssl.map((s) => (
                    <KeyValue key={s.domain} label={s.domain} value={<Badge tone={statusTone(s.status)}>{titleCase(s.status)}</Badge>} />
                  ))}
                </CardBody>
              </Card>
            )}
          </div>
        </div>
      )}

      {tab === 'domains' && (
        <Card>
          <CardHeader action={<Link to={`/domains?account=${a.id}`}><Button size="sm" variant="secondary">Manage domains</Button></Link>}>
            <CardTitle subtitle="Primary and addon domains served by nginx">Domains</CardTitle>
          </CardHeader>
          <CardBody className="space-y-2">
            {a.domains.map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-2/40 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium">{d.name}</p>
                  <p className="truncate font-mono text-[10px] text-muted">{d.docroot}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge>{d.type}</Badge>
                  <Badge tone={d.ssl_status === 'active' ? 'success' : 'neutral'}>{titleCase(d.ssl_status)}</Badge>
                </div>
              </div>
            ))}
          </CardBody>
        </Card>
      )}

      {tab === 'services' && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[
            { title: 'Email', description: `${a.counts.emails} mailboxes`, to: `/mail?account=${a.id}`, icon: Mail },
            { title: 'Databases', description: `${a.counts.databases} databases`, to: `/databases?account=${a.id}`, icon: Database },
            { title: 'Backups', description: 'Create and restore account backups', to: `/backups?account=${a.id}`, icon: HardDrive },
            { title: 'SSL / TLS', description: 'Certificates and renewal', to: `/ssl?account=${a.id}`, icon: ShieldCheck },
            { title: 'Cron', description: `${a.counts.cron} scheduled jobs`, to: `/cron?account=${a.id}`, icon: Calendar },
            { title: 'FTP / SFTP', description: `${a.counts.ftp} FTP accounts`, to: `/ftp?account=${a.id}`, icon: HardDrive },
          ].map((s) => (
            <Link key={s.title} to={s.to}>
              <Card className="h-full p-5 transition hover:border-primary/30 hover:bg-primary-soft/20">
                <s.icon className="mb-3 h-5 w-5 text-primary" />
                <p className="text-sm font-semibold">{s.title}</p>
                <p className="mt-1 text-xs text-muted">{s.description}</p>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {tab === 'activity' && (
        <Card>
          <CardHeader action={<Button size="sm" variant="secondary" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => void reprovision()}>Re-run</Button>}>
            <CardTitle subtitle="Last provisioning run and its steps">Provisioning</CardTitle>
          </CardHeader>
          <CardBody>
            {a.provision_steps.length ? (
              <ol className="relative space-y-4 border-l border-border pl-5">
                {a.provision_steps.map((step, i) => (
                  <li key={`${step.step}-${i}`} className="relative">
                    <span className="absolute -left-[26px] top-0.5 grid h-3.5 w-3.5 place-items-center rounded-full bg-background">
                      {step.status === 'ok' ? <CheckCircle2 className="h-3.5 w-3.5 text-success" /> : step.status === 'skipped' ? <CircleDashed className="h-3.5 w-3.5 text-muted" /> : <XCircle className="h-3.5 w-3.5 text-danger" />}
                    </span>
                    <p className="text-[13px] font-medium">{titleCase(step.step)}</p>
                    <p className="text-[11px] text-muted">{step.detail ?? step.status}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="py-6 text-center text-sm text-muted">No provisioning record. Run provisioning to link the system account.</p>
            )}
          </CardBody>
        </Card>
      )}

      <ConfirmDialog
        open={Boolean(confirm)}
        onOpenChange={(v) => !v && setConfirm(null)}
        title={confirm === 'terminate' ? `Terminate ${a.domain}?` : confirm === 'suspend' ? `Suspend ${a.domain}?` : `Unsuspend ${a.domain}?`}
        description={confirm === 'terminate' ? 'Deletes the Linux user, nginx configuration, DNS zones and mail configuration. Backups are retained. This cannot be undone.' : confirm === 'suspend' ? 'Websites will return 403 and the system user will be locked.' : 'Restores the website and unlocks the account.'}
        confirmLabel={confirm === 'terminate' ? 'Terminate' : confirm === 'suspend' ? 'Suspend' : 'Unsuspend'}
        tone={confirm === 'unsuspend' ? 'primary' : 'danger'}
        loading={busy}
        onConfirm={act}
      />

      <ChangePackageModal open={packageOpen} onOpenChange={setPackageOpen} accountId={a.id} current={a.package_id} packages={packages.data?.items ?? []} />
      <ResetPasswordModal open={passwordOpen} onOpenChange={setPasswordOpen} accountId={a.id} />
    </>
  );
}

function ChangePackageModal({ open, onOpenChange, accountId, current, packages }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; current: string | null; packages: PackageRow[] }) {
  const [packageId, setPackageId] = useState(current ?? '');
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();
  const submit = async () => {
    setBusy(true);
    try {
      await api(`/accounts/${accountId}/package`, { method: 'POST', json: { package_id: packageId } });
      toast.success('Package updated and limits applied');
      await queryClient.invalidateQueries({ queryKey: ['account', accountId] });
      onOpenChange(false);
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Change package" description="Resource limits are applied immediately through the node agent." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!packageId}>Apply package</Button></>}>
      <Field label="Hosting package">
        <Select value={packageId} onChange={(e) => setPackageId(e.target.value)}>
          <option value="">Choose a package</option>
          {packages.map((p) => <option key={p.id} value={p.id}>{p.name} — {formatBytes(mbToBytes(p.disk_mb))}</option>)}
        </Select>
      </Field>
    </Modal>
  );
}

function ResetPasswordModal({ open, onOpenChange, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    try {
      const res = await api<{ password?: string }>(`/accounts/${accountId}/password`, { method: 'POST', json: { password: password || undefined } });
      setResult(res.password ?? password);
      toast.success('Password changed');
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) { setPassword(''); setResult(null); } }} title="Reset account password" description="Changes both the panel login and the system/FTP password." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button><Button loading={busy} onClick={() => void submit()}>{result ? 'Done' : 'Reset password'}</Button></>}>
      {result ? (
        <div className="rounded-xl border border-success/25 bg-success-soft p-4">
          <p className="text-[12px] font-medium text-success">New password</p>
          <p className="mt-2 break-all font-mono text-sm">{result}</p>
          <p className="mt-2 text-[11px] text-muted">Copy it now. It will not be shown again.</p>
        </div>
      ) : (
        <Field label="New password" hint="Leave empty to generate a strong password automatically.">
          <input type="text" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Optional" className="h-10 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm outline-none focus:border-primary/60" />
        </Field>
      )}
    </Modal>
  );
}
