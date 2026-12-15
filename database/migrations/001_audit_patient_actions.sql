-- Allow patient-level audit entries (register / update / deactivate a patient),
-- which reference only patient_id. Existing rows already satisfy the new rule.
-- The original CHECK was unnamed, so Postgres called it audit_logs_check.
BEGIN;

ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_check;

ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_target_check CHECK (
    (action IN ('LOGIN', 'LOGIN_FAILED', 'SEARCH', 'VIEW')) OR
    (action IN ('CREATE', 'UPDATE', 'ARCHIVE')
     AND (record_id IS NOT NULL OR edit_id IS NOT NULL OR patient_id IS NOT NULL)) OR
    (action IN ('STAGE_EDIT', 'APPROVE_EDIT', 'REJECT_EDIT') AND edit_id IS NOT NULL)
);

COMMIT;
