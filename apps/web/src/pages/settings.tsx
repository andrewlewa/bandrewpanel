import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Globe2, ImagePlus, Paintbrush, Server, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { BrandLogo, BrandMark } from '../components/brand';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Field, Input, PageHeader, PageTabs, Select, Skeleton } from '../components/ui';

type Settings = Record<string, unknown>;

export function SettingsPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'branding' | 'security' | 'server' | 'updates'>('branding');
  const [form, setForm] = useState<Settings>({});
  const [busy, setBusy] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);

  const data = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: Settings }>('/settings'), enabled: session?.user.role === 'admin' });
  const server = useQuery({ queryKey: ['settings-server'], queryFn: () => api<Record<string, unknown>>('/settings/server'), enabled: session?.user.role === 'admin' });

  useEffect(() => {
    if (data.data?.settings) setForm(data.data.settings);
  }, [data.data]);

  if (session?.user.role !== 'admin') return <Card className="p-10 text-center text-sm text-muted">Only administrators can change server settings.</Card>;
  if (data.isLoading) return <Skeleton className="h-96" />;

  const set = (key: string, value: unknown) => setForm((f) => ({ ...f, [key]: value }));
  const val = (key: string) => String(form[key] ?? '');

  const save = async () => {
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {};
      for (const key of ['branding.panel_name', 'branding.accent', 'branding.support_url', 'branding.footer_text', 'branding.show_wordmark', 'security.session_hours', 'security.idle_minutes', 'security.max_login_attempts', 'security.lockout_minutes', 'security.password_min_length', 'updates.channel', 'updates.auto', 'backup.retention_days', 'mail.default_quota_mb']) {
        if (key in form) payload[key] = form[key];
      }
      await api('/settings', { method: 'PATCH', json: payload });
      toast.success('Settings saved');
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
      await queryClient.invalidateQueries({ queryKey: ['session'] });
      await queryClient.invalidateQueries({ queryKey: ['public-branding'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const uploadLogo = async (file: File) => {
    if (file.size > 2 * 1024 * 1024) {
      toast.error('The logo must be 2 MB or smaller');
      return;
    }
    setUploadingLogo(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const result = await api<{ logo_url: string }>('/settings/branding/logo', { method: 'POST', body });
      set('branding.logo_url', result.logo_url);
      toast.success('Logo updated');
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
      await queryClient.invalidateQueries({ queryKey: ['session'] });
      await queryClient.invalidateQueries({ queryKey: ['public-branding'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setUploadingLogo(false);
      if (logoInput.current) logoInput.current.value = '';
    }
  };

  const removeLogo = async () => {
    setUploadingLogo(true);
    try {
      await api('/settings/branding/logo', { method: 'DELETE' });
      set('branding.logo_url', '');
      toast.success('Logo removed');
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
      await queryClient.invalidateQueries({ queryKey: ['session'] });
      await queryClient.invalidateQueries({ queryKey: ['public-branding'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setUploadingLogo(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Settings"
        description="Branding, security policy, server defaults and update channel for this control plane."
        actions={<Button loading={busy} onClick={() => void save()} icon={<Check className="h-4 w-4" />}>Save changes</Button>}
      />

      <PageTabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'branding', label: 'Branding' },
          { value: 'security', label: 'Security policy' },
          { value: 'server', label: 'Server' },
          { value: 'updates', label: 'Updates' },
        ]}
      />

      {tab === 'branding' && (
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <Card>
            <CardHeader action={<Paintbrush className="h-4 w-4 text-muted" />}><CardTitle subtitle="Shown across the admin and client panels">White-label</CardTitle></CardHeader>
            <CardBody className="space-y-4">
              <Field label="Panel name"><Input value={val('branding.panel_name')} onChange={(e) => set('branding.panel_name', e.target.value)} /></Field>
              <Field label="Logo" hint="PNG, JPEG, WebP or GIF; up to 2 MB. A square mark or a wordmark with a transparent background works best. Uploads apply immediately.">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="grid h-16 w-16 place-items-center overflow-hidden rounded-xl border border-border bg-surface-2">
                    <BrandMark src={val('branding.logo_url') || null} name={val('branding.panel_name') || 'BPanel'} size={48} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={logoInput}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void uploadLogo(file);
                      }}
                    />
                    <Button type="button" variant="secondary" size="sm" loading={uploadingLogo} onClick={() => logoInput.current?.click()} icon={<ImagePlus className="h-3.5 w-3.5" />}>
                      Upload image
                    </Button>
                    {Boolean(val('branding.logo_url')) && (
                      <Button type="button" variant="ghost" size="sm" disabled={uploadingLogo} onClick={() => void removeLogo()} icon={<Trash2 className="h-3.5 w-3.5" />}>
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              </Field>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-surface-2/40 p-3">
                <input
                  type="checkbox"
                  checked={form['branding.show_wordmark'] !== false}
                  onChange={(e) => set('branding.show_wordmark', e.target.checked)}
                  className="mt-0.5 accent-[var(--primary)]"
                />
                <span>
                  <span className="block text-[12px] font-medium">Show panel name next to the logo</span>
                  <span className="mt-0.5 block text-[11px] text-muted">Keeps the panel name visible when a custom logo is uploaded. Saved with the other branding changes.</span>
                </span>
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Accent colour" hint="Used for primary actions and highlights."><div className="flex gap-2"><input type="color" value={val('branding.accent') || '#F97316'} onChange={(e) => set('branding.accent', e.target.value)} className="h-10 w-12 rounded-lg border border-border bg-surface" /><Input value={val('branding.accent')} onChange={(e) => set('branding.accent', e.target.value)} className="font-mono" /></div></Field>
                <Field label="Support URL"><Input value={val('branding.support_url')} onChange={(e) => set('branding.support_url', e.target.value)} placeholder="https://support.example.com" /></Field>
              </div>
              <Field label="Footer text"><Input value={val('branding.footer_text')} onChange={(e) => set('branding.footer_text', e.target.value)} /></Field>
              <p className="text-[11px] text-muted">Never use third-party hosting-panel trademarks in these fields. BPanel is the product name.</p>
            </CardBody>
          </Card>
          <Card>
            <CardHeader><CardTitle subtitle="Preview">Live theme</CardTitle></CardHeader>
            <CardBody className="space-y-3">
              <div className="rounded-xl border border-border p-4">
                <div className="mb-2">
                  <BrandLogo src={val('branding.logo_url') || null} name={val('branding.panel_name') || 'BPanel'} size={36} showWordmark={form['branding.show_wordmark'] !== false} />
                </div>
                <p className="text-[11px] text-muted">{val('branding.footer_text') || 'Hosting control panel'}</p>
              </div>
              <Badge tone="primary">Preview only until saved</Badge>
            </CardBody>
          </Card>
        </div>
      )}

      {tab === 'security' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader action={<ShieldCheck className="h-4 w-4 text-success" />}><CardTitle subtitle="Applies to panel sessions and sign-ins">Session policy</CardTitle></CardHeader>
            <CardBody className="space-y-4">
              <Field label="Absolute session lifetime (hours)"><Input type="number" value={val('security.session_hours')} onChange={(e) => set('security.session_hours', Number(e.target.value))} /></Field>
              <Field label="Idle timeout (minutes)"><Input type="number" value={val('security.idle_minutes')} onChange={(e) => set('security.idle_minutes', Number(e.target.value))} /></Field>
              <Field label="Minimum password length"><Input type="number" value={val('security.password_min_length')} onChange={(e) => set('security.password_min_length', Number(e.target.value))} /></Field>
            </CardBody>
          </Card>
          <Card>
            <CardHeader action={<Globe2 className="h-4 w-4 text-muted" />}><CardTitle subtitle="Brute-force protections">Login protection</CardTitle></CardHeader>
            <CardBody className="space-y-4">
              <Field label="Failed attempts before lockout"><Input type="number" value={val('security.max_login_attempts')} onChange={(e) => set('security.max_login_attempts', Number(e.target.value))} /></Field>
              <Field label="Lockout duration (minutes)"><Input type="number" value={val('security.lockout_minutes')} onChange={(e) => set('security.lockout_minutes', Number(e.target.value))} /></Field>
              <p className="text-[11px] text-muted">Failed attempts are recorded per email and IP. Repeated failures also create a security event.</p>
            </CardBody>
          </Card>
        </div>
      )}

      {tab === 'server' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader action={<Server className="h-4 w-4 text-muted" />}><CardTitle subtitle="Control-plane runtime">Server information</CardTitle></CardHeader>
            <CardBody className="divide-y divide-border py-1 text-[12px]">
              {Object.entries(server.data ?? {}).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 py-2"><span className="text-muted">{k.replace(/_/g, ' ')}</span><span className="font-mono text-[11px]">{String(v)}</span></div>
              ))}
            </CardBody>
          </Card>
          <Card>
            <CardHeader><CardTitle subtitle="Defaults applied to new accounts">Service defaults</CardTitle></CardHeader>
            <CardBody className="space-y-4">
              <Field label="Default mailbox quota (MB)"><Input type="number" value={val('mail.default_quota_mb')} onChange={(e) => set('mail.default_quota_mb', Number(e.target.value))} /></Field>
              <Field label="Backup retention (days)"><Input type="number" value={val('backup.retention_days')} onChange={(e) => set('backup.retention_days', Number(e.target.value))} /></Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Primary nameserver"><Input value={val('dns.ns1')} onChange={(e) => set('dns.ns1', e.target.value)} placeholder="ns1.example.com" /></Field>
                <Field label="Secondary nameserver"><Input value={val('dns.ns2')} onChange={(e) => set('dns.ns2', e.target.value)} placeholder="ns2.example.com" /></Field>
              </div>
              <Field label="ACME account email" hint="Used by the certificate renewal sweep"><Input type="email" value={val('ssl.acme_email')} onChange={(e) => set('ssl.acme_email', e.target.value)} placeholder="hostmaster@example.com" /></Field>
            </CardBody>
          </Card>
        </div>
      )}

      {tab === 'updates' && (
        <Card className="max-w-2xl">
          <CardHeader action={<Sparkles className="h-4 w-4 text-primary" />}><CardTitle subtitle="Control-plane release channel">Updates</CardTitle></CardHeader>
          <CardBody className="space-y-4">
            <Field label="Channel">
              <Select value={val('updates.channel') || 'stable'} onChange={(e) => set('updates.channel', e.target.value)}>
                <option value="stable">Stable</option>
                <option value="beta">Beta</option>
              </Select>
            </Field>
            <label className="flex items-center gap-2 text-[12px] text-muted"><input type="checkbox" checked={Boolean(form['updates.auto'])} onChange={(e) => set('updates.auto', e.target.checked)} className="accent-[var(--primary)]" /> Install security updates automatically</label>
            <p className="text-[11px] text-muted">Node OS updates are applied by the agent through APT. Panel updates are applied by your deployment pipeline.</p>
          </CardBody>
        </Card>
      )}
    </>
  );
}
