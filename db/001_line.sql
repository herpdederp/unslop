-- Run once as the migration owner. Grant each group to a separate login.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='unslop_ingest') THEN
    CREATE ROLE unslop_ingest NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='unslop_control') THEN
    CREATE ROLE unslop_control NOLOGIN;
  END IF;
END $$;
CREATE SCHEMA unslop;
REVOKE ALL ON SCHEMA unslop FROM PUBLIC;
GRANT USAGE ON SCHEMA unslop TO unslop_ingest, unslop_control;

CREATE TABLE unslop.journal (
  stream text NOT NULL,
  seq bigint NOT NULL CHECK (seq > 0),
  event text NOT NULL,
  happened_at bigint NOT NULL,
  data jsonb NOT NULL,
  previous text NOT NULL,
  digest text NOT NULL,
  PRIMARY KEY(stream,seq)
);
CREATE TABLE unslop.deliveries (
  delivery text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  payload_hash text NOT NULL
);
CREATE TABLE unslop.registration (
  execution text NOT NULL,
  role text NOT NULL CHECK(role IN ('build','verify')),
  plan_digest text NOT NULL,
  producer jsonb NOT NULL,
  challenge_ref text NOT NULL UNIQUE,
  checks jsonb NOT NULL CHECK(jsonb_array_length(checks)>0),
  expires_at bigint NOT NULL,
  PRIMARY KEY(execution, role)
);
CREATE TABLE unslop.batches (
  execution text NOT NULL,
  role text NOT NULL,
  receipt jsonb NOT NULL,
  stored_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(execution,role),
  FOREIGN KEY(execution,role) REFERENCES unslop.registration
);
CREATE TABLE unslop.results (
  execution text NOT NULL,
  role text NOT NULL,
  check_id text NOT NULL,
  position int NOT NULL,
  observed jsonb NOT NULL,
  PRIMARY KEY(execution,role,check_id),
  UNIQUE(execution,role,position),
  FOREIGN KEY(execution,role) REFERENCES unslop.batches
);
CREATE TABLE unslop.conflicts (
  execution text NOT NULL,
  role text NOT NULL,
  attempted jsonb NOT NULL,
  stored_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(execution,role) REFERENCES unslop.batches
);
CREATE INDEX ON unslop.conflicts(execution);
CREATE TABLE unslop.artifacts (
  execution text PRIMARY KEY,
  role text NOT NULL DEFAULT 'build' CHECK(role='build'),
  digest text NOT NULL,
  body bytea NOT NULL,
  FOREIGN KEY(execution,role) REFERENCES unslop.registration,
  CHECK(octet_length(body) BETWEEN 1 AND 67108864 AND digest=encode(sha256(body),'hex'))
);
CREATE FUNCTION unslop.store_artifact(e text, identity_doc jsonb, challenge text, content bytea) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,unslop AS $$
DECLARE
  fingerprint text := encode(sha256(content),'hex');
BEGIN
  IF NOT EXISTS(SELECT FROM unslop.registration WHERE execution=e AND role='build'
      AND producer=identity_doc AND challenge_ref=challenge
      AND expires_at > extract(epoch FROM clock_timestamp())*1000) THEN
    RAISE EXCEPTION 'Unbound artifact';
  END IF;
  INSERT INTO unslop.artifacts(execution,digest,body) VALUES(e,fingerprint,content)
    ON CONFLICT(execution) DO NOTHING;
  IF NOT EXISTS (SELECT FROM unslop.artifacts WHERE execution=e AND digest=fingerprint) THEN
    RAISE EXCEPTION 'Artifact is immutable';
  END IF;
  RETURN fingerprint;
END $$;
REVOKE ALL ON FUNCTION unslop.store_artifact(text,jsonb,text,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION unslop.store_artifact(text,jsonb,text,bytea) TO unslop_ingest;
GRANT SELECT ON unslop.artifacts TO unslop_control;

-- Call only from the authenticated ingestion service, after OIDC and challenge verification.
CREATE FUNCTION unslop.append_batch(r jsonb, observations jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,unslop AS $$
DECLARE
  registration_row unslop.registration%ROWTYPE;
  old_receipt jsonb;
  execution_id text := r->>'execution';
  writer_role text := r->>'role';
BEGIN
  SELECT * INTO STRICT registration_row FROM unslop.registration
    WHERE execution=execution_id AND role=writer_role FOR UPDATE;
  IF r->>'plan' IS DISTINCT FROM registration_row.plan_digest
    OR r->'producer' IS DISTINCT FROM registration_row.producer
    OR r->>'challengeRef' IS DISTINCT FROM registration_row.challenge_ref
    OR coalesce(r->>'batch','') !~ '^[0-9a-f]{64}$'
    OR coalesce((r->>'received')::bigint, registration_row.expires_at) >= registration_row.expires_at
    OR extract(epoch FROM clock_timestamp())*1000 >= registration_row.expires_at THEN
    RAISE EXCEPTION 'Unbound or expired result';
  END IF;
  SELECT receipt INTO old_receipt FROM unslop.batches WHERE execution=execution_id AND role=writer_role;
  IF FOUND THEN
    IF old_receipt->>'batch' = r->>'batch' AND observations = (
      SELECT jsonb_agg(observed ORDER BY position) FROM unslop.results WHERE execution=execution_id AND role=writer_role
    ) THEN RETURN old_receipt; END IF;
    INSERT INTO unslop.conflicts(execution,role,attempted) VALUES (execution_id,writer_role,r);
    RETURN '{"conflict":true}'::jsonb;
  END IF;
  IF (SELECT jsonb_agg(o->>'check' ORDER BY o->>'check') FROM jsonb_array_elements(observations) o)
    IS DISTINCT FROM (SELECT jsonb_agg(c ORDER BY c) FROM jsonb_array_elements_text(registration_row.checks) c)
    THEN RAISE EXCEPTION 'Check set differs from registration';
  END IF;
  INSERT INTO unslop.batches(execution,role,receipt) VALUES (execution_id,writer_role,r);
  INSERT INTO unslop.results(execution,role,check_id,position,observed)
    SELECT execution_id, writer_role, o->>'check', i, o
      FROM jsonb_array_elements(observations) WITH ORDINALITY q(o,i);
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION unslop.append_batch(jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION unslop.append_batch(jsonb,jsonb) TO unslop_ingest;
GRANT SELECT,INSERT ON unslop.journal,unslop.deliveries,unslop.registration TO unslop_control;
GRANT SELECT ON unslop.batches,unslop.results,unslop.conflicts TO unslop_control;
COMMIT;
