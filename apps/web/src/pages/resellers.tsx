import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BadgeCheck, Ban, Boxes, Check, MoreHorizontal, Plus, Users } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, initials } from '../lib/utils';
import { Badge, Button, Card, CardHeader, CardTitle, Field, Input, Menu, MenuItem, Modal, PageHeader, StatCard } from '../components/ui';

interface Reseller { id: string; email: string; username: string; full_name: string | null; status: string; created_at: string; account_count: number; customer_count: number }

export function ResellersPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ email: '', username: '', password: '', full_name: '' });
  const [busy, setBusy] = useState(false);

  const data = useQuery({ queryKey: ['resellers'], queryFn: () => api<{ items: Reseller[] }>('/resellers'), enabled: session?.user.role === 'admin' });

  if (session?.user.role !== 'admin') return <Card className="p-10 text-center text-sm text-muted">Only administrators can manage resellers.</Card>;

  const setStatus = async (r: Reseller, status: 'active' | 'suspended') => {
    try {
      await api(`/resellers/${r.id}/status`, { method: 'POST', json: { status } });
      toast.success(`Reseller ${status === 'active' ? 'restored' : 'suspended'}`);
      await queryClient.invalidateQueries({ queryKey: ['resellers'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const create = async () => {
    setBusy(true);
    try {
      await api('/resellers', { json: form });
      toast.success('Reseller created');
      setCreateOpen(false);
      setForm({ email: '', username: '', password: '', full_name: '' });
      await queryClient.invalidateQueries({ queryKey: ['resellers'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Resellers" description="Partners who manage their own customers, packages and DNS within your fleet." actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>New reseller</Button>} />

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <StatCard label="Resellers" value={data.data?.items.length ?? 0} icon={<Boxes className="h-4 w-4" />} />
        <StatCard label="Managed accounts" value={data.data?.items.reduce((s, r) => s + r.account_count, 0) ?? 0} icon={<Users className="h-4 w-4" />} tone="info" />
        <StatCard label="Customers" value={data.data?.items.reduce((s, r) => s + r.customer_count, 0) ?? 0} icon={<BadgeCheck className="h-4 w-4" />} tone="success" />
      </div>

      <Card className="overflow-hidden">
        <CardHeader><CardTitle subtitle="Reseller accounts and activity">Partners</CardTitle></CardHeader>
        <div className="divide-y divide-border">
          {data.data?.items.map((r) => (
            <div key={r.id} className="flex items-center gap-3 px-5 py-3">
              <span className="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-primary/25 to-accent/20 text-[11px] font-semibold text-primary">{initials(r.full_name ?? r.username)}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium">{r.full_name ?? r.username}</p>
                <p className="truncate text-[10.5px] text-muted">{r.email} · joined {formatDate(r.created_at, false)}</p>
              </div>
              <Badge tone="neutral">{r.account_count} accounts</Badge>
              <Badge tone="neutral">{r.customer_count} customers</Badge>
              <Badge tone={r.status === 'active' ? 'success' : 'danger'} dot>{r.status}</Badge>
              <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-4 w-4" /></Button>}>
                {r.status === 'active' ? <MenuItem danger icon={<Ban className="h-3.5 w-3.5" />} onSelect={() => void setStatus(r, 'suspended')}>Suspend reseller</MenuItem> : <MenuItem icon={<Check className="h-3.5 w-3.5" />} onSelect={() => void setStatus(r, 'active')}>Restore reseller</MenuItem>}
              </Menu>
            </div>
          ))}
          {!data.isLoading && !data.data?.items.length && <p className="px-5 py-12 text-center text-sm text-muted">No resellers yet.</p>}
        </div>
      </Card>

      <Modal open={createOpen} onOpenChange={setCreateOpen} title="New reseller" description="Creates a reseller login. They can then create accounts inside their own scope." footer={<><Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button><Button loading={busy} onClick={() => void create()} disabled={!form.email || !form.username || form.password.length < 12}>Create reseller</Button></>}>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name"><Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
            <Field label="Username" required><Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '') })} /></Field>
          </div>
          <Field label="Email" required><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Password" required hint="Minimum 12 characters."><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}
