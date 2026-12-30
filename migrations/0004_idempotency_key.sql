-- The Idempotency-Key a device sent with a new jot, so saving the same jot again stores it once.
-- Jots saved without one keep NULL, which never conflicts.
ALTER TABLE dumps ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX dumps_idempotency_key ON dumps (idempotency_key);
