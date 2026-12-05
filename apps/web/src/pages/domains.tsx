import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ExternalLink, Globe2, Lock, MoreHorizontal, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatDate, titleCase } from '../lib/utils';
import { usePhpVersions } from '../lib/use-php-versions';
import { Badge, Button, ConfirmDialog, Field, Input, Menu, MenuItem, Modal, PageHeader, Select, Switch } from '../components/ui';
import { StatusBadge } from '../components/data-table';
import { DomainSettingsModal } from '../components/domain-settings';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface DomainRow {
  id: string;
  name: string;
  type: string;
  docroot: string;
  php_version: string | null;
  ssl_status: string;
  created_at: string;
}

export function DomainsPage() {
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [deleting, setDeleting] = useState<DomainRow | null>(null);
  const [phpTarget, setPhpTarget] = useState<DomainRow | null>(null);
  const [settingsTarget, setSettingsTarget] = useState<DomainRow | null>(null);
  const [phpVersion, setPhpVersion] = useState('');
  const [busy, setBusy] = useState(false);
  const php = usePhpVersions({ accountId });
  const phpVersions = php.data?.versions ?? [];

  useEffect(() => {
    if (!phpTarget || !phpVersions.length) return;
    setPhpVersion((current) => current && phpVersions.includes(current) ? current : phpVersions[0]!);
  }, [phpTarget, phpVersions]);

  const domains = useQuery({
    queryKey: ['domains', accountId],
    queryFn: () => api<{ items: DomainRow[] }>('/domains', { query: { account_id: accountId } }),
    enabled: Boolean(accountId),
  });

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/domains/${deleting.id}`, { method: 'DELETE' });
      toast.success('Domain removed');
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['domains'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const setPhp = async () => {
    if (!phpTarget) return;
    setBusy(true);
    try {
      await api(`/domains/${phpTarget.id}`, { method: 'PATCH', json: { php_version: phpVersion } });
      toast.success(`PHP changed to ${phpVersion}`);
      setPhpTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['domains'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Domains"
        description={selected ? `Websites served for ${selected.domain}.` : 'Every website attached to the selected account.'}
        actions={
          <>
            <AccountPicker />
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)} disabled={!accountId}>Add domain</Button>
          </>
        }
      />

      <div className="overflow-hidden rounded-2xl border border-border bg-surface">
        <div className="grid grid-cols-[1.4fr_90px_1fr_80px_120px_40px] gap-2 border-b border-border bg-surface-2/60 px-4 py-2.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-muted max-lg:hidden">
          <span>Domain</span><span>Type</span><span>Document root</span><span>PHP</span><span>SSL</span><span />
        </div>
        {domains.isLoading && <div className="p-5 text-xs text-muted">Loading domains…</div>}
        {domains.data?.items.map((d) => (
          <div key={d.id} className="grid grid-cols-1 items-center gap-2 border-b border-border/60 px-4 py-3 transition last:border-0 hover:bg-surface-2/40 lg:grid-cols-[1.4fr_90px_1fr_80px_120px_40px]">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-surface-2"><Globe2 className="h-3.5 w-3.5 text-muted" /></span>
              <div className="min-w-0">
                <a href={`https://${d.name}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 truncate text-[13px] font-medium hover:text-primary">{d.name}<ExternalLink className="h-2.5 w-2.5 opacity-40" /></a>
                <p className="text-[10px] text-muted">Added {formatDate(d.created_at, false)}</p>
              </div>
            </div>
            <Badge tone={d.type === 'primary' ? 'primary' : 'neutral'}>{titleCase(d.type)}</Badge>
            <span className="truncate font-mono text-[10.5px] text-muted">{d.docroot}</span>
            <span className="text-[11px] text-muted">{d.php_version ? `PHP ${d.php_version}` : '—'}</span>
            <div className="flex items-center gap-1.5">
              <Badge tone={d.ssl_status === 'active' ? 'success' : d.ssl_status === 'failed' ? 'danger' : 'neutral'} dot>
                {d.ssl_status === 'active' ? 'HTTPS' : titleCase(d.ssl_status)}
              </Badge>
            </div>
            <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-4 w-4" /></Button>}>
              <MenuItem icon={<ExternalLink className="h-3.5 w-3.5" />} onSelect={() => window.open(`https://${d.name}`, '_blank')}>Visit site</MenuItem>
              <MenuItem icon={<ShieldCheck className="h-3.5 w-3.5" />} onSelect={() => setSettingsTarget(d)}>Website settings</MenuItem>
              <MenuItem icon={<RefreshCw className="h-3.5 w-3.5" />} onSelect={() => { setPhpTarget(d); setPhpVersion(d.php_version ?? phpVersions[0] ?? ''); }}>Change PHP version</MenuItem>
              <MenuItem icon={<ShieldCheck className="h-3.5 w-3.5" />} onSelect={() => { window.location.href = `/ssl?account=${accountId}`; }}>Manage SSL</MenuItem>
              {d.type !== 'primary' && (
                <>
                  <MenuItem icon={<Lock className="h-3.5 w-3.5" />} onSelect={() => { window.location.href = `/dns?account=${accountId}`; }}>DNS records</MenuItem>
                  <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleting(d)}>Remove domain</MenuItem>
                </>
              )}
            </Menu>
          </div>
        ))}
        {!domains.isLoading && !domains.data?.items.length && (
          <div className="px-6 py-14 text-center"><Globe2 className="mx-auto mb-2 h-7 w-7 text-muted-soft" /><p className="text-sm font-medium">No domains yet</p><p className="mt-1 text-xs text-muted">Add an addon or subdomain to serve another website.</p></div>
        )}
      </div>

      <AddDomainModal open={createOpen} onOpenChange={setCreateOpen} accountId={accountId} phpVersions={phpVersions} onCreated={() => { setCreateOpen(false); void queryClient.invalidateQueries({ queryKey: ['domains'] }); }} />
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title={`Remove ${deleting?.name}?`} description="The website vhost is deleted. DNS records are removed unless kept manually. Files are not deleted." confirmLabel="Remove domain" loading={busy} onConfirm={remove} />
      <Modal open={Boolean(phpTarget)} onOpenChange={(v) => !v && setPhpTarget(null)} title="Change PHP version" description={phpTarget?.name} footer={<><Button variant="ghost" onClick={() => setPhpTarget(null)}>Cancel</Button><Button loading={busy} disabled={!phpVersion} onClick={() => void setPhp()}>Apply</Button></>}>
        <Field label="PHP version" hint={phpVersions.length ? 'Detected on this account’s node.' : 'No PHP-FPM version detected on this node.'}>
          <Select value={phpVersion} onChange={(e) => setPhpVersion(e.target.value)} disabled={!phpVersions.length}>
            {!phpVersions.length && <option value="">No PHP-FPM version detected</option>}
            {phpVersions.map((v) => <option key={v} value={v}>PHP {v} (FPM)</option>)}
          </Select>
        </Field>
      </Modal>
      <DomainSettingsModal domainId={settingsTarget?.id ?? null} domainName={settingsTarget?.name ?? ''} open={Boolean(settingsTarget)} onOpenChange={(v) => !v && setSettingsTarget(null)} />
    </>
  );
}

function AddDomainModal({ open, onOpenChange, accountId, phpVersions, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; phpVersions: string[]; onCreated: () => void }) {
  const [form, setForm] = useState({ name: '', type: 'addon', php_version: '', create_dns: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !phpVersions.length) return;
    setForm((current) => current.php_version && phpVersions.includes(current.php_version)
      ? current
      : { ...current, php_version: phpVersions[0]! });
  }, [open, phpVersions]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/domains', { json: { account_id: accountId, ...form } });
      toast.success('Domain created and vhost deployed');
      onCreated();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Add domain" description="Creates a virtual host, document root and optional DNS zone." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.name || !form.php_version} icon={<Check className="h-4 w-4" />}>Create domain</Button></>}>
      <div className="space-y-4">
        {error && <div className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
        <Field label="Domain name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase() })} placeholder="shop.example.com" /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Type">
            <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              <option value="addon">Addon domain</option>
              <option value="subdomain">Subdomain</option>
              <option value="alias">Alias / parked</option>
            </Select>
          </Field>
          <Field label="PHP version" hint={phpVersions.length ? 'Detected on this account’s node.' : 'No PHP-FPM version detected on this node.'}>
            <Select value={form.php_version} onChange={(e) => setForm({ ...form, php_version: e.target.value })} disabled={!phpVersions.length}>
              {!phpVersions.length && <option value="">No PHP-FPM version detected</option>}
              {phpVersions.map((v) => <option key={v} value={v}>PHP {v}</option>)}
            </Select>
          </Field>
        </div>
        <Switch checked={form.create_dns} onCheckedChange={(v) => setForm({ ...form, create_dns: v })} label="Create DNS zone with default records" />
      </div>
    </Modal>
  );
}
