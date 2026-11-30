import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Clock3, MoreHorizontal, Pause, Play, Plus, Terminal, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, relativeTime } from '../lib/utils';
import { Badge, Button, Card, CardHeader, CardTitle, ConfirmDialog, Field, Input, Menu, MenuItem, Modal, PageHeader, Select, Switch } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface CronRow { id: string; minute: string; hour: string; day: string; month: string; weekday: string; command: string; comment: string | null; enabled: boolean; last_run_at: string | null; last_status: string | null }

function scheduleLabel(j: CronRow): string {
  if (j.minute !== '*' && j.hour === '*' && j.day === '*' && j.month === '*' && j.weekday === '*') return `Every hour at minute ${j.minute}`;
  if (j.minute === '0' && j.hour === '*' && j.day === '*' && j.weekday === '*') return 'Every hour';
  if (j.minute === '0' && j.hour === '0' && j.day === '*' && j.weekday === '*') return 'Every day at midnight';
  if (j.minute === '0' && j.hour === '0' && j.weekday === '1') return 'Every Monday at midnight';
  return `${j.minute} ${j.hour} ${j.day} ${j.month} ${j.weekday}`;
}

export function CronPage() {
  const { session } = useAuth();
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [create, setCreate] = useState(false);
  const [editing, setEditing] = useState<CronRow | null>(null);
  const [deleting, setDeleting] = useState<CronRow | null>(null);
  const [busy, setBusy] = useState(false);

  const data = useQuery({
    queryKey: ['cron', accountId],
    queryFn: () => api<{ items: CronRow[]; limit: number }>('/cron', { query: { account_id: accountId } }),
    enabled: Boolean(accountId),
  });

  const toggle = async (job: CronRow) => {
    try {
      await api(`/cron/${job.id}`, { method: 'PATCH', json: { enabled: !job.enabled } });
      await queryClient.invalidateQueries({ queryKey: ['cron', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/cron/${deleting.id}`, { method: 'DELETE' });
      toast.success('Cron job deleted');
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['cron', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const runNow = async (job: CronRow) => {
    try {
      const res = await api<{ stdout: string; stderr: string; exit_code: number }>(`/cron/${job.id}/run`, { method: 'POST' });
      toast.success(`Command finished with exit ${res.exit_code}`, { description: (res.stdout || res.stderr).slice(0, 160) });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  return (
    <>
      <PageHeader
        title="Cron jobs"
        description={selected ? `Scheduled commands for ${selected.username}, written to the system crontab.` : 'Scheduled commands for the account.'}
        actions={<><AccountPicker /><Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreate(true)} disabled={!accountId}>New cron job</Button></>}
      />

      <Card className="overflow-hidden">
        <CardHeader action={<Badge tone="neutral">{data.data?.items.length ?? 0} / {data.data?.limit ?? 0}</Badge>}><CardTitle subtitle="Runs as the hosting user, never as root">Scheduled jobs</CardTitle></CardHeader>
        <div className="divide-y divide-border">
          {data.data?.items.map((job) => (
            <div key={job.id} className="flex flex-col gap-2 px-5 py-3 lg:flex-row lg:items-center">
              <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${job.enabled ? 'bg-primary-soft text-primary' : 'bg-surface-2 text-muted'}`}><Clock3 className="h-3.5 w-3.5" /></span>
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] font-medium">{job.comment || scheduleLabel(job)}</p>
                <p className="truncate font-mono text-[10.5px] text-muted">{job.command}</p>
                <p className="mt-0.5 text-[10px] text-muted-soft">{job.minute} {job.hour} {job.day} {job.month} {job.weekday} · last run {job.last_run_at ? relativeTime(job.last_run_at) : 'never'}</p>
              </div>
              <div className="flex items-center gap-2">
                <Switch checked={job.enabled} onCheckedChange={() => void toggle(job)} />
                <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-4 w-4" /></Button>}>
                  {session?.user.role === 'admin' && <MenuItem icon={<Terminal className="h-3.5 w-3.5" />} onSelect={() => void runNow(job)}>Run now</MenuItem>}
                  <MenuItem icon={<Play className="h-3.5 w-3.5" />} onSelect={() => setEditing(job)}>Edit job</MenuItem>
                  <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleting(job)}>Delete</MenuItem>
                </Menu>
              </div>
            </div>
          ))}
          {!data.isLoading && !data.data?.items.length && <div className="px-5 py-14 text-center"><Clock3 className="mx-auto mb-2 h-7 w-7 text-muted-soft" /><p className="text-sm font-medium">No cron jobs</p><p className="mt-1 text-xs text-muted">Schedule maintenance, backups or application tasks.</p></div>}
        </div>
      </Card>

      <CronModal open={create || Boolean(editing)} onOpenChange={(v) => { if (!v) { setCreate(false); setEditing(null); } }} accountId={accountId} job={editing} onSaved={() => { setCreate(false); setEditing(null); void queryClient.invalidateQueries({ queryKey: ['cron', accountId] }); }} />
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title="Delete cron job?" description={deleting?.command} confirmLabel="Delete job" loading={busy} onConfirm={remove} />
    </>
  );
}

function CronModal({ open, onOpenChange, accountId, job, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; job: CronRow | null; onSaved: () => void }) {
  const [form, setForm] = useState({ minute: job?.minute ?? '0', hour: job?.hour ?? '0', day: '*', month: '*', weekday: '*', command: job?.command ?? '', comment: job?.comment ?? '', enabled: job?.enabled ?? true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const presets = [
    { label: 'Every 5 minutes', minute: '*/5', hour: '*', day: '*', weekday: '*' },
    { label: 'Hourly', minute: '0', hour: '*', day: '*', weekday: '*' },
    { label: 'Daily at midnight', minute: '0', hour: '0', day: '*', weekday: '*' },
    { label: 'Weekly (Monday)', minute: '0', hour: '0', day: '*', weekday: '1' },
  ];

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (job) await api(`/cron/${job.id}`, { method: 'PATCH', json: form });
      else await api('/cron', { json: { account_id: accountId, ...form } });
      toast.success(job ? 'Cron job updated' : 'Cron job created');
      onSaved();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={job ? 'Edit cron job' : 'New cron job'} description="The command runs as the hosting user with the account's shell environment." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.command} icon={<Check className="h-4 w-4" />}>{job ? 'Save job' : 'Create job'}</Button></>}>
      <div className="space-y-4">
        {error && <div className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button key={p.label} onClick={() => setForm({ ...form, minute: p.minute, hour: p.hour, day: p.day, weekday: p.weekday })} className="rounded-full border border-border px-2.5 py-1 text-[11px] text-muted transition hover:border-primary/30 hover:text-primary">{p.label}</button>
          ))}
        </div>
        <div className="grid grid-cols-5 gap-2">
          {(['minute', 'hour', 'day', 'month', 'weekday'] as const).map((field) => (
            <Field key={field} label={field[0]!.toUpperCase() + field.slice(1)}><Input value={form[field]} onChange={(e) => setForm({ ...form, [field]: e.target.value })} className="text-center font-mono" /></Field>
          ))}
        </div>
        <Field label="Command" required hint="Runs as the account user. Example: php /home/user/public_html/cron.php">
          <Input value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} className="font-mono text-[12px]" />
        </Field>
        <Field label="Comment"><Input value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} placeholder="Nightly cache warm" /></Field>
        <Switch checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} label="Job is enabled" />
      </div>
    </Modal>
  );
}
