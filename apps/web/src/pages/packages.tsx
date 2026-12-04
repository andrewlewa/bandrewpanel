import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Boxes, Check, Cpu, Gauge, HardDrive, Mail, MoreHorizontal, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { usePhpVersions } from '../lib/use-php-versions';
import { formatBytes, mbToBytes } from '../lib/utils';
import { Badge, Button, Card, CardBody, ConfirmDialog, EmptyState, Field, Input, Menu, MenuItem, Modal, PageHeader, Select, Switch, Textarea } from '../components/ui';

interface PackageRow {
  id: string;
  name: string;
  description: string | null;
  disk_mb: number;
  bandwidth_mb: number;
  max_domains: number;
  max_subdomains: number;
  max_email: number;
  max_databases: number;
  max_ftp: number;
  max_cron: number;
  max_processes: number;
  cpu_percent: number;
  memory_mb: number;
  io_mbps: number;
  inode_limit: number;
  php_versions: string[];
  shell_access: boolean;
  price_cents: number;
  is_reseller: boolean;
  account_count: number;
}

const blank = {
  name: '', description: '', disk_mb: 5120, bandwidth_mb: 102400, max_domains: 3, max_subdomains: 10, max_email: 10,
  max_databases: 5, max_ftp: 3, max_cron: 10, max_processes: 25, cpu_percent: 100, memory_mb: 1024, io_mbps: 25,
  inode_limit: 100000, php_versions: [] as string[], shell_access: false, price_cents: 500, is_reseller: false,
};

export function PackagesPage() {
  const { session } = useAuth();
  const isAdmin = session?.user.role === 'admin';
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<PackageRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<PackageRow | null>(null);
  const [busy, setBusy] = useState(false);

  const packages = useQuery({ queryKey: ['packages'], queryFn: () => api<{ items: PackageRow[] }>('/packages') });

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/packages/${deleting.id}`, { method: 'DELETE' });
      toast.success('Package deleted');
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['packages'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Hosting packages"
        description="Reusable plans that define resource limits, features and pricing for accounts and resellers."
        actions={isAdmin ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>New package</Button> : undefined}
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {packages.data?.items.map((p) => (
          <Card key={p.id} className="overflow-hidden transition-colors hover:border-border-strong">
            <CardBody>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-[16px] font-semibold tracking-[-0.02em]">{p.name}</h3>
                    {p.is_reseller && <Badge tone="primary">Reseller</Badge>}
                  </div>
                  <p className="mt-1 line-clamp-2 min-h-[32px] text-[12px] text-muted">{p.description ?? 'No description'}</p>
                </div>
                {isAdmin && (
                  <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-4 w-4" /></Button>}>
                    <MenuItem icon={<Pencil className="h-3.5 w-3.5" />} onSelect={() => setEditing(p)}>Edit package</MenuItem>
                    <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleting(p)}>Delete package</MenuItem>
                  </Menu>
                )}
              </div>

              <div className="mt-5 flex items-end justify-between">
                <div>
                  <p className="text-[10px] uppercase tracking-[0.08em] text-muted">Monthly</p>
                  <p className="mt-1 text-[24px] font-semibold tracking-[-0.03em]">${(p.price_cents / 100).toFixed(2)}</p>
                </div>
                <Badge tone="neutral"><Users className="h-3 w-3" /> {p.account_count} accounts</Badge>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-2.5">
                {[
                  { icon: HardDrive, label: 'Disk', value: formatBytes(mbToBytes(p.disk_mb)) },
                  { icon: Gauge, label: 'Bandwidth', value: formatBytes(mbToBytes(p.bandwidth_mb)) },
                  { icon: Mail, label: 'Mailboxes', value: p.max_email },
                  { icon: Boxes, label: 'Databases', value: p.max_databases },
                  { icon: Users, label: 'Domains', value: p.max_domains },
                  { icon: Cpu, label: 'CPU / RAM', value: `${p.cpu_percent}% · ${p.memory_mb}MB` },
                ].map((m) => (
                  <div key={m.label} className="rounded-lg border border-border bg-surface-2/40 px-2.5 py-2">
                    <m.icon className="mb-1 h-3 w-3 text-muted" />
                    <p className="truncate text-[12px] font-medium">{m.value}</p>
                    <p className="text-[10px] text-muted">{m.label}</p>
                  </div>
                ))}
              </div>

              <div className="mt-4 flex flex-wrap gap-1">
                {p.php_versions?.map((v) => <Badge key={v} tone="neutral">PHP {v}</Badge>)}
                {p.shell_access && <Badge tone="warning">Shell</Badge>}
              </div>
            </CardBody>
          </Card>
        ))}
        {!packages.isLoading && !packages.data?.items.length && (
          <Card className="col-span-full">
            <EmptyState icon={<Boxes className="h-4 w-4" />} title="No packages yet" description="Create a package to define limits and features for new accounts." action={isAdmin ? <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>New package</Button> : undefined} />
          </Card>
        )}
      </div>

      <PackageModal open={creating || Boolean(editing)} onOpenChange={(v) => { if (!v) { setCreating(false); setEditing(null); } }} initial={editing} />
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title={`Delete ${deleting?.name}?`} description="Packages assigned to active accounts cannot be deleted." confirmLabel="Delete package" loading={busy} onConfirm={remove} />
    </>
  );
}

function PackageModal({ open, onOpenChange, initial }: { open: boolean; onOpenChange: (v: boolean) => void; initial: PackageRow | null }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Record<string, unknown>>(initial ? { ...initial } : { ...blank });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const php = usePhpVersions();
  const versions = php.data?.versions ?? [];
  const selectedPhp = (form.php_versions as string[] | undefined)?.[0] ?? '';

  useEffect(() => {
    if (open && versions.length && (!selectedPhp || !versions.includes(selectedPhp))) {
      setForm((current) => ({ ...current, php_versions: [versions[0]] }));
    }
  }, [open, versions, selectedPhp]);

  const set = (key: string, value: unknown) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        ...form,
        name: String(form.name),
        description: form.description || null,
        php_versions: form.php_versions,
      };
      delete (payload as Record<string, unknown>).id;
      delete (payload as Record<string, unknown>).account_count;
      if (initial) await api(`/packages/${initial.id}`, { method: 'PATCH', json: payload });
      else await api('/packages', { json: payload });
      toast.success(initial ? 'Package updated' : 'Package created');
      await queryClient.invalidateQueries({ queryKey: ['packages'] });
      onOpenChange(false);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={initial ? `Edit ${initial.name}` : 'Create hosting package'}
      size="lg"
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!selectedPhp} icon={<Check className="h-4 w-4" />}>{initial ? 'Save changes' : 'Create package'}</Button></>}
    >
      <div className="space-y-4">
        {error && <div className="rounded-xl border border-danger/25 bg-danger-soft px-3 py-2.5 text-[12px] text-danger">{error}</div>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required><Input value={String(form.name ?? '')} onChange={(e) => set('name', e.target.value)} placeholder="Business" /></Field>
          <Field label="Monthly price (cents)"><Input type="number" value={Number(form.price_cents ?? 0)} onChange={(e) => set('price_cents', Number(e.target.value))} /></Field>
        </div>
        <Field label="Description"><Textarea rows={2} value={String(form.description ?? '')} onChange={(e) => set('description', e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Disk (MB)"><Input type="number" value={Number(form.disk_mb)} onChange={(e) => set('disk_mb', Number(e.target.value))} /></Field>
          <Field label="Bandwidth (MB)"><Input type="number" value={Number(form.bandwidth_mb)} onChange={(e) => set('bandwidth_mb', Number(e.target.value))} /></Field>
          <Field label="Inode limit"><Input type="number" value={Number(form.inode_limit)} onChange={(e) => set('inode_limit', Number(e.target.value))} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Max domains"><Input type="number" value={Number(form.max_domains)} onChange={(e) => set('max_domains', Number(e.target.value))} /></Field>
          <Field label="Max subdomains"><Input type="number" value={Number(form.max_subdomains)} onChange={(e) => set('max_subdomains', Number(e.target.value))} /></Field>
          <Field label="Max mailboxes"><Input type="number" value={Number(form.max_email)} onChange={(e) => set('max_email', Number(e.target.value))} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Max databases"><Input type="number" value={Number(form.max_databases)} onChange={(e) => set('max_databases', Number(e.target.value))} /></Field>
          <Field label="Max FTP"><Input type="number" value={Number(form.max_ftp)} onChange={(e) => set('max_ftp', Number(e.target.value))} /></Field>
          <Field label="Max cron jobs"><Input type="number" value={Number(form.max_cron)} onChange={(e) => set('max_cron', Number(e.target.value))} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="CPU (%)"><Input type="number" value={Number(form.cpu_percent)} onChange={(e) => set('cpu_percent', Number(e.target.value))} /></Field>
          <Field label="Memory (MB)"><Input type="number" value={Number(form.memory_mb)} onChange={(e) => set('memory_mb', Number(e.target.value))} /></Field>
          <Field label="Processes"><Input type="number" value={Number(form.max_processes)} onChange={(e) => set('max_processes', Number(e.target.value))} /></Field>
          <Field label="I/O (MB/s)"><Input type="number" value={Number(form.io_mbps)} onChange={(e) => set('io_mbps', Number(e.target.value))} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="PHP versions">
            <Select value={selectedPhp} onChange={(e) => set('php_versions', [e.target.value])} disabled={!versions.length}>
              {!versions.length && <option value="">No PHP-FPM version detected</option>}
              {versions.map((v) => <option key={v} value={v}>PHP {v}</option>)}
            </Select>
          </Field>
          <div className="flex flex-col justify-end gap-2 pb-1">
            <Switch checked={Boolean(form.shell_access)} onCheckedChange={(v) => set('shell_access', v)} label="SSH shell access" />
            <Switch checked={Boolean(form.is_reseller)} onCheckedChange={(v) => set('is_reseller', v)} label="Reseller package" />
          </div>
        </div>
      </div>
    </Modal>
  );
}
