import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, Globe2, KeyRound, Lock, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Badge, Button, Field, Input, LoadingBlock, Modal, Select, Switch, Textarea } from './ui';
import { cn } from '../lib/utils';

type Hotlink = { enabled: boolean; extensions: string[]; allow_empty_referer: boolean };
type Leech = { enabled: boolean; max_connections: number };
type Mime = { ext: string; mime: string };
type Access = { mode: 'allow' | 'deny'; addresses: string[] };
type Header = { name: string; value: string };
export type SiteSettings = {
  error_pages?: Record<string, string>;
  mime_types?: Mime[];
  hotlink?: Hotlink;
  leech?: Leech;
  index_files?: string[];
  php_ini?: Record<string, string>;
  force_https?: boolean;
  access?: Access | null;
  headers?: Header[];
};

const PHP_PRIMARY = ['memory_limit', 'upload_max_filesize', 'post_max_size', 'max_execution_time', 'max_input_vars'] as const;
const PHP_EXTRA = [
  'max_input_time',
  'max_file_uploads',
  'max_input_nesting_level',
  'error_reporting',
  'default_charset',
  'date.timezone',
  'session.gc_maxlifetime',
  'session.cookie_httponly',
  'session.use_strict_mode',
  'opcache.enable',
  'opcache.memory_consumption',
  'opcache.interned_strings_buffer',
  'opcache.max_accelerated_files',
  'opcache.validate_timestamps',
  'opcache.revalidate_freq',
  'short_open_tag',
  'allow_url_fopen',
  'expose_php',
  'zlib.output_compression',
  'realpath_cache_size',
  'realpath_cache_ttl',
] as const;
const PHP_EXTENSIONS = [
  'apcu', 'bcmath', 'gd', 'gmp', 'igbinary', 'imagick', 'intl', 'ldap',
  'memcached', 'mongodb', 'msgpack', 'redis', 'soap', 'sodium', 'ssh2', 'xsl', 'zip',
] as const;

type RedirectRow = { id: string; path: string; target: string; status_code: number; created_at: string };
type PrivacyRow = { id: string; path: string; username: string; created_at: string };

type Payload = { domain: { id: string; name: string; docroot: string; ssl_status: string }; settings: SiteSettings; redirects: RedirectRow[]; privacy: PrivacyRow[] };

const TABS = [
  { id: 'web', label: 'Web rules' },
  { id: 'redirects', label: 'Redirects' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'access', label: 'Access & headers' },
  { id: 'php', label: 'PHP' },
  { id: 'htaccess', label: '.htaccess' },
  { id: 'advanced', label: 'MIME & indexes' },
] as const;

export function DomainSettingsModal({ domainId, domainName, open, onOpenChange }: { domainId: string | null; domainName: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const { session } = useAuth();
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('web');
  const [settings, setSettings] = useState<SiteSettings>({});
  const [busy, setBusy] = useState(false);
  const [extensionBusy, setExtensionBusy] = useState(false);
  const [extension, setExtension] = useState<string>('imagick');
  const [indexText, setIndexText] = useState('index.php, index.html');
  const [hotlinkExt, setHotlinkExt] = useState('jpg, jpeg, png, gif, webp, svg');
  const [mimeText, setMimeText] = useState('');
  const [errorCode, setErrorCode] = useState('404');
  const [errorHtml, setErrorHtml] = useState('');
  const [ini, setIni] = useState<Record<string, string>>({});
  const [accessMode, setAccessMode] = useState<'allow' | 'deny'>('deny');
  const [accessText, setAccessText] = useState('');
  const [headerText, setHeaderText] = useState('');
  const [htaccessText, setHtaccessText] = useState('');
  const [htaccessExists, setHtaccessExists] = useState(false);
  const [htaccessBusy, setHtaccessBusy] = useState(false);

  const query = useQuery({
    queryKey: ['domain-settings', domainId],
    queryFn: () => api<Payload>(`/domains/${domainId}/settings`),
    enabled: open && Boolean(domainId),
  });

  const htaccess = useQuery({
    queryKey: ['domain-htaccess', domainId],
    queryFn: () => api<{ content: string; exists: boolean; path: string }>(`/domains/${domainId}/htaccess`),
    enabled: open && Boolean(domainId) && tab === 'htaccess',
  });

  const htaccessReport = useQuery({
    queryKey: ['domain-htaccess-report', domainId],
    queryFn: () => api<{
      applied: boolean;
      compiled_at: string | null;
      files: string[];
      errors: number;
      warnings: number;
      diagnostics: { file: string; line: number; severity: string; message: string }[];
    }>(`/domains/${domainId}/htaccess/report`),
    enabled: open && Boolean(domainId) && tab === 'htaccess',
  });

  useEffect(() => {
    if (!htaccess.data) return;
    setHtaccessText(htaccess.data.content);
    setHtaccessExists(htaccess.data.exists);
  }, [htaccess.data]);

  useEffect(() => {
    if (!query.data) return;
    const s = query.data.settings ?? {};
    setSettings(s);
    setIndexText((s.index_files?.length ? s.index_files : ['index.php', 'index.html']).join(', '));
    setHotlinkExt((s.hotlink?.extensions?.length ? s.hotlink.extensions : ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg']).join(', '));
    setMimeText((s.mime_types ?? []).map((m) => `${m.ext} ${m.mime}`).join('\n'));
    setAccessMode(s.access?.mode ?? 'deny');
    setAccessText((s.access?.addresses ?? []).join('\n'));
    setHeaderText((s.headers ?? []).map((h) => `${h.name}: ${h.value}`).join('\n'));
    setIni({
      memory_limit: s.php_ini?.memory_limit ?? '512M',
      upload_max_filesize: s.php_ini?.upload_max_filesize ?? '256M',
      post_max_size: s.php_ini?.post_max_size ?? '256M',
      max_execution_time: s.php_ini?.max_execution_time ?? '300',
      max_input_vars: s.php_ini?.max_input_vars ?? '5000',
      ...Object.fromEntries(PHP_EXTRA.map((key) => [key, s.php_ini?.[key] ?? ''])),
    });
    const firstError = Object.keys(s.error_pages ?? {})[0];
    if (firstError) {
      setErrorCode(firstError);
      setErrorHtml(s.error_pages?.[firstError] ?? '');
    }
  }, [query.data]);

  const save = async (partial: Partial<SiteSettings>, success = 'Website rules updated') => {
    if (!domainId) return;
    setBusy(true);
    try {
      const res = await api<{ settings: SiteSettings }>(`/domains/${domainId}/settings`, { method: 'PATCH', json: partial });
      setSettings(res.settings);
      toast.success(success);
      await qc.invalidateQueries({ queryKey: ['domain-settings', domainId] });
      await qc.invalidateQueries({ queryKey: ['domains'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['domain-settings', domainId] });
  };

  const installExtension = async () => {
    if (!domainId) return;
    setExtensionBusy(true);
    try {
      const result = await api<{ installed: string }>(`/domains/${domainId}/php/extensions/install`, { method: 'POST', json: { extension } });
      toast.success(`${result.installed} installed on this node`);
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setExtensionBusy(false);
    }
  };

  const saveHtaccess = async () => {
    if (!domainId) return;
    setHtaccessBusy(true);
    try {
      await api(`/domains/${domainId}/htaccess`, { method: 'PUT', json: { content: htaccessText } });
      setHtaccessExists(htaccessText.length > 0);
      toast.success('htaccess saved and applied');
      await qc.invalidateQueries({ queryKey: ['domain-htaccess', domainId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setHtaccessBusy(false);
    }
  };

  if (!open) return null;

  return (
    <Modal open={open} onOpenChange={onOpenChange} size="xl" title={`Website settings — ${domainName}`} description="Redirects, directory privacy, error pages and PHP behaviour are applied to this website immediately.">
      <div className="grid gap-5 md:grid-cols-[170px_1fr]">
        <nav className="flex gap-1 overflow-x-auto md:flex-col">
          {TABS.map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)} className={cn('shrink-0 rounded-lg px-3 py-2 text-left text-[12.5px] transition', tab === t.id ? 'bg-primary-soft font-medium text-primary' : 'text-muted hover:bg-surface-2 hover:text-foreground')}>{t.label}</button>
          ))}
        </nav>

        <div className="min-w-0">
          {query.isLoading && <LoadingBlock rows={5} />}
          {query.error && <p className="text-sm text-danger">{apiErrorMessage(query.error)}</p>}

          {query.data && tab === 'web' && (
            <div className="space-y-5">
              <section className="rounded-xl border border-border p-4">
                <div className="flex items-start justify-between gap-4">
                  <div><p className="text-[13px] font-medium">Force HTTPS</p><p className="mt-0.5 text-[11px] text-muted">Redirect all HTTP requests to HTTPS. An active certificate is required.</p></div>
                  <Switch checked={Boolean(settings.force_https)} disabled={query.data.domain.ssl_status !== 'active' || busy} onCheckedChange={(v) => void save({ force_https: v }, v ? 'HTTPS enforced' : 'HTTPS redirect disabled')} />
                </div>
                {query.data.domain.ssl_status !== 'active' && <p className="mt-2 text-[11px] text-warning">Install an SSL certificate first to enable this.</p>}
              </section>

              <section className="rounded-xl border border-border p-4">
                <p className="text-[13px] font-medium">Custom error page</p>
                <p className="mt-0.5 text-[11px] text-muted">Served by the web server for the selected status code. HTML is allowed.</p>
                <div className="mt-3 grid gap-2 sm:grid-cols-[100px_1fr]">
                  <Select value={errorCode} onChange={(e) => { const c = e.target.value; setErrorCode(c); setErrorHtml(settings.error_pages?.[c] ?? ''); }}>
                    {['404', '403', '500', '503', '429'].map((c) => <option key={c} value={c}>{c}</option>)}
                  </Select>
                  <Textarea value={errorHtml} onChange={(e) => setErrorHtml(e.target.value)} rows={5} placeholder="<!doctype html>…" className="font-mono text-[11px]" />
                </div>
                <div className="mt-2 flex justify-end gap-2">
                  {settings.error_pages?.[errorCode] && <Button variant="ghost" size="sm" onClick={() => void save({ error_pages: Object.fromEntries(Object.entries(settings.error_pages ?? {}).filter(([k]) => k !== errorCode)) }, 'Error page removed')}>Remove</Button>}
                  <Button size="sm" loading={busy} onClick={() => void save({ error_pages: { ...(settings.error_pages ?? {}), [errorCode]: errorHtml } }, 'Error page saved')}>Save page</Button>
                </div>
              </section>

              <section className="rounded-xl border border-border p-4">
                <div className="flex items-start justify-between gap-4">
                  <div><p className="text-[13px] font-medium">Hotlink protection</p><p className="mt-0.5 text-[11px] text-muted">Block other sites from embedding your images and media.</p></div>
                  <Switch checked={Boolean(settings.hotlink?.enabled)} onCheckedChange={(v) => void save({ hotlink: { enabled: v, extensions: hotlinkExt.split(',').map((s) => s.trim()).filter(Boolean), allow_empty_referer: settings.hotlink?.allow_empty_referer ?? true } })} />
                </div>
                <Field label="Protected extensions" className="mt-3"><Input value={hotlinkExt} onChange={(e) => setHotlinkExt(e.target.value)} placeholder="jpg, png, webp" /></Field>
                <div className="mt-3 flex items-center justify-between">
                  <label className="flex items-center gap-2 text-[12px] text-muted"><input type="checkbox" checked={settings.hotlink?.allow_empty_referer ?? true} onChange={(e) => void save({ hotlink: { enabled: Boolean(settings.hotlink?.enabled), extensions: hotlinkExt.split(',').map((s) => s.trim()).filter(Boolean), allow_empty_referer: e.target.checked } })} /> Allow direct visits with no referer</label>
                  <Button size="sm" loading={busy} onClick={() => void save({ hotlink: { enabled: Boolean(settings.hotlink?.enabled), extensions: hotlinkExt.split(',').map((s) => s.trim()).filter(Boolean), allow_empty_referer: settings.hotlink?.allow_empty_referer ?? true } })}>Save</Button>
                </div>
              </section>

              <section className="rounded-xl border border-border p-4">
                <div className="flex items-start justify-between gap-4">
                  <div><p className="text-[13px] font-medium">Leech protection</p><p className="mt-0.5 text-[11px] text-muted">Limit concurrent connections per IP address.</p></div>
                  <Switch checked={Boolean(settings.leech?.enabled)} onCheckedChange={(v) => void save({ leech: { enabled: v, max_connections: settings.leech?.max_connections ?? 20 } })} />
                </div>
                <div className="mt-3 flex items-end gap-2">
                  <Field label="Max connections / IP" className="w-40"><Input type="number" min={1} max={1000} value={settings.leech?.max_connections ?? 20} onChange={(e) => setSettings({ ...settings, leech: { enabled: Boolean(settings.leech?.enabled), max_connections: Number(e.target.value) || 20 } })} /></Field>
                  <Button size="sm" variant="secondary" loading={busy} onClick={() => void save({ leech: settings.leech ?? { enabled: false, max_connections: 20 } })}>Save</Button>
                </div>
              </section>
            </div>
          )}

          {query.data && tab === 'redirects' && <RedirectsPanel domainId={query.data.domain.id} rows={query.data.redirects} onChange={refresh} />}
          {query.data && tab === 'privacy' && <PrivacyPanel domainId={query.data.domain.id} rows={query.data.privacy} onChange={refresh} />}

          {query.data && tab === 'access' && (
            <div className="space-y-4">
              <section className="rounded-xl border border-border p-4">
                <p className="text-[13px] font-medium">IP access rules</p>
                <p className="mt-0.5 text-[11px] text-muted">Allow or deny visitors by IPv4/IPv6 address or CIDR. Rules apply only to this website.</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-[120px_1fr]">
                  <Field label="Mode">
                    <Select value={accessMode} onChange={(e) => setAccessMode(e.target.value === 'allow' ? 'allow' : 'deny')}>
                      <option value="deny">Deny listed</option>
                      <option value="allow">Allow only listed</option>
                    </Select>
                  </Field>
                  <Field label="Addresses" hint="One IP or CIDR per line.">
                    <Textarea value={accessText} onChange={(e) => setAccessText(e.target.value)} rows={5} placeholder={'203.0.113.10\n198.51.100.0/24'} className="font-mono text-[11px]" />
                  </Field>
                </div>
                <div className="mt-2 flex justify-end gap-2">
                  {settings.access && <Button size="sm" variant="ghost" loading={busy} onClick={() => void save({ access: null }, 'IP access rules cleared')}>Clear rules</Button>}
                  <Button size="sm" loading={busy} disabled={!accessText.trim()} onClick={() => void save({
                    access: {
                      mode: accessMode,
                      addresses: accessText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
                    },
                  }, 'IP access rules saved')}>Save access rules</Button>
                </div>
              </section>

              <section className="rounded-xl border border-border p-4">
                <p className="text-[13px] font-medium">Response headers</p>
                <p className="mt-0.5 text-[11px] text-muted">One <code className="text-[10px]">Name: value</code> per line. Header names and values are validated; unsafe names such as Host and Content-Length are rejected.</p>
                <Textarea value={headerText} onChange={(e) => setHeaderText(e.target.value)} rows={5} placeholder={'X-Robots-Tag: noindex\nPermissions-Policy: geolocation=()'} className="mt-3 font-mono text-[11px]" />
                <div className="mt-2 flex justify-end">
                  <Button size="sm" loading={busy} onClick={() => void save({
                    headers: headerText.split(/\r?\n/).map((line) => {
                      const separator = line.indexOf(':');
                      return separator > 0 ? { name: line.slice(0, separator).trim(), value: line.slice(separator + 1).trim() } : null;
                    }).filter((header): header is Header => Boolean(header?.name)),
                  }, 'Response headers saved')}>Save headers</Button>
                </div>
              </section>

              <p className="rounded-xl border border-border bg-surface-2/40 p-3 text-[11px] leading-relaxed text-muted">
                BPanel serves each website from its own vhost. On OpenLiteSpeed nodes a site's <code className="text-[10px]">.htaccess</code> rewrite rules are loaded for that site only; nginx nodes do not execute them. The portable per-site rules below are validated by the node agent and cannot affect another website or the panel itself.
              </p>
            </div>
          )}

          {query.data && tab === 'php' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-border p-4">
                <div className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" /><p className="text-[13px] font-medium">Per-website PHP settings</p></div>
                <p className="mt-1 text-[11px] text-muted">Applied only to this website's PHP process. Other websites and the server default stay untouched.</p>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  {PHP_PRIMARY.map((key) => (
                    <Field key={key} label={key}><Input value={ini[key] ?? ''} onChange={(e) => setIni({ ...ini, [key]: e.target.value })} className="font-mono" /></Field>
                  ))}
                </div>
                <details className="mt-4 rounded-lg border border-border/70 bg-surface-2/40 p-3">
                  <summary className="cursor-pointer text-[12px] font-medium text-foreground">Advanced PHP settings</summary>
                  <p className="mt-2 text-[11px] text-muted">Optional overrides. Leave a field empty to use the server default. Unsafe directives and native extension loading are blocked on the server.</p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    {PHP_EXTRA.map((key) => (
                      <Field key={key} label={key}><Input value={ini[key] ?? ''} onChange={(e) => setIni({ ...ini, [key]: e.target.value })} className="font-mono" placeholder="server default" /></Field>
                    ))}
                  </div>
                </details>
                <p className="mt-3 text-[11px] text-muted">Need a PHP extension that is not installed? Ask an administrator to enable a vetted extension package for this node. Uploading arbitrary `.so` files is intentionally not supported.</p>
                {session?.user.role === 'admin' && (
                  <div className="mt-3 rounded-lg border border-border/70 bg-surface-2/40 p-3">
                    <p className="text-[12px] font-medium">Install a vetted PHP extension</p>
                    <p className="mt-1 text-[11px] text-muted">Installs a signed LSAPI extension package on this website's node and restarts its PHP process. Restricted to administrators.</p>
                    <div className="mt-2 flex gap-2">
                      <Select value={extension} onChange={(e) => setExtension(e.target.value)} className="max-w-48">
                        {PHP_EXTENSIONS.map((name) => <option key={name} value={name}>{name}</option>)}
                      </Select>
                      <Button size="sm" loading={extensionBusy} onClick={() => void installExtension()}>Install package</Button>
                    </div>
                  </div>
                )}
                <div className="mt-3 flex justify-end"><Button size="sm" loading={busy} onClick={() => void save({ php_ini: Object.fromEntries(Object.entries(ini).filter(([, value]) => value.trim() !== '')) }, 'PHP settings applied')}>Apply PHP settings</Button></div>
              </div>
            </div>
          )}

          {query.data && tab === 'htaccess' && (
            <div className="space-y-4">
              <section className="rounded-xl border border-border p-4">
                <div className="flex items-center gap-2"><Lock className="h-4 w-4 text-primary" /><p className="text-[13px] font-medium">.htaccess rewrite rules</p></div>
                <p className="mt-1 text-[11px] leading-relaxed text-muted">
                  The file is compiled into native OpenLiteSpeed configuration for this website only: rewrites, headers, expires, error documents, directory indexes, basic authentication, IP access rules, MIME types and per-directory <code className="text-[10px]">php_value</code> settings. Directives that cannot be applied safely (proxy flags, handler/CGI changes, SetEnvIf, mod_security, <code className="text-[10px]">&lt;Files&gt;</code> access rules) are rejected with a line number instead of being silently ignored.
                </p>
                <Textarea className="mt-3 h-[42vh] resize-y font-mono text-[12px]" value={htaccessText} onChange={(e) => setHtaccessText(e.target.value)} spellCheck={false} placeholder={'RewriteEngine On\nRewriteCond %{REQUEST_FILENAME} !-f\nRewriteRule ^ index.php [L]'} />
                <div className="mt-3 flex items-center justify-between">
                  <p className="text-[10px] text-muted">{htaccessExists ? 'Existing file · saving reloads OpenLiteSpeed' : 'The file will be created when you save'} · {htaccessText.length.toLocaleString()} characters</p>
                  <Button size="sm" loading={htaccessBusy} onClick={() => void saveHtaccess()}>Save .htaccess</Button>
                </div>
              </section>

              {htaccessReport.data && (
                <section className="rounded-xl border border-border p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" /><p className="text-[13px] font-medium">Compatibility report</p></div>
                    <span className={htaccessReport.data.applied ? 'text-[11px] text-success' : 'text-[11px] text-warning'}>
                      {htaccessReport.data.applied ? 'Applied' : 'Not applied'}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted">
                    {htaccessReport.data.files.length} file(s) · {htaccessReport.data.errors} error(s) · {htaccessReport.data.warnings} warning(s)
                    {htaccessReport.data.compiled_at ? ` · compiled ${new Date(htaccessReport.data.compiled_at).toLocaleString()}` : ''}
                  </p>
                  {htaccessReport.data.diagnostics.length > 0 && (
                    <ul className="mt-2 max-h-48 space-y-1 overflow-auto text-[11px]">
                      {htaccessReport.data.diagnostics.slice(0, 50).map((item, index) => (
                        <li key={`${item.file}-${item.line}-${index}`} className={item.severity === 'error' ? 'text-danger' : 'text-warning'}>
                          <span className="font-mono">{item.file.split('/').slice(-1)[0]}:{item.line}</span> {item.message}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-3 flex justify-end">
                    <Button size="sm" variant="secondary" onClick={() => void htaccessReport.refetch()}>Refresh report</Button>
                  </div>
                </section>
              )}
            </div>
          )}

          {query.data && tab === 'advanced' && (
            <div className="space-y-4">
              <section className="rounded-xl border border-border p-4">
                <p className="text-[13px] font-medium">Directory index order</p>
                <p className="mt-0.5 text-[11px] text-muted">Comma separated. The first existing file is served.</p>
                <Field className="mt-3"><Input value={indexText} onChange={(e) => setIndexText(e.target.value)} placeholder="index.php, index.html" /></Field>
                <div className="mt-2 flex justify-end"><Button size="sm" loading={busy} onClick={() => void save({ index_files: indexText.split(',').map((s) => s.trim()).filter(Boolean) }, 'Index order saved')}>Save</Button></div>
              </section>
              <section className="rounded-xl border border-border p-4">
                <p className="text-[13px] font-medium">Custom MIME types</p>
                <p className="mt-0.5 text-[11px] text-muted">One per line: extension and MIME type. Example: <code className="text-[10px]">webmanifest application/manifest+json</code></p>
                <Textarea className="mt-3 font-mono text-[11px]" rows={6} value={mimeText} onChange={(e) => setMimeText(e.target.value)} placeholder="webmanifest application/manifest+json" />
                <div className="mt-2 flex justify-end"><Button size="sm" loading={busy} onClick={() => {
                  const mime_types = mimeText.split('\n').map((line) => line.trim().split(/\s+/)).filter((p) => p.length >= 2).map(([ext, mime]) => ({ ext: ext!, mime: mime! }));
                  void save({ mime_types }, 'MIME types saved');
                }}>Save</Button></div>
              </section>
              <section className="rounded-xl border border-border p-4 text-[12px] text-muted">
                <p className="flex items-center gap-2 text-foreground"><Globe2 className="h-4 w-4" /> Document root</p>
                <p className="mt-1 truncate font-mono text-[11px]">{query.data.domain.docroot}</p>
              </section>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

function RedirectsPanel({ domainId, rows, onChange }: { domainId: string; rows: RedirectRow[]; onChange: () => Promise<void> }) {
  const [form, setForm] = useState({ path: '/', target: '', code: 301 });
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      await api(`/domains/${domainId}/redirects`, { json: form });
      toast.success('Redirect added');
      setForm({ path: '/', target: '', code: 301 });
      await onChange();
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    try { await api(`/domains/${domainId}/redirects/${id}`, { method: 'DELETE' }); toast.success('Redirect removed'); await onChange(); } catch (err) { toast.error(apiErrorMessage(err)); }
  };
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border p-4">
        <p className="text-[13px] font-medium">Add redirect</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1.4fr_90px_auto]">
          <Input value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} placeholder="/old-path" className="font-mono" />
          <Input value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} placeholder="https://example.com/new" className="font-mono" />
          <Select value={String(form.code)} onChange={(e) => setForm({ ...form, code: Number(e.target.value) })}>{[301, 302, 307, 308].map((c) => <option key={c} value={c}>{c}</option>)}</Select>
          <Button size="sm" loading={busy} onClick={() => void add()} disabled={!form.target.startsWith('/') && !/^https?:\/\//.test(form.target)} icon={<Plus className="h-3.5 w-3.5" />}>Add</Button>
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border border-border">
        {rows.length === 0 && <p className="p-4 text-[12px] text-muted">No redirects yet.</p>}
        {rows.map((r) => (
          <div key={r.id} className="flex items-center gap-3 border-b border-border/60 px-4 py-2.5 last:border-0">
            <Badge tone="neutral">{r.status_code}</Badge>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{r.path} <span className="text-muted">→</span> {r.target}</span>
            <Button variant="ghost" size="icon-sm" onClick={() => void remove(r.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
          </div>
        ))}
      </div>
    </div>
  );
}

function PrivacyPanel({ domainId, rows, onChange }: { domainId: string; rows: PrivacyRow[]; onChange: () => Promise<void> }) {
  const [form, setForm] = useState({ path: '/private', username: 'friend', password: '' });
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      await api(`/domains/${domainId}/privacy`, { json: form });
      toast.success('Directory protected');
      setForm({ ...form, password: '' });
      await onChange();
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    try { await api(`/domains/${domainId}/privacy/${id}`, { method: 'DELETE' }); toast.success('Protection removed'); await onChange(); } catch (err) { toast.error(apiErrorMessage(err)); }
  };
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border p-4">
        <p className="flex items-center gap-2 text-[13px] font-medium"><Lock className="h-4 w-4 text-primary" /> Password-protect a directory</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <Field label="Path"><Input value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} className="font-mono" /></Field>
          <Field label="Username"><Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></Field>
          <Field label="Password"><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        </div>
        <div className="mt-3 flex justify-end"><Button size="sm" loading={busy} disabled={form.password.length < 10} onClick={() => void add()} icon={<KeyRound className="h-3.5 w-3.5" />}>Protect directory</Button></div>
      </div>
      <div className="overflow-hidden rounded-xl border border-border">
        {rows.length === 0 && <p className="p-4 text-[12px] text-muted">No protected directories.</p>}
        {rows.map((r) => (
          <div key={r.id} className="flex items-center gap-3 border-b border-border/60 px-4 py-2.5 last:border-0">
            <Lock className="h-3.5 w-3.5 text-muted" />
            <span className="font-mono text-[11px]">{r.path}</span>
            <span className="text-[11px] text-muted">user {r.username}</span>
            <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={() => void remove(r.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-muted">Passwords are stored as SHA-512 crypt hashes and applied to website basic auth. BPanel never stores the plaintext.</p>
    </div>
  );
}
