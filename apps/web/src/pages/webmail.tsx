import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Inbox, Loader2, Mail, MailOpen, Paperclip, RefreshCw, Send, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '../lib/api';
import { relativeTime } from '../lib/utils';
import { Badge, Button, Card, Field, Input, Modal, PageHeader, Select, Textarea } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface Mailbox { id: string; email: string; domain: string; status: string }
interface MessageSummary { uid: number; subject: string; from: string; to: string; date: string | null; seen: boolean }
interface MessageDetail extends MessageSummary { cc: string; text: string; html: string | null; attachments: Array<{ filename: string; size: number; contentType: string }> }

const FOLDERS = ['INBOX', 'Junk', 'Sent', 'Drafts', 'Trash'];

export function WebmailPage() {
  const { accountId, selected } = useSelectedAccount();
  const queryClient = useQueryClient();
  const [mailboxId, setMailboxId] = useState('');
  const [folder, setFolder] = useState('INBOX');
  const [selectedUid, setSelectedUid] = useState<number | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [compose, setCompose] = useState({ to: '', cc: '', subject: '', text: '' });
  const [busy, setBusy] = useState(false);

  const mailboxes = useQuery({
    queryKey: ['mail', accountId],
    queryFn: () => api<{ accounts: Mailbox[] }>('/mail', { query: { account_id: accountId } }),
    enabled: Boolean(accountId),
  });

  useEffect(() => {
    const items = mailboxes.data?.accounts ?? [];
    if (!items.length) { setMailboxId(''); return; }
    if (!items.some((m) => m.id === mailboxId)) setMailboxId(items[0]!.id);
  }, [mailboxes.data, mailboxId]);

  useEffect(() => { setSelectedUid(null); }, [folder, mailboxId]);

  const messages = useQuery({
    queryKey: ['webmail', mailboxId, folder],
    queryFn: () => api<{ messages: MessageSummary[] }>('/webmail/messages', { query: { mailbox_id: mailboxId, folder } }),
    enabled: Boolean(mailboxId),
    refetchInterval: 60_000,
  });

  const message = useQuery({
    queryKey: ['webmail-message', mailboxId, folder, selectedUid],
    queryFn: () => api<MessageDetail>(`/webmail/messages/${selectedUid}`, { query: { mailbox_id: mailboxId, folder } }),
    enabled: Boolean(mailboxId && selectedUid),
  });

  const current = useMemo(() => mailboxes.data?.accounts.find((m) => m.id === mailboxId), [mailboxes.data, mailboxId]);

  const open = async (uid: number) => {
    setSelectedUid(uid);
    try {
      await api(`/webmail/messages/${uid}/read`, { method: 'POST', query: { mailbox_id: mailboxId, folder } });
      await queryClient.invalidateQueries({ queryKey: ['webmail', mailboxId, folder] });
    } catch {
      // Reading a message must still work if the flag update races with delivery.
    }
  };

  const remove = async () => {
    if (!selectedUid) return;
    setBusy(true);
    try {
      await api(`/webmail/messages/${selectedUid}`, { method: 'DELETE', query: { mailbox_id: mailboxId, folder } });
      toast.success('Message deleted');
      setSelectedUid(null);
      await queryClient.invalidateQueries({ queryKey: ['webmail', mailboxId, folder] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };

  const send = async () => {
    setBusy(true);
    try {
      const result = await api<{ sent: boolean; sent_saved: boolean }>('/webmail/send', { json: { mailbox_id: mailboxId, to: compose.to, cc: compose.cc || undefined, subject: compose.subject, text: compose.text } });
      toast.success('Message sent');
      if (!result.sent_saved) toast.warning('Sent copy was not saved to the mailbox');
      setComposeOpen(false);
      setCompose({ to: '', cc: '', subject: '', text: '' });
      setSelectedUid(null);
      setFolder('Sent');
      await queryClient.invalidateQueries({ queryKey: ['webmail', mailboxId] });
    } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader
        title="Webmail"
        description={selected ? `Read and send mail for ${selected.username}, directly through Dovecot and Postfix.` : 'Read and send mail from your mailboxes.'}
        actions={<><AccountPicker /><Button icon={<Send className="h-4 w-4" />} onClick={() => setComposeOpen(true)} disabled={!mailboxId}>Compose</Button></>}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={mailboxId} onChange={(e) => setMailboxId(e.target.value)} className="w-auto min-w-[240px]">
          {(mailboxes.data?.accounts ?? []).map((m) => <option key={m.id} value={m.id}>{m.email}</option>)}
        </Select>
        {FOLDERS.map((f) => (
          <button key={f} onClick={() => setFolder(f)} className={`rounded-lg px-3 py-1.5 text-[12px] transition ${folder === f ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-hover'}`}>{f === 'INBOX' ? 'Inbox' : f}</button>
        ))}
        <Button variant="ghost" size="icon-sm" onClick={() => void messages.refetch()} aria-label="Refresh inbox"><RefreshCw className={`h-3.5 w-3.5 ${messages.isFetching ? 'animate-spin' : ''}`} /></Button>
      </div>

      {!mailboxes.isLoading && !(mailboxes.data?.accounts.length) ? (
        <Card><div className="px-5 py-16 text-center"><Inbox className="mx-auto mb-2 h-8 w-8 text-muted-soft" /><p className="text-sm font-medium">No mailboxes yet</p><p className="mt-1 text-xs text-muted">Create a mailbox on the Email page first.</p></div></Card>
      ) : (
        <div className="grid min-h-[560px] gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
              <span className="text-[12px] font-medium">{folder === 'INBOX' ? 'Inbox' : folder}</span>
              <Badge tone="neutral">{current?.email ?? ''}</Badge>
            </div>
            <div className="max-h-[600px] divide-y divide-border overflow-y-auto">
              {messages.data?.messages.map((m) => (
                <button
                  key={m.uid}
                  onClick={() => void open(m.uid)}
                  aria-current={selectedUid === m.uid ? 'true' : undefined}
                  className={`mail-row block w-full px-4 py-3 text-left transition-colors hover:bg-hover ${selectedUid === m.uid ? 'mail-row-selected bg-primary-soft/55 shadow-[inset_0_0_0_1px_rgba(249,115,22,0.28)]' : ''}`}
                >
                  <div className="flex items-center gap-2">
                    {m.seen ? <MailOpen className="h-3.5 w-3.5 shrink-0 text-muted" /> : <Mail className="h-3.5 w-3.5 shrink-0 text-accent" />}
                    <span className={`min-w-0 flex-1 truncate text-[12px] ${m.seen ? '' : 'font-semibold'}`}>{m.subject}</span>
                    <span className="shrink-0 text-[10px] text-muted">{m.date ? relativeTime(m.date) : ''}</span>
                  </div>
                  <p className="mt-0.5 truncate pl-5 text-[11px] text-muted">{m.from}</p>
                </button>
              ))}
              {messages.isLoading && <p className="px-4 py-10 text-center text-xs text-muted">Loading messages…</p>}
              {!messages.isLoading && !messages.data?.messages.length && <div className="px-4 py-14 text-center"><Inbox className="mx-auto mb-2 h-6 w-6 text-muted-soft" /><p className="text-xs text-muted">This folder is empty.</p></div>}
            </div>
          </Card>

          <Card className="flex min-h-[560px] min-w-0 flex-col">
            {selectedUid && message.isLoading ? (
              <div className="grid flex-1 place-items-center px-5 py-16 text-center">
                <div><Loader2 className="mx-auto mb-3 h-6 w-6 animate-spin text-muted-soft" /><p className="text-xs text-muted">Loading message…</p></div>
              </div>
            ) : selectedUid && message.data ? (
              <>
                <div className="flex items-start gap-3 border-b border-border px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <h2 className="text-[15px] font-semibold">{message.data.subject}</h2>
                    <p className="mt-1 truncate text-[11px] text-muted">From {message.data.from} · To {message.data.to}</p>
                    <p className="text-[10px] text-muted">{message.data.date ? new Date(message.data.date).toLocaleString() : ''}</p>
                  </div>
                  <Button variant="ghost" size="icon-sm" loading={busy} onClick={() => void remove()} aria-label="Delete message"><Trash2 className="h-4 w-4" /></Button>
                </div>
                <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
                  {message.data.html ? (
                    <iframe title="Message body" sandbox="" srcDoc={message.data.html} className="min-h-[380px] w-full rounded-lg border border-border bg-white" />
                  ) : (
                    <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed">{message.data.text || '(empty message)'}</pre>
                  )}
                  {message.data.attachments.length > 0 && (
                    <div className="mt-4 border-t border-border pt-3">
                      <p className="mb-2 text-[11px] font-medium text-muted">Attachments</p>
                      {message.data.attachments.map((a, i) => <p key={i} className="flex items-center gap-1.5 text-[11px] text-muted"><Paperclip className="h-3 w-3" />{a.filename} · {Math.round(a.size / 1024)} KB</p>)}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="grid flex-1 place-items-center px-5 py-16 text-center">
                <div><Mail className="mx-auto mb-3 h-8 w-8 text-muted-soft" /><p className="text-sm font-medium">Select a message</p><p className="mt-1 text-xs text-muted">Messages are read from the mailbox over IMAPS.</p></div>
              </div>
            )}
          </Card>
        </div>
      )}

      <Modal open={composeOpen} onOpenChange={setComposeOpen} title="Compose message" description={current ? `From ${current.email}` : 'Choose a mailbox first.'} footer={<><Button variant="ghost" onClick={() => setComposeOpen(false)}>Cancel</Button><Button loading={busy} onClick={() => void send()} disabled={!compose.to.trim() || !compose.subject.trim()}>Send message</Button></>}>
        <div className="space-y-3">
          <Field label="To"><Input value={compose.to} onChange={(e) => setCompose({ ...compose, to: e.target.value })} placeholder="alice@example.com" /></Field>
          <Field label="CC" hint="Comma-separated"><Input value={compose.cc} onChange={(e) => setCompose({ ...compose, cc: e.target.value })} /></Field>
          <Field label="Subject"><Input value={compose.subject} onChange={(e) => setCompose({ ...compose, subject: e.target.value })} /></Field>
          <Field label="Message"><Textarea rows={8} value={compose.text} onChange={(e) => setCompose({ ...compose, text: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}
