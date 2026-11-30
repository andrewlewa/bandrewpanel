import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, CalendarClock, Check, Clock, HardDrive, MoreHorizontal, Plus, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatBytes, formatDate, relativeTime, statusTone, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, ConfirmDialog, Field, Input, Menu, MenuItem, Modal, PageHeader, Select } from '../components/ui';
import { StatusBadge } from '../components/data-table';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface BackupRow { id: string; kind: string; destination: string; status: string; size_mb: number; path: string | null; created_at: string; expires_at: string | null; error: string | null }
interface Schedule { id: string; frequency: string; hour: number; retention_days: number; enabled: boolean; last_run_at: string | null }

export function BackupsPage() {
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [restoring, setRestoring] = useState<BackupRow | null>(null);
  const [deleting, setDeleting] = useState<BackupRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [schedule, setSchedule] = useState({ frequency: 'daily', hour: 2, retention_days: 14 });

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
    </>
  );
}
