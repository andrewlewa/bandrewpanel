import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AtSign,
  CheckCircle2,
  ChevronDown,
  Inbox,
  KeyRound,
  Mail,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Users,
} from 'lucide-react';
import { api, apiErrorDetails, apiErrorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatBytes, formatDate, relativeTime } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, CodeSurface, ConfirmDialog, Field, Input, Menu, MenuItem, Modal, PageHeader, PageTabs, Select, Textarea } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface MailDomain { id: string; domain: string; account_count: number; used_mb: number; catch_all: string | null; routing?: string; spam_enabled?: boolean; metadata?: { remote_host?: string } }
interface Mailbox { id: string; email: string; local_part: string; domain: string; quota_mb: number; used_mb: number; status: string; created_at: string }
interface Alias { id: string; source: string; destination: string; domain: string }
interface Autoresponder { id: string; email: string; subject: string; body: string; enabled: boolean }
interface MailFilter { id: string; email: string; name: string; rules: Array<{ field: string; op: string; value: string }>; action: string; action_value: string | null; enabled: boolean }
interface MailingList { id: string; name: string; address: string; members: string[]; enabled: boolean; domain: string }

export function MailPage() {
  const { session } = useAuth();
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'mailboxes' | 'forwarders' | 'autoresponders' | 'filters' | 'lists' | 'deliverability' | 'queue'>('mailboxes');
  const [addMailbox, setAddMailbox] = useState(false);
  const [addDomain, setAddDomain] = useState(false);
  const [addAlias, setAddAlias] = useState(false);
  const [addAutoresponder, setAddAutoresponder] = useState(false);
  const [addFilter, setAddFilter] = useState(false);
  const [addList, setAddList] = useState(false);
  const [routingTarget, setRoutingTarget] = useState<MailDomain | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<Mailbox | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ type: 'mailbox' | 'alias' | 'domain'; id: string; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [deliver, setDeliver] = useState<{ domain: string; spf: { present: boolean; record: string | null }; dmarc: { present: boolean; record: string | null }; mx: { present: boolean; records: Array<{ exchange: string }> }; score: number } | null>(null);

  const mail = useQuery({
    queryKey: ['mail', accountId],
    queryFn: () => api<{ domains: MailDomain[]; accounts: Mailbox[]; aliases: Alias[]; autoresponders: Autoresponder[]; filters: MailFilter[]; lists: MailingList[] }>('/mail', { query: { account_id: accountId } }),
    enabled: Boolean(accountId),
  });

  const queue = useQuery({
    queryKey: ['mail-queue', session?.user.role],
    queryFn: () => api<{ node_id: string; count: number; raw: string }>('/mail/queue', { query: { account_id: accountId } }),
    enabled: tab === 'queue',
  });

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      if (deleteTarget.type === 'mailbox') await api(`/mail/accounts/${deleteTarget.id}`, { method: 'DELETE' });
      if (deleteTarget.type === 'alias') await api(`/mail/aliases/${deleteTarget.id}`, { method: 'DELETE' });
      if (deleteTarget.type === 'domain') await api(`/mail/domains/${deleteTarget.id}`, { method: 'DELETE' });
      toast.success('Deleted');
      setDeleteTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['mail', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const checkDeliverability = async () => {
    try {
      const domain = selected?.domain ?? mail.data?.domains[0]?.domain;
      if (!domain) return;
      const res = await api<typeof deliver>(`/mail/deliverability`, { query: { domain } });
      setDeliver(res);
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const queueAction = async (action: 'flush' | 'requeue' | 'delete_all') => {
    if (!queue.data?.node_id) return;
    try {
      await api('/mail/queue/action', { method: 'POST', json: { node_id: queue.data.node_id, action, confirm: action === 'delete_all' ? 'delete' : undefined } });
      toast.success('Queue action queued');
      await queue.refetch();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const tabs = [
    ['mailboxes', `Mailboxes (${mail.data?.accounts.length ?? 0})`],
    ['forwarders', `Forwarders (${mail.data?.aliases.length ?? 0})`],
    ['autoresponders', `Autoresponders (${mail.data?.autoresponders.length ?? 0})`],
    ['filters', `Filters (${mail.data?.filters.length ?? 0})`],
    ['lists', `Lists (${mail.data?.lists.length ?? 0})`],
    ['deliverability', 'Deliverability'],
    ...(session?.user.role === 'admin' ? [['queue', 'Mail queue']] : []),
  ] as Array<[typeof tab, string]>;

  return (
    <>
      <PageHeader
        title="Email"
        description={selected ? `Mail domains and mailboxes for ${selected.domain}.` : 'Virtual mail domains, mailboxes and routing.'}
        actions={
          <>
            <AccountPicker />
            <Button variant="secondary" icon={<Globe2Icon />} onClick={() => setAddDomain(true)}>Add domain</Button>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAddMailbox(true)} disabled={!mail.data?.domains.length}>New mailbox</Button>
          </>
        }
      />

      <PageTabs className="mb-4" value={tab} onChange={setTab} items={tabs.map(([value, label]) => ({ value, label }))} />

      {tab === 'mailboxes' && (
        <div className="grid items-start gap-4 lg:grid-cols-[1fr_320px]">
          <Card className="overflow-hidden">
            <CardHeader action={<Badge tone="neutral">{mail.data?.accounts.length ?? 0} {Number(mail.data?.accounts.length ?? 0) === 1 ? 'mailbox' : 'mailboxes'}</Badge>}><CardTitle subtitle="IMAP / POP3 mailboxes">Mailboxes</CardTitle></CardHeader>
            <div className="divide-y divide-border">
              {mail.data?.accounts.map((m) => (
                <div key={m.id} className="flex items-center gap-3 px-5 py-3">
                  <span className="grid h-9 w-9 place-items-center rounded-lg bg-primary-soft text-[11px] font-semibold text-primary">{m.local_part.slice(0, 2).toUpperCase()}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{m.email}</p>
                    <p className="text-[10.5px] text-muted">{formatBytes(m.used_mb * 1024 * 1024)} of {formatBytes(m.quota_mb * 1024 * 1024)} used · created {formatDate(m.created_at, false)}</p>
                  </div>
                  <Badge tone={m.status === 'active' ? 'success' : 'warning'}>{m.status}</Badge>
                  <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-4 w-4" /></Button>}>
                    <MenuItem icon={<KeyRound className="h-3.5 w-3.5" />} onSelect={() => setPasswordTarget(m)}>Change password</MenuItem>
                    <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleteTarget({ type: 'mailbox', id: m.id, label: m.email })}>Delete mailbox</MenuItem>
                  </Menu>
                </div>
              ))}
              {!mail.isLoading && !mail.data?.accounts.length && (
                <div className="px-5 py-14 text-center"><Inbox className="mx-auto mb-2 h-7 w-7 text-muted-soft" /><p className="text-sm font-medium">No mailboxes</p><p className="mt-1 text-xs text-muted">Create a mailbox, or add a mail domain first.</p></div>
              )}
            </div>
          </Card>

          <div className="space-y-3">
            <Card>
              <CardHeader><CardTitle subtitle="Domains with mail service">Mail domains</CardTitle></CardHeader>
              <div className="divide-y divide-border">
                {mail.data?.domains.map((d) => (
                  <div key={d.id} className="flex items-center gap-2 px-4 py-2.5">
                    <AtSign className="h-3.5 w-3.5 text-muted" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] font-medium">{d.domain}</p>
                      <p className="text-[10px] text-muted">{d.account_count} {d.account_count === 1 ? 'mailbox' : 'mailboxes'} · {formatBytes(d.used_mb * 1024 * 1024)}</p>
                    </div>
                    <Badge tone={d.routing === 'remote' ? 'info' : 'neutral'}>{d.routing === 'remote' ? 'Remote' : 'Local'}</Badge>
                    <button onClick={() => setRoutingTarget(d)} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-foreground" title="Routing"><Send className="h-3 w-3" /></button>
                    <button onClick={() => setDeleteTarget({ type: 'domain', id: d.id, label: d.domain })} className="rounded p-1 text-muted hover:bg-danger-soft hover:text-danger"><Trash2 className="h-3 w-3" /></button>
                  </div>
                ))}
                {!mail.data?.domains.length && <p className="px-4 py-6 text-center text-xs text-muted">No mail domains.</p>}
              </div>
            </Card>
            <Card>
              <CardBody className="space-y-1.5 text-[11px] text-muted">
                <p className="mb-1 font-medium text-foreground">Client settings</p>
                <p>IMAP: <span className="font-mono text-foreground">mail.{selected?.domain ?? 'example.com'}</span>:993 SSL</p>
                <p>SMTP: <span className="font-mono text-foreground">mail.{selected?.domain ?? 'example.com'}</span>:587 STARTTLS</p>
                <p>Username: the full email address</p>
              </CardBody>
            </Card>
          </div>
        </div>
      )}

      {tab === 'forwarders' && (
        <Card className="overflow-hidden">
          <CardHeader action={<Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAddAlias(true)}>Add forwarder</Button>}>
            <CardTitle subtitle="Aliases and forwards are written to Postfix virtual maps">Forwarders</CardTitle>
          </CardHeader>
          <div className="divide-y divide-border">
            {mail.data?.aliases.map((a) => (
              <div key={a.id} className="flex items-center gap-3 px-5 py-3">
                <Send className="h-3.5 w-3.5 text-muted" />
                <p className="min-w-0 flex-1 truncate text-[12.5px]"><span className="font-medium">{a.source}</span><span className="mx-2 text-muted">→</span><span className="text-muted">{a.destination}</span></p>
                <Button variant="ghost" size="icon-sm" onClick={() => setDeleteTarget({ type: 'alias', id: a.id, label: a.source })}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            {!mail.data?.aliases.length && <div className="px-5 py-12 text-center text-sm text-muted">No forwarders yet.</div>}
          </div>
        </Card>
      )}

      {tab === 'autoresponders' && (
        <Card>
          <CardHeader action={<Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAddAutoresponder(true)}>New autoresponder</Button>}>
            <CardTitle subtitle="Delivered by Dovecot Sieve with per-sender throttling">Autoresponders</CardTitle>
          </CardHeader>
          <div className="divide-y divide-border">
            {mail.data?.autoresponders.map((a) => (
              <div key={a.id} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1"><p className="text-[13px] font-medium">{a.email}</p><p className="truncate text-[11px] text-muted">{a.subject}</p></div>
                <Badge tone={a.enabled ? 'success' : 'neutral'}>{a.enabled ? 'Active' : 'Disabled'}</Badge>
                <Button variant="ghost" size="icon-sm" onClick={async () => { try { await api(`/mail/autoresponders/${a.id}`, { method: 'DELETE' }); toast.success('Autoresponder removed'); await queryClient.invalidateQueries({ queryKey: ['mail', accountId] }); } catch (err) { toast.error(apiErrorMessage(err)); } }}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            {!mail.data?.autoresponders.length && <div className="px-5 py-12 text-center"><Mail className="mx-auto mb-2 h-6 w-6 opacity-40" /><p className="text-sm text-muted">No autoresponders configured.</p></div>}
          </div>
        </Card>
      )}

      {tab === 'filters' && (
        <Card>
          <CardHeader action={<Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAddFilter(true)}>New filter</Button>}>
            <CardTitle subtitle="Compiled to Sieve and applied at delivery by Dovecot LMTP">Server-side filters</CardTitle>
          </CardHeader>
          <div className="divide-y divide-border">
            {mail.data?.filters.map((f) => (
              <div key={f.id} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium">{f.name} <span className="ml-1 font-normal text-muted">on {f.email}</span></p>
                  <p className="truncate text-[11px] text-muted">{f.rules.map((r) => `${r.field} ${r.op.replace('_', ' ')} “${r.value}”`).join(' and ')} → {f.action}{f.action_value ? ` ${f.action_value}` : ''}</p>
                </div>
                <Badge tone={f.enabled ? 'success' : 'neutral'}>{f.enabled ? 'Active' : 'Off'}</Badge>
                <Button variant="ghost" size="icon-sm" onClick={async () => { try { await api(`/mail/filters/${f.id}`, { method: 'DELETE' }); toast.success('Filter removed'); await queryClient.invalidateQueries({ queryKey: ['mail', accountId] }); } catch (err) { toast.error(apiErrorMessage(err)); } }}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            {!mail.data?.filters.length && <div className="px-5 py-12 text-center"><Inbox className="mx-auto mb-2 h-6 w-6 opacity-40" /><p className="text-sm text-muted">No filters. Messages are delivered to the inbox.</p></div>}
          </div>
        </Card>
      )}

      {tab === 'lists' && (
        <Card>
          <CardHeader action={<Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAddList(true)}>New mailing list</Button>}>
            <CardTitle subtitle="Delivered through Postfix virtual aliases to every member">Mailing lists</CardTitle>
          </CardHeader>
          <div className="divide-y divide-border">
            {mail.data?.lists.map((l) => (
              <div key={l.id} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium">{l.name} <span className="ml-1 font-mono text-[11px] text-muted">{l.address}</span></p>
                  <p className="truncate text-[11px] text-muted">{l.members.length} members · {l.members.join(', ')}</p>
                </div>
                <Badge tone={l.enabled ? 'success' : 'neutral'}>{l.enabled ? 'Active' : 'Off'}</Badge>
                <Button variant="ghost" size="icon-sm" onClick={async () => { try { await api(`/mail/lists/${l.id}`, { method: 'DELETE' }); toast.success('List removed'); await queryClient.invalidateQueries({ queryKey: ['mail', accountId] }); } catch (err) { toast.error(apiErrorMessage(err)); } }}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            {!mail.data?.lists.length && <div className="px-5 py-12 text-center"><Users className="mx-auto mb-2 h-6 w-6 opacity-40" /><p className="text-sm text-muted">No mailing lists.</p></div>}
          </div>
        </Card>
      )}

      {tab === 'deliverability' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader action={<Button size="sm" variant="secondary" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => void checkDeliverability()}>Run check</Button>}>
              <CardTitle subtitle="SPF, DKIM, DMARC and MX health">Deliverability</CardTitle>
            </CardHeader>
            <CardBody className="space-y-3">
              {deliver ? (
                <>
                  <div className="flex items-baseline gap-2"><span className="text-4xl font-semibold tracking-[-0.04em]">{deliver.score}</span><span className="text-xs text-muted">/ 100</span></div>
                  {[
                    ['SPF', deliver.spf.present, deliver.spf.record],
                    ['DMARC', deliver.dmarc.present, deliver.dmarc.record],
                    ['MX', deliver.mx.present, deliver.mx.records.map((r) => r.exchange).join(', ')],
                  ].map(([label, ok, value]) => (
                    <div key={String(label)} className="flex items-start gap-2.5 rounded-lg border border-border px-3 py-2.5">
                      {ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />}
                      <div className="min-w-0"><p className="text-[12px] font-medium">{String(label)}</p><p className="break-all font-mono text-[10px] text-muted">{String(value ?? 'Not found')}</p></div>
                    </div>
                  ))}
                </>
              ) : <p className="py-6 text-center text-sm text-muted">Run a check to inspect public DNS records.</p>}
            </CardBody>
          </Card>
          <Card>
            <CardHeader><CardTitle subtitle="Generate DKIM keys and add the DNS record">DKIM</CardTitle></CardHeader>
            <CardBody className="space-y-3">
              <p className="text-[12px] text-muted">Generates a 2048-bit RSA key on the node and writes the public key as a TXT record in the matching zone.</p>
              <Button
                variant="secondary"
                onClick={async () => {
                  const domain = mail.data?.domains[0]?.domain ?? selected?.domain;
                  if (!domain) return;
                  try {
                    const res = await api<{ record_name: string; dns_record_added: boolean }>('/mail/dkim', { json: { account_id: accountId, domain, selector: 'default' } });
                    toast.success('DKIM key generated', { description: `${res.record_name}${res.dns_record_added ? ' · DNS record added' : ' · add the TXT record manually'}` });
                  } catch (err) {
                    toast.error(apiErrorMessage(err));
                  }
                }}
              >
                Generate DKIM for {mail.data?.domains[0]?.domain ?? 'primary domain'}
              </Button>
            </CardBody>
          </Card>
        </div>
      )}

      {tab === 'queue' && (
        <Card>
          <CardHeader action={<div className="flex gap-1.5"><Button size="sm" variant="secondary" onClick={() => void queueAction('flush')}>Flush</Button><Button size="sm" variant="secondary" onClick={() => void queueAction('requeue')}>Requeue</Button><Button size="sm" variant="danger" onClick={() => { if (window.confirm('Delete every message in the mail queue?')) void queueAction('delete_all'); }}>Delete all</Button></div>}>
            <CardTitle subtitle={`${queue.data?.count ?? 0} messages queued`}>Mail queue</CardTitle>
          </CardHeader>
          <CardBody>
            <CodeSurface className="max-h-[420px] text-[10.5px]">{queue.data?.raw || 'Queue is empty.'}</CodeSurface>
          </CardBody>
        </Card>
      )}

      <AddMailboxModal open={addMailbox} onOpenChange={setAddMailbox} domains={mail.data?.domains ?? []} accountId={accountId} />
      <AddMailDomainModal open={addDomain} onOpenChange={setAddDomain} accountId={accountId} />
      <AddAliasModal open={addAlias} onOpenChange={setAddAlias} domains={mail.data?.domains ?? []} accountId={accountId} />
      <PasswordModal mailbox={passwordTarget} onClose={() => setPasswordTarget(null)} />
      <AutoresponderModal open={addAutoresponder} onOpenChange={setAddAutoresponder} mailboxes={mail.data?.accounts ?? []} accountId={accountId} />
      <FilterModal open={addFilter} onOpenChange={setAddFilter} mailboxes={mail.data?.accounts ?? []} accountId={accountId} />
      <MailingListModal open={addList} onOpenChange={setAddList} domains={mail.data?.domains ?? []} accountId={accountId} />
      <RoutingModal key={routingTarget?.id ?? 'none'} domain={routingTarget} onClose={() => setRoutingTarget(null)} onSaved={async () => { setRoutingTarget(null); await queryClient.invalidateQueries({ queryKey: ['mail', accountId] }); }} />
      <ConfirmDialog open={Boolean(deleteTarget)} onOpenChange={(v) => !v && setDeleteTarget(null)} title={`Delete ${deleteTarget?.label}?`} description={deleteTarget?.type === 'domain' ? 'Removes the mail domain, its mailboxes and Postfix maps.' : 'This cannot be undone.'} confirmLabel="Delete" loading={busy} onConfirm={remove} />
    </>
  );
}

function Globe2Icon() {
  return <AtSign className="h-4 w-4" />;
}

function AddMailboxModal({ open, onOpenChange, domains, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; domains: MailDomain[]; accountId: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ mail_domain_id: domains[0]?.id ?? '', local_part: '', password: '', quota_mb: 1024 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    setForm((current) => domains.some((domain) => domain.id === current.mail_domain_id)
      ? current
      : { ...current, mail_domain_id: domains[0]?.id ?? '' });
  }, [open, domains]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setDetails([]);
    try {
      const res = await api<{ sync: { synced: boolean; error?: string } }>('/mail/accounts', { json: { ...form } });
      toast.success('Mailbox created', { description: res.sync.synced ? 'Postfix and Dovecot updated.' : res.sync.error });
      onOpenChange(false);
      setForm({ mail_domain_id: domains[0]?.id ?? '', local_part: '', password: '', quota_mb: 1024 });
      await queryClient.invalidateQueries({ queryKey: ['mail', accountId] });
    } catch (err) {
      setError(apiErrorMessage(err));
      setDetails(apiErrorDetails(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="New mailbox" description="Creates a virtual mailbox and updates Postfix/Dovecot." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.mail_domain_id || !form.local_part || form.password.length < 8}>Create mailbox</Button></>}>
      {error && (
        <div className="mb-3 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">
          <p>{error}</p>
          {details.length > 0 && <ul className="mt-1 list-disc pl-5">{details.map((detail) => <li key={detail}>{detail}</li>)}</ul>}
        </div>
      )}
      <div className="space-y-4">
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <Field label="Mailbox">
            <div className="flex items-center gap-1.5">
              <Input value={form.local_part} onChange={(e) => setForm({ ...form, local_part: e.target.value.toLowerCase().replace(/[^a-z0-9._+-]/g, '').replace(/^[^a-z0-9]+/, '') })} placeholder="info" maxLength={64} />
              <span className="text-sm text-muted">@</span>
              <Select value={form.mail_domain_id} onChange={(e) => setForm({ ...form, mail_domain_id: e.target.value })} className="min-w-[160px]" disabled={!domains.length}>
                {!domains.length && <option value="">No mail domain</option>}
                {domains.map((d) => <option key={d.id} value={d.id}>{d.domain}</option>)}
              </Select>
            </div>
          </Field>
        </div>
        <Field label="Password" hint="At least 8 characters."><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        <Field label="Quota (MB)"><Input type="number" value={form.quota_mb} onChange={(e) => setForm({ ...form, quota_mb: Number(e.target.value) })} /></Field>
      </div>
    </Modal>
  );
}

function AddMailDomainModal({ open, onOpenChange, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string }) {
  const queryClient = useQueryClient();
  const [domain, setDomain] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api('/mail/domains', { json: { account_id: accountId, domain } });
      toast.success('Mail domain added');
      onOpenChange(false);
      setDomain('');
      await queryClient.invalidateQueries({ queryKey: ['mail', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Add mail domain" footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!domain}>Add domain</Button></>}>
      <Field label="Domain" required><Input value={domain} onChange={(e) => setDomain(e.target.value.toLowerCase())} placeholder="example.com" /></Field>
    </Modal>
  );
}

function AddAliasModal({ open, onOpenChange, domains, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; domains: MailDomain[]; accountId: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ mail_domain_id: domains[0]?.id ?? '', source: '', destination: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm((current) => domains.some((domain) => domain.id === current.mail_domain_id)
      ? current
      : { ...current, mail_domain_id: domains[0]?.id ?? '' });
  }, [open, domains]);

  const submit = async () => {
    setBusy(true);
    try {
      await api('/mail/aliases', { json: form });
      toast.success('Forwarder added');
      onOpenChange(false);
      setForm({ ...form, source: '', destination: '' });
      await queryClient.invalidateQueries({ queryKey: ['mail', accountId] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Add forwarder" description="Forwards a local address to another mailbox." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.source || !form.destination}>Add forwarder</Button></>}>
      <div className="space-y-4">
        <Field label="From"><div className="flex items-center gap-1.5"><Input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} placeholder="sales" /><span className="text-sm text-muted">@</span><Select value={form.mail_domain_id} onChange={(e) => setForm({ ...form, mail_domain_id: e.target.value })} className="min-w-[160px]">{domains.map((d) => <option key={d.id} value={d.id}>{d.domain}</option>)}</Select></div></Field>
        <Field label="To" hint="A local mailbox or an external address."><Input value={form.destination} onChange={(e) => setForm({ ...form, destination: e.target.value })} placeholder="owner@example.com" /></Field>
      </div>
    </Modal>
  );
}

function PasswordModal({ mailbox, onClose }: { mailbox: Mailbox | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!mailbox) return;
    setBusy(true);
    try {
      await api(`/mail/accounts/${mailbox.id}`, { method: 'PATCH', json: { password } });
      toast.success('Mailbox password updated');
      setPassword('');
      onClose();
      await queryClient.invalidateQueries({ queryKey: ['mail'] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={Boolean(mailbox)} onOpenChange={(v) => !v && onClose()} title="Change mailbox password" description={mailbox?.email} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={password.length < 8}>Change password</Button></>}>
      <Field label="New password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus /></Field>
    </Modal>
  );
}

function AutoresponderModal({ open, onOpenChange, mailboxes, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; mailboxes: Mailbox[]; accountId: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ mail_account_id: mailboxes[0]?.id ?? '', subject: 'Away from the office', body: 'Thanks for your message. I will reply as soon as I can.' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm((current) => mailboxes.some((mailbox) => mailbox.id === current.mail_account_id)
      ? current
      : { ...current, mail_account_id: mailboxes[0]?.id ?? '' });
  }, [open, mailboxes]);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await api<{ applied: { synced: boolean; error?: string } }>('/mail/autoresponders', { json: form });
      if (res.applied?.synced === false) throw new Error(res.applied.error ?? 'Sieve sync failed');
      toast.success('Autoresponder active');
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: ['mail', accountId] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="New autoresponder" description="Replies at most once per sender every 24 hours." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.mail_account_id || !form.subject.trim()}>Activate</Button></>}>
      <div className="space-y-4">
        <Field label="Mailbox"><Select value={form.mail_account_id} onChange={(e) => setForm({ ...form, mail_account_id: e.target.value })}>{mailboxes.map((m) => <option key={m.id} value={m.id}>{m.email}</option>)}</Select></Field>
        <Field label="Subject"><Input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
        <Field label="Message"><Textarea rows={6} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function RoutingModal({ domain, onClose, onSaved }: { domain: MailDomain | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [routing, setRouting] = useState<'local' | 'remote'>((domain?.routing as 'local' | 'remote') ?? 'local');
  const [host, setHost] = useState(domain?.metadata?.remote_host ?? '');
  const [spam, setSpam] = useState(domain?.spam_enabled !== false);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!domain) return;
    setBusy(true);
    try {
      const res = await api<{ sync: { synced: boolean; error?: string } }>(`/mail/domains/${domain.id}`, { method: 'PATCH', json: { routing, remote_host: routing === 'remote' ? host : undefined, spam_enabled: spam } });
      if (res.sync?.synced === false) throw new Error(res.sync.error ?? 'Mail sync failed');
      toast.success('Mail routing updated');
      await onSaved();
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <Modal open={Boolean(domain)} onOpenChange={(v) => !v && onClose()} title={`Mail routing — ${domain?.domain ?? ''}`} description="Local delivers to this node. Remote relays all mail for the domain to another mail server." footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={routing === 'remote' && !host}>Save routing</Button></>}>
      <div className="space-y-4">
        <Field label="Routing"><Select value={routing} onChange={(e) => setRouting(e.target.value as 'local' | 'remote')}><option value="local">Local mailboxes (Postfix + Dovecot)</option><option value="remote">Relay to a remote mail server</option></Select></Field>
        {routing === 'remote' && <Field label="Remote MX / host" hint="Postfix relays with SMTP to this host on port 25."><Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="mail.provider.com" className="font-mono" /></Field>}
        <label className="flex items-start gap-3 rounded-xl border border-border p-3 text-[12px]">
          <input type="checkbox" checked={spam} onChange={(e) => setSpam(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
          <span><span className="font-medium">Move detected spam to Junk</span><span className="mt-0.5 block text-[11px] text-muted">Requires SpamAssassin or Rspamd on the node adding an X-Spam-Flag header.</span></span>
        </label>
      </div>
    </Modal>
  );
}

function FilterModal({ open, onOpenChange, mailboxes, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; mailboxes: Mailbox[]; accountId: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ mail_account_id: mailboxes[0]?.id ?? '', name: '', field: 'subject', op: 'contains', value: '', action: 'move', action_value: 'Junk' });
  const [busy, setBusy] = useState(false);
  const needsValue = ['move', 'copy', 'redirect'].includes(form.action);

  useEffect(() => {
    if (!open) return;
    setForm((current) => mailboxes.some((mailbox) => mailbox.id === current.mail_account_id)
      ? current
      : { ...current, mail_account_id: mailboxes[0]?.id ?? '' });
  }, [open, mailboxes]);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await api<{ applied: { synced: boolean; error?: string } }>('/mail/filters', {
        json: {
          mail_account_id: form.mail_account_id,
          name: form.name || `${form.field} ${form.op}`,
          rules: [{ field: form.field, op: form.op, value: form.value }],
          action: form.action,
          action_value: needsValue ? form.action_value : null,
        },
      });
      if (res.applied?.synced === false) throw new Error(res.applied.error ?? 'Sieve sync failed');
      toast.success('Filter active');
      onOpenChange(false);
      setForm({ ...form, name: '', value: '' });
      await queryClient.invalidateQueries({ queryKey: ['mail', accountId] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="New server-side filter" description="Rules are compiled to Sieve and run during delivery." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.mail_account_id || !form.value.trim() || (needsValue && !form.action_value.trim())}>Create filter</Button></>}>
      <div className="space-y-4">
        <Field label="Mailbox"><Select value={form.mail_account_id} onChange={(e) => setForm({ ...form, mail_account_id: e.target.value })}>{mailboxes.map((m) => <option key={m.id} value={m.id}>{m.email}</option>)}</Select></Field>
        <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Invoices" /></Field>
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1.4fr]">
          <Field label="Field"><Select value={form.field} onChange={(e) => setForm({ ...form, field: e.target.value })}>{['subject', 'from', 'to', 'cc', 'body'].map((f) => <option key={f} value={f}>{f}</option>)}</Select></Field>
          <Field label="Match"><Select value={form.op} onChange={(e) => setForm({ ...form, op: e.target.value })}>{[['contains', 'contains'], ['is', 'equals'], ['matches', 'matches'], ['not_contains', 'does not contain']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          <Field label="Value"><Input value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} placeholder="invoice" /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Action"><Select value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>{[['move', 'Move to folder'], ['copy', 'Copy to folder'], ['redirect', 'Forward to address'], ['discard', 'Discard'], ['mark_read', 'Mark as read'], ['keep', 'Keep in inbox']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          {needsValue && <Field label={form.action === 'redirect' ? 'Destination address' : 'Folder'}><Input value={form.action_value} onChange={(e) => setForm({ ...form, action_value: e.target.value })} placeholder={form.action === 'redirect' ? 'owner@example.com' : 'Junk'} /></Field>}
        </div>
      </div>
    </Modal>
  );
}

function MailingListModal({ open, onOpenChange, domains, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; domains: MailDomain[]; accountId: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ mail_domain_id: domains[0]?.id ?? '', name: '', local: 'announce', members: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm((current) => domains.some((domain) => domain.id === current.mail_domain_id)
      ? current
      : { ...current, mail_domain_id: domains[0]?.id ?? '' });
  }, [open, domains]);

  const submit = async () => {
    setBusy(true);
    try {
      const members = form.members.split(/[\n,;]+/).map((m) => m.trim()).filter(Boolean);
      await api('/mail/lists', { json: {
        mail_domain_id: form.mail_domain_id,
        name: form.name || form.local,
        address: `${form.local}@${domains.find((d) => d.id === form.mail_domain_id)?.domain ?? ''}`,
        members,
      } });
      toast.success('Mailing list created');
      onOpenChange(false);
      setForm({ ...form, name: '', members: '' });
      await queryClient.invalidateQueries({ queryKey: ['mail', accountId] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="New mailing list" description="Every member receives a copy; Postfix expands the list at delivery time." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.mail_domain_id || !form.local.trim() || !form.members.trim()}>Create list</Button></>}>
      <div className="space-y-4">
        <Field label="Mail domain"><Select value={form.mail_domain_id} onChange={(e) => setForm({ ...form, mail_domain_id: e.target.value })}>{domains.map((d) => <option key={d.id} value={d.id}>{d.domain}</option>)}</Select></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="List name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Announcements" /></Field>
          <Field label="Address"><div className="flex items-center gap-2"><Input value={form.local} onChange={(e) => setForm({ ...form, local: e.target.value })} placeholder="announce" /><span className="whitespace-nowrap text-xs text-muted">@{domains.find((d) => d.id === form.mail_domain_id)?.domain ?? 'domain'}</span></div></Field>
        </div>
        <Field label="Members" hint="One address per line or comma-separated"><Textarea rows={4} value={form.members} onChange={(e) => setForm({ ...form, members: e.target.value })} placeholder={'alice@example.com\nbob@example.com'} /></Field>
      </div>
    </Modal>
  );
}
