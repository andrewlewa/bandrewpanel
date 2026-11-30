import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { QRCodeSVG } from 'qrcode.react';
import { Check, Copy, Fingerprint, KeyRound, Laptop, LogOut, Plus, ShieldCheck, Trash2, UserRound, X } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, relativeTime, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, CopyButton, Field, Input, Modal, PageHeader, Select, Switch, Textarea } from '../components/ui';

interface SessionRow { id: string; ip: string; user_agent: string; created_at: string; last_seen_at: string; current: boolean }
interface TokenRow { id: string; name: string; prefix: string; scopes: string[]; expires_at: string | null; last_used_at: string | null; created_at: string }
interface LoginHistory { attempts: Array<{ ip: string; success: boolean; reason: string | null; user_agent: string; created_at: string }>; sessions: SessionRow[] }

export function ProfilePage() {
  const { session, refresh, logout } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'profile' | 'security' | 'sessions' | 'tokens' | 'history'>('profile');
  const [form, setForm] = useState({ full_name: '', company: '', phone: '', locale: 'en', timezone: 'UTC', theme: 'system' });
  const [saving, setSaving] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [twofaOpen, setTwofaOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [tokenForm, setTokenForm] = useState({ name: '', expires_in_days: 90 });

  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Record<string, unknown>>('/me') });
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api<{ items: SessionRow[] }>('/auth/sessions') });
  const tokens = useQuery({ queryKey: ['tokens'], queryFn: () => api<{ items: TokenRow[] }>('/me/tokens') });
  const history = useQuery({ queryKey: ['login-history'], queryFn: () => api<LoginHistory>('/me/login-history') });
  const twofa = useQuery({ queryKey: ['2fa-status'], queryFn: () => api<{ enabled: boolean }>('/auth/2fa') });

  useEffect(() => {
    if (session) {
      setForm({
        full_name: session.user.full_name ?? '',
        company: session.user.company ?? '',
        phone: '',
        locale: session.user.locale ?? 'en',
        timezone: session.user.timezone ?? 'UTC',
        theme: session.user.theme ?? 'system',
      });
    }
  }, [session]);

  const saveProfile = async () => {
    setSaving(true);
    try {
      await api('/me', { method: 'PATCH', json: form });
      toast.success('Profile updated');
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const revokeSession = async (id: string) => {
    try {
      await api(`/auth/sessions/${id}`, { method: 'DELETE' });
      toast.success('Session revoked');
      await sessions.refetch();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const createToken = async () => {
    try {
      const res = await api<{ token: string }>('/me/tokens', { json: tokenForm });
      setNewToken(res.token);
      setTokenOpen(false);
      setTokenForm({ name: '', expires_in_days: 90 });
      await tokens.refetch();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const revokeToken = async (id: string) => {
    try {
      await api(`/me/tokens/${id}`, { method: 'DELETE' });
      toast.success('API token revoked');
      await tokens.refetch();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const tabs = [
    ['profile', 'Profile', UserRound],
    ['security', 'Security', ShieldCheck],
    ['sessions', 'Sessions', Laptop],
    ['tokens', 'API tokens', KeyRound],
    ['history', 'Login history', LogOut],
  ] as const;

  return (
    <>
      <PageHeader title="Profile" description="Your identity, security settings and API access." />

      <div className="grid gap-5 lg:grid-cols-[220px_1fr]">
        <Card className="h-fit p-2">
          <div className="mb-2 flex items-center gap-2.5 rounded-xl bg-surface-2/60 px-2.5 py-3">
            <div className="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-primary/30 to-accent/20 text-[12px] font-semibold text-primary">{session?.user.username.slice(0, 2).toUpperCase()}</div>
            <div className="min-w-0"><p className="truncate text-[12px] font-medium">{session?.user.full_name ?? session?.user.username}</p><p className="truncate text-[10px] text-muted">{session?.user.email}</p></div>
          </div>
          {tabs.map(([key, label, Icon]) => (
            <button key={key} onClick={() => setTab(key)} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition ${tab === key ? 'bg-primary-soft text-primary' : 'text-muted hover:bg-surface-2 hover:text-foreground'}`}>
              <Icon className="h-3.5 w-3.5" />{label}
            </button>
          ))}
        </Card>

        <div>
          {tab === 'profile' && (
            <Card>
              <CardHeader action={<Badge tone="primary">{session?.user.role}</Badge>}><CardTitle subtitle="How your account appears across the panel">Personal information</CardTitle></CardHeader>
              <CardBody className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Full name"><Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
                  <Field label="Username"><Input value={session?.user.username ?? ''} disabled /></Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Email"><Input value={session?.user.email ?? ''} disabled /></Field>
                  <Field label="Company"><Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} /></Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="Language"><Select value={form.locale} onChange={(e) => setForm({ ...form, locale: e.target.value })}><option value="en">English</option><option value="id">Bahasa Indonesia</option></Select></Field>
                  <Field label="Timezone"><Input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} placeholder="Asia/Jakarta" /></Field>
                  <Field label="Theme"><Select value={form.theme} onChange={(e) => setForm({ ...form, theme: e.target.value })}><option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option></Select></Field>
                </div>
                <div className="flex justify-end"><Button loading={saving} onClick={() => void saveProfile()}>Save profile</Button></div>
              </CardBody>
            </Card>
          )}

          {tab === 'security' && (
            <div className="space-y-4">
              <Card>
                <CardHeader action={<Fingerprint className="h-4 w-4 text-muted" />}><CardTitle subtitle="Time-based one-time passwords (RFC 6238)">Two-factor authentication</CardTitle></CardHeader>
                <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div><Badge tone={twofa.data?.enabled ? 'success' : 'warning'} dot>{twofa.data?.enabled ? 'Enabled' : 'Not enabled'}</Badge><p className="mt-1.5 text-[12px] text-muted">{twofa.data?.enabled ? 'Your account requires a code from your authenticator app.' : 'Add a second factor to protect your account.'}</p></div>
                  {twofa.data?.enabled ? <Button variant="danger" onClick={() => setDisableOpen(true)}>Disable 2FA</Button> : <Button onClick={() => setTwofaOpen(true)} icon={<Fingerprint className="h-4 w-4" />}>Enable 2FA</Button>}
                </CardBody>
              </Card>
              <Card>
                <CardHeader><CardTitle subtitle="Rotate regularly and use a unique password">Password</CardTitle></CardHeader>
                <CardBody className="flex items-center justify-between gap-3">
                  <p className="text-[12px] text-muted">Changing your password revokes every other session.</p>
                  <Button variant="secondary" onClick={() => setPasswordOpen(true)} icon={<KeyRound className="h-4 w-4" />}>Change password</Button>
                </CardBody>
              </Card>
            </div>
          )}

          {tab === 'sessions' && (
            <Card>
              <CardHeader action={<Badge tone="neutral">{sessions.data?.items.length ?? 0} active</Badge>}><CardTitle subtitle="Devices signed into your account">Sessions</CardTitle></CardHeader>
              <div className="divide-y divide-border">
                {sessions.data?.items.map((s) => (
                  <div key={s.id} className="flex items-center gap-3 px-5 py-3">
                    <Laptop className="h-4 w-4 text-muted" />
                    <div className="min-w-0 flex-1"><p className="truncate text-[12.5px] font-medium">{s.current ? 'This device' : s.ip} {s.current && <Badge tone="success" className="ml-1">current</Badge>}</p><p className="truncate text-[10.5px] text-muted">{s.user_agent} · last seen {relativeTime(s.last_seen_at)}</p></div>
                    {!s.current && <Button size="sm" variant="ghost" onClick={() => void revokeSession(s.id)}>Revoke</Button>}
                  </div>
                ))}
              </div>
            </Card>
          )}

          {tab === 'tokens' && (
            <Card>
              <CardHeader action={<Button size="sm" variant="secondary" onClick={() => setTokenOpen(true)} icon={<Plus className="h-3.5 w-3.5" />}>New token</Button>}><CardTitle subtitle="Bearer tokens for automation and the BPanel API">API tokens</CardTitle></CardHeader>
              <div className="divide-y divide-border">
                {tokens.data?.items.map((t) => (
                  <div key={t.id} className="flex items-center gap-3 px-5 py-3">
                    <KeyRound className="h-4 w-4 text-muted" />
                    <div className="min-w-0 flex-1"><p className="truncate text-[12.5px] font-medium">{t.name}</p><p className="truncate font-mono text-[10px] text-muted">{t.prefix}•••• · created {formatDate(t.created_at, false)} · {t.last_used_at ? `used ${relativeTime(t.last_used_at)}` : 'never used'}</p></div>
                    <Badge tone={t.expires_at && new Date(t.expires_at) < new Date() ? 'danger' : 'neutral'}>{t.expires_at ? `expires ${formatDate(t.expires_at, false)}` : 'no expiry'}</Badge>
                    <Button size="sm" variant="ghost" onClick={() => void revokeToken(t.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </div>
                ))}
                {!tokens.data?.items.length && <p className="px-5 py-10 text-center text-sm text-muted">No API tokens yet.</p>}
              </div>
            </Card>
          )}

          {tab === 'history' && (
            <Card>
              <CardHeader><CardTitle subtitle="Recent authentication attempts">Login history</CardTitle></CardHeader>
              <div className="divide-y divide-border">
                {history.data?.attempts.map((a, i) => (
                  <div key={i} className="flex items-center gap-3 px-5 py-2.5">
                    <span className={`h-1.5 w-1.5 rounded-full ${a.success ? 'bg-success' : 'bg-danger'}`} />
                    <span className="min-w-0 flex-1 truncate text-[12px]">{a.success ? 'Successful sign-in' : `Failed sign-in${a.reason ? ` (${a.reason})` : ''}`}</span>
                    <span className="font-mono text-[10.5px] text-muted">{a.ip}</span>
                    <span className="w-28 text-right text-[10.5px] text-muted">{relativeTime(a.created_at)}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>

      <PasswordModal open={passwordOpen} onOpenChange={setPasswordOpen} />
      <TwoFactorModal open={twofaOpen} onOpenChange={setTwofaOpen} onEnabled={async () => { await twofa.refetch(); }} />
      <DisableTwoFactorModal open={disableOpen} onOpenChange={setDisableOpen} onDone={async () => { setDisableOpen(false); await twofa.refetch(); }} />
      <Modal open={tokenOpen} onOpenChange={setTokenOpen} title="Create API token" description="The token is shown once and stored as a SHA-256 hash." footer={<><Button variant="ghost" onClick={() => setTokenOpen(false)}>Cancel</Button><Button onClick={() => void createToken()} disabled={!tokenForm.name}>Create token</Button></>}>
        <div className="space-y-4">
          <Field label="Token name"><Input value={tokenForm.name} onChange={(e) => setTokenForm({ ...tokenForm, name: e.target.value })} placeholder="deploy-bot" /></Field>
          <Field label="Expires in (days)"><Input type="number" value={tokenForm.expires_in_days} onChange={(e) => setTokenForm({ ...tokenForm, expires_in_days: Number(e.target.value) })} /></Field>
        </div>
      </Modal>
      <Modal open={Boolean(newToken)} onOpenChange={(v) => !v && setNewToken(null)} title="API token created" description="Copy it now. It cannot be shown again." footer={<Button onClick={() => setNewToken(null)}>Done</Button>}>
        {newToken && <div className="space-y-3"><code className="block break-all rounded-lg border border-border bg-surface-2 p-3 font-mono text-[11px]">{newToken}</code><CopyButton value={newToken} label="Copy token" /></div>}
      </Modal>
    </>
  );
}

function PasswordModal({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api('/auth/password', { method: 'POST', json: { current_password: current, new_password: next } });
      toast.success('Password changed. Other sessions were revoked.');
      onOpenChange(false);
      setCurrent('');
      setNext('');
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Change password" footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!current || next.length < 12}>Change password</Button></>}>
      <div className="space-y-4">
        <Field label="Current password"><Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
        <Field label="New password" hint="At least 12 characters with upper, lower, number and symbol."><Input type="password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function DisableTwoFactorModal({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api('/auth/2fa/disable', { method: 'POST', json: { password, code: code || undefined } });
      toast.success('Two-factor authentication disabled');
      setPassword('');
      setCode('');
      onDone();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Disable two-factor authentication" description="Confirm with your password. Other sessions will be revoked." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => void submit()} disabled={!password}>Disable 2FA</Button></>}>
      <div className="space-y-4">
        <Field label="Password" required><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <Field label="Authenticator code" hint="Optional if you have your recovery codes."><Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="000000" className="font-mono" /></Field>
      </div>
    </Modal>
  );
}

function TwoFactorModal({ open, onOpenChange, onEnabled }: { open: boolean; onOpenChange: (v: boolean) => void; onEnabled: () => void }) {
  const [step, setStep] = useState<'setup' | 'codes'>('setup');
  const [secret, setSecret] = useState('');
  const [uri, setUri] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setStep('setup');
      setCode('');
      setCodes([]);
      return;
    }
    api<{ secret: string; uri: string }>('/auth/2fa/setup', { method: 'POST' }).then((res) => { setSecret(res.secret); setUri(res.uri); }).catch((err) => toast.error(apiErrorMessage(err)));
  }, [open]);

  const enable = async () => {
    setBusy(true);
    try {
      const res = await api<{ recovery_codes: string[] }>('/auth/2fa/enable', { method: 'POST', json: { code } });
      setCodes(res.recovery_codes);
      setStep('codes');
      onEnabled();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Enable two-factor authentication" size="lg" footer={step === 'setup' ? <><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void enable()} disabled={code.length < 6} icon={<ShieldCheck className="h-4 w-4" />}>Verify and enable</Button></> : <Button onClick={() => onOpenChange(false)}>Done</Button>}>
      {step === 'setup' ? (
        <div className="space-y-4">
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-surface-2/40 p-5 sm:flex-row sm:items-start">
            <div className="rounded-xl bg-white p-2">{uri && <QRCodeSVG value={uri} size={132} />}</div>
            <div className="min-w-0 text-center sm:text-left">
              <p className="text-[12.5px] font-medium">Scan with your authenticator</p>
              <p className="mt-1 text-[11px] text-muted">Google Authenticator, 1Password, Authy or any TOTP app.</p>
              <div className="mt-2 flex items-center justify-center gap-2 sm:justify-start"><code className="break-all rounded bg-surface px-2 py-1 font-mono text-[10px]">{secret}</code><CopyButton value={secret} label="" /></div>
            </div>
          </div>
          <Field label="Enter the 6-digit code" required><Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} className="text-center font-mono text-lg tracking-[0.4em]" placeholder="000000" /></Field>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl border border-warning/25 bg-warning-soft px-3.5 py-3 text-[12px] text-warning">Store these recovery codes somewhere safe. Each one can be used once.</div>
          <div className="grid grid-cols-2 gap-2">{codes.map((c) => <code key={c} className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-center font-mono text-[12px]">{c}</code>)}</div>
          <CopyButton value={codes.join('\n')} label="Copy all codes" />
        </div>
      )}
    </Modal>
  );
}
