#!/usr/bin/env node
/**
 * BPanel API smoke test. Requires a running API and a seeded admin account.
 * Usage: BPanel_URL=http://127.0.0.1:7000 BPANEL_EMAIL=... BPANEL_PASSWORD=... node e2e/smoke.mjs
 */
const base = process.env.BPANEL_URL ?? 'http://127.0.0.1:7000';
const email = process.env.BPANEL_EMAIL ?? 'admin@bpanel.local';
const password = process.env.BPANEL_PASSWORD;
if (!password) {
  console.error('BPANEL_PASSWORD is required');
  process.exit(2);
}

let failures = 0;
const cookies = new Map();
function cookieHeader() {
  return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}
function storeCookies(res) {
  const raw = res.headers.getSetCookie?.() ?? [];
  for (const line of raw) {
    const [pair] = line.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) cookies.set(pair.slice(0, idx), pair.slice(idx + 1));
  }
}
async function request(path, options = {}) {
  const headers = { accept: 'application/json', ...(options.headers ?? {}) };
  if (cookies.size) headers.cookie = cookieHeader();
  if (options.body) headers['content-type'] = 'application/json';
  if (options.csrf) headers['x-csrf-token'] = options.csrf;
  const res = await fetch(`${base}${path}`, { method: options.method ?? 'GET', headers, body: options.body ? JSON.stringify(options.body) : undefined, redirect: 'manual' });
  storeCookies(res);
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, data };
}
function check(name, condition, detail = '') {
  if (condition) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

console.log(`BPanel smoke test → ${base}`);
const health = await request('/healthz');
check('health endpoint', health.status === 200 && health.data?.data?.database === true, JSON.stringify(health.data));

const branding = await request('/api/v1/public/branding');
check('public branding', branding.status === 200 && typeof branding.data?.data?.panel_name === 'string', JSON.stringify(branding.data));

const login = await request('/api/v1/auth/login', { method: 'POST', body: { email, password } });
check('admin login', login.status === 200 && login.data?.ok === true, JSON.stringify(login.data));
const csrf = login.data?.data?.csrf_token;
check('csrf token issued', typeof csrf === 'string' && csrf.length > 16);

if (csrf) {
  const dashboard = await request('/api/v1/dashboard', { csrf });
  check('dashboard', dashboard.status === 200 && Boolean(dashboard.data?.data?.totals), JSON.stringify(dashboard.data));
  const nodes = await request('/api/v1/nodes', { csrf });
  check('nodes list', nodes.status === 200 && Array.isArray(nodes.data?.data?.items), JSON.stringify(nodes.data));
  const packages = await request('/api/v1/packages', { csrf });
  check('packages list', packages.status === 200 && Array.isArray(packages.data?.data?.items), JSON.stringify(packages.data));
  const accounts = await request('/api/v1/accounts', { csrf });
  check('accounts list', accounts.status === 200 && Array.isArray(accounts.data?.data?.items), JSON.stringify(accounts.data));
  const audit = await request('/api/v1/audit/verify', { csrf });
  check('audit chain verifies', audit.status === 200 && audit.data?.data?.valid !== false, JSON.stringify(audit.data));
  const logout = await request('/api/v1/auth/logout', { method: 'POST', csrf });
  check('logout', logout.status === 200, JSON.stringify(logout.data));
}

if (failures) {
  console.error(`\n${failures} smoke check(s) failed`);
  process.exit(1);
}
console.log('\nAll smoke checks passed');
