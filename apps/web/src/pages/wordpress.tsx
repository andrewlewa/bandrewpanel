import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, Globe2, Loader2, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatDate } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, CopyButton, Field, Input, LoadingBlock, Modal, PageHeader, Select } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface WpSite { id: string; domain: string; path: string; site_url: string; title: string; admin_user: string; admin_email: string; version: string | null; status: string; auto_update: boolean; last_checked_at: string | null; last_error: string | null; created_at: string }
interface DomainLite { id: string; name: string; ssl_status: string }

export function WordpressPage() {
  const { accountId, selected } = useSelectedAccount();
  const qc = useQueryClient();
  const [installOpen, setInstallOpen] = useState(false);
  const [credentials, setCredentials] = useState<{ site: string; admin_user: string; admin_password?: string; db?: { name: string; user: string; password?: string } } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const sites = useQuery({ queryKey: ['wordpress', accountId], queryFn: () => api<{ items: WpSite[] }>('/wordpress', { query: { account_id: accountId } }), enabled: Boolean(accountId) });

  const action = async (site: WpSite, act: string) => {
    setBusyId(site.id);
    try {
      await api(`/wordpress/${site.id}/action`, { json: { action: act } });
      toast.success(act === 'update_core' ? 'WordPress core updated' : act === 'update_plugins' ? 'Plugins updated' : 'Done');
      await qc.invalidateQueries({ queryKey: ['wordpress', accountId] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusyId(null); }
  };

  const check = async (site: WpSite) => {
    setBusyId(site.id);
    try {
      const info = await api<{ version: string }>(`/wordpress/${site.id}`);
      toast.success(`WordPress ${info.version}`);
      await qc.invalidateQueries({ queryKey: ['wordpress', accountId] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusyId(null); }
  };

  const remove = async (site: WpSite) => {
    if (!window.confirm(`Remove BPanel management for ${site.domain}? The database is dropped. Files stay unless you delete them separately.`)) return;
    try { await api(`/wordpress/${site.id}`, { method: 'DELETE' }); toast.success('WordPress site removed'); await qc.invalidateQueries({ queryKey: ['wordpress', accountId] }); } catch (err) { toast.error(apiErrorMessage(err)); }
  };

  return (
    <>
      <PageHeader
        title="WordPress"
        description={selected ? `Managed WordPress installations for ${selected.domain}.` : 'Install, update and inspect WordPress sites.'}
        actions={<><AccountPicker /><Button icon={<Plus className="h-4 w-4" />} onClick={() => setInstallOpen(true)} disabled={!accountId}>Install WordPress</Button></>}
      />

      {sites.isLoading && <LoadingBlock rows={4} />}
      {sites.data?.items.length === 0 && (
        <Card><CardBody className="py-14 text-center"><Globe2 className="mx-auto mb-2 h-7 w-7 text-muted-soft" /><p className="text-sm font-medium">No WordPress sites yet</p><p className="mt-1 text-xs text-muted">Install a hardened WordPress stack with its own database in one step.</p></CardBody></Card>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {sites.data?.items.map((s) => (
          <Card key={s.id} className="overflow-hidden">
            <CardHeader action={<Badge tone={s.status === 'active' ? 'success' : 'warning'} dot>{s.version ? `v${s.version}` : s.status}</Badge>}>
              <CardTitle subtitle={`${s.title} · ${s.admin_email}`}>{s.domain}</CardTitle>
            </CardHeader>
            <CardBody className="space-y-3">
              <div className="grid grid-cols-2 gap-3 text-[11px]">
                <div><p className="text-muted">Site URL</p><a href={s.site_url} target="_blank" rel="noreferrer" className="flex items-center gap-1 truncate text-primary hover:underline">{s.site_url}<ExternalLink className="h-2.5 w-2.5" /></a></div>
                <div><p className="text-muted">Admin user</p><p className="font-mono">{s.admin_user}</p></div>
                <div><p className="text-muted">Document root</p><p className="truncate font-mono text-[10px]">{s.path}</p></div>
                <div><p className="text-muted">Checked</p><p>{s.last_checked_at ? formatDate(s.last_checked_at, false) : 'Never'}</p></div>
              </div>
              {s.last_error && <p className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[11px] text-danger">{s.last_error}</p>}
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="secondary" loading={busyId === s.id} onClick={() => void check(s)} icon={<RefreshCw className="h-3.5 w-3.5" />}>Check</Button>
                <Button size="sm" variant="secondary" loading={busyId === s.id} onClick={() => void action(s, 'update_core')}>Update core</Button>
                <Button size="sm" variant="secondary" loading={busyId === s.id} onClick={() => void action(s, 'update_plugins')}>Update plugins</Button>
                <Button size="sm" variant="ghost" onClick={() => void action(s, 'cache_flush')}>Flush cache</Button>
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void remove(s)} icon={<Trash2 className="h-3.5 w-3.5" />}>Remove</Button>
              </div>
            </CardBody>
          </Card>
        ))}
      </div>

      <InstallWordpressModal open={installOpen} onOpenChange={setInstallOpen} accountId={accountId} onInstalled={(creds) => { setInstallOpen(false); setCredentials(creds); void qc.invalidateQueries({ queryKey: ['wordpress', accountId] }); }} />
      <Modal open={Boolean(credentials)} onOpenChange={(v) => !v && setCredentials(null)} title="WordPress is ready" description="Store these credentials now. Passwords are never shown again." footer={<Button onClick={() => setCredentials(null)}>Done</Button>}>
        {credentials && (
          <div className="space-y-2 text-[12px]">
            {[['Site', credentials.site], ['Admin user', credentials.admin_user], ['Admin password', credentials.admin_password], ['Database', credentials.db?.name], ['Database user', credentials.db?.user], ['Database password', credentials.db?.password]].filter(([, v]) => v).map(([k, v]) => (
              <div key={String(k)} className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
                <span className="text-muted">{k}</span>
                <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px]"><span className="truncate">{v}</span><CopyButton value={String(v)} label="" /></span>
              </div>
            ))}
            <p className="pt-1 text-[11px] text-muted">Open <span className="font-mono">{credentials.site}/wp-admin</span> to sign in.</p>
          </div>
        )}
      </Modal>
    </>
  );
}

function InstallWordpressModal({ open, onOpenChange, accountId, onInstalled }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; onInstalled: (c: { site: string; admin_user: string; admin_password?: string; db?: { name: string; user: string; password?: string } }) => void }) {
  const domains = useQuery({ queryKey: ['domains', accountId], queryFn: () => api<{ items: DomainLite[] }>('/domains', { query: { account_id: accountId } }), enabled: open && Boolean(accountId) });
  const [form, setForm] = useState({ domain_id: '', title: 'My WordPress site', admin_user: 'admin', admin_email: '', admin_password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedDomain = domains.data?.items.find((d) => d.id === form.domain_id) ?? domains.data?.items[0];

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const res = await api<{ site_url: string; admin_user: string; admin_password?: string; database?: { name: string; user: string; password?: string } }>('/wordpress/install', {
        json: { account_id: accountId, domain_id: form.domain_id || selectedDomain?.id, title: form.title, admin_user: form.admin_user, admin_email: form.admin_email, admin_password: form.admin_password || undefined },
      });
      onInstalled({ site: res.site_url, admin_user: res.admin_user, admin_password: res.admin_password, db: res.database });
    } catch (err) { setError(apiErrorMessage(err)); } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Install WordPress" description="Downloads WordPress, creates a dedicated MySQL database and configures the site." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!selectedDomain || !form.admin_email}>Install</Button></>}>
      <div className="space-y-4">
        {error && <div className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
        <Field label="Domain" required>
          <Select value={form.domain_id || selectedDomain?.id || ''} onChange={(e) => setForm({ ...form, domain_id: e.target.value })}>
            {domains.data?.items.map((d) => <option key={d.id} value={d.id}>{d.name}{d.ssl_status === 'active' ? ' · HTTPS' : ''}</option>)}
          </Select>
        </Field>
        {selectedDomain?.ssl_status !== 'active' && <p className="text-[11px] text-warning">This domain has no active certificate. WordPress will use HTTPS URLs; install SSL first.</p>}
        <Field label="Site title" required><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Admin username" required><Input value={form.admin_user} onChange={(e) => setForm({ ...form, admin_user: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} /></Field>
          <Field label="Admin email" required><Input type="email" value={form.admin_email} onChange={(e) => setForm({ ...form, admin_email: e.target.value })} placeholder="you@example.com" /></Field>
        </div>
        <Field label="Admin password" hint="Leave blank to generate a strong password."><Input type="password" value={form.admin_password} onChange={(e) => setForm({ ...form, admin_password: e.target.value })} /></Field>
        <p className="flex items-center gap-1.5 text-[11px] text-muted"><ShieldCheck className="h-3.5 w-3.5 text-success" /> Database credentials are generated and encrypted at rest.</p>
      </div>
    </Modal>
  );
}
