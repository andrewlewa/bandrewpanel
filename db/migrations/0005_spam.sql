-- BPanel 0005: per-domain spam handling.
ALTER TABLE mail_domains ADD COLUMN IF NOT EXISTS spam_enabled boolean NOT NULL DEFAULT true;
