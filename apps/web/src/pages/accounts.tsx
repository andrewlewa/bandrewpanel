import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Check,
  ChevronRight,
  KeyRound,
  MoreHorizontal,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  Server,
  SquareArrowOutUpRight,
  Trash2,
  UserCog,
  Users,
} from 'lucide-react';
import { api, apiErrorDetails, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { usePhpVersions } from '../lib/use-php-versions';
import { formatBytes, formatDate, mbToBytes, pct, statusTone, titleCase } from '../lib/utils';
import { Badge, Button, Card, ConfirmDialog, Field, Input, Menu, MenuItem, MenuSeparator, Modal, PageHeader, Pagination, ProgressBar, Select, Switch } from '../components/ui';
import { DataTable, StatusBadge, type Column } from '../components/data-table';

interface AccountRow {
  id: string;
  username: string;
  domain: string;
  status: string;
  node_id: string;
  node_name: string | null;
  package_id: string | null;
  package_name: string | null;
  owner_email: string | null;
  disk_used_mb: string | number;
  disk_limit_mb: string | number | null;
  bandwidth_used_mb: string | number;
  created_at: string;
  provision_steps?: Array<{ step: string; status: string; detail?: string }>;
}

interface PackageRow {
  id: string;
  name: string;
  disk_mb: number;
  php_versions: string[];
  price_cents: number;
}

export function AccountsPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(params.get('create') === '1');
  const [target, setTarget] = useState<AccountRow | null>(null);
  const [action, setAction] = useState<'suspend' | 'unsuspend' | 'terminate' | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkAction, setBulkAction] = useState<'suspend' | 'unsuspend' | 'terminate' | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const accounts = useQuery({
    queryKey: ['accounts', page, search, status],
    queryFn: () => api<{ items: AccountRow[]; total: number; pages: number }>('/accounts', { query: { page, per_page: 20, q: search || undefined, status: status || undefined } }),
  });
  const rows = accounts.data?.items ?? [];
  const toggleRow = (id: string) => setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  const toggleAll = () => setSelected((current) => current.length === rows.length ? [] : rows.map((row) => row.id));

  const suspend = async () => {
    if (!target || !action) return;
    setBusy(true);
    try {
      if (action === 'terminate') {
        await api(`/accounts/${target.id}/terminate`, { method: 'POST' });
      } else {
        await api(`/accounts/${target.id}/${action}`, { method: 'POST', json: {} });
      }
      toast.success(`Account ${action === 'terminate' ? 'terminated' : action === 'suspend' ? 'suspended' : 'restored'}`);
      setAction(null);
      setTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const runBulk = async () => {
    if (!bulkAction || selected.length === 0) return;
    setBulkBusy(true);
    try {
      const result = await api<{ succeeded: number; failed: number; results: Array<{ id: string; ok: boolean; error?: string }> }>('/accounts/bulk', {
        method: 'POST',
        json: { action: bulkAction, ids: selected },
      });
      if (result.failed > 0) {
        toast.error(`${result.succeeded} account${result.succeeded === 1 ? '' : 's'} updated, ${result.failed} failed`);
      } else {
        toast.success(`${result.succeeded} account${result.succeeded === 1 ? '' : 's'} ${bulkAction === 'terminate' ? 'terminated' : bulkAction === 'suspend' ? 'suspended' : 'restored'}`);
      }
      setBulkAction(null);
      setSelected([]);
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBulkBusy(false);
    }
  };

  const loginAs = async (account: AccountRow) => {
    try {
      await api(`/accounts/${account.id}/login-as`, { method: 'POST' });
      window.location.href = '/dashboard';
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const columns: Column<AccountRow>[] = useMemo(
    () => [
      {
        key: 'select',
        header: (
          <input
            type="checkbox"
            aria-label="Select all accounts"
            className="h-4 w-4 cursor-pointer disabled:cursor-not-allowed"
            style={{ accentColor: 'var(--primary)' }}
            checked={rows.length > 0 && selected.length === rows.length}
            disabled={rows.length === 0}
            onChange={toggleAll}
            onClick={(event) => event.stopPropagation()}
          />
        ),
        width: '2.5rem',
        cell: (a) => (
          <input
            type="checkbox"
            aria-label={`Select ${a.domain}`}
            className="h-4 w-4 cursor-pointer"
            style={{ accentColor: 'var(--primary)' }}
            checked={selected.includes(a.id)}
            onChange={() => toggleRow(a.id)}
            onClick={(event) => event.stopPropagation()}
          />
        ),
      },
      {
        key: 'account',
        header: 'Account',
        cell: (a) => (
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-primary-soft text-[10px] font-semibold uppercase text-primary">
              {a.username.slice(0, 2)}
            </span>
            <div className="min-w-0">
              <p className="truncate text-[13px] font-medium">{a.domain}</p>
              <p className="truncate font-mono text-[10.5px] text-muted">{a.username}</p>
            </div>
          </div>
        ),
      },
      { key: 'package', header: 'Package', cell: (a) => <span className="text-[12px]">{a.package_name ?? '—'}</span> },
      { key: 'node', header: 'Node', cell: (a) => <span className="flex items-center gap-1.5 text-[12px] text-muted"><Server className="h-3 w-3" />{a.node_name ?? '—'}</span> },
      {
        key: 'usage',
        header: 'Disk',
        cell: (a) => {
          const used = Number(a.disk_used_mb);
          const limit = Number(a.disk_limit_mb ?? 0);
          const percent = pct(used, limit);
          return (
            <div className="w-32">
              <div className="mb-1 flex justify-between text-[10px] text-muted"><span>{formatBytes(mbToBytes(used))}</span><span>{percent}%</span></div>
              <ProgressBar value={percent} tone={percent > 90 ? 'danger' : percent > 75 ? 'warning' : 'primary'} />
            </div>
          );
        },
      },
      { key: 'owner', header: 'Owner', cell: (a) => <span className="text-[11px] text-muted">{a.owner_email ?? '—'}</span> },
      { key: 'status', header: 'Status', cell: (a) => <StatusBadge status={a.status} /> },
      { key: 'created', header: 'Created', cell: (a) => <span className="text-[11px] text-muted">{formatDate(a.created_at, false)}</span> },
      {
        key: 'actions',
        header: '',
        align: 'right',
        cell: (a) => (
          <Menu
            trigger={
              <Button variant="ghost" size="icon-sm" onClick={(e) => e.stopPropagation()}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            }
          >
            <MenuItem icon={<SquareArrowOutUpRight className="h-3.5 w-3.5" />} onSelect={() => navigate(`/accounts/${a.id}`)}>Manage account</MenuItem>
            <MenuItem icon={<KeyRound className="h-3.5 w-3.5" />} onSelect={() => void loginAs(a)}>Log in as customer</MenuItem>
            <MenuSeparator />
            {a.status === 'suspended' ? (
              <MenuItem icon={<PlayCircle className="h-3.5 w-3.5" />} onSelect={() => { setTarget(a); setAction('unsuspend'); }}>Unsuspend</MenuItem>
            ) : (
              <MenuItem icon={<PauseCircle className="h-3.5 w-3.5" />} onSelect={() => { setTarget(a); setAction('suspend'); }}>Suspend</MenuItem>
            )}
            <MenuItem icon={<Trash2 className="h-3.5 w-3.5" />} danger onSelect={() => { setTarget(a); setAction('terminate'); }}>Terminate</MenuItem>
          </Menu>
        ),
      },
    ],
    [navigate, selected, rows],
  );

  return (
    <>
      <PageHeader
        title="Accounts"
        description="Every hosting account across your fleet, with package limits and provisioning state."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New account</Button>
        }
      />

      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); setSelected([]); }} placeholder="Search username or domain…" aria-label="Search accounts" className="pl-9" />
        </div>
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); setSelected([]); }} aria-label="Filter accounts by status" className="w-full sm:w-40" size="sm">
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="pending">Pending</option>
          <option value="terminated">Terminated</option>
        </Select>
        <div className="flex-1" />
        <div className="flex items-center gap-1.5 text-[11px] text-muted">
          <Users className="h-3.5 w-3.5" /> {accounts.data?.total ?? 0} account{Number(accounts.data?.total ?? 0) === 1 ? '' : 's'}
        </div>
      </div>

      {selected.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2">
          <span className="mr-1 text-[12px] font-medium">{selected.length} selected</span>
          <Button size="sm" variant="secondary" onClick={() => setBulkAction('suspend')}>Suspend</Button>
          <Button size="sm" variant="secondary" onClick={() => setBulkAction('unsuspend')}>Unsuspend</Button>
          {session?.user.role === 'admin' && (
            <Button size="sm" variant="danger" onClick={() => setBulkAction('terminate')}>Terminate</Button>
          )}
          <div className="flex-1" />
          <Button size="sm" variant="ghost" onClick={() => setSelected([])}>Clear</Button>
        </div>
      )}

      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        loading={accounts.isLoading}
        onRowClick={(a) => navigate(`/accounts/${a.id}`)}
        empty={<div className="px-6 py-14 text-center"><Users className="mx-auto mb-3 h-7 w-7 text-muted-soft" /><p className="text-sm font-medium">No accounts found</p><p className="mt-1 text-xs text-muted">Create a hosting account to get started.</p></div>}
        footer={<Pagination page={page} pages={accounts.data?.pages ?? 1} total={accounts.data?.total ?? 0} onPage={(next) => { setPage(next); setSelected([]); }} />}
      />

      <CreateAccountModal
        open={createOpen}
        onOpenChange={(v) => {
          setCreateOpen(v);
          if (!v) {
            const next = new URLSearchParams(params);
            next.delete('create');
            setParams(next, { replace: true });
          }
        }}
        onCreated={(id) => {
          setCreateOpen(false);
          void queryClient.invalidateQueries({ queryKey: ['accounts'] });
          navigate(`/accounts/${id}`);
        }}
      />

      <ConfirmDialog
        open={Boolean(action && target)}
        onOpenChange={(v) => !v && setAction(null)}
        title={action === 'terminate' ? `Terminate ${target?.domain}?` : action === 'suspend' ? `Suspend ${target?.domain}?` : `Unsuspend ${target?.domain}?`}
        description={action === 'terminate' ? 'This deletes the system account, website configuration and DNS zones. Backups are kept. This cannot be undone.' : action === 'suspend' ? 'The website will return 403 and the account will be locked until unsuspended.' : 'The account and its website will be restored.'}
        confirmLabel={action === 'terminate' ? 'Terminate account' : action === 'suspend' ? 'Suspend account' : 'Unsuspend'}
        tone={action === 'unsuspend' ? 'primary' : 'danger'}
        loading={busy}
        onConfirm={suspend}
      />

      <ConfirmDialog
        open={Boolean(bulkAction)}
        onOpenChange={(v) => !v && setBulkAction(null)}
        title={bulkAction === 'terminate' ? `Terminate ${selected.length} accounts?` : bulkAction === 'suspend' ? `Suspend ${selected.length} accounts?` : `Unsuspend ${selected.length} accounts?`}
        description={bulkAction === 'terminate' ? 'This deletes each system account, website configuration and DNS zone. Backups are kept. This cannot be undone.' : bulkAction === 'suspend' ? 'Each selected website will return 403 and its account will be locked until unsuspended.' : 'The selected accounts and their websites will be restored.'}
        confirmLabel={bulkAction === 'terminate' ? 'Terminate accounts' : bulkAction === 'suspend' ? 'Suspend accounts' : 'Unsuspend'}
        tone={bulkAction === 'unsuspend' ? 'primary' : 'danger'}
        loading={bulkBusy}
        onConfirm={runBulk}
      />
    </>
  );
}

function CreateAccountModal({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; onCreated: (id: string) => void }) {
  const { session } = useAuth();
  const [form, setForm] = useState({ username: '', domain: '', email: '', password: '', package_id: '', node_id: '', reseller_id: '', php_version: '', create_dns: true, create_mail: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<string[]>([]);

  const packages = useQuery({ queryKey: ['packages'], queryFn: () => api<{ items: PackageRow[] }>('/packages') });
  const nodes = useQuery({ queryKey: ['nodes'], queryFn: () => api<{ items: Array<{ id: string; name: string; status: string }> }>('/nodes'), enabled: session?.user.role === 'admin' || session?.user.role === 'reseller' });
  const resellers = useQuery({ queryKey: ['resellers'], queryFn: () => api<{ items: Array<{ id: string; email: string }> }>('/resellers'), enabled: session?.user.role === 'admin' });

  const selectedPackage = packages.data?.items.find((p) => p.id === form.package_id);
  const php = usePhpVersions({ nodeId: form.node_id || undefined });
  const installedPhp = php.data?.versions ?? [];
  const phpOptions = useMemo(() => {
    const preferred = selectedPackage?.php_versions?.filter((v) => installedPhp.includes(v)) ?? [];
    return preferred.length ? preferred : installedPhp;
  }, [installedPhp, selectedPackage]);

  useEffect(() => {
    if (!open || !phpOptions.length) return;
    setForm((current) => current.php_version && phpOptions.includes(current.php_version)
      ? current
      : { ...current, php_version: phpOptions[0]! });
  }, [open, phpOptions]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setDetails([]);
    try {
      const result = await api<{ account: { id: string }; initial_password?: string; steps: Array<{ step: string; status: string }> }>('/accounts', {
        json: {
          username: form.username,
          domain: form.domain,
          email: form.email,
          password: form.password || undefined,
          package_id: form.package_id,
          node_id: form.node_id || undefined,
          reseller_id: form.reseller_id || undefined,
          php_version: form.php_version || undefined,
          create_dns: form.create_dns,
          create_mail: form.create_mail,
        },
      });
      toast.success('Account provisioned', {
        description: result.initial_password ? `Panel password: ${result.initial_password} — copy it now.` : undefined,
        duration: 15_000,
      });
      setForm({ username: '', domain: '', email: '', password: '', package_id: '', node_id: '', reseller_id: '', php_version: '', create_dns: true, create_mail: true });
      onCreated(result.account.id);
    } catch (err) {
      setError(apiErrorMessage(err));
      setDetails(apiErrorDetails(err));
      const d = err as { details?: { retry_endpoint?: string } };
      if (d.details?.retry_endpoint) setDetails((prev) => [...prev, `Provisioning can be retried from the account page.`]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Create hosting account"
      description="Provisions a Linux user, nginx virtual host, PHP-FPM pool, DNS and mail domain on the selected node."
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={busy} disabled={!form.username || !form.domain || !form.email || !form.package_id || !phpOptions.length} onClick={() => void submit()} icon={<Check className="h-4 w-4" />}>
            Create and provision
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-xl border border-danger/25 bg-danger-soft px-3.5 py-3 text-[13px] text-danger">
            <p>{error}</p>
            {details.length > 0 && <ul className="mt-1 list-inside list-disc text-[11px]">{details.map((d, i) => <li key={i}>{d}</li>)}</ul>}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Username" hint="Linux user and panel identity. 3-16 lowercase characters." required>
            <Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '') })} placeholder="acme" />
          </Field>
          <Field label="Primary domain" required>
            <Input value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value.toLowerCase().trim() })} placeholder="acme.com" />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Customer email" hint="A panel login is created if this email is new." required>
            <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="owner@acme.com" />
          </Field>
          <Field label="Panel password" hint="Leave empty to generate a secure password.">
            <Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="Optional" />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Package" required>
            <Select value={form.package_id} onChange={(e) => setForm({ ...form, package_id: e.target.value })}>
              <option value="">Choose a package</option>
              {packages.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name} — {formatBytes(mbToBytes(p.disk_mb))}</option>)}
            </Select>
          </Field>
          <Field label="Node">
            <Select value={form.node_id} onChange={(e) => setForm({ ...form, node_id: e.target.value })}>
              <option value="">Auto-select healthiest node</option>
              {nodes.data?.items.filter((n) => n.status === 'online').map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
            </Select>
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="PHP version" hint={installedPhp.length ? 'Detected on the selected node.' : 'No PHP-FPM version detected on this node.'}>
            <Select value={form.php_version} onChange={(e) => setForm({ ...form, php_version: e.target.value })} disabled={!phpOptions.length}>
              {!phpOptions.length && <option value="">No PHP-FPM version detected</option>}
              {phpOptions.map((v) => <option key={v} value={v}>PHP {v}</option>)}
            </Select>
          </Field>
          {session?.user.role === 'admin' && (
            <Field label="Reseller" hint="Optional: assign this customer to a reseller.">
              <Select value={form.reseller_id} onChange={(e) => setForm({ ...form, reseller_id: e.target.value })}>
                <option value="">Direct customer</option>
                {resellers.data?.items.map((r) => <option key={r.id} value={r.id}>{r.email}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <div className="flex flex-wrap gap-6 rounded-xl border border-border bg-surface-2/40 px-4 py-3">
          <Switch checked={form.create_dns} onCheckedChange={(v) => setForm({ ...form, create_dns: v })} label="Create DNS zone" />
          <Switch checked={form.create_mail} onCheckedChange={(v) => setForm({ ...form, create_mail: v })} label="Create mail domain" />
        </div>
        <p className="text-[11px] leading-relaxed text-muted">
          Provisioning runs on the node agent: system user, resource limits, PHP-FPM pool, nginx vhost, DNS zone and mail maps. If a step fails, the account is kept in <span className="font-medium">pending</span> so you can retry without losing data.
        </p>
      </div>
    </Modal>
  );
}
