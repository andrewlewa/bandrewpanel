import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Container, MoreHorizontal, Play, Plus, RefreshCw, ScrollText, Square, Trash2, TriangleAlert } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatDate, relativeTime, statusTone, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, ConfirmDialog, Field, Input, Menu, MenuItem, Modal, PageHeader, Select, Textarea } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface AppRow {
  id: string;
  kind: string;
  name: string;
  app_root: string;
  startup_file: string;
  port: number;
  status: string;
  systemd_unit: string;
  created_at: string;
}

export function AppsPage() {
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [logsApp, setLogsApp] = useState<AppRow | null>(null);
  const [deleting, setDeleting] = useState<AppRow | null>(null);
  const [busy, setBusy] = useState(false);

  const apps = useQuery({ queryKey: ['apps', accountId], queryFn: () => api<{ items: AppRow[] }>('/apps', { query: { account_id: accountId } }), enabled: Boolean(accountId) });

  const logs = useQuery({
    queryKey: ['app-logs', logsApp?.id],
    queryFn: () => api<{ lines: string }>(`/apps/${logsApp!.id}/logs`),
    enabled: Boolean(logsApp),
  });

  const act = async (app: AppRow, action: 'start' | 'stop' | 'restart') => {
    try {
      await api(`/apps/${app.id}/action`, { method: 'POST', json: { action } });
      toast.success(`${app.name}: ${action} requested`);
      await queryClient.invalidateQueries({ queryKey: ['apps', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/apps/${deleting.id}`, { method: 'DELETE' });
      toast.success('Application removed');
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['apps', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Applications"
        description={selected ? `Node.js, Python and Ruby services running under ${selected.username}.` : 'Long-running applications managed by systemd.'}
        actions={<><AccountPicker /><Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)} disabled={!accountId}>New application</Button></>}
      />

      <div className="mb-4 rounded-xl border border-border bg-surface px-4 py-3 text-[11.5px] text-muted">
        Applications run as the hosting user under a dedicated systemd unit with <span className="font-mono">NoNewPrivileges</span> and a private tmp. Bind to 127.0.0.1 and front it with a reverse-proxy domain.
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {apps.data?.items.map((app) => (
          <Card key={app.id}>
            <CardBody>
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="grid h-9 w-9 place-items-center rounded-xl bg-primary-soft text-primary"><Container className="h-4 w-4" /></span>
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] font-medium">{app.name}</p>
                    <p className="text-[10.5px] uppercase tracking-wide text-muted">{app.kind}</p>
                  </div>
                </div>
                <Badge tone={statusTone(app.status)} dot>{titleCase(app.status)}</Badge>
              </div>
              <div className="mt-4 space-y-1 text-[11px] text-muted">
                <p className="truncate font-mono">{app.app_root}</p>
                <p>Port {app.port} · {app.startup_file}</p>
                <p className="truncate font-mono text-[10px]">{app.systemd_unit}</p>
              </div>
              <div className="mt-4 flex gap-1.5">
                {app.status === 'active' ? (
                  <Button size="sm" variant="secondary" className="flex-1" onClick={() => void act(app, 'stop')} icon={<Square className="h-3 w-3" />}>Stop</Button>
                ) : (
                  <Button size="sm" variant="secondary" className="flex-1" onClick={() => void act(app, 'start')} icon={<Play className="h-3 w-3" />}>Start</Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => void act(app, 'restart')} icon={<RefreshCw className="h-3 w-3" />} aria-label="Restart" />
                <Menu trigger={<Button size="sm" variant="ghost"><MoreHorizontal className="h-4 w-4" /></Button>}>
                  <MenuItem icon={<ScrollText className="h-3.5 w-3.5" />} onSelect={() => setLogsApp(app)}>View logs</MenuItem>
                  <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleting(app)}>Remove app</MenuItem>
                </Menu>
              </div>
            </CardBody>
          </Card>
        ))}
        {!apps.isLoading && !apps.data?.items.length && <Card className="col-span-full p-12 text-center"><Container className="mx-auto mb-2 h-7 w-7 text-muted" /><p className="text-sm font-medium">No applications</p><p className="mt-1 text-xs text-muted">Deploy a Node.js, Python or Ruby app and let BPanel run it under systemd.</p></Card>}
      </div>

      <CreateAppModal open={createOpen} onOpenChange={setCreateOpen} accountId={accountId} username={selected?.username ?? ''} onCreated={() => { setCreateOpen(false); void queryClient.invalidateQueries({ queryKey: ['apps', accountId] }); }} />
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title={`Remove ${deleting?.name}?`} description="The systemd unit is stopped and deleted. Application files are kept." confirmLabel="Remove app" loading={busy} onConfirm={remove} />
      <Modal open={Boolean(logsApp)} onOpenChange={(v) => !v && setLogsApp(null)} title={`${logsApp?.name ?? ''} logs`} size="xl" footer={<Button onClick={() => setLogsApp(null)}>Close</Button>}>
        <pre className="max-h-[55vh] overflow-auto rounded-xl border border-border bg-[#070a10] p-4 font-mono text-[10.5px] leading-relaxed text-[#c9d4e5]">{logs.isLoading ? 'Loading…' : logs.data?.lines || 'No log output.'}</pre>
      </Modal>
    </>
  );
}

function CreateAppModal({ open, onOpenChange, accountId, username, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; username: string; onCreated: () => void }) {
  const [form, setForm] = useState({ name: '', kind: 'node', app_root: '', startup_file: 'app.js', port: 3000, env: '', domain: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const env = Object.fromEntries(form.env.split('\n').filter(Boolean).map((line) => {
        const [k, ...rest] = line.split('=');
        return [k?.trim(), rest.join('=').trim()];
      }).filter(([k]) => k));
      await api('/apps', { json: { account_id: accountId, name: form.name, kind: form.kind, app_root: form.app_root || `/home/${username}/apps/${form.name}`, startup_file: form.startup_file, port: form.port, env, domain: form.domain || undefined } });
      toast.success('Application created and started');
      onCreated();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="New application" description="Creates a systemd unit and optionally a reverse-proxy domain." size="lg" footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.name} icon={<Check className="h-4 w-4" />}>Create app</Button></>}>
      <div className="space-y-4">
        {error && <div className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} placeholder="api" /></Field>
          <Field label="Runtime">
            <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value, startup_file: e.target.value === 'node' ? 'app.js' : e.target.value === 'python' ? 'main.py' : 'app.rb' })}>
              <option value="node">Node.js</option>
              <option value="python">Python 3</option>
              <option value="ruby">Ruby</option>
            </Select>
          </Field>
        </div>
        <Field label="Application root" hint={`Must be inside /home/${username}.`}><Input value={form.app_root} onChange={(e) => setForm({ ...form, app_root: e.target.value })} placeholder={`/home/${username}/apps/${form.name || 'api'}`} className="font-mono text-[12px]" /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Startup file"><Input value={form.startup_file} onChange={(e) => setForm({ ...form, startup_file: e.target.value })} className="font-mono text-[12px]" /></Field>
          <Field label="Port" hint="Bind the app to 127.0.0.1."><Input type="number" value={form.port} onChange={(e) => setForm({ ...form, port: Number(e.target.value) })} /></Field>
        </div>
        <Field label="Environment variables" hint="One KEY=value per line."><Textarea rows={3} value={form.env} onChange={(e) => setForm({ ...form, env: e.target.value })} className="font-mono text-[11px]" placeholder={'NODE_ENV=production\nAPI_KEY=…'} /></Field>
        <Field label="Reverse proxy domain (optional)" hint="Creates an nginx vhost pointing at the app port."><Input value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })} placeholder="api.example.com" /></Field>
      </div>
    </Modal>
  );
}
