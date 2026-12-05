import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ChevronDown, Cloud, Copy, Globe2, MoreHorizontal, Network, Pencil, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { formatDate, titleCase } from '../lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, ConfirmDialog, CopyButton, Field, Input, Menu, MenuItem, Modal, PageHeader, Select, Switch } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface Zone { id: string; name: string; account_id: string | null; ttl: number; serial: number; synced_at: string | null; account_username: string | null; dnssec_enabled?: boolean }
interface Record { id: string; name: string; type: string; content: string; ttl: number | null; priority: number | null; enabled: boolean }

export function DnsPage() {
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [zoneId, setZoneId] = useState('');
  const [createZone, setCreateZone] = useState(false);
  const [recordModal, setRecordModal] = useState<{ record?: Record } | null>(null);
  const [deleting, setDeleting] = useState<Record | null>(null);
  const [busy, setBusy] = useState(false);
  const [lookupHost, setLookupHost] = useState('');
  const [lookup, setLookup] = useState<{ host: string; type: string; answer: unknown[]; error?: string } | null>(null);

  const zones = useQuery({
    queryKey: ['dns-zones', accountId],
    queryFn: () => api<{ items: Zone[] }>('/dns/zones', { query: { account_id: accountId } }),
    enabled: Boolean(accountId),
  });

  useEffect(() => {
    if (!zoneId && zones.data?.items.length) setZoneId(zones.data.items[0]!.id);
  }, [zones.data, zoneId]);

  const activeZone = zones.data?.items.find((z) => z.id === zoneId) ?? zones.data?.items[0];

  const detail = useQuery({
    queryKey: ['dns-zone', activeZone?.id],
    queryFn: () => api<Zone & { records: Record[] }>(`/dns/zones/${activeZone!.id}`),
    enabled: Boolean(activeZone?.id),
  });

  const sync = async () => {
    if (!activeZone) return;
    setBusy(true);
    try {
      const res = await api<{ synced: boolean; error?: string }>(`/dns/zones/${activeZone.id}/sync`, { method: 'POST' });
      if (res.synced) toast.success('Zone written to BIND');
      else toast.error('Zone saved, but BIND sync failed', { description: res.error });
      await queryClient.invalidateQueries({ queryKey: ['dns-zone', activeZone.id] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const removeRecord = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/dns/records/${deleting.id}`, { method: 'DELETE' });
      toast.success('Record deleted');
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['dns-zone', activeZone?.id] });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const runLookup = async () => {
    try {
      const res = await api<{ host: string; type: string; answer: unknown[]; error?: string }>('/dns/lookup', { query: { host: lookupHost, type: 'A' } });
      setLookup(res);
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const grouped = useMemo(() => {
    const records = detail.data?.records ?? [];
    const order = ['SOA', 'NS', 'A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA'];
    return [...records].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.name.localeCompare(b.name));
  }, [detail.data]);

  return (
    <>
      <PageHeader
        title="DNS"
        description={selected ? `Authoritative zones for ${selected.domain}, written to BIND on the node.` : 'Manage DNS zones and records.'}
        actions={
          <>
            <AccountPicker />
            <Button variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setCreateZone(true)}>New zone</Button>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setRecordModal({})} disabled={!activeZone}>Add record</Button>
          </>
        }
      />

      <div className="grid gap-5 xl:grid-cols-[280px_1fr]">
        <div className="space-y-3">
          <Card>
            <CardHeader><CardTitle subtitle={`${zones.data?.items.length ?? 0} zones`}>Zones</CardTitle></CardHeader>
            <div className="max-h-[460px] overflow-y-auto p-1.5">
              {zones.data?.items.map((z) => (
                <button key={z.id} onClick={() => setZoneId(z.id)} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition ${activeZone?.id === z.id ? 'bg-primary-soft text-primary' : 'hover:bg-surface-2'}`}>
                  <Globe2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-medium">{z.name}</span>
                    <span className="block truncate text-[10px] opacity-60">{z.account_username ?? 'system zone'} · serial {z.serial}</span>
                  </span>
                </button>
              ))}
              {!zones.isLoading && !zones.data?.items.length && <p className="px-3 py-6 text-center text-xs text-muted">No zones for this account.</p>}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle subtitle="Resolve publicly">Lookup</CardTitle></CardHeader>
            <CardBody className="space-y-2.5">
              <Input value={lookupHost} onChange={(e) => setLookupHost(e.target.value)} placeholder="example.com" />
              <Button size="sm" variant="secondary" className="w-full" icon={<Search className="h-3.5 w-3.5" />} onClick={() => void runLookup()} disabled={!lookupHost}>Resolve A record</Button>
              {lookup && (
                <div className="rounded-lg border border-border bg-surface-2/50 p-2.5">
                  <p className="text-[10px] text-muted">{lookup.type} · {lookup.host}</p>
                  {lookup.answer.length ? lookup.answer.map((a, i) => <p key={i} className="mt-1 break-all font-mono text-[11px]">{String(a)}</p>) : <p className="mt-1 text-[11px] text-danger">{lookup.error ?? 'No answer'}</p>}
                </div>
              )}
            </CardBody>
          </Card>
        </div>

        <div className="space-y-4">
          {activeZone ? (
            <>
              <Card>
                <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-[18px] font-semibold tracking-[-0.02em]">{activeZone.name}</h2>
                      <Badge tone={detail.data?.synced_at ? 'success' : 'warning'} dot>{detail.data?.synced_at ? 'Synced' : 'Not synced'}</Badge>
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted">TTL {activeZone.ttl}s · serial {detail.data?.serial ?? activeZone.serial} · {detail.data?.synced_at ? `last sync ${formatDate(detail.data.synced_at)}` : 'never synced'}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Switch checked={Boolean(detail.data?.dnssec_enabled)} label="DNSSEC" onCheckedChange={async (enabled) => {
                      if (!activeZone) return;
                      setBusy(true);
                      try { await api(`/dns/zones/${activeZone.id}/dnssec`, { method: 'PATCH', json: { enabled } }); toast.success(enabled ? 'DNSSEC enabled' : 'DNSSEC disabled'); await queryClient.invalidateQueries({ queryKey: ['dns-zone', activeZone.id] }); await queryClient.invalidateQueries({ queryKey: ['dns-zones'] }); } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
                    }} />
                    <Button size="sm" variant="secondary" loading={busy} onClick={() => void sync()} icon={<RefreshCw className="h-3.5 w-3.5" />}>Sync to BIND</Button>
                    <CopyButton value={activeZone.name} label="Copy zone" />
                  </div>
                </CardBody>
              </Card>

              <div className="overflow-hidden rounded-2xl border border-border bg-surface">
                <div className="grid grid-cols-[1.2fr_70px_90px_2fr_60px_40px] gap-2 border-b border-border bg-surface-2/60 px-4 py-2.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-muted max-md:hidden">
                  <span>Name</span><span>Type</span><span>TTL</span><span>Content</span><span>Priority</span><span />
                </div>
                {detail.isLoading && <p className="p-5 text-xs text-muted">Loading records…</p>}
                {grouped.map((r) => (
                  <div key={r.id} className="grid grid-cols-1 items-center gap-1 border-b border-border/60 px-4 py-2.5 last:border-0 hover:bg-surface-2/40 md:grid-cols-[1.2fr_70px_90px_2fr_60px_40px]">
                    <span className="truncate font-mono text-[11.5px]">{r.name}</span>
                    <Badge tone={r.type === 'A' || r.type === 'AAAA' ? 'primary' : r.type === 'MX' ? 'info' : r.type === 'TXT' ? 'warning' : 'neutral'}>{r.type}</Badge>
                    <span className="text-[11px] text-muted">{r.ttl ?? 'default'}</span>
                    <span className="truncate font-mono text-[10.5px] text-muted" title={r.content}>{r.content}</span>
                    <span className="text-[11px] text-muted">{r.priority ?? '—'}</span>
                    <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-3.5 w-3.5" /></Button>}>
                      <MenuItem icon={<Pencil className="h-3.5 w-3.5" />} onSelect={() => setRecordModal({ record: r })}>Edit record</MenuItem>
                      <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleting(r)}>Delete record</MenuItem>
                    </Menu>
                  </div>
                ))}
                {!detail.isLoading && !grouped.length && <p className="px-5 py-10 text-center text-sm text-muted">No records in this zone.</p>}
              </div>
            </>
          ) : (
            <Card className="p-12 text-center"><Network className="mx-auto mb-2 h-7 w-7 text-muted" /><p className="text-sm font-medium">No DNS zone selected</p><p className="mt-1 text-xs text-muted">Create a zone or choose an account with a primary domain.</p></Card>
          )}
        </div>
      </div>

      <RecordModal open={Boolean(recordModal)} onOpenChange={(v) => !v && setRecordModal(null)} zoneId={activeZone?.id ?? ''} record={recordModal?.record} onSaved={async () => { setRecordModal(null); await queryClient.invalidateQueries({ queryKey: ['dns-zone', activeZone?.id] }); }} />
      <CreateZoneModal open={createZone} onOpenChange={setCreateZone} accountId={accountId} onCreated={async (id) => { setCreateZone(false); await zones.refetch(); setZoneId(id); }} />
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title={`Delete ${deleting?.name} ${deleting?.type}?`} description="The zone file will be rewritten and BIND reloaded." confirmLabel="Delete record" loading={busy} onConfirm={removeRecord} />
    </>
  );
}

interface RecordDraft {
  name: string;
  type: string;
  content: string;
  ttl: string;
  priority: string;
  srvPriority: string;
  srvWeight: string;
  srvPort: string;
  srvTarget: string;
  caaFlags: string;
  caaTag: string;
  caaValue: string;
}

function parseSrv(content: string): Pick<RecordDraft, 'srvPriority' | 'srvWeight' | 'srvPort' | 'srvTarget'> | null {
  const parts = content.trim().split(/\s+/);
  if (parts.length !== 4 || parts.slice(0, 3).some((part) => !/^\d+$/.test(part))) return null;
  return { srvPriority: parts[0]!, srvWeight: parts[1]!, srvPort: parts[2]!, srvTarget: parts[3]! };
}

function parseCaa(content: string): Pick<RecordDraft, 'caaFlags' | 'caaTag' | 'caaValue'> | null {
  const match = content.trim().match(/^(\d+)\s+([a-z]+)\s+"?([^"]*)"?$/i);
  if (!match) return null;
  return { caaFlags: match[1]!, caaTag: match[2]!.toLowerCase(), caaValue: match[3]! };
}

function draftFor(record?: Record): RecordDraft {
  const srv = record?.type === 'SRV' ? parseSrv(record.content) : null;
  const caa = record?.type === 'CAA' ? parseCaa(record.content) : null;
  return {
    name: record?.name ?? '@',
    type: record?.type ?? 'A',
    content: record?.content ?? '',
    ttl: String(record?.ttl ?? 14400),
    priority: String(record?.priority ?? 10),
    srvPriority: srv?.srvPriority ?? '0',
    srvWeight: srv?.srvWeight ?? '0',
    srvPort: srv?.srvPort ?? '443',
    srvTarget: srv?.srvTarget ?? '',
    caaFlags: caa?.caaFlags ?? '0',
    caaTag: caa?.caaTag ?? 'issue',
    caaValue: caa?.caaValue ?? '',
  };
}

function draftContent(form: RecordDraft): string {
  if (form.type === 'SRV') return `${form.srvPriority.trim()} ${form.srvWeight.trim()} ${form.srvPort.trim()} ${form.srvTarget.trim()}`;
  if (form.type === 'CAA') return `${form.caaFlags.trim()} ${form.caaTag} "${form.caaValue.trim().replace(/"/g, '')}"`;
  return form.content.trim();
}

function RecordModal({ open, onOpenChange, zoneId, record, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; zoneId: string; record?: Record; onSaved: () => void }) {
  const [form, setForm] = useState<RecordDraft>(() => draftFor(record));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) setForm(draftFor(record));
  }, [open, record]);

  const isSrv = form.type === 'SRV';
  const isCaa = form.type === 'CAA';
  const content = draftContent(form);
  const canSubmit = Boolean(form.name.trim() && content && (!isSrv || (form.srvTarget.trim() && form.srvPort.trim())) && (!isCaa || form.caaValue.trim()));

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const payload: { [key: string]: unknown } = {
        name: form.name.trim(),
        type: form.type,
        content,
        ttl: Number(form.ttl) || 14400,
        enabled: true,
      };
      if (form.type === 'MX') payload.priority = Number(form.priority) || 10;
      if (isSrv) payload.priority = Number(form.srvPriority) || 0;
      if (record) await api(`/dns/records/${record.id}`, { method: 'PATCH', json: payload });
      else await api(`/dns/zones/${zoneId}/records`, { json: payload });
      toast.success(record ? 'Record updated' : 'Record added');
      onSaved();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const contentHint = {
    A: 'IPv4 address, for example 192.0.2.10',
    AAAA: 'IPv6 address, for example 2001:db8::10',
    CNAME: 'Target hostname',
    MX: 'Mail server hostname',
    TXT: 'Text value, for example v=spf1 a mx ~all',
    NS: 'Nameserver hostname',
    PTR: 'Reverse DNS target hostname (requires a delegated reverse zone)',
  }[form.type] ?? 'Record target';

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={record ? 'Edit DNS record' : 'Add DNS record'} description="Changes are written to the zone file and BIND is reloaded." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!canSubmit} icon={<Check className="h-4 w-4" />}>{record ? 'Save record' : 'Add record'}</Button></>}>
      <div className="space-y-4">
        {error && <div className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" hint={isSrv ? 'Service name, for example _sip._tcp' : 'Use @ for the zone apex, * for wildcard.'}><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="font-mono" /></Field>
          <Field label="Type">
            <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS', 'PTR'].map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
        </div>

        {isSrv ? (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Priority" hint="Lower values are tried first."><Input type="number" min={0} max={65535} value={form.srvPriority} onChange={(e) => setForm({ ...form, srvPriority: e.target.value })} /></Field>
              <Field label="Weight" hint="Relative weight among same priority."><Input type="number" min={0} max={65535} value={form.srvWeight} onChange={(e) => setForm({ ...form, srvWeight: e.target.value })} /></Field>
              <Field label="Port" hint="Service port, for example 5060." required><Input type="number" min={1} max={65535} value={form.srvPort} onChange={(e) => setForm({ ...form, srvPort: e.target.value })} /></Field>
            </div>
            <Field label="Target" hint="Hostname that provides the service." required><Input value={form.srvTarget} onChange={(e) => setForm({ ...form, srvTarget: e.target.value })} className="font-mono text-[12px]" placeholder="sip.example.com" /></Field>
            <Field label="TTL (seconds)"><Input type="number" min={60} max={604800} value={form.ttl} onChange={(e) => setForm({ ...form, ttl: e.target.value })} /></Field>
          </>
        ) : isCaa ? (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Flags"><Select value={form.caaFlags} onChange={(e) => setForm({ ...form, caaFlags: e.target.value })}><option value="0">0 · non-critical</option><option value="128">128 · critical</option></Select></Field>
              <Field label="Tag">
                <Select value={form.caaTag} onChange={(e) => setForm({ ...form, caaTag: e.target.value })}>
                  {['issue', 'issuewild', 'iodef'].map((tag) => <option key={tag} value={tag}>{tag}</option>)}
                </Select>
              </Field>
              <Field label="TTL (seconds)"><Input type="number" min={60} max={604800} value={form.ttl} onChange={(e) => setForm({ ...form, ttl: e.target.value })} /></Field>
            </div>
            <Field label="Value" hint="Certificate authority or reporting address." required><Input value={form.caaValue} onChange={(e) => setForm({ ...form, caaValue: e.target.value })} className="font-mono text-[12px]" placeholder="letsencrypt.org" /></Field>
          </>
        ) : (
          <>
            <Field label="Content" hint={contentHint} required><Input value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} className="font-mono text-[12px]" /></Field>
            {form.type === 'PTR' && (
              <p className="rounded-lg border border-warning/25 bg-warning-soft px-3 py-2 text-[11px] text-warning">
                PTR records only resolve inside a reverse zone delegated by the owner of the IP block. BPanel cannot create reverse DNS for an IP range you do not control; ask your VPS/ISP to delegate it or set the PTR for you.
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="TTL (seconds)"><Input type="number" min={60} max={604800} value={form.ttl} onChange={(e) => setForm({ ...form, ttl: e.target.value })} /></Field>
              <Field label="Priority" hint="Used by MX records."><Input type="number" min={0} max={65535} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} disabled={form.type !== 'MX'} /></Field>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function CreateZoneModal({ open, onOpenChange, accountId, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ id: string; sync: { synced: boolean; error?: string } }>('/dns/zones', { json: { name, account_id: accountId } });
      if (!res.sync.synced) toast.warning('Zone created in the panel', { description: res.sync.error });
      else toast.success('Zone created and synced');
      onCreated(res.id);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Create DNS zone" description="Adds SOA, NS, A, MX, SPF and DMARC defaults." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!name}>Create zone</Button></>}>
      {error && <div className="mb-3 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">{error}</div>}
      <Field label="Zone name" required><Input value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder="example.com" /></Field>
    </Modal>
  );
}
