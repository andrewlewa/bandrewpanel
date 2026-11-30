-- BPanel 0003: domain web controls, mail policies, git, WordPress, DNS templates,
-- reseller ACLs, hooks and package feature wiring.
-- All statements are idempotent so the migration can be re-applied safely.

ALTER TABLE domains ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE domains ADD COLUMN IF NOT EXISTS synced_at timestamptz;

ALTER TABLE mail_domains ADD COLUMN IF NOT EXISTS routing text NOT NULL DEFAULT 'local';
ALTER TABLE mail_domains ADD COLUMN IF NOT EXISTS spam jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE mail_domains ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE packages ADD COLUMN IF NOT EXISTS feature_list_id uuid REFERENCES feature_lists(id) ON DELETE SET NULL;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS max_addon_domains int NOT NULL DEFAULT 5;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS max_parked_domains int NOT NULL DEFAULT 5;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS max_mailing_lists int NOT NULL DEFAULT 0;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS max_ssh_keys int NOT NULL DEFAULT 10;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS ssl_allowed boolean NOT NULL DEFAULT true;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS backup_allowed boolean NOT NULL DEFAULT true;

ALTER TABLE nodes ADD COLUMN IF NOT EXISTS nameservers text[] NOT NULL DEFAULT '{}';
ALTER TABLE nodes ADD COLUMN IF NOT EXISTS resolver text;
ALTER TABLE nodes ADD COLUMN IF NOT EXISTS notes_public text;

CREATE TABLE IF NOT EXISTS git_repositories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id uuid REFERENCES domains(id) ON DELETE SET NULL,
  name text NOT NULL,
  remote_url text NOT NULL,
  branch text NOT NULL DEFAULT 'main',
  path text NOT NULL,
  deploy boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending',
  last_commit text,
  last_error text,
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id, name)
);
CREATE INDEX IF NOT EXISTS git_repositories_account_idx ON git_repositories(account_id);

CREATE TABLE IF NOT EXISTS wordpress_sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id uuid REFERENCES domains(id) ON DELETE SET NULL,
  domain text NOT NULL,
  path text NOT NULL,
  site_url text NOT NULL,
  title text NOT NULL,
  admin_user text NOT NULL,
  admin_email text NOT NULL,
  db_id uuid REFERENCES databases(id) ON DELETE SET NULL,
  version text,
  status text NOT NULL DEFAULT 'pending',
  auto_update boolean NOT NULL DEFAULT false,
  last_checked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id, domain)
);
CREATE INDEX IF NOT EXISTS wordpress_sites_account_idx ON wordpress_sites(account_id);

CREATE TABLE IF NOT EXISTS dns_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  description text,
  records jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reseller_acl (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  max_accounts int NOT NULL DEFAULT 25,
  max_packages int NOT NULL DEFAULT 10,
  can_create_packages boolean NOT NULL DEFAULT false,
  can_manage_dns boolean NOT NULL DEFAULT true,
  can_manage_ssl boolean NOT NULL DEFAULT true,
  can_manage_backups boolean NOT NULL DEFAULT true,
  can_impersonate boolean NOT NULL DEFAULT false,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_hooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  event text NOT NULL,
  url text NOT NULL,
  secret_enc text,
  enabled boolean NOT NULL DEFAULT true,
  last_status int,
  last_error text,
  last_fired_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mail_tracking (
  id bigserial PRIMARY KEY,
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  queue_id text,
  from_address text,
  to_address text,
  status text,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_tracking_account_idx ON mail_tracking(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS webmail_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mail_account_id uuid NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
  folder text NOT NULL DEFAULT 'INBOX',
  uid bigint,
  subject text,
  from_address text,
  to_address text,
  preview text,
  seen boolean NOT NULL DEFAULT false,
  received_at timestamptz,
  raw_size int,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(mail_account_id, folder, uid)
);
CREATE INDEX IF NOT EXISTS webmail_messages_mailbox_idx ON webmail_messages(mail_account_id, folder, received_at DESC);

CREATE TABLE IF NOT EXISTS security_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  kind text NOT NULL DEFAULT 'password',
  rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS php_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  version text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO dns_templates (name, description, records, is_default)
VALUES ('Default', 'Standard BPanel zone: A, www, mail, MX, SPF and DMARC', '[
  {"name":"@","type":"A","content":"__IP__","ttl":null,"priority":null},
  {"name":"www","type":"A","content":"__IP__","ttl":null,"priority":null},
  {"name":"mail","type":"A","content":"__IP__","ttl":null,"priority":null},
  {"name":"@","type":"MX","content":"mail.__DOMAIN__","ttl":null,"priority":10},
  {"name":"@","type":"TXT","content":"v=spf1 a mx ~all","ttl":null,"priority":null},
  {"name":"_dmarc","type":"TXT","content":"v=DMARC1; p=none; rua=mailto:postmaster@__DOMAIN__","ttl":null,"priority":null}
]'::jsonb, true)
ON CONFLICT (name) DO NOTHING;
