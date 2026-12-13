-- Transient bytes only. The immutable registration, artifacts, results and
-- journal in 001_line remain the sole authoritative records.
BEGIN;
CREATE TABLE unslop.upload_parts (
  scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 160),
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 21),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  total integer NOT NULL CHECK (total BETWEEN 3145729 AND 67108864),
  expires_at bigint NOT NULL,
  body bytea NOT NULL,
  PRIMARY KEY(scope, position),
  CHECK (3145728 * position < total AND
    octet_length(body) = least(3145728, total - 3145728 * position))
);
CREATE INDEX upload_expiry ON unslop.upload_parts (expires_at);
REVOKE ALL ON unslop.upload_parts FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON unslop.upload_parts TO unslop_control;
COMMIT;
