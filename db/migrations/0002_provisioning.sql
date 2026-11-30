-- Incremental hardening / provisioning metadata
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS system_password_enc text;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS provisioned_at timestamptz;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS provision_steps jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS php_version text;

CREATE TABLE IF NOT EXISTS password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS security_events_time_idx ON security_events(created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id, created_at DESC);
