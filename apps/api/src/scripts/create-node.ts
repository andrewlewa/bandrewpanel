import { query, closePool } from '../db.js';
import { encrypt, randomToken } from '../lib/crypto.js';

/**
 * Creates (or rotates) the local node record for a single-server install.
 * Prints one JSON line so the shell installer can write the agent config
 * without ever putting the secret in a log or command line.
 */
const name = (process.env.BPANEL_NODE_NAME ?? 'node-local').trim();
const hostname = (process.env.BPANEL_NODE_HOSTNAME ?? 'localhost').trim();
const address = (process.env.BPANEL_NODE_ADDRESS ?? '127.0.0.1').trim();
const port = Number(process.env.BPANEL_NODE_PORT ?? 8443);
const roles = (process.env.BPANEL_NODE_ROLES ?? 'web,mail,dns,db,backup').split(',').map((r) => r.trim()).filter(Boolean);
const maxAccounts = Number(process.env.BPANEL_NODE_MAX_ACCOUNTS ?? 500);
const rotate = process.env.BPANEL_NODE_ROTATE_SECRET === '1';

if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(name)) throw new Error('BPANEL_NODE_NAME must be lowercase letters, numbers and hyphens');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('BPANEL_NODE_PORT must be a valid port');
if (!roles.length || roles.some((r) => !['web', 'mail', 'dns', 'db', 'backup'].includes(r))) throw new Error('Invalid BPANEL_NODE_ROLES');

const existing = await query<{ id: string }>('SELECT id FROM nodes WHERE name = $1', [name]);
if (existing.rows[0] && !rotate) {
  console.log(JSON.stringify({ id: existing.rows[0].id, created: false, secret: null }));
  await closePool();
  process.exit(0);
}

const secret = randomToken(32);
if (existing.rows[0]) {
  await query('UPDATE nodes SET hostname = $2, address = $3, agent_port = $4, roles = $5, max_accounts = $6, secret_enc = $7, is_default = true, updated_at = now() WHERE id = $1', [
    existing.rows[0].id, hostname, address, port, roles, maxAccounts, encrypt(secret),
  ]);
  console.log(JSON.stringify({ id: existing.rows[0].id, created: false, rotated: true, secret }));
} else {
  await query('UPDATE nodes SET is_default = false');
  const res = await query<{ id: string }>(
    `INSERT INTO nodes (name, hostname, address, agent_port, scheme, secret_enc, status, roles, is_default, max_accounts, version, os)
     VALUES ($1,$2,$3,$4,'http',$5,'pending',$6,true,$7,'1.0.0',$8) RETURNING id`,
    [name, hostname, address, port, encrypt(secret), roles, maxAccounts, 'Linux'],
  );
  console.log(JSON.stringify({ id: res.rows[0]!.id, created: true, secret }));
}
await closePool();
