ALTER TABLE "vault_notes" ADD COLUMN IF NOT EXISTS "search_body" text;
--> statement-breakpoint
ALTER TABLE "vault_notes" ADD COLUMN IF NOT EXISTS "embedding_json" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vault_notes_user_updated_search_idx" ON "vault_notes" USING btree ("user_id","updated_at");