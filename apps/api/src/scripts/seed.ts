import { readdirSync, statSync } from 'node:fs';
import { query, closePool } from '../db.js';
import { env } from '../env.js';
import { encrypt, hashPassword, randomPassword } from '../lib/crypto.js';
import { runMigrations } from '../lib/migrate.js';
import { bootstrapAdmin, ensureDefaultSettings } from '../lib/bootstrap.js';

await runMigrations((m) => console.log(m));
await ensureDefaultSettings();
await bootstrapAdmin((m) => console.log(m));

const agentSecret = process.env.BPANEL_SEED_AGENT_SECRET ?? randomPassword(32);
const passwords = {
  reseller: process.env.SEED_RESELLER_PASSWORD ?? randomPassword(20),
  client: process.env.SEED_CLIENT_PASSWORD ?? randomPassword(20),
};

async function upsertUser(email: string, username: string, role: 'reseller' | 'client', password: string, fullName: string): Promise<string> {
  const existing = await query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
  if (existing.rows[0]) return existing.rows[0].id;
  const res = await query<{ id: string }>(
    `INSERT INTO users (email, username, password_hash, role, status, full_name) VALUES ($1,$2,$3,$4,'active',$5) RETURNING id`,
    [email, username, await hashPassword(password), role, fullName],
  );
  return res.rows[0]!.id;
}

const resellerId = await upsertUser('reseller@bpanel.local', 'reseller', 'reseller', passwords.reseller, 'Demo Reseller');
const clientId = await upsertUser('client@bpanel.local', 'client', 'client', passwords.client, 'Demo Client');

async function upsertPackage(name: string, values: Record<string, unknown>): Promise<string> {
  const existing = await query<{ id: string }>('SELECT id FROM packages WHERE name = $1', [name]);
  if (existing.rows[0]) return existing.rows[0].id;
  const cols = Object.keys(values);
  const params = cols.map((c) => values[c]);
  const res = await query<{ id: string }>(
    `INSERT INTO packages (name, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
    [name, ...params],
  );
  return res.rows[0]!.id;
}

function detectPhpVersions(): string[] {
  try {
    return readdirSync('/etc/php')
      .filter((name) => /^\d+\.\d+$/.test(name))
      .filter((name) => {
        try {
          return statSync(`/etc/php/${name}/fpm`).isDirectory();
        } catch {
          return false;
        }
      })
      .sort((a, b) => {
        const [aMajor = 0, aMinor = 0] = a.split('.').map(Number);
        const [bMajor = 0, bMinor = 0] = b.split('.').map(Number);
        return (bMajor - aMajor) || (bMinor - aMinor);
      });
  } catch {
    return [];
  }
}

const packagePhpVersions = process.env.BPANEL_PHP_VERSIONS?.split(',').map((version) => version.trim()).filter((version) => /^\d+\.\d+$/.test(version)) || detectPhpVersions();
const seededPhpVersions = packagePhpVersions;

const starter = await upsertPackage('Starter', {
  description: 'For small websites and portfolios',
  disk_mb: 5120, bandwidth_mb: 102400, max_domains: 3, max_subdomains: 10, max_email: 10, max_databases: 5, max_ftp: 3, max_cron: 10,
  cpu_percent: 100, memory_mb: 1024, io_mbps: 25, php_versions: seededPhpVersions, price_cents: 500,
});
const business = await upsertPackage('Business', {
  description: 'Growing sites, stores and agencies',
  disk_mb: 25600, bandwidth_mb: 512000, max_domains: 10, max_subdomains: 50, max_email: 100, max_databases: 25, max_ftp: 10, max_cron: 50,
  cpu_percent: 200, memory_mb: 2048, io_mbps: 50, php_versions: seededPhpVersions, price_cents: 1500,
});
await upsertPackage('Reseller Starter', {
  description: 'Reseller plan with 25 account slots',
  disk_mb: 102400, bandwidth_mb: 2048000, max_domains: 50, max_subdomains: 200, max_email: 500, max_databases: 100, max_ftp: 50, max_cron: 200,
  cpu_percent: 400, memory_mb: 4096, io_mbps: 100, php_versions: seededPhpVersions, is_reseller: true, price_cents: 9900,
});

const nodeExisting = await query<{ id: string }>("SELECT id FROM nodes WHERE name = 'node-local'");
let nodeId = nodeExisting.rows[0]?.id;
if (!nodeId) {
  const res = await query<{ id: string }>(
    `INSERT INTO nodes (name, hostname, address, agent_port, scheme, secret_enc, status, roles, is_default, version, os)
     VALUES ('node-local','localhost','127.0.0.1',8443,'http',$1,'pending','{web,mail,dns,db,backup}',true,'1.0.0','Ubuntu 26.04') RETURNING id`,
    [encrypt(agentSecret)],
  );
  nodeId = res.rows[0]!.id;
}

const accountExisting = await query<{ id: string }>("SELECT id FROM accounts WHERE username = 'demo'");
let accountId = accountExisting.rows[0]?.id;
if (!accountId) {
  const res = await query<{ id: string }>(
    `INSERT INTO accounts (user_id, reseller_id, node_id, package_id, username, domain, home_dir, status, ip, disk_used_mb)
     VALUES ($1,$2,$3,$4,'demo','demo.local','/home/demo','active','127.0.0.1',0) RETURNING id`,
    [clientId, resellerId, nodeId, starter],
  );
  accountId = res.rows[0]!.id;
  await query('UPDATE users SET account_id = $2 WHERE id = $1', [clientId, accountId]);
}

const zoneExisting = await query<{ id: string }>("SELECT id FROM dns_zones WHERE name = 'demo.local'");
if (!zoneExisting.rows[0]) {
  const zone = await query<{ id: string }>(
    'INSERT INTO dns_zones (account_id, name, kind, serial) VALUES ($1,$2,$3,1) RETURNING id',
    [accountId, 'demo.local', 'primary'],
  );
  const zoneId = zone.rows[0]!.id;
  await query(
    `INSERT INTO dns_records (zone_id, name, type, content, ttl, priority) VALUES
      ($1,'@','SOA','ns1.bpanel.local. admin.bpanel.local. 1 3600 1800 1209600 86400',14400,NULL),
      ($1,'@','NS','ns1.bpanel.local.',14400,NULL),
      ($1,'@','A','127.0.0.1',14400,NULL),
      ($1,'www','A','127.0.0.1',14400,NULL),
      ($1,'@','MX','mail.demo.local.',14400,10),
      ($1,'mail','A','127.0.0.1',14400,NULL),
      ($1,'@','TXT','v=spf1 a mx ~all',14400,NULL)`,
    [zoneId],
  );
}

const featureList = await query("SELECT id FROM feature_lists WHERE name = 'Default'");
if (!featureList.rows[0]) {
  await query(
    "INSERT INTO feature_lists (name, description, features) VALUES ('Default','Standard hosting features',$1::jsonb)",
    [JSON.stringify({ files: true, email: true, databases: true, dns: true, ssl: true, cron: true, backups: true, apps: true, ftp: true })],
  );
}

console.log(`Seed complete. Admin: ${env.BOOTSTRAP_ADMIN_EMAIL} / ${env.BOOTSTRAP_ADMIN_PASSWORD}`);
console.log(`Reseller: reseller@bpanel.local / ${passwords.reseller}`);
console.log(`Client: client@bpanel.local / ${passwords.client}`);
console.log(`Node secret: ${agentSecret}`);
await closePool();
