import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import sanitizeHtml from 'sanitize-html';
import { query } from '../db.js';
import { clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { decrypt } from '../lib/crypto.js';

interface MailboxContext {
  id: string;
  email: string;
  password: string;
  account_id: string;
  node_id: string;
  address: string;
}

const folderSchema = z.string().trim().max(120).regex(/^[A-Za-z0-9 ._\/-]+$/, 'Invalid mailbox folder');

function sanitizeMessageHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      'a', 'b', 'strong', 'i', 'em', 'u', 's', 'p', 'br', 'div', 'span',
      'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
      'img', 'hr', 'font', 'center', 'small', 'sub', 'sup', 'dl', 'dt', 'dd',
    ],
    allowedAttributes: {
      a: ['href', 'title', 'name'],
      img: ['src', 'alt', 'title', 'width', 'height'],
      td: ['colspan', 'rowspan', 'align', 'valign'],
      th: ['colspan', 'rowspan', 'align', 'valign'],
      table: ['border', 'cellpadding', 'cellspacing', 'width'],
      font: ['color', 'face', 'size'],
      '*': ['dir', 'lang'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'cid'],
    allowedSchemesByTag: { img: ['http', 'https', 'cid'] },
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: { ...attribs, rel: 'noopener noreferrer', target: '_blank' },
      }),
      img: (tagName, attribs) => {
        const src = attribs.src ?? '';
        // Relative image URLs would hit the panel origin with the user's
        // session cookies; remote mail images should be absolute or cid.
        if (src && !/^(https?:|cid:)/i.test(src)) delete attribs.src;
        return { tagName, attribs };
      },
    },
    disallowedTagsMode: 'discard',
    enforceHtmlBoundary: true,
  });
}

async function mailboxContext(req: Parameters<typeof resolveAccount>[0], id: string): Promise<MailboxContext> {
  const res = await query<{ id: string; email: string; password_enc: string; account_id: string; node_id: string; address: string }>(
    `SELECT a.id, a.email, a.password_enc, m.account_id, acc.node_id, n.address
     FROM mail_accounts a JOIN mail_domains m ON m.id = a.mail_domain_id
     JOIN accounts acc ON acc.id = m.account_id JOIN nodes n ON n.id = acc.node_id
     WHERE a.id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound('Mailbox');
  await resolveAccount(req, row.account_id);
  if (!row.password_enc) throw badRequest('This mailbox has no stored password; reset it before using webmail');
  return { ...row, password: decrypt(row.password_enc) };
}

function clientFor(box: MailboxContext): ImapFlow {
  return new ImapFlow({
    host: box.address,
    port: 993,
    secure: true,
    auth: { user: box.email, pass: box.password },
    tls: { rejectUnauthorized: false },
    logger: false,
    socketTimeout: 20_000,
    greetingTimeout: 10_000,
  });
}

async function withImap<T>(box: MailboxContext, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = clientFor(box);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

function envelopeSummary(uid: number, env: { subject?: string; date?: Date; from?: Array<{ name?: string; address?: string }>; to?: Array<{ name?: string; address?: string }> }, flags?: Set<string>) {
  const from = env.from?.[0];
  return {
    uid,
    subject: env.subject || '(no subject)',
    from: from?.name ? `${from.name} <${from.address ?? ''}>` : from?.address ?? '(unknown sender)',
    to: env.to?.map((t) => t.address).filter(Boolean).join(', ') ?? '',
    date: env.date ? new Date(env.date).toISOString() : null,
    seen: flags?.has('\\Seen') ?? false,
  };
}

async function openFolder(client: ImapFlow, folder: string) {
  try {
    return await client.mailboxOpen(folder);
  } catch (err) {
    if (folder === 'INBOX') throw err;
    try {
      await client.mailboxCreate(folder);
      return await client.mailboxOpen(folder);
    } catch {
      throw notFound('Mail folder');
    }
  }
}

export async function webmailRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { mailbox_id: string; folder?: string } }>('/api/v1/webmail/messages', async (req, reply) => {
    const box = await mailboxContext(req, req.query.mailbox_id);
    const folder = folderSchema.parse(req.query.folder || 'INBOX');
    const messages = await withImap(box, async (client) => {
      const opened = await openFolder(client, folder);
      if (!opened) throw notFound('Mail folder');
      const total = opened.exists;
      if (!total) return [];
      const start = Math.max(1, total - 49);
      const items: ReturnType<typeof envelopeSummary>[] = [];
      for await (const message of client.fetch(`${start}:*`, { envelope: true, flags: true }, { uid: true })) {
        items.push(envelopeSummary(message.uid, (message.envelope ?? {}) as unknown as Parameters<typeof envelopeSummary>[1], message.flags));
      }
      return items.sort((a, b) => b.uid - a.uid);
    });
    return reply.send({ ok: true, data: { folder, messages } });
  });

  app.get<{ Params: { uid: string }; Querystring: { mailbox_id: string; folder?: string } }>('/api/v1/webmail/messages/:uid', async (req, reply) => {
    const box = await mailboxContext(req, req.query.mailbox_id);
    const folder = folderSchema.parse(req.query.folder || 'INBOX');
    const uid = Number(req.params.uid);
    if (!Number.isInteger(uid) || uid < 1) throw badRequest('Invalid message id');
    const message = await withImap(box, async (client) => {
      await openFolder(client, folder);
      const msg = await client.fetchOne(String(uid), { source: true, envelope: true }, { uid: true });
      if (!msg) return null;
      const parsed = await simpleParser(msg.source as Buffer);
      return {
        uid,
        subject: parsed.subject || '(no subject)',
        from: parsed.from?.text ?? '',
        to: parsed.to ? (Array.isArray(parsed.to) ? parsed.to.map((t) => t.text).join(', ') : parsed.to.text) : '',
        cc: parsed.cc ? (Array.isArray(parsed.cc) ? parsed.cc.map((t) => t.text).join(', ') : parsed.cc.text) : '',
        date: parsed.date ? parsed.date.toISOString() : null,
        text: (parsed.text ?? '').slice(0, 250_000),
        html: typeof parsed.html === 'string'
          ? sanitizeMessageHtml(parsed.html).slice(0, 400_000)
          : null,
        html_sanitized: typeof parsed.html === 'string',
        attachments: parsed.attachments.map((a) => ({ filename: a.filename ?? 'attachment', size: a.size, contentType: a.contentType })),
      };
    });
    if (!message) throw notFound('Message');
    return reply.send({ ok: true, data: message });
  });

  app.post<{ Body: { mailbox_id: string; to: string | string[]; cc?: string; subject: string; text: string; html?: string } }>('/api/v1/webmail/send', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({
      mailbox_id: z.string().uuid(),
      to: z.union([z.string().email(), z.array(z.string().email()).min(1).max(50)]),
      cc: z.string().max(1000).optional(),
      subject: z.string().trim().min(1).max(300),
      text: z.string().max(500_000),
      html: z.string().max(500_000).optional(),
    }).parse(req.body);
    const box = await mailboxContext(req, body.mailbox_id);
    const to = Array.isArray(body.to) ? body.to : [body.to];
    const cc = body.cc ? body.cc.split(',').map((v) => v.trim()).filter(Boolean) : [];

    // Compose the exact MIME message once, then send that raw message over
    // SMTP and append the same bytes to the Sent mailbox.
    const mail = { from: box.email, to, cc, subject: body.subject, text: body.text, html: body.html };
    const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
    const composed = await composer.sendMail(mail);
    composer.close();
    const raw = Buffer.isBuffer(composed.message) ? composed.message : Buffer.from(String(composed.message));

    let transport = nodemailer.createTransport({
      host: box.address,
      port: 587,
      secure: false,
      auth: { user: box.email, pass: box.password },
      tls: { rejectUnauthorized: false },
      connectionTimeout: 10_000,
      socketTimeout: 30_000,
    });
    try {
      await transport.sendMail({ envelope: { from: box.email, to, cc }, raw });
    } catch (first) {
      transport.close();
      transport = nodemailer.createTransport({ host: box.address, port: 25, secure: false, ignoreTLS: true, connectionTimeout: 10_000, socketTimeout: 30_000 });
      try {
        await transport.sendMail({ envelope: { from: box.email, to, cc }, raw });
      } catch {
        throw first;
      }
    } finally {
      transport.close();
    }

    let sentSaved = false;
    try {
      await withImap(box, async (client) => {
        const folders = (await client.list()) as unknown as Array<{ path: string; specialUse?: string }>;
        const sentFolder = folders.find((entry) => entry.specialUse === '\\Sent')
          ?? folders.find((entry) => /(^|[./])sent($|[./])/i.test(entry.path));
        const folder = sentFolder?.path ?? 'Sent';
        try {
          await client.append(folder, raw, ['\\Seen']);
        } catch {
          await client.mailboxCreate(folder);
          await client.append(folder, raw, ['\\Seen']);
        }
      });
      sentSaved = true;
    } catch (err) {
      req.log.warn({ err, mailbox: box.email }, 'mail sent but Sent folder append failed');
    }

    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'webmail.send', targetType: 'mail_account', targetId: box.id, accountId: box.account_id, nodeId: box.node_id, metadata: { to: to.length, sent_saved: sentSaved } });
    return reply.send({ ok: true, data: { sent: true, sent_saved: sentSaved } });
  });

  app.post<{ Params: { uid: string }; Querystring: { mailbox_id: string; folder?: string } }>('/api/v1/webmail/messages/:uid/read', async (req, reply) => {
    const box = await mailboxContext(req, req.query.mailbox_id);
    const folder = folderSchema.parse(req.query.folder || 'INBOX');
    const uid = Number(req.params.uid);
    await withImap(box, async (client) => {
      await openFolder(client, folder);
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    });
    return reply.send({ ok: true, data: { read: true } });
  });

  app.delete<{ Params: { uid: string }; Querystring: { mailbox_id: string; folder?: string } }>('/api/v1/webmail/messages/:uid', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const box = await mailboxContext(req, req.query.mailbox_id);
    const folder = folderSchema.parse(req.query.folder || 'INBOX');
    const uid = Number(req.params.uid);
    await withImap(box, async (client) => {
      await openFolder(client, folder);
      await client.messageDelete(String(uid), { uid: true });
    });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'webmail.delete', targetType: 'mail_account', targetId: box.id, accountId: box.account_id, nodeId: box.node_id, metadata: { uid } });
    return reply.send({ ok: true, data: { deleted: true } });
  });
}
