-- Soft rollback: keep note_id DEFAULT so origin/main writers remain insert-safe.
-- Do not DROP COLUMN note_id (data-preserving expand-and-contract).
ALTER TABLE "vault_notes" ALTER COLUMN "note_id" SET DEFAULT gen_random_uuid()::text;
