import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, FileKey2, FolderOpen, KeyRound, Lock, MoreHorizontal, Plus, Server, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatDate } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, ConfirmDialog, CopyButton, Field, Input, Menu, MenuItem, Modal, PageHeader, Select } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface FtpRow { id: string; username: string; home_dir: string; quota_mb: number; status: string; created_at: string }
interface FtpData { items: FtpRow[]; ftp_available: boolean; sftp: { host: string; port: number; username: string; home: string } }

export function FtpPage() {
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [passwordTarget, setPasswordTarget] = useState<FtpRow | null>(null);
  const [deleting, setDeleting] = useState<FtpRow | null>(null);
  const [busy, setBusy] = useState(false);

  const data = useQuery({ queryKey: ['ftp', accountId], queryFn: () => api<FtpData>('/ftp', { query: { account_id: accountId } }), enabled: Boolean(accountId) });

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/ftp/${deleting.id}`, { method: 'DELETE' });
      toast.success('FTP account deleted');
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['ftp', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="FTP / SFTP"
        description={selected ? `File transfer accounts for ${selected.domain}.` : 'File transfer access for the account.'}
        actions={<><AccountPicker /><Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)} disabled={!accountId}>New FTP account</Button></>}
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card className="overflow-hidden">
          <CardHeader action={<Badge tone={data.data?.ftp_available ? 'success' : 'warning'} dot>{data.data?.ftp_available ? 'vsftpd active' : 'vsftpd unavailable'}</Badge>}><CardTitle subtitle="Chrooted FTP users with no SSH login">FTP accounts</CardTitle></CardHeader>
          <div className="divide-y divide-border">
            {data.data?.items.map((f) => (
              <div key={f.id} className="flex items-center gap-3 px-5 py-3">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-surface-2"><FolderOpen className="h-3.5 w-3.5 text-muted" /></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-[12px] font-medium">{f.username}</p>
                  <p className="truncate font-mono text-[10px] text-muted">{f.home_dir}</p>
                </div>
                <Badge tone={f.status === 'active' ? 'success' : 'warning'}>{f.status}</Badge>
                <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-4 w-4" /></Button>}>
                  <MenuItem icon={<KeyRound className="h-3.5 w-3.5" />} onSelect={() => setPasswordTarget(f)}>Change password</MenuItem>
                  <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleting(f)}>Delete account</MenuItem>
                </Menu>
              </div>
            ))}
            {!data.isLoading && !data.data?.items.length && <div className="px-5 py-14 text-center"><FolderOpen className="mx-auto mb-2 h-7 w-7 text-muted-soft" /><p className="text-sm font-medium">No FTP accounts</p><p className="mt-1 text-xs text-muted">The primary account can connect over SFTP with its system password.</p></div>}
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader action={<FileKey2 className="h-4 w-4 text-muted" />}><CardTitle subtitle="Recommended over plain FTP">SFTP access</CardTitle></CardHeader>
            <CardBody className="space-y-2 text-[12px]">
              <div className="flex justify-between gap-3"><span className="text-muted">Host</span><span className="font-mono">{data.data?.sftp.host || '—'}</span></div>
              <div className="flex justify-between gap-3"><span className="text-muted">Port</span><span className="font-mono">{data.data?.sftp.port ?? 22}</span></div>
              <div className="flex justify-between gap-3"><span className="text-muted">Username</span><span className="font-mono">{data.data?.sftp.username ?? selected?.username}</span></div>
              <div className="flex justify-between gap-3"><span className="text-muted">Home</span><span className="truncate font-mono text-[10px]">{data.data?.sftp.home || '—'}</span></div>
              <p className="pt-2 text-[11px] text-muted">SFTP uses the system account password. Prefer SSH keys from the Security page.</p>
            </CardBody>
          </Card>
          {!data.data?.ftp_available && (
            <Card className="border-warning/25 bg-warning-soft/40 p-4 text-[11.5px] text-warning">
              <Lock className="mb-1.5 h-4 w-4" />
              vsftpd is not installed on this node. Install <span className="font-mono">vsftpd</span> from Software to enable FTP; SFTP works without it.
            </Card>
          )}
        </div>
      </div>

      <CreateFtpModal open={createOpen} onOpenChange={setCreateOpen} accountId={accountId} username={selected?.username ?? ''} onCreated={() => { setCreateOpen(false); void queryClient.invalidateQueries({ queryKey: ['ftp', accountId] }); }} />
      <PasswordFtpModal target={passwordTarget} onClose={() => setPasswordTarget(null)} />
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title={`Delete ${deleting?.username}?`} description="The FTP system user is removed. Files are kept." confirmLabel="Delete account" loading={busy} onConfirm={remove} />
    </>
  );
}

function CreateFtpModal({ open, onOpenChange, accountId, username, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; username: string; onCreated: () => void }) {
  const [form, setForm] = useState({ suffix: '', password: '', directory: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/ftp', { json: { account_id: accountId, suffix: form.suffix, password: form.password, directory: form.directory } });
      toast.success('FTP account created');
      onCreated();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="New FTP account" description="Creates a chrooted user with no SSH shell." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.suffix || form.password.length < 10} icon={<Check className="h-4 w-4" />}>Create account</Button></>}>
      <div className="space-y-4">
        {error && <div className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
        <Field label="Username" hint="Appended to the account username." required>
          <div className="flex items-center gap-1.5"><span className="font-mono text-sm text-muted">{username}_</span><Input value={form.suffix} onChange={(e) => setForm({ ...form, suffix: e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '') })} placeholder="deploy" /></div>
        </Field>
        <Field label="Password" required><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        <Field label="Directory" hint="Optional subdirectory inside the account home."><Input value={form.directory} onChange={(e) => setForm({ ...form, directory: e.target.value })} placeholder="public_html/assets" className="font-mono text-[12px]" /></Field>
      </div>
    </Modal>
  );
}

function PasswordFtpModal({ target, onClose }: { target: FtpRow | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api(`/ftp/${target.id}`, { method: 'PATCH', json: { password } });
      toast.success('FTP password updated');
      setPassword('');
      onClose();
      await queryClient.invalidateQueries({ queryKey: ['ftp'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={Boolean(target)} onOpenChange={(v) => !v && onClose()} title="Change FTP password" description={target?.username} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={password.length < 10}>Change password</Button></>}>
      <Field label="New password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus /></Field>
    </Modal>
  );
}
