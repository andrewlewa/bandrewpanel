import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { GitBranch, Play, Plus, RefreshCw, TerminalSquare, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Field, Input, LoadingBlock, Modal, PageHeader } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface Repo { id: string; name: string; path: string; remote_url: string; branch: string; status: string; last_commit: string | null; last_synced_at: string | null; last_error: string | null }
type Tab = 'git' | 'terminal';

export function DeveloperPage() {
  const { accountId, selected } = useSelectedAccount();
  const [tab, setTab] = useState<Tab>('git');
  const [cloneOpen, setCloneOpen] = useState(false);
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  const repos = useQuery({ queryKey: ['git', accountId], queryFn: () => api<{ items: Repo[] }>('/git', { query: { account_id: accountId } }), enabled: Boolean(accountId) });

  const sync = async (repo: Repo) => {
    setBusy(repo.id);
    try { const out = await api<{ commit?: string }>(`/git/${repo.id}/sync`, { json: {} }); toast.success('Repository updated', { description: out.commit?.slice(0, 12) }); await qc.invalidateQueries({ queryKey: ['git', accountId] }); } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(null); }
  };
  const remove = async (repo: Repo) => {
    if (!window.confirm(`Remove ${repo.name}? Files stay on disk; only the .git metadata is removed.`)) return;
    try { await api(`/git/${repo.id}`, { method: 'DELETE' }); toast.success('Repository removed'); await qc.invalidateQueries({ queryKey: ['git', accountId] }); } catch (err) { toast.error(apiErrorMessage(err)); }
  };

  return (
    <>
      <PageHeader title="Developer tools" description={selected ? `Git checkouts and a command runner for ${selected.username}.` : 'Git deployment and account-scoped shell commands.'} actions={<AccountPicker />} />
      <div className="mb-4 flex gap-1 border-b border-border">
        {[['git', 'Git repositories'], ['terminal', 'Terminal']].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k as Tab)} className={`-mb-px border-b-2 px-3 pb-2.5 text-[12.5px] font-medium ${tab === k ? 'border-primary text-foreground' : 'border-transparent text-muted'}`}>{l}</button>
        ))}
      </div>

      {tab === 'git' && (
        <div className="space-y-4">
          <div className="flex justify-end"><Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setCloneOpen(true)} disabled={!accountId}>Clone repository</Button></div>
          {repos.isLoading && <LoadingBlock rows={3} />}
          <div className="grid gap-4 lg:grid-cols-2">
            {repos.data?.items.map((r) => (
              <Card key={r.id}>
                <CardHeader action={<Badge tone={r.status === 'ready' ? 'success' : 'warning'} dot>{r.branch}</Badge>}>
                  <CardTitle subtitle={r.remote_url}>{r.name}</CardTitle>
                </CardHeader>
                <CardBody className="space-y-3">
                  <p className="truncate font-mono text-[11px] text-muted">{r.path}</p>
                  <div className="flex items-center gap-2 text-[11px] text-muted"><GitBranch className="h-3.5 w-3.5" /><span className="truncate font-mono">{r.last_commit?.slice(0, 12) ?? 'not synced'}</span></div>
                  <div className="flex gap-1.5">
                    <Button size="sm" variant="secondary" loading={busy === r.id} onClick={() => void sync(r)} icon={<RefreshCw className="h-3.5 w-3.5" />}>Pull</Button>
                    <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard.writeText(r.path); toast.success('Path copied'); }}>Copy path</Button>
                    <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void remove(r)} icon={<Trash2 className="h-3.5 w-3.5" />}>Remove</Button>
                  </div>
                </CardBody>
              </Card>
            ))}
            {!repos.isLoading && !repos.data?.items.length && <Card className="lg:col-span-2"><CardBody className="py-14 text-center"><GitBranch className="mx-auto mb-2 h-7 w-7 text-muted-soft" /><p className="text-sm font-medium">No repositories</p><p className="mt-1 text-xs text-muted">Clone a Git repository into an account directory.</p></CardBody></Card>}
          </div>
        </div>
      )}

      {tab === 'terminal' && <TerminalPanel accountId={accountId} username={selected?.username ?? ''} />}

      <CloneModal open={cloneOpen} onOpenChange={setCloneOpen} accountId={accountId} onDone={() => { setCloneOpen(false); void qc.invalidateQueries({ queryKey: ['git', accountId] }); }} />
    </>
  );
}

function TerminalPanel({ accountId, username }: { accountId: string; username: string }) {
  const [command, setCommand] = useState('ls -la');
  const [cwd, setCwd] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Array<{ command: string; stdout: string; stderr: string; code: number }>>([]);
  const access = useQuery({
    queryKey: ['terminal-access', accountId],
    queryFn: () => api<{ shell_access: boolean }>('/terminal', { query: { account_id: accountId } }),
    enabled: Boolean(accountId),
  });
  const disabled = access.data?.shell_access === false;
  const run = async () => {
    if (disabled) return;
    setBusy(true);
    try {
      const res = await api<{ exit_code: number; stdout: string; stderr: string }>('/terminal/exec', { json: { account_id: accountId, command, cwd: cwd || undefined } });
      setHistory((h) => [{ command, ...res, stdout: res.stdout, stderr: res.stderr, code: res.exit_code }, ...h].slice(0, 20));
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader action={<Badge tone={disabled ? 'warning' : 'info'}>{disabled ? 'Shell disabled' : `as ${username || 'account'}`}</Badge>}><CardTitle subtitle={disabled ? 'Enable Shell access on this account package to use the runner.' : 'Commands run as the hosting user inside the account home. 30 second limit.'}>Command runner</CardTitle></CardHeader>
        <CardBody className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-[180px_1fr_auto]">
            <Field label="Working directory"><Input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="(account home)" className="font-mono" disabled={disabled} /></Field>
            <Field label="Command"><Input value={command} onChange={(e) => setCommand(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void run(); }} className="font-mono" disabled={disabled} /></Field>
            <div className="flex items-end"><Button loading={busy} onClick={() => void run()} disabled={disabled} icon={<Play className="h-3.5 w-3.5" />}>Run</Button></div>
          </div>
          <div className="rounded-xl border border-border bg-[#0b0e14] p-3 font-mono text-[11.5px] text-[#d7e0ef]">
            {history.length === 0 && <p className="text-[#7d8797]">Output appears here. Commands are audited.</p>}
            {history.map((h, i) => (
              <div key={i} className="mb-3 last:mb-0">
                <p className="text-primary">$ {h.command}</p>
                {h.stdout && <pre className="whitespace-pre-wrap break-words">{h.stdout}</pre>}
                {h.stderr && <pre className="whitespace-pre-wrap break-words text-[#ff9b9b]">{h.stderr}</pre>}
                <p className="text-[10px] text-[#7d8797]">exit {h.code}</p>
              </div>
            ))}
          </div>
          <p className="flex items-center gap-1.5 text-[11px] text-muted"><TerminalSquare className="h-3.5 w-3.5" /> Full interactive SSH is separate; this runner is for quick checks and deployments.</p>
        </CardBody>
      </Card>
    </div>
  );
}

function CloneModal({ open, onOpenChange, accountId, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; onDone: () => void }) {
  const [form, setForm] = useState({ name: 'app', remote_url: '', branch: 'main', path: '' });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try { await api('/git', { json: { account_id: accountId, ...form, path: form.path || undefined } }); toast.success('Repository cloned'); onDone(); } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Clone repository" description="Clones with the account user's Git identity." footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={() => void submit()} disabled={!form.remote_url}>Clone</Button></>}>
      <div className="space-y-4">
        <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })} /></Field>
        <Field label="Remote URL" required><Input value={form.remote_url} onChange={(e) => setForm({ ...form, remote_url: e.target.value })} placeholder="https://github.com/owner/repo.git" className="font-mono" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Branch"><Input value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })} /></Field>
          <Field label="Path" hint="Optional; defaults to ~/repos/name"><Input value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} placeholder="/home/acme/repos/app" className="font-mono" /></Field>
        </div>
      </div>
    </Modal>
  );
}
