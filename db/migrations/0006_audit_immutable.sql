-- Make the audit trail verifiable and append-only.
--
-- The original chain hashed a timestamp that was never stored, and metadata was
-- stored as jsonb (which normalises key order), so the hash could not be
-- recomputed and edits were undetectable. Store the exact hashed payload and
-- refuse UPDATE/DELETE at the database level.

ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS payload text;

CREATE OR REPLACE FUNCTION bpanel_audit_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_immutable ON audit_logs;
CREATE TRIGGER audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION bpanel_audit_immutable();