import { query } from '../db.js';
import { agentCall, getAgentNode, probeNode, type HealthData } from './agent.js';
import { decrypt, encrypt, randomPassword } from './crypto.js';
import { agentError, badRequest, notFound } from './errors.js';
import { withAccountLock } from './locks.js';
import { choosePhpVersion, normalizePhpVersions } from './php.js';

export interface ProvisionStep {
  step: string;
  status: 'ok' | 'skipped' | 'failed';
  detail?: string;
}

interface AccountRow {
  id: string;
  username: string;
  domain: string;
  node_id: string;
  package_id: string | null;
  home_dir: string;
  status: string;
  php_version: string | null;
  [key: string]: unknown;
}

interface PackageRow {
  disk_mb: number;
  bandwidth_mb: number;
  max_processes: number;
  cpu_percent: number;
  memory_mb: number;
  io_mbps: number;
  php_versions: string[];
  shell_access: boolean;
}

async function capabilitiesFor(nodeId: string): Promise<Record<string, unknown>> {
  const res = await query<{ capabilities: Record<string, unknown> }>('SELECT capabilities FROM nodes WHERE id = $1', [nodeId]);
  let caps = res.rows[0]?.capabilities ?? {};
  if (!Object.keys(caps).length) {
    const probe = await probeNode(nodeId);
    if (!probe.ok) throw agentError(probe.error ?? 'Node is unreachable');
    caps = probe.health?.capabilities ?? {};
  }
  return caps;
}

function isMissingCapability(caps: Record<string, unknown>, name: string): boolean {
  return caps[name] === false;
}

async function provisionAccountInner(accountId: string, actorId: string | null): Promise<{ steps: ProvisionStep[]; account: AccountRow }> {
  const accRes = await query<AccountRow>('SELECT * FROM accounts WHERE id = $1', [accountId]);
  const account = accRes.rows[0];
  if (!account) throw notFound('Account');
  if (account.status === 'terminated') throw badRequest('That account has been terminated');
  const pkgRes = account.package_id ? await query<PackageRow>('SELECT * FROM packages WHERE id = $1', [account.package_id]) : null;
  const pkg = pkgRes?.rows[0];
  const steps: ProvisionStep[] = [];

  const probe = await probeNode(account.node_id);
  if (!probe.ok) {
    steps.push({ step: 'node', status: 'failed', detail: probe.error ?? 'Node is offline' });
    await saveSteps(accountId, steps);
    throw agentError(`Node is not reachable: ${probe.error ?? 'unknown error'}`);
  }
  steps.push({ step: 'node', status: 'ok', detail: probe.health?.hostname ?? '' });
  const caps = probe.health?.capabilities ?? {};

  const node = await getAgentNode(account.node_id);
  const password = randomPassword(24);

  try {
    const created = await agentCall<{ created?: boolean }>(
      node,
      'users.create',
      {
        username: account.username,
        password,
        home: account.home_dir,
        quota_mb: pkg?.disk_mb ?? 0,
        shell: pkg?.shell_access ? '/bin/bash' : '/usr/local/bin/bpanel-sftp',
        limits: { cpu_percent: pkg?.cpu_percent ?? 100, memory_mb: pkg?.memory_mb ?? 1024, processes: pkg?.max_processes ?? 40, io_mbps: pkg?.io_mbps ?? 0 },
      },
      { timeoutMs: 90_000 },
    );
    steps.push({ step: 'system_user', status: 'ok', detail: created?.created === false ? 'existing user reconciled' : 'created' });
  } catch (err) {
    steps.push({ step: 'system_user', status: 'failed', detail: err instanceof Error ? err.message : 'failed' });
    await saveSteps(accountId, steps);
    throw agentError(`Could not create the system account: ${err instanceof Error ? err.message : 'unknown error'}`);
  }

  const installedPhp = normalizePhpVersions(caps.php_versions);
  const requestedPhp = account.php_version ?? pkg?.php_versions?.[0] ?? null;
  const phpVersion = choosePhpVersion(requestedPhp, pkg?.php_versions ?? [], installedPhp);
  if (!phpVersion) {
    steps.push({ step: 'web_vhost', status: 'failed', detail: 'No PHP-FPM version is installed on this node' });
    await saveSteps(accountId, steps);
    throw agentError('No PHP-FPM version is installed on this node');
  }
  if (phpVersion !== account.php_version) {
    await query('UPDATE accounts SET php_version = $2 WHERE id = $1', [accountId, phpVersion]);
    await query('UPDATE domains SET php_version = $2 WHERE account_id = $1', [accountId, phpVersion]);
    if (requestedPhp && requestedPhp !== phpVersion) {
      steps.push({ step: 'php_version', status: 'ok', detail: `PHP ${requestedPhp} is not installed; using ${phpVersion}` });
    }
  }
  const siteReady = !isMissingCapability(caps, 'nginx');
  if (siteReady) {
    const stillThere = await query<{ status: string }>('SELECT status FROM accounts WHERE id = $1', [accountId]);
    if (stillThere.rows[0]?.status === 'terminated') {
      steps.push({ step: 'web_vhost', status: 'failed', detail: 'Account was terminated while provisioning' });
      await saveSteps(accountId, steps);
      throw badRequest('Account was terminated during provisioning');
    }
    try {
      await agentCall(node, 'sites.create', {
        username: account.username,
        domain: account.domain,
        docroot: `${account.home_dir}/public_html`,
        kind: 'php',
        php_version: phpVersion,
        force_https: false,
      }, { timeoutMs: 90_000 });
      steps.push({ step: 'web_vhost', status: 'ok', detail: `nginx + php-fpm${phpVersion ? ` ${phpVersion}` : ''}` });
    } catch (err) {
      steps.push({ step: 'web_vhost', status: 'failed', detail: err instanceof Error ? err.message : 'failed' });
      await saveSteps(accountId, steps);
      throw agentError(`System account created, but the website could not be configured: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
  } else {
    steps.push({ step: 'web_vhost', status: 'skipped', detail: 'nginx is not installed on this node' });
  }

  const zones = await query<{ id: string; name: string; ttl: number }>('SELECT id, name, ttl FROM dns_zones WHERE account_id = $1', [accountId]);
  if (zones.rows.length && !isMissingCapability(caps, 'bind')) {
    let failed = false;
    for (const zone of zones.rows) {
      try {
        await syncZone(zone.id);
        steps.push({ step: `dns:${zone.name}`, status: 'ok' });
      } catch (err) {
        failed = true;
        steps.push({ step: `dns:${zone.name}`, status: 'failed', detail: err instanceof Error ? err.message : 'failed' });
      }
    }
    if (failed) {
      await saveSteps(accountId, steps);
      throw agentError('The website is online, but one or more DNS zones could not be written');
    }
  } else if (zones.rows.length) {
    steps.push({ step: 'dns', status: 'skipped', detail: 'BIND is not installed on this node' });
  }

  const mailDomains = await query<{ id: string; domain: string }>('SELECT id, domain FROM mail_domains WHERE account_id = $1', [accountId]);
  if (mailDomains.rows.length && !isMissingCapability(caps, 'postfix') && !isMissingCapability(caps, 'dovecot')) {
    for (const md of mailDomains.rows) {
      try {
        await syncMailDomain(md.id);
        steps.push({ step: `mail:${md.domain}`, status: 'ok' });
      } catch (err) {
        steps.push({ step: `mail:${md.domain}`, status: 'failed', detail: err instanceof Error ? err.message : 'failed' });
      }
    }
  } else if (mailDomains.rows.length) {
    steps.push({ step: 'mail', status: 'skipped', detail: 'Postfix/Dovecot are not installed on this node' });
  }

  await query(
    `UPDATE accounts SET status = 'active', system_password_enc = $2, provisioned_at = now(), provision_steps = $3::jsonb, updated_at = now()
     WHERE id = $1 AND status <> 'terminated'`,
    [accountId, encrypt(password), JSON.stringify(steps)],
  );
  return { steps, account: { ...account, status: 'active' } };
}

async function saveSteps(accountId: string, steps: ProvisionStep[]): Promise<void> {
  await query("UPDATE accounts SET provision_steps = $2::jsonb, status = CASE WHEN status = 'terminated' THEN status ELSE 'pending'::account_status END WHERE id = $1", [accountId, JSON.stringify(steps)]);
}

export async function syncZone(zoneId: string): Promise<void> {
  const zone = await query<{ id: string; name: string; ttl: number; node_id: string }>(
    `SELECT z.id, z.name, z.ttl,
            COALESCE(a.node_id, (SELECT n.id FROM nodes n WHERE 'dns' = ANY(n.roles) AND n.status = 'online' ORDER BY n.is_default DESC LIMIT 1)) AS node_id
     FROM dns_zones z LEFT JOIN accounts a ON a.id = z.account_id WHERE z.id = $1`,
    [zoneId],
  );
  const z = zone.rows[0];
  if (!z) throw notFound('DNS zone');
  const recs = await query('SELECT name, type, content, ttl, priority, enabled FROM dns_records WHERE zone_id = $1 ORDER BY type, name', [zoneId]);
  const node = await getAgentNode(z.node_id);
  await agentCall(node, 'dns.zone.sync', { name: z.name, ttl: z.ttl, records: recs.rows }, { timeoutMs: 60_000 });
  await query('UPDATE dns_zones SET synced_at = now(), serial = $2 WHERE id = $1', [zoneId, Math.floor(Date.now() / 1000)]);
}

export async function syncMailDomain(mailDomainId: string): Promise<void> {
  const md = await query<{ id: string; domain: string; catch_all: string | null; node_id: string; routing: string; metadata: Record<string, unknown> }>(
    `SELECT m.id, m.domain, m.catch_all, m.routing, m.metadata, a.node_id FROM mail_domains m JOIN accounts a ON a.id = m.account_id WHERE m.id = $1`,
    [mailDomainId],
  );
  const row = md.rows[0];
  if (!row) throw notFound('Mail domain');
  const accounts = await query<{ email: string; password_enc: string; quota_mb: number; status: string }>(
    'SELECT email, password_enc, quota_mb, status FROM mail_accounts WHERE mail_domain_id = $1',
    [mailDomainId],
  );
  const aliases = await query<{ source: string; destination: string }>('SELECT source, destination FROM mail_aliases WHERE mail_domain_id = $1', [mailDomainId]);
  const lists = await query<{ address: string; members: string[] }>('SELECT address, members FROM mailing_lists WHERE mail_domain_id = $1 AND enabled = true', [mailDomainId]);
  const aliasPayload = [
    ...aliases.rows,
    ...lists.rows.filter((l) => l.members.length > 0).map((l) => ({ source: l.address, destination: l.members.join(',') })),
  ];
  const node = await getAgentNode(row.node_id);
  await agentCall(node, 'mail.domain.sync', {
    domain: row.domain,
    catch_all: row.catch_all,
    routing: row.routing,
    remote_host: typeof row.metadata?.remote_host === 'string' ? row.metadata.remote_host : undefined,
    accounts: accounts.rows.filter((x) => x.status === 'active').map((x) => ({ email: x.email, password: decrypt(x.password_enc), quota_mb: x.quota_mb })),
    aliases: aliasPayload,
  }, { timeoutMs: 90_000 });
}

export async function suspendAccount(accountId: string, reason: string, actorId: string | null): Promise<void> {
  const acc = await query<AccountRow>('SELECT * FROM accounts WHERE id = $1', [accountId]);
  const account = acc.rows[0];
  if (!account) throw notFound('Account');
  if (account.status === 'terminated') throw badRequest('That account is terminated');
  const node = await getAgentNode(account.node_id);
  await agentCall(node, 'users.suspend', { username: account.username, reason }, { timeoutMs: 60_000 });
  const domains = await query<{ name: string }>('SELECT name FROM domains WHERE account_id = $1', [accountId]);
  for (const d of domains.rows) {
    await agentCall(node, 'sites.suspend', { domain: d.name, reason }, { timeoutMs: 60_000 }).catch(() => undefined);
  }
  await query("UPDATE accounts SET status = 'suspended', suspend_reason = $2, suspended_at = now() WHERE id = $1", [accountId, reason]);
}

export async function unsuspendAccount(accountId: string): Promise<void> {
  const acc = await query<AccountRow>('SELECT * FROM accounts WHERE id = $1', [accountId]);
  const account = acc.rows[0];
  if (!account) throw notFound('Account');
  const node = await getAgentNode(account.node_id);
  const pkg = account.package_id ? await query<{ shell_access: boolean }>('SELECT shell_access FROM packages WHERE id = $1', [account.package_id]) : null;
  await agentCall(node, 'users.unsuspend', { username: account.username, shell: pkg?.rows[0]?.shell_access ? '/bin/bash' : '/usr/local/bin/bpanel-sftp' }, { timeoutMs: 60_000 });
  const domains = await query<{ name: string }>('SELECT name FROM domains WHERE account_id = $1', [accountId]);
  for (const d of domains.rows) {
    await agentCall(node, 'sites.unsuspend', { domain: d.name }, { timeoutMs: 60_000 }).catch(() => undefined);
  }
  await query("UPDATE accounts SET status = 'active', suspend_reason = NULL, suspended_at = NULL WHERE id = $1", [accountId]);
}

export function provisionAccount(accountId: string, actorId: string | null): Promise<{ steps: ProvisionStep[]; account: AccountRow }> {
  return withAccountLock(accountId, () => provisionAccountInner(accountId, actorId));
}

async function terminateAccountInner(accountId: string, actorId: string | null): Promise<void> {
  const acc = await query<AccountRow>('SELECT * FROM accounts WHERE id = $1', [accountId]);
  const account = acc.rows[0];
  if (!account) throw notFound('Account');
  const node = await getAgentNode(account.node_id).catch(() => null);
  if (node) {
    const domains = await query<{ name: string }>('SELECT name FROM domains WHERE account_id = $1', [accountId]);
    for (const d of domains.rows) {
      await agentCall(node, 'sites.delete', { domain: d.name }, { timeoutMs: 60_000 }).catch(() => undefined);
    }
    await agentCall(node, 'users.delete', { username: account.username, remove_home: true }, { timeoutMs: 90_000 }).catch(() => undefined);
    const zones = await query<{ name: string }>('SELECT name FROM dns_zones WHERE account_id = $1', [accountId]);
    for (const z of zones.rows) {
      await agentCall(node, 'dns.zone.delete', { name: z.name }, { timeoutMs: 60_000 }).catch(() => undefined);
    }
    const mail = await query<{ domain: string }>('SELECT domain FROM mail_domains WHERE account_id = $1', [accountId]);
    for (const m of mail.rows) {
      await agentCall(node, 'mail.domain.delete', { domain: m.domain }, { timeoutMs: 60_000 }).catch(() => undefined);
    }
  }
  await query("UPDATE accounts SET status = 'terminated', updated_at = now() WHERE id = $1", [accountId]);
  await query("UPDATE users SET status = 'suspended' WHERE id = (SELECT user_id FROM accounts WHERE id = $1)", [accountId]);
  await query("UPDATE sessions SET revoked_at = now() WHERE user_id = (SELECT user_id FROM accounts WHERE id = $1) AND revoked_at IS NULL", [accountId]);
  await query("DELETE FROM jobs WHERE account_id = $1 AND status IN ('queued','running')", [accountId]).catch(() => undefined);
}

export async function terminateAccount(accountId: string, actorId: string | null): Promise<void> {
  // Mark the account first so an in-flight provision stops before creating
  // more site state. The lock then drains the current provision operation.
  await query("UPDATE accounts SET status = 'terminated', updated_at = now() WHERE id = $1", [accountId]);
  await withAccountLock(accountId, () => terminateAccountInner(accountId, actorId));
}

export async function applyPackage(accountId: string, packageId: string): Promise<void> {
  const res = await query<{ username: string; node_id: string; p: PackageRow }>(
    `SELECT a.username, a.node_id, json_build_object(
       'disk_mb', p.disk_mb, 'bandwidth_mb', p.bandwidth_mb, 'max_processes', p.max_processes,
       'cpu_percent', p.cpu_percent, 'memory_mb', p.memory_mb, 'io_mbps', p.io_mbps, 'php_versions', p.php_versions
     ) AS p
     FROM accounts a JOIN packages p ON p.id = $2 WHERE a.id = $1`,
    [accountId, packageId],
  );
  const row = res.rows[0];
  if (!row) throw notFound('Account');
  const node = await getAgentNode(row.node_id);
  await agentCall(node, 'users.limits.set', {
    username: row.username,
    limits: { cpu_percent: row.p.cpu_percent, memory_mb: row.p.memory_mb, processes: row.p.max_processes, io_mbps: row.p.io_mbps },
  }, { timeoutMs: 60_000 });
  await agentCall(node, 'users.quota.set', { username: row.username, quota_mb: row.p.disk_mb }, { timeoutMs: 60_000 }).catch(() => undefined);
  await query('UPDATE accounts SET package_id = $2 WHERE id = $1', [accountId, packageId]);
}
