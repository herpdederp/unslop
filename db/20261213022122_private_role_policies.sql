-- The schema is private. Preserve that boundary if someone later grants a
-- different role access to the schema or a table. Only the two SECURITY
-- DEFINER routines owned by the migration owner may write evidence.
BEGIN;
ALTER TABLE unslop.journal ENABLE ROW LEVEL SECURITY;
ALTER TABLE unslop.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE unslop.registration ENABLE ROW LEVEL SECURITY;
ALTER TABLE unslop.batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE unslop.results ENABLE ROW LEVEL SECURITY;
ALTER TABLE unslop.conflicts ENABLE ROW LEVEL SECURITY;
ALTER TABLE unslop.artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE unslop.upload_parts ENABLE ROW LEVEL SECURITY;

CREATE POLICY read_journal ON unslop.journal FOR SELECT TO unslop_control USING (true);
CREATE POLICY append_journal ON unslop.journal FOR INSERT TO unslop_control WITH CHECK (true);
CREATE POLICY read_deliveries ON unslop.deliveries FOR SELECT TO unslop_control USING (true);
CREATE POLICY record_delivery ON unslop.deliveries FOR INSERT TO unslop_control WITH CHECK (true);
CREATE POLICY read_registration ON unslop.registration FOR SELECT TO unslop_control USING (true);
CREATE POLICY register_plan ON unslop.registration FOR INSERT TO unslop_control WITH CHECK (true);
CREATE POLICY read_batches ON unslop.batches FOR SELECT TO unslop_control USING (true);
CREATE POLICY read_results ON unslop.results FOR SELECT TO unslop_control USING (true);
CREATE POLICY read_conflicts ON unslop.conflicts FOR SELECT TO unslop_control USING (true);
CREATE POLICY read_artifacts ON unslop.artifacts FOR SELECT TO unslop_control USING (true);
CREATE POLICY read_parts ON unslop.upload_parts FOR SELECT TO unslop_control USING (true);
CREATE POLICY stage_parts ON unslop.upload_parts FOR INSERT TO unslop_control WITH CHECK (true);
CREATE POLICY expire_parts ON unslop.upload_parts FOR DELETE TO unslop_control USING (true);

-- Repeated conflicting submissions have separate identities. The primary
-- key also covers lookups by execution and by the batch foreign key.
ALTER TABLE unslop.conflicts ADD COLUMN entry bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE unslop.conflicts ADD PRIMARY KEY (execution,role,entry);
DROP INDEX IF EXISTS unslop.conflicts_execution_idx;
CREATE INDEX artifacts_registration ON unslop.artifacts (execution,role);
COMMIT;
