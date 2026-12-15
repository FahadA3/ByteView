-- Lets a dentist give a reason when rejecting a staged edit, and keeps the
-- assistant's original version when a dentist edits one.
-- Only adds empty columns: no existing rows change. Safe to run more than once.
-- Run this BEFORE deploying the code that uses it.
BEGIN;

ALTER TABLE staged_edits
    ADD COLUMN IF NOT EXISTS reject_reason TEXT CHECK (reject_reason LIKE 'gAAAAA%'),
    ADD COLUMN IF NOT EXISTS edited_by INT REFERENCES users(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS original_payload JSONB;

COMMIT;
