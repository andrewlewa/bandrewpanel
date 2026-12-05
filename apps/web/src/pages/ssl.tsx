import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, CheckCircle2, Globe2, Lock, RefreshCw, ShieldCheck, TriangleAlert, Upload } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatDate, relativeTime, statusTone, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Field, Input, Modal, PageHeader, Select, Textarea } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface SslRow {
  domain_id: string;
  name: string;
  ssl_status: string;
  certificate_id: string | null;
  kind: string | null;
  status: string | null;
  issuer: string | null;
  issued_at: string | null;
  expires_at: string | null;
  auto_renew: boolean | null;
  last_error: string | null;
}

export function SslPage() {
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [issue, setIssue] = useState<SslRow | null>(null);
  const [kind, setKind] = useState<'letsencrypt' | 'selfsigned'>('letsencrypt');
  const [email, setEmail] = useState('');
  const [install, setInstall] = useState(false);
  const [custom, setCustom] = useState({ domain: '', cert_pem: '', key_pem: '', chain_pem: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const data = useQuery({
    queryKey: ['ssl', accountId],
    queryFn: () => api<{ items: SslRow[]; certbot: boolean }>('/ssl', { query: { account_id: accountId } }),
    enabled: Boolean(accountId),
  });

  const issueCert = async () => {
    if (!issue) return;
    setBusy(true);
    setError(null);
    try {
      await api('/ssl/issue', { json: { account_id: accountId, domain: issue.name, kind, email: email || undefined } });
      toast.success('Certificate installed', { description: `${issue.name} now serves HTTPS` });
      setIssue(null);
      await queryClient.invalidateQueries({ queryKey: ['ssl', accountId] });
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const installCustom = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/ssl/install', { json: { account_id: accountId, ...custom } });
      toast.success('Custom certificate installed');
      setInstall(false);
      setCustom({ domain: '', cert_pem: '', key_pem: '', chain_pem: '' });
      await queryClient.invalidateQueries({ queryKey: ['ssl', accountId] });
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const renew = async (row: SslRow) => {
    if (!row.certificate_id) return;
    try {
      await api(`/ssl/${row.certificate_id}/renew`, { method: 'POST' });
      toast.success('Certificate renewed');
      await queryClient.invalidateQueries({ queryKey: ['ssl', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  return (
    <>
      <PageHeader
        title="SSL / TLS"
        description={selected ? `Certificates protecting ${selected.domain} and its addon domains.` : 'Issue and manage certificates.'}
        actions={<><AccountPicker /><Button variant="secondary" icon={<Upload className="h-4 w-4" />} onClick={() => setInstall(true)}>Install custom</Button></>}
      />

      <div className="mb-4 flex items-center gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-[12px] text-muted">
        <ShieldCheck className="h-4 w-4 text-success" />
        Certificates are written by the node agent and the web server is reloaded only after a successful configuration test.
        <Badge tone={data.data?.certbot ? 'success' : 'warning'} className="ml-auto">{data.data?.certbot ? 'certbot available' : 'certbot not installed'}</Badge>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {data.data?.items.map((row) => {
          const expiring = row.expires_at ? new Date(row.expires_at).getTime() - Date.now() < 30 * 86400_000 : false;
          return (
            <Card key={row.domain_id}>
              <CardBody>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className={`grid h-9 w-9 place-items-center rounded-xl ${row.status === 'active' ? 'bg-success-soft text-success' : 'bg-surface-2 text-muted'}`}><Lock className="h-4 w-4" /></span>
                    <div className="min-w-0">
                      <p className="truncate text-[13.5px] font-medium">{row.name}</p>
                      <p className="text-[10.5px] text-muted">{row.issuer ?? 'No certificate'} {row.kind ? `· ${row.kind}` : ''}</p>
                    </div>
                  </div>
                  <Badge tone={statusTone(row.status ?? row.ssl_status)} dot>{titleCase(row.status ?? row.ssl_status)}</Badge>
                </div>
                {row.status === 'active' ? (
                  <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-border bg-surface-2/40 p-3 text-[11px]">
                    <div><p className="text-muted">Issued</p><p className="mt-0.5 font-medium">{formatDate(row.issued_at, false)}</p></div>
                    <div><p className="text-muted">Expires</p><p className={`mt-0.5 font-medium ${expiring ? 'text-warning' : ''}`}>{formatDate(row.expires_at, false)}</p></div>
                    <div><p className="text-muted">Auto-renew</p><p className="mt-0.5 font-medium">{row.auto_renew ? 'Enabled' : 'Disabled'}</p></div>
                    <div><p className="text-muted">Renewal</p><p className="mt-0.5 font-medium">{row.expires_at ? relativeTime(row.expires_at) : '—'}</p></div>
                  </div>
                ) : (
                  <p className="mt-3 text-[11.5px] text-muted">{row.last_error ?? 'No HTTPS certificate is installed for this domain.'}</p>
                )}
                <div className="mt-4 flex gap-2">
                  <Button size="sm" className="flex-1" onClick={() => { setIssue(row); setKind(data.data?.certbot ? 'letsencrypt' : 'selfsigned'); }} icon={<ShieldCheck className="h-3.5 w-3.5" />}>{row.status === 'active' ? 'Reissue' : 'Enable HTTPS'}</Button>
                  {row.certificate_id && <Button size="sm" variant="secondary" onClick={() => void renew(row)} icon={<RefreshCw className="h-3.5 w-3.5" />}>Renew</Button>}
                </div>
              </CardBody>
            </Card>
          );
        })}
        {!data.isLoading && !data.data?.items.length && <Card className="col-span-full p-12 text-center"><Globe2 className="mx-auto mb-2 h-7 w-7 text-muted" /><p className="text-sm font-medium">No domains to secure</p><p className="mt-1 text-xs text-muted">Add a domain first.</p></Card>}
      </div>

      <Modal open={Boolean(issue)} onOpenChange={(v) => !v && setIssue(null)} title={`Enable HTTPS for ${issue?.name ?? ''}`} description="Choose how the certificate should be issued." footer={<><Button variant="ghost" onClick={() => setIssue(null)}>Cancel</Button><Button loading={busy} onClick={() => void issueCert()} icon={<Check className="h-4 w-4" />}>Issue certificate</Button></>}>
        <div className="space-y-4">
          {error && <div className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
          <div className="grid gap-2">
            <button onClick={() => setKind('letsencrypt')} disabled={!data.data?.certbot} className={`flex items-start gap-3 rounded-xl border p-3 text-left transition ${kind === 'letsencrypt' ? 'border-primary/40 bg-primary-soft/40' : 'border-border'} disabled:opacity-50`}>
              <CheckCircle2 className={`mt-0.5 h-4 w-4 ${kind === 'letsencrypt' ? 'text-primary' : 'text-muted'}`} />
              <div><p className="text-[12.5px] font-medium">Let’s Encrypt</p><p className="text-[11px] text-muted">Requires the domain to resolve to this server and port 80 to be reachable.</p></div>
            </button>
            <button onClick={() => setKind('selfsigned')} className={`flex items-start gap-3 rounded-xl border p-3 text-left transition ${kind === 'selfsigned' ? 'border-primary/40 bg-primary-soft/40' : 'border-border'}`}>
              <TriangleAlert className={`mt-0.5 h-4 w-4 ${kind === 'selfsigned' ? 'text-warning' : 'text-muted'}`} />
              <div><p className="text-[12.5px] font-medium">Self-signed</p><p className="text-[11px] text-muted">Useful for development and internal testing. Browsers will show a warning.</p></div>
            </button>
          </div>
          {kind === 'letsencrypt' && <Field label="ACME contact email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@example.com" /></Field>}
        </div>
      </Modal>

      <Modal open={install} onOpenChange={setInstall} title="Install custom certificate" description="Paste a PEM certificate and private key." size="lg" footer={<><Button variant="ghost" onClick={() => setInstall(false)}>Cancel</Button><Button loading={busy} onClick={() => void installCustom()} disabled={!custom.domain || !custom.cert_pem || !custom.key_pem}>Install certificate</Button></>}>
        <div className="space-y-4">
          {error && <div className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
          <Field label="Domain" required><Input value={custom.domain} onChange={(e) => setCustom({ ...custom, domain: e.target.value })} placeholder="example.com" /></Field>
          <Field label="Certificate (PEM)" required><Textarea rows={5} value={custom.cert_pem} onChange={(e) => setCustom({ ...custom, cert_pem: e.target.value })} className="font-mono text-[10.5px]" placeholder="-----BEGIN CERTIFICATE-----" /></Field>
          <Field label="Private key (PEM)" required><Textarea rows={5} value={custom.key_pem} onChange={(e) => setCustom({ ...custom, key_pem: e.target.value })} className="font-mono text-[10.5px]" placeholder="-----BEGIN PRIVATE KEY-----" /></Field>
          <Field label="Chain (optional)"><Textarea rows={3} value={custom.chain_pem} onChange={(e) => setCustom({ ...custom, chain_pem: e.target.value })} className="font-mono text-[10.5px]" /></Field>
        </div>
      </Modal>
    </>
  );
}
