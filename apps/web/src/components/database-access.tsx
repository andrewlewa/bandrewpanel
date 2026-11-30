import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { KeyRound, Plus, Trash2, Users } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { Badge, Button, Field, Input, LoadingBlock, Modal, Select } from './ui';

type Grant = { id: string; db_user: string; privileges: string[]; created_at: string };
type Remote = { id: string; host: string; created_at: string };

export function DatabaseAccessModal({ databaseId, databaseName, engine, open, onOpenChange }: { databaseId: string | null; databaseName: string; engine: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'users' | 'remote'>('users');
  const [userForm, setUserForm] = useState({ suffix: 'reader', password: '', privileges: 'readwrite' });
  const [host, setHost] = useState('');
  const [busy, setBusy] = useState(false);

  const users = useQuery({ queryKey: ['db-users', databaseId], queryFn: () => api<{ owner: string; items: Grant[] }>(`/databases/${databaseId}/users`), enabled: open && Boolean(databaseId) });
  const remote = useQuery({ queryKey: ['db-remote', databaseId], queryFn: () => api<{ items: Remote[] }>(`/databases/${databaseId}/remote`), enabled: open && Boolean(databaseId) });

  const addUser = async () => {
    setBusy(true);
    try {
      const res = await api<{ user: string; password?: string }>(`/databases/${databaseId}/users`, { json: { ...userForm, password: userForm.password || undefined } });
      toast.success(`Created ${res.user}`, { description: res.password ? `Password: ${res.password}` : undefined, duration: 12000 });
      setUserForm({ ...userForm, password: '' });
      await qc.invalidateQueries({ queryKey: ['db-users', databaseId] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };

  const removeUser = async (id: string) => {
    try { await api(`/databases/${databaseId}/users/${id}`, { method: 'DELETE' }); toast.success('Database user removed'); await qc.invalidateQueries({ queryKey: ['db-users', databaseId] }); } catch (err) { toast.error(apiErrorMessage(err)); }
  };

  const addRemote = async () => {
    setBusy(true);
    try {
      await api(`/databases/${databaseId}/remote`, { json: { host } });
      toast.success('Remote host allowed');
      setHost('');
      await qc.invalidateQueries({ queryKey: ['db-remote', databaseId] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };

  const removeRemote = async (id: string) => {
    try { await api(`/databases/${databaseId}/remote/${id}`, { method: 'DELETE' }); toast.success('Remote host removed'); await qc.invalidateQueries({ queryKey: ['db-remote', databaseId] }); } catch (err) { toast.error(apiErrorMessage(err)); }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} size="lg" title={`Database access — ${databaseName}`} description={`${engine === 'postgres' ? 'PostgreSQL' : 'MySQL/MariaDB'} users, grants and remote hosts.`}>
      <div className="mb-4 flex gap-1 border-b border-border">
        {[['users', 'Users & grants'], ['remote', 'Remote access']].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k as typeof tab)} className={`-mb-px border-b-2 px-3 pb-2 text-[12.5px] font-medium ${tab === k ? 'border-primary text-foreground' : 'border-transparent text-muted'}`}>{l}</button>
        ))}
      </div>

      {tab === 'users' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-border p-4">
            <p className="flex items-center gap-2 text-[13px] font-medium"><Users className="h-4 w-4" /> Add database user</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              <Field label="Username suffix" hint="Prefixed with the account username"><Input value={userForm.suffix} onChange={(e) => setUserForm({ ...userForm, suffix: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} /></Field>
              <Field label="Password" hint="Leave blank to generate"><Input type="password" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} /></Field>
              <Field label="Privileges"><Select value={userForm.privileges} onChange={(e) => setUserForm({ ...userForm, privileges: e.target.value })}><option value="readonly">Read only</option><option value="readwrite">Read / write</option><option value="all">All</option></Select></Field>
            </div>
            <div className="mt-3 flex justify-end"><Button size="sm" loading={busy} disabled={userForm.suffix.length < 2} onClick={() => void addUser()} icon={<Plus className="h-3.5 w-3.5" />}>Create user</Button></div>
          </div>

          {users.isLoading && <LoadingBlock rows={3} />}
          <div className="overflow-hidden rounded-xl border border-border">
            <div className="flex items-center gap-2 border-b border-border bg-surface-2/50 px-4 py-2 text-[11px] text-muted"><KeyRound className="h-3.5 w-3.5" /> Owner: <span className="font-mono">{users.data?.owner}</span></div>
            {users.data?.items.map((g) => (
              <div key={g.id} className="flex items-center gap-3 border-b border-border/60 px-4 py-2.5 last:border-0">
                <span className="font-mono text-[12px]">{g.db_user}</span>
                <Badge tone="neutral">{g.privileges.join(', ')}</Badge>
                <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={() => void removeUser(g.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            {!users.data?.items.length && <p className="p-4 text-[12px] text-muted">No additional users. The owner account has full access.</p>}
          </div>
        </div>
      )}

      {tab === 'remote' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-border p-4">
            <p className="text-[13px] font-medium">Allow a remote IP</p>
            <p className="mt-0.5 text-[11px] text-muted">Adds a PostgreSQL pg_hba rule or a MySQL host grant. Use a single IP, not a range.</p>
            <div className="mt-3 flex gap-2">
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="203.0.113.10" className="font-mono" />
              <Button size="sm" loading={busy} disabled={!host} onClick={() => void addRemote()}>Allow host</Button>
            </div>
          </div>
          {remote.isLoading && <LoadingBlock rows={2} />}
          <div className="overflow-hidden rounded-xl border border-border">
            {remote.data?.items.map((r) => (
              <div key={r.id} className="flex items-center gap-3 border-b border-border/60 px-4 py-2.5 last:border-0">
                <span className="font-mono text-[12px]">{r.host}</span>
                <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={() => void removeRemote(r.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            {!remote.data?.items.length && <p className="p-4 text-[12px] text-muted">No remote hosts allowed.</p>}
          </div>
        </div>
      )}
    </Modal>
  );
}
