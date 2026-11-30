-- BPanel 0004: mailing lists.
CREATE TABLE IF NOT EXISTS mailing_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mail_domain_id uuid NOT NULL REFERENCES mail_domains(id) ON DELETE CASCADE,
  name text NOT NULL,
  address citext NOT NULL,
  members text[] NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mail_domain_id, address)
);
CREATE INDEX IF NOT EXISTS mailing_lists_account_idx ON mailing_lists(account_id);
