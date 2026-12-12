-- Soft rollback for note identity expand:
-- Keep note_id / current_revision_id columns and vault_note_revisions rows.
-- Keep DEFAULT so origin/main writers that omit note_id still succeed.
-- Do not DROP TABLE / DROP COLUMN (would destroy user data).
ALTER TABLE "vault_notes" ALTER COLUMN "note_id" SET DEFAULT gen_random_uuid()::text;
