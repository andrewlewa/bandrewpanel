import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, Ban, CheckCircle2, Fingerprint, KeyRound, LockKeyhole, Plus, ShieldAlert, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, relativeTime, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, ConfirmDialog, Field, Input, Modal, PageHeader, Select, StatCard, Textarea } from '../components/ui';

interface Event { id: string; type: string; severity: string; ip: string | null; detail: Record<string, unknown>; resolved: boolean; created_at: string; username?: string }
interface Rule { id: string; ip: string; action: string; reason: string | null; node_id: string; node_name: string | null; created_at: string }
interface Overview {
  events: Event[];
  rules: Rule[];
  login_attempts: Array<{ email: string; ip: string; success: boolean; reason: string | null; created_at: string }>;
  policy: Record<string, unknown>;
  two_factor: { enabled: number; total: number };
}

export function SecurityPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'overview' | 'rules' | 'events' | 'logins'>('overview');
  const [blockOpen, setBlockOpen] = useState(false);
  const [ip, setIp] = useState('');
  const [reason, setReason] = useState('');
  const [unblocking, setUnblocking] = useState<Rule | null>(null);
  const [busy, setBusy] = useState(false);

  const data = useQuery({ queryKey: ['security'], queryFn: () => api<Overview>('/security/overview') });

  const block = async () => {
    setBusy(true);
    try {
      await api('/security/ip-rules', { json: { ip, reason } });
      toast.success(`${ip} blocked at the node firewall`);
      setBlockOpen(false);
      setIp('');
      setReason('');
      await queryClient.invalidateQueries({ queryKey: ['security'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const unblock = async () => {
    if (!unblocking) return;
    setBusy(true);
    try {
      await api(`/security/ip-rules/${unblocking.id}`, { method: 'DELETE' });
      toast.success('IP unblocked');
      setUnblocking(null);
      await queryClient.invalidateQueries({ queryKey: ['security'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const resolve = async (id: string) => {
    try {
      await api(`/security/events/${id}/resolve`, { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: ['security'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const failed = data.data?.login_attempts.filter((l) => !l.success).length ?? 0;
  const twofaPct = data.data ? Math.round((data.data.two_factor.enabled / Math.max(1, data.data.two_factor.total)) * 100) : 0;
  const isAdmin = session?.user.role === 'admin';

  return (
    <>
      <PageHeader
        title="Security center"
        description="Brute-force protection, IP rules, audit signals and account hardening."
        actions={isAdmin ? <Button icon={<Ban className="h-4 w-4" />} onClick={() => setBlockOpen(true)}>Block IP</Button> : undefined}
      />

      <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Blocked IPs" value={data.data?.rules.length ?? 0} sub="Active node firewall rules" icon={<Ban className="h-4 w-4" />} tone="danger" />
        <StatCard label="Failed sign-ins" value={failed} sub="Recent attempts in the audit window" icon={<ShieldAlert className="h-4 w-4" />} tone={failed > 10 ? 'warning' : 'info'} />
        <StatCard label="2FA adoption" value={`${twofaPct}%`} sub={`${data.data?.two_factor.enabled ?? 0} of ${data.data?.two_factor.total ?? 0} users`} icon={<Fingerprint className="h-4 w-4" />} tone={twofaPct > 50 ? 'success' : 'warning'} />
        <StatCard label="Open events" value={data.data?.events.filter((e) => !e.resolved).length ?? 0} sub="Unresolved security signals" icon={<Activity className="h-4 w-4" />} tone="warning" />
      </div>

      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
        {([['overview', 'Overview'], ['rules', `IP rules (${data.data?.rules.length ?? 0})`], ['events', 'Security events'], ['logins', 'Sign-in history']] as const).map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)} className={`-mb-px whitespace-nowrap border-b-2 px-3 pb-2.5 text-[12.5px] font-medium ${tab === key ? 'border-primary text-foreground' : 'border-transparent text-muted hover:text-foreground'}`}>{label}</button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader action={<ShieldCheck className="h-4 w-4 text-success" />}><CardTitle subtitle="Baseline protections applied to every account">Hardening</CardTitle></CardHeader>
            <CardBody className="space-y-2.5">
              {[
                ['Password hashing', 'Argon2id with 19 MiB memory cost', true],
                ['Session security', 'HttpOnly cookies, CSRF tokens, idle timeout', true],
                ['Node agent', 'HMAC-signed requests with replay protection', true],
                ['Per-account isolation', 'cgroups v2 + PHP open_basedir', true],
                ['Brute-force lockout', `${data.data?.policy.max_login_attempts ?? 5} attempts / ${data.data?.policy.lockout_minutes ?? 15} minutes`, true],
              ].map(([title, desc, ok]) => (
                <div key={String(title)} className="flex items-start gap-2.5 rounded-lg border border-border px-3 py-2.5">
                  <CheckCircle2 className={`mt-0.5 h-4 w-4 shrink-0 ${ok ? 'text-success' : 'text-warning'}`} />
                  <div><p className="text-[12px] font-medium">{String(title)}</p><p className="text-[11px] text-muted">{String(desc)}</p></div>
                </div>
              ))}
            </CardBody>
          </Card>
          <Card>
            <CardHeader><CardTitle subtitle="Newest signals from the control plane and nodes">Latest events</CardTitle></CardHeader>
            <div className="divide-y divide-border">
              {data.data?.events.slice(0, 6).map((e) => (
                <div key={e.id} className="flex items-start gap-2.5 px-5 py-3">
                  <TriangleAlert className={`mt-0.5 h-4 w-4 shrink-0 ${e.severity === 'critical' ? 'text-danger' : 'text-warning'}`} />
                  <div className="min-w-0 flex-1"><p className="text-[12.5px] font-medium">{titleCase(e.type)}</p><p className="truncate text-[10.5px] text-muted">{e.ip ?? 'local'} · {relativeTime(e.created_at)}</p></div>
                  {!e.resolved && <Button size="sm" variant="ghost" onClick={() => void resolve(e.id)}>Resolve</Button>}
                </div>
              ))}
              {!data.data?.events.length && <p className="px-5 py-10 text-center text-sm text-muted">No security events recorded.</p>}
            </div>
          </Card>
        </div>
      )}

      {tab === 'rules' && (
        <Card className="overflow-hidden">
          <CardHeader action={<Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setBlockOpen(true)}>Block IP</Button>}><CardTitle subtitle="Enforced by nftables on the selected node">Blocked addresses</CardTitle></CardHeader>
          <div className="divide-y divide-border">
            {data.data?.rules.map((r) => (
              <div key={r.id} className="flex items-center gap-3 px-5 py-3">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-danger-soft text-danger"><Ban className="h-3.5 w-3.5" /></span>
                <div className="min-w-0 flex-1"><p className="font-mono text-[12px] font-medium">{r.ip}</p><p className="text-[10.5px] text-muted">{r.reason ?? 'No reason'} · {r.node_name ?? 'node'} · {formatDate(r.created_at)}</p></div>
                <Button size="sm" variant="secondary" onClick={() => setUnblocking(r)}>Unblock</Button>
              </div>
            ))}
            {!data.data?.rules.length && <p className="px-5 py-12 text-center text-sm text-muted">No blocked IPs.</p>}
          </div>
        </Card>
      )}

      {tab === 'events' && (
        <Card className="overflow-hidden">
          <div className="divide-y divide-border">
            {data.data?.events.map((e) => (
              <div key={e.id} className="flex items-start gap-3 px-5 py-3">
                <span className={`mt-0.5 h-2 w-2 rounded-full ${e.severity === 'critical' ? 'bg-danger' : e.severity === 'warning' ? 'bg-warning' : 'bg-primary'}`} />
                <div className="min-w-0 flex-1">
                  <p className="text-[12.5px] font-medium">{titleCase(e.type)}</p>
                  <p className="text-[10.5px] text-muted">{e.ip ?? 'local'} {e.username ? `· ${e.username}` : ''} · {formatDate(e.created_at)}</p>
                </div>
                {e.resolved ? <Badge tone="success">Resolved</Badge> : <Button size="sm" variant="ghost" onClick={() => void resolve(e.id)}>Resolve</Button>}
              </div>
            ))}
            {!data.data?.events.length && <p className="px-5 py-12 text-center text-sm text-muted">No events.</p>}
          </div>
        </Card>
      )}

      {tab === 'logins' && (
        <Card className="overflow-hidden">
          <CardHeader><CardTitle subtitle="Recent authentication attempts (administrators only)">Sign-in history</CardTitle></CardHeader>
          <div className="divide-y divide-border">
            {data.data?.login_attempts.map((l, i) => (
              <div key={i} className="flex items-center gap-3 px-5 py-2.5">
                <span className={`h-1.5 w-1.5 rounded-full ${l.success ? 'bg-success' : 'bg-danger'}`} />
                <p className="min-w-0 flex-1 truncate text-[12px]">{l.email}</p>
                <span className="font-mono text-[10.5px] text-muted">{l.ip}</span>
                <span className="w-28 text-right text-[10.5px] text-muted">{relativeTime(l.created_at)}</span>
              </div>
            ))}
            {!data.data?.login_attempts.length && <p className="px-5 py-12 text-center text-sm text-muted">No sign-in history visible for your role.</p>}
          </div>
        </Card>
      )}

      <Modal open={blockOpen} onOpenChange={setBlockOpen} title="Block IP address" description="Adds the address to the nftables block set on the default node." footer={<><Button variant="ghost" onClick={() => setBlockOpen(false)}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => void block()} disabled={!ip}>Block address</Button></>}>
        <div className="space-y-4">
          <Field label="IP address" required><Input value={ip} onChange={(e) => setIp(e.target.value)} placeholder="203.0.113.42" className="font-mono" /></Field>
          <Field label="Reason"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Repeated brute-force attempts" /></Field>
        </div>
      </Modal>
      <ConfirmDialog open={Boolean(unblocking)} onOpenChange={(v) => !v && setUnblocking(null)} title={`Unblock ${unblocking?.ip}?`} description="The address is removed from the node firewall set." confirmLabel="Unblock" tone="primary" loading={busy} onConfirm={unblock} />
    </>
  );
}
