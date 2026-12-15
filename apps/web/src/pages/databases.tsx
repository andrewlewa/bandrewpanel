import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Database, ExternalLink, KeyRound, MoreHorizontal, Plus, RefreshCw, Server, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatBytes, formatDate } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, ConfirmDialog, CopyButton, Field, Input, Menu, MenuItem, Modal, PageHeader, Select } from '../components/ui';
import { DatabaseAccessModal } from '../components/database-access';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface DatabaseRow { id: string; name: string; engine: 'postgres' | 'mysql'; db_user: string; charset: string; size_mb: number; created_at: string }

export function DatabasesPage() {
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [deleting, setDeleting] = useState<DatabaseRow | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<DatabaseRow | null>(null);
  const [accessTarget, setAccessTarget] = useState<DatabaseRow | null>(null);
  const [info, setInfo] = useState<{ row: DatabaseRow; password?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const data = useQuery({
    queryKey: ['databases', accountId],
    queryFn: () => api<{ items: DatabaseRow[]; engines: { postgres: boolean; mysql: boolean } }>('/databases', { query: { account_id: accountId } }),
    enabled: Boolean(accountId),
  });

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/databases/${deleting.id}`, { method: 'DELETE' });
      toast.success('Database deleted');
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['databases', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async () => {
    if (!passwordTarget) return;
    setBusy(true);
    try {
      const res = await api<{ password?: string }>(`/databases/${passwordTarget.id}/password`, { method: 'POST', json: {} });
      setPasswordTarget(null);
      setInfo({ row: passwordTarget, password: res.password });
      toast.success('Database password rotated');
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const dump = async (row: DatabaseRow) => {
    try {
      const res = await api<{ backup_id: string; size_bytes: number }>(`/databases/${row.id}/dump`, { method: 'POST' });
      toast.success('Database dump created', { description: `${formatBytes(res.size_bytes)} — available under Backups` });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const openPma = async (row: DatabaseRow) => {
    try {
      const res = await api<{ url: string }>(`/databases/${row.id}/pma`, { method: 'POST' });
      window.open(res.url, '_blank', 'noopener');
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  return (
    <>
      <PageHeader
        title="Databases"
        description={selected ? `PostgreSQL and MySQL databases owned by ${selected.username}.` : 'Databases owned by the account.'}
        actions={<><AccountPicker /><Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)} disabled={!accountId}>Create database</Button></>}
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Card className="flex items-center gap-3 p-4">
          <span className={`grid h-9 w-9 place-items-center rounded-xl ${data.data?.engines.postgres ? 'bg-success-soft text-success' : 'bg-surface-3 text-muted'}`}><Database className="h-4 w-4" /></span>
          <div><p className="text-[13px] font-medium">PostgreSQL</p><p className="text-[11px] text-muted">{data.data?.engines.postgres ? 'Available on this node' : 'Not installed on this node'}</p></div>
          <Badge tone={data.data?.engines.postgres ? 'success' : 'neutral'} className="ml-auto">{data.data?.engines.postgres ? 'Ready' : 'Unavailable'}</Badge>
        </Card>
        <Card className="flex items-center gap-3 p-4">
          <span className={`grid h-9 w-9 place-items-center rounded-xl ${data.data?.engines.mysql ? 'bg-success-soft text-success' : 'bg-surface-3 text-muted'}`}><Server className="h-4 w-4" /></span>
          <div><p className="text-[13px] font-medium">MySQL / MariaDB</p><p className="text-[11px] text-muted">{data.data?.engines.mysql ? 'Available on this node' : 'Not installed on this node'}</p></div>
          <Badge tone={data.data?.engines.mysql ? 'success' : 'neutral'} className="ml-auto">{data.data?.engines.mysql ? 'Ready' : 'Unavailable'}</Badge>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <CardHeader action={<Badge tone="neutral">{data.data?.items.length ?? 0} databases</Badge>}><CardTitle subtitle="Credentials are encrypted at rest in the control plane">Databases</CardTitle></CardHeader>
        <div className="divide-y divide-border">
          {data.data?.items.map((d) => (
            <div key={d.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center">
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-surface-2"><Database className="h-3.5 w-3.5 text-muted" /></span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2"><p className="truncate font-mono text-[12px] font-medium">{d.name}</p><Badge tone={d.engine === 'postgres' ? 'info' : 'warning'}>{d.engine}</Badge></div>
                <p className="text-[10.5px] text-muted">user <span className="font-mono">{d.db_user}</span> · created {formatDate(d.created_at, false)}</p>
              </div>
              <span className="text-[11px] tabular text-muted">{formatBytes(d.size_mb * 1024 * 1024)}</span>
              <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-4 w-4" /></Button>}>
                <MenuItem icon={<KeyRound className="h-3.5 w-3.5" />} onSelect={() => setPasswordTarget(d)}>Reset password</MenuItem>
                <MenuItem icon={<Database className="h-3.5 w-3.5" />} onSelect={() => setAccessTarget(d)}>Users & remote access</MenuItem>
                <MenuItem icon={<RefreshCw className="h-3.5 w-3.5" />} onSelect={() => void dump(d)}>Create dump</MenuItem>
                {d.engine === 'mysql' && <MenuItem icon={<ExternalLink className="h-3.5 w-3.5" />} onSelect={() => void openPma(d)}>Open phpMyAdmin</MenuItem>}
                <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleting(d)}>Delete database</MenuItem>
              </Menu>
            </div>
          ))}
          {!data.isLoading && !data.data?.items.length && <div className="px-5 py-14 text-center"><Database className="mx-auto mb-2 h-7 w-7 text-muted-soft" /><p className="text-sm font-medium">No databases</p><p className="mt-1 text-xs text-muted">Create a database and user in one step.</p></div>}
        </div>
      </Card>

      <CreateDatabaseModal open={createOpen} onOpenChange={setCreateOpen} accountId={accountId} engines={data.data?.engines ?? { postgres: false, mysql: false }} onCreated={(info) => { setCreateOpen(false); setInfo(info); void queryClient.invalidateQueries({ queryKey: ['databases', accountId] }); }} />
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title={`Delete ${deleting?.name}?`} description="The database and its database user are dropped. This cannot be undone." confirmLabel="Delete database" loading={busy} onConfirm={remove} />
      <Modal open={Boolean(passwordTarget)} onOpenChange={(v) => !v && setPasswordTarget(null)} title="Reset database password" description={passwordTarget?.name} footer={<><Button variant="ghost" onClick={() => setPasswordTarget(null)}>Cancel</Button><Button loading={busy} onClick={() => void resetPassword()}>Reset password</Button></>}>
        <p className="text-sm text-muted">A new random password will be generated and shown once. Update any applications using this database.</p>
      </Modal>

      <Modal open={Boolean(info)} onOpenChange={(v) => !v && setInfo(null)} title="Database connection" description="Use these values in your application configuration." footer={<Button onClick={() => setInfo(null)}>Done</Button>}>
        {info && (
          <div className="space-y-3 text-[12px]">
            {[['Host', '127.0.0.1'], ['Port', info.row.engine === 'postgres' ? '5432' : '3306'], ['Database', info.row.name], ['Username', info.row.db_user], ...(info.password ? [['Password', info.password]] : [])].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
                <span className="text-muted">{k}</span>
                <span className="flex items-center gap-2 font-mono text-[11.5px]"><span className="break-all">{v}</span>{String(v).length > 12 && <CopyButton value={String(v)} label="" />}</span>
              </div>
            ))}
            <p className="text-[11px] text-muted">Create an SSH tunnel or allow a remote host before connecting from outside the node.</p>
          </div>
        )}
      </Modal>
      <DatabaseAccessModal databaseId={accessTarget?.id ?? null} databaseName={accessTarget?.name ?? ''} engine={accessTarget?.engine ?? 'postgres'} open={Boolean(accessTarget)} onOpenChange={(v) => !v && setAccessTarget(null)} />
    </>
  );
}

function CreateDatabaseModal({ open, onOpenChange, accountId, engines, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; engines: { postgres: boolean; mysql: boolean }; onCreated: (info: { row: DatabaseRow; password?: string }) => void }) {
  const [form, setForm] = useState({ engine: engines.postgres ? 'postgres' : 'mysql', name: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ id: string; name: string; user: string; password?: string }>('/databases', { json: { account_id: accountId, engine: form.engine, name: form.name, password: form.password || undefined } });
      toast.success('Database created');
      onCreated({ row: { id: res.id, name: res.name, engine: form.engine as 'postgres' | 'mysql', db_user: res.user, charset: 'UTF8', size_mb: 0, created_at: new Date().toISOString() }, password: res.password });
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Create database" description="Creates a database, a dedicated user and grants." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.name} icon={<Check className="h-4 w-4" />}>Create database</Button></>}>
      <div className="space-y-4">
        {error && <div className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
        <Field label="Engine">
          <Select value={form.engine} onChange={(e) => setForm({ ...form, engine: e.target.value })}>
            <option value="postgres" disabled={!engines.postgres}>PostgreSQL{engines.postgres ? '' : ' (not installed)'}</option>
            <option value="mysql" disabled={!engines.mysql}>MySQL / MariaDB{engines.mysql ? '' : ' (not installed)'}</option>
          </Select>
        </Field>
        <Field label="Database name" hint="Prefixed with the account username automatically." required>
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} placeholder="shop" />
        </Field>
        <Field label="Password" hint="Leave empty to generate a 24-character password.">
          <Input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="Optional" />
        </Field>
      </div>
    </Modal>
  );
}
