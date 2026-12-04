-- BPanel initial schema
-- Postgres 16+. All identifiers are parameterized by the API; never string-interpolated.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

DO $$ BEGIN
  CREATE TYPE user_role AS ENUM ('admin','reseller','client');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE user_status AS ENUM ('active','suspended','locked');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE account_status AS ENUM ('active','suspended','terminated','pending');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE node_status AS ENUM ('online','offline','degraded','maintenance','pending');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE job_status AS ENUM ('queued','running','succeeded','failed','cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE domain_type AS ENUM ('primary','addon','subdomain','alias','parked');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE db_engine AS ENUM ('postgres','mysql');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE ssl_status AS ENUM ('none','pending','active','expired','failed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE backup_status AS ENUM ('queued','running','completed','failed','restoring');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ───────────────────────────── identity ─────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role user_role NOT NULL DEFAULT 'client',
  status user_status NOT NULL DEFAULT 'active',
  full_name text,
  company text,
  phone text,
  locale text NOT NULL DEFAULT 'en',
  timezone text NOT NULL DEFAULT 'UTC',
  theme text NOT NULL DEFAULT 'system',
  totp_secret_enc text,
  totp_enabled boolean NOT NULL DEFAULT false,
  recovery_codes text[] NOT NULL DEFAULT '{}',
  reseller_id uuid REFERENCES users(id) ON DELETE SET NULL,
  account_id uuid,
  failed_attempts int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  last_login_ip inet,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  must_change_password boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS users_role_idx ON users(role);
CREATE INDEX IF NOT EXISTS users_reseller_idx ON users(reseller_id);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  csrf_hash text NOT NULL,
  ip inet,
  user_agent text,
  impersonated_by uuid,
  impersonated_account uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  prefix text NOT NULL UNIQUE,
  token_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT '{}',
  account_id uuid,
  expires_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS login_attempts (
  id bigserial PRIMARY KEY,
  email citext,
  ip inet,
  success boolean NOT NULL,
  reason text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_email_idx ON login_attempts(email, created_at DESC);
CREATE INDEX IF NOT EXISTS login_attempts_ip_idx ON login_attempts(ip, created_at DESC);

-- ───────────────────────────── nodes ─────────────────────────────
CREATE TABLE IF NOT EXISTS nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  hostname text NOT NULL,
  address text NOT NULL,
  agent_port int NOT NULL DEFAULT 8443,
  scheme text NOT NULL DEFAULT 'http',
  secret_enc text,
  tls_fingerprint text,
  status node_status NOT NULL DEFAULT 'pending',
  roles text[] NOT NULL DEFAULT '{web,mail,dns,db}',
  capabilities jsonb NOT NULL DEFAULT '{}',
  version text,
  os text,
  is_default boolean NOT NULL DEFAULT false,
  max_accounts int NOT NULL DEFAULT 500,
  last_heartbeat_at timestamptz,
  metrics jsonb NOT NULL DEFAULT '{}',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS node_enrollment_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  label text,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_node_id uuid REFERENCES nodes(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS resource_samples (
  id bigserial PRIMARY KEY,
  node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  captured_at timestamptz NOT NULL DEFAULT now(),
  cpu_percent real,
  mem_used_bytes bigint,
  mem_total_bytes bigint,
  disk_used_bytes bigint,
  disk_total_bytes bigint,
  net_rx_bytes bigint,
  net_tx_bytes bigint,
  load1 real,
  load5 real,
  load15 real,
  processes int
);
CREATE INDEX IF NOT EXISTS resource_samples_node_time_idx ON resource_samples(node_id, captured_at DESC);

CREATE TABLE IF NOT EXISTS services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  name text NOT NULL,
  display_name text,
  enabled boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'unknown',
  last_checked_at timestamptz,
  meta jsonb NOT NULL DEFAULT '{}',
  UNIQUE(node_id, name)
);

CREATE TABLE IF NOT EXISTS ip_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  address inet NOT NULL,
  family int NOT NULL DEFAULT 4,
  kind text NOT NULL DEFAULT 'shared',
  status text NOT NULL DEFAULT 'available',
  assigned_account_id uuid,
  rdns text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(node_id, address)
);

-- ───────────────────────────── packages / accounts ─────────────────────────────
CREATE TABLE IF NOT EXISTS packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  description text,
  disk_mb bigint NOT NULL DEFAULT 1024,
  bandwidth_mb bigint NOT NULL DEFAULT 10240,
  max_domains int NOT NULL DEFAULT 1,
  max_subdomains int NOT NULL DEFAULT 5,
  max_email int NOT NULL DEFAULT 10,
  max_databases int NOT NULL DEFAULT 5,
  max_ftp int NOT NULL DEFAULT 2,
  max_cron int NOT NULL DEFAULT 5,
  max_processes int NOT NULL DEFAULT 25,
  cpu_percent int NOT NULL DEFAULT 100,
  memory_mb int NOT NULL DEFAULT 1024,
  io_mbps int NOT NULL DEFAULT 50,
  iops int NOT NULL DEFAULT 1024,
  inode_limit bigint NOT NULL DEFAULT 100000,
  php_versions text[] NOT NULL DEFAULT '{}'::text[],
  shell_access boolean NOT NULL DEFAULT false,
  dedicated_ip boolean NOT NULL DEFAULT false,
  price_cents int NOT NULL DEFAULT 0,
  is_reseller boolean NOT NULL DEFAULT false,
  features jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reseller_id uuid REFERENCES users(id) ON DELETE SET NULL,
  node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE RESTRICT,
  package_id uuid REFERENCES packages(id) ON DELETE SET NULL,
  username text NOT NULL UNIQUE,
  domain text NOT NULL,
  home_dir text NOT NULL,
  status account_status NOT NULL DEFAULT 'pending',
  ip inet,
  disk_used_mb bigint NOT NULL DEFAULT 0,
  bandwidth_used_mb bigint NOT NULL DEFAULT 0,
  inodes_used bigint NOT NULL DEFAULT 0,
  suspend_reason text,
  suspended_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS accounts_user_idx ON accounts(user_id);
CREATE INDEX IF NOT EXISTS accounts_reseller_idx ON accounts(reseller_id);
CREATE INDEX IF NOT EXISTS accounts_node_idx ON accounts(node_id);
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_account_fk;
ALTER TABLE users ADD CONSTRAINT users_account_fk FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS account_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission text NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id, user_id)
);

CREATE TABLE IF NOT EXISTS bandwidth_daily (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day date NOT NULL,
  bytes_in bigint NOT NULL DEFAULT 0,
  bytes_out bigint NOT NULL DEFAULT 0,
  PRIMARY KEY(account_id, day)
);

-- ───────────────────────────── domains / dns ─────────────────────────────
CREATE TABLE IF NOT EXISTS domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name text NOT NULL,
  type domain_type NOT NULL DEFAULT 'primary',
  docroot text NOT NULL,
  php_version text,
  ssl_status ssl_status NOT NULL DEFAULT 'none',
  redirect_to text,
  redirect_code int,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id, name)
);
CREATE INDEX IF NOT EXISTS domains_name_idx ON domains(name);

CREATE TABLE IF NOT EXISTS dns_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  name text NOT NULL UNIQUE,
  kind text NOT NULL DEFAULT 'primary',
  serial bigint NOT NULL DEFAULT 1,
  ttl int NOT NULL DEFAULT 14400,
  refresh int NOT NULL DEFAULT 3600,
  retry int NOT NULL DEFAULT 1800,
  expire int NOT NULL DEFAULT 1209600,
  minimum int NOT NULL DEFAULT 86400,
  dnssec_enabled boolean NOT NULL DEFAULT false,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dns_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  zone_id uuid NOT NULL REFERENCES dns_zones(id) ON DELETE CASCADE,
  name text NOT NULL,
  type text NOT NULL,
  content text NOT NULL,
  ttl int,
  priority int,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dns_records_zone_idx ON dns_records(zone_id);
CREATE INDEX IF NOT EXISTS dns_records_lookup_idx ON dns_records(zone_id, name, type);

-- ───────────────────────────── mail ─────────────────────────────
CREATE TABLE IF NOT EXISTS mail_domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain text NOT NULL,
  catch_all text,
  dkim_selector text NOT NULL DEFAULT 'default',
  dkim_private_enc text,
  spf_record text,
  dmarc_policy text NOT NULL DEFAULT 'none',
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id, domain)
);

CREATE TABLE IF NOT EXISTS mail_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mail_domain_id uuid NOT NULL REFERENCES mail_domains(id) ON DELETE CASCADE,
  email citext NOT NULL,
  local_part text NOT NULL,
  password_enc text NOT NULL,
  quota_mb int NOT NULL DEFAULT 1024,
  used_mb real NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(mail_domain_id, local_part)
);

CREATE TABLE IF NOT EXISTS mail_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mail_domain_id uuid NOT NULL REFERENCES mail_domains(id) ON DELETE CASCADE,
  source text NOT NULL,
  destination text NOT NULL,
  kind text NOT NULL DEFAULT 'forwarder',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mail_autoresponders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mail_account_id uuid NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
  subject text NOT NULL,
  body text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  start_at timestamptz,
  end_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mail_filters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mail_account_id uuid REFERENCES mail_accounts(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name text NOT NULL,
  rules jsonb NOT NULL DEFAULT '[]',
  action text NOT NULL DEFAULT 'discard',
  action_value text,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────────────────────── databases ─────────────────────────────
CREATE TABLE IF NOT EXISTS databases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name text NOT NULL,
  engine db_engine NOT NULL DEFAULT 'postgres',
  db_user text NOT NULL,
  password_enc text NOT NULL,
  charset text NOT NULL DEFAULT 'UTF8',
  size_mb real NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(engine, name)
);

CREATE TABLE IF NOT EXISTS database_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  database_id uuid NOT NULL REFERENCES databases(id) ON DELETE CASCADE,
  db_user text NOT NULL,
  privileges text[] NOT NULL DEFAULT '{ALL}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(database_id, db_user)
);

CREATE TABLE IF NOT EXISTS database_remote (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  database_id uuid NOT NULL REFERENCES databases(id) ON DELETE CASCADE,
  host inet NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(database_id, host)
);

-- ───────────────────────────── ftp / ssl / cron / apps ─────────────────────────────
CREATE TABLE IF NOT EXISTS ftp_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  username text NOT NULL UNIQUE,
  home_dir text NOT NULL,
  password_enc text NOT NULL,
  quota_mb int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ssl_certificates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain text NOT NULL,
  kind text NOT NULL DEFAULT 'letsencrypt',
  status ssl_status NOT NULL DEFAULT 'none',
  issuer text,
  serial text,
  issued_at timestamptz,
  expires_at timestamptz,
  auto_renew boolean NOT NULL DEFAULT true,
  cert_pem text,
  key_enc text,
  chain_pem text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id, domain)
);

CREATE TABLE IF NOT EXISTS cron_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  minute text NOT NULL DEFAULT '0',
  hour text NOT NULL DEFAULT '*',
  day text NOT NULL DEFAULT '*',
  month text NOT NULL DEFAULT '*',
  weekday text NOT NULL DEFAULT '*',
  command text NOT NULL,
  comment text,
  enabled boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  last_status text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  name text NOT NULL,
  app_root text NOT NULL,
  startup_file text,
  runtime_version text,
  port int,
  env jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'stopped',
  systemd_unit text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id, name)
);

CREATE TABLE IF NOT EXISTS redirects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id uuid REFERENCES domains(id) ON DELETE CASCADE,
  path text NOT NULL DEFAULT '/',
  target text NOT NULL,
  status_code int NOT NULL DEFAULT 301,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS directory_privacy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  path text NOT NULL,
  username text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id, path)
);

-- ───────────────────────────── backups / jobs / audit ─────────────────────────────
CREATE TABLE IF NOT EXISTS backup_destinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  kind text NOT NULL DEFAULT 'local',
  config_enc text,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  node_id uuid REFERENCES nodes(id) ON DELETE SET NULL,
  kind text NOT NULL DEFAULT 'full',
  destination text NOT NULL DEFAULT 'local',
  status backup_status NOT NULL DEFAULT 'queued',
  size_mb real NOT NULL DEFAULT 0,
  path text,
  checksum text,
  started_at timestamptz,
  finished_at timestamptz,
  expires_at timestamptz,
  error text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS backups_account_idx ON backups(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS backup_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  frequency text NOT NULL DEFAULT 'daily',
  hour int NOT NULL DEFAULT 2,
  retention_days int NOT NULL DEFAULT 7,
  destinations text[] NOT NULL DEFAULT '{local}',
  enabled boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL,
  status job_status NOT NULL DEFAULT 'queued',
  node_id uuid REFERENCES nodes(id) ON DELETE SET NULL,
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  result jsonb,
  progress int NOT NULL DEFAULT 0,
  attempts int NOT NULL DEFAULT 0,
  error text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS jobs_status_idx ON jobs(status, created_at);
CREATE INDEX IF NOT EXISTS jobs_account_idx ON jobs(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id bigserial PRIMARY KEY,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_type text NOT NULL DEFAULT 'user',
  actor_ip inet,
  action text NOT NULL,
  target_type text,
  target_id text,
  account_id uuid,
  node_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}',
  prev_hash text,
  hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_time_idx ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON audit_logs(actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_account_idx ON audit_logs(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL,
  severity text NOT NULL DEFAULT 'info',
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  node_id uuid REFERENCES nodes(id) ON DELETE SET NULL,
  ip inet,
  detail jsonb NOT NULL DEFAULT '{}',
  resolved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ip_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid REFERENCES nodes(id) ON DELETE CASCADE,
  ip inet NOT NULL,
  action text NOT NULL DEFAULT 'block',
  reason text,
  expires_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS waf_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  pattern text NOT NULL,
  action text NOT NULL DEFAULT 'block',
  severity text NOT NULL DEFAULT 'medium',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  severity text NOT NULL DEFAULT 'info',
  title text NOT NULL,
  body text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS feature_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  description text,
  features jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS migrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_host text NOT NULL,
  source_type text NOT NULL DEFAULT 'bpanel',
  accounts text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued',
  progress int NOT NULL DEFAULT 0,
  log text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- updated_at triggers
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','nodes','packages','accounts','domains','dns_records','settings']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_touch_%s ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_touch_%s BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_updated_at()', t, t);
  END LOOP;
END $$;
