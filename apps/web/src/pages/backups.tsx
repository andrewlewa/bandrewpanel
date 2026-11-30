import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, CalendarClock, Check, Cloud, Clock, HardDrive, MoreHorizontal, Plus, RefreshCw, RotateCcw, Trash2, Upload } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatBytes, formatDate, relativeTime, statusTone, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, ConfirmDialog, Field, Input, Menu, MenuItem, Modal, PageHeader, Select } from '../components/ui';
import { StatusBadge } from '../components/data-table';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';
import { useAuth } from '../lib/auth';

interface BackupRow { id: string; kind: string; destination: string; status: string; size_mb: number; path: string | null; created_at: string; expires_at: string | null; error: string | null }
interface Schedule { id: string; frequency: string; hour: number; retention_days: number; enabled: boolean; last_run_at: string | null }
interface Destination { id: string; name: string; kind: string; enabled: boolean }

export function BackupsPage() {
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [restoring, setRestoring] = useState<BackupRow | null>(null);
  const [deleting, setDeleting] = useState<BackupRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [schedule, setSchedule] = useState({ frequency: 'daily', hour: 2, retention_days: 14 });
  const [destOpen, setDestOpen] = useState(false);
  const [destForm, setDestForm] = useState({ name: '', kind: 'sftp', host: '', user: '', password: '', path: '/backups', bucket: '', prefix: 'bpanel', endpoint: '', access_key: '', secret_key: '' });
  const [uploading, setUploading] = useState<BackupRow | null>(null);
  const [uploadDest, setUploadDest] = useState('');
  const isAdmin = useAuth().session?.user.role === 'admin';

  const destinations = useQuery({
    queryKey: ['backup-destinations'],
    queryFn: () => api<{ items: Destination[] }>('/backups/destinations'),
    enabled: isAdmin,
  });

  const data = useQuery({
    queryKey: ['backups', accountId],
    queryFn: () => api<{ items: BackupRow[]; schedules?: Schedule[] }>('/backups', { query: { account_id: accountId } }),
    enabled: Boolean(accountId),
  });

  const create = async (kind: 'full' | 'files') => {
    setBusy(true);
    try {
      const res = await api<{ size_bytes: number }>('/backups', { json: { account_id: accountId, kind } });
      toast.success('Backup completed', { description: formatBytes(res.size_bytes) });
      setCreateOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['backups', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!restoring) return;
    setBusy(true);
    try {
      await api(`/backups/${restoring.id}/restore`, { method: 'POST' });
      toast.success('Backup restored');
      setRestoring(null);
      await queryClient.invalidateQueries({ queryKey: ['backups', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/backups/${deleting.id}`, { method: 'DELETE' });
      toast.success('Backup deleted');
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['backups', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saveSchedule = async () => {
    setBusy(true);
    try {
      await api('/backups/schedules', { json: { account_id: accountId, ...schedule } });
      toast.success('Backup schedule saved');
      await queryClient.invalidateQueries({ queryKey: ['backups', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saveDest = async () => {
    setBusy(true);
    try {
      const config = destForm.kind === 's3'
        ? { endpoint: destForm.endpoint || undefined, bucket: destForm.bucket, prefix: destForm.prefix, access_key: destForm.access_key, secret_key: destForm.secret_key }
        : { host: destForm.host, user: destForm.user, password: destForm.password, path: destForm.path };
      await api('/backups/destinations', { json: { name: destForm.name, kind: destForm.kind, config } });
      toast.success('Storage destination saved');
      setDestOpen(false);
      setDestForm({ ...destForm, name: '', host: '', user: '', password: '', bucket: '', access_key: '', secret_key: '' });
      await queryClient.invalidateQueries({ queryKey: ['backup-destinations'] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };

  const upload = async () => {
    if (!uploading || !uploadDest) return;
    setBusy(true);
    try {
      await api(`/backups/${uploading.id}/upload`, { json: { destination_id: uploadDest } });
      toast.success('Backup uploaded off-site');
      setUploading(null);
      await queryClient.invalidateQueries({ queryKey: ['backups', accountId] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader
        title="Backups"
        description={selected ? `Snapshots of ${selected.username}'s home directory, created by the node agent.` : 'Account snapshots and restore points.'}
        actions={<><AccountPicker /><Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)} disabled={!accountId}>Create backup</Button></>}
      />

      <div className="grid gap-5 xl:grid-cols-[1fr_330px]">
        <Card className="overflow-hidden">
          <CardHeader action={<Badge tone="neutral">{data.data?.items.length ?? 0} snapshots</Badge>}><CardTitle subtitle="Stored on the node under /var/backups/bpanel">Backup history</CardTitle></CardHeader>
          <div className="divide-y divide-border">
            {data.data?.items.map((b) => (
              <div key={b.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center">
                <span className={`grid h-8 w-8 place-items-center rounded-lg ${b.status === 'completed' ? 'bg-success-soft text-success' : b.status === 'failed' ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning'}`}><Archive className="h-3.5 w-3.5" /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2"><p className="text-[12.5px] font-medium">{titleCase(b.kind)} backup</p><StatusBadge status={b.status} /></div>
                  <p className="truncate text-[10.5px] text-muted">{formatDate(b.created_at)} · {formatBytes(b.size_mb * 1024 * 1024)} · {b.destination}</p>
                  {b.error && <p className="truncate text-[10px] text-danger">{b.error}</p>}
                </div>
                <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-4 w-4" /></Button>}>
                  <MenuItem icon={<RotateCcw className="h-3.5 w-3.5" />} onSelect={() => setRestoring(b)}>Restore backup</MenuItem>
                  {isAdmin && <MenuItem icon={<Upload className="h-3.5 w-3.5" />} onSelect={() => { setUploading(b); setUploadDest(destinations.data?.items[0]?.id ?? ''); }} disabled={!destinations.data?.items.length}>Upload off-site</MenuItem>}
                  <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleting(b)}>Delete backup</MenuItem>
                </Menu>
              </div>
            ))}
            {!data.isLoading && !data.data?.items.length && <div className="px-5 py-14 text-center"><Archive className="mx-auto mb-2 h-7 w-7 text-muted-soft" /><p className="text-sm font-medium">No backups yet</p><p className="mt-1 text-xs text-muted">Create a full snapshot before making changes.</p></div>}
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader action={<CalendarClock className="h-4 w-4 text-muted" />}><CardTitle subtitle="Automatic snapshots">Schedule</CardTitle></CardHeader>
            <CardBody className="space-y-3">
              {data.data?.schedules?.[0] ? (
                <div className="rounded-xl border border-success/20 bg-success-soft/50 px-3 py-2.5 text-[12px]">
                  <p className="font-medium text-success">{titleCase(data.data.schedules[0].frequency)} at {String(data.data.schedules[0].hour).padStart(2, '0')}:00</p>
                  <p className="mt-0.5 text-[11px] text-muted">Keep {data.data.schedules[0].retention_days} days · last run {data.data.schedules[0].last_run_at ? relativeTime(data.data.schedules[0].last_run_at) : 'never'}</p>
                </div>
              ) : <p className="text-[12px] text-muted">No automatic backups configured.</p>}
              <div className="grid grid-cols-2 gap-2">
                <Field label="Frequency"><Select value={schedule.frequency} onChange={(e) => setSchedule({ ...schedule, frequency: e.target.value })} size="sm"><option value="daily">Daily</option><option value="weekly">Weekly</option></Select></Field>
                <Field label="Hour (UTC)"><Input type="number" min={0} max={23} value={schedule.hour} onChange={(e) => setSchedule({ ...schedule, hour: Number(e.target.value) })} /></Field>
              </div>
              <Field label="Retention (days)"><Input type="number" min={1} max={365} value={schedule.retention_days} onChange={(e) => setSchedule({ ...schedule, retention_days: Number(e.target.value) })} /></Field>
              <Button size="sm" className="w-full" loading={busy} onClick={() => void saveSchedule()}>Save schedule</Button>
            </CardBody>
          </Card>
          {isAdmin && (
            <Card>
              <CardHeader action={<Button variant="ghost" size="icon-sm" onClick={() => setDestOpen(true)}><Plus className="h-4 w-4" /></Button>}><CardTitle subtitle="S3, SFTP, FTP or WebDAV">Off-site storage</CardTitle></CardHeader>
              <CardBody className="space-y-2">
                {destinations.data?.items.map((d) => (
                  <div key={d.id} className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-2">
                    <Cloud className="h-3.5 w-3.5 text-muted" />
                    <span className="min-w-0 flex-1 truncate text-[12px]">{d.name} <span className="text-muted">({d.kind})</span></span>
                    <Button variant="ghost" size="icon-sm" onClick={async () => { await api(`/backups/destinations/${d.id}`, { method: 'DELETE' }); await queryClient.invalidateQueries({ queryKey: ['backup-destinations'] }); }}><Trash2 className="h-3 w-3" /></Button>
                  </div>
                ))}
                {!destinations.data?.items.length && <p className="text-[12px] text-muted">Add a destination to upload snapshots off the node.</p>}
              </CardBody>
            </Card>
          )}
          <Card>
            <CardBody className="space-y-1.5 text-[11px] text-muted">
              <p className="mb-1 font-medium text-foreground">What is included</p>
              <p className="flex items-center gap-1.5"><Check className="h-3 w-3 text-success" /> Website files and configuration</p>
              <p className="flex items-center gap-1.5"><Check className="h-3 w-3 text-success" /> Excludes the local trash folder</p>
              <p className="flex items-center gap-1.5"><Clock className="h-3 w-3 text-muted" /> Database dumps are created per database</p>
              <p className="flex items-center gap-1.5"><HardDrive className="h-3 w-3 text-muted" /> Stored on the node, 0600</p>
            </CardBody>
          </Card>
        </div>
      </div>

      <Modal open={createOpen} onOpenChange={setCreateOpen} title="Create backup" description="Runs tar on the node agent. Large accounts may take a few minutes." footer={<><Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button><Button variant="secondary" loading={busy} onClick={() => void create('files')}>Files only</Button><Button loading={busy} onClick={() => void create('full')}>Full backup</Button></>}>
        <p className="text-sm text-muted">A full backup archives the account home directory. It does not stop websites, so files may change while the archive is created.</p>
      </Modal>
      <ConfirmDialog open={Boolean(restoring)} onOpenChange={(v) => !v && setRestoring(null)} title="Restore this backup?" description="Files will be extracted over the account home. Existing files with the same names are overwritten." confirmLabel="Restore" tone="primary" loading={busy} onConfirm={restore} />
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title="Delete this backup?" description="The archive is deleted from the node." confirmLabel="Delete" loading={busy} onConfirm={remove} />
      <Modal open={destOpen} onOpenChange={setDestOpen} title="Off-site destination" description="Credentials are encrypted with the panel key before they reach Postgres." footer={<><Button variant="ghost" onClick={() => setDestOpen(false)}>Cancel</Button><Button loading={busy} onClick={() => void saveDest()} disabled={!destForm.name.trim() || (destForm.kind === 's3' ? !destForm.bucket.trim() : !destForm.host.trim())}>Save destination</Button></>}>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name"><Input value={destForm.name} onChange={(e) => setDestForm({ ...destForm, name: e.target.value })} placeholder="Nightly S3" /></Field>
            <Field label="Protocol"><Select value={destForm.kind} onChange={(e) => setDestForm({ ...destForm, kind: e.target.value })}><option value="s3">S3 compatible</option><option value="sftp">SFTP</option><option value="ftp">FTP</option><option value="webdav">WebDAV</option></Select></Field>
          </div>
          {destForm.kind === 's3' ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Bucket"><Input value={destForm.bucket} onChange={(e) => setDestForm({ ...destForm, bucket: e.target.value })} /></Field>
                <Field label="Prefix"><Input value={destForm.prefix} onChange={(e) => setDestForm({ ...destForm, prefix: e.target.value })} /></Field>
              </div>
              <Field label="Endpoint" hint="Leave blank for AWS"><Input value={destForm.endpoint} onChange={(e) => setDestForm({ ...destForm, endpoint: e.target.value })} placeholder="https://s3.example.com" /></Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Access key"><Input value={destForm.access_key} onChange={(e) => setDestForm({ ...destForm, access_key: e.target.value })} /></Field>
                <Field label="Secret key"><Input type="password" value={destForm.secret_key} onChange={(e) => setDestForm({ ...destForm, secret_key: e.target.value })} /></Field>
              </div>
            </>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Host"><Input value={destForm.host} onChange={(e) => setDestForm({ ...destForm, host: e.target.value })} /></Field>
                <Field label="Remote path"><Input value={destForm.path} onChange={(e) => setDestForm({ ...destForm, path: e.target.value })} /></Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Username"><Input value={destForm.user} onChange={(e) => setDestForm({ ...destForm, user: e.target.value })} /></Field>
                <Field label="Password"><Input type="password" value={destForm.password} onChange={(e) => setDestForm({ ...destForm, password: e.target.value })} /></Field>
              </div>
            </>
          )}
        </div>
      </Modal>
      <Modal open={Boolean(uploading)} onOpenChange={(v) => !v && setUploading(null)} title="Upload backup" description="The agent streams the archive to the selected destination." footer={<><Button variant="ghost" onClick={() => setUploading(null)}>Cancel</Button><Button loading={busy} onClick={() => void upload()} disabled={!uploadDest}>Upload</Button></>}>
        <div className="space-y-3">
          <Field label="Destination"><Select value={uploadDest} onChange={(e) => setUploadDest(e.target.value)}>{(destinations.data?.items ?? []).map((d) => <option key={d.id} value={d.id}>{d.name} ({d.kind})</option>)}</Select></Field>
          <p className="text-[11px] text-muted">{uploading ? `${titleCase(uploading.kind)} backup from ${formatDate(uploading.created_at)}` : ''}</p>
        </div>
      </Modal>
    </>
  );
}
