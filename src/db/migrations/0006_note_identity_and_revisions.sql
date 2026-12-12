ALTER TABLE "vault_notes" ADD COLUMN IF NOT EXISTS "note_id" text;
--> statement-breakpoint
ALTER TABLE "vault_notes" ADD COLUMN IF NOT EXISTS "current_revision_id" text;
--> statement-breakpoint
UPDATE "vault_notes"
SET "note_id" = gen_random_uuid()::text
WHERE "note_id" IS NULL;
--> statement-breakpoint
-- Expand-and-contract: DEFAULT keeps origin/main writers safe when they omit note_id.
ALTER TABLE "vault_notes" ALTER COLUMN "note_id" SET DEFAULT gen_random_uuid()::text;
--> statement-breakpoint
ALTER TABLE "vault_notes" ALTER COLUMN "note_id" SET NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vault_notes_user_note_id_unique" ON "vault_notes" USING btree ("user_id","note_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vault_note_revisions" (
	"revision_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"note_id" text NOT NULL,
	"parent_revision_ids" text DEFAULT '[]' NOT NULL,
	"operation" text NOT NULL,
	"content" text NOT NULL,
	"path" text NOT NULL,
	"schema_version" integer DEFAULT 1,
	"meta" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vault_note_revisions_user_note_idx" ON "vault_note_revisions" USING btree ("user_id","note_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vault_note_revisions_user_revision_idx" ON "vault_note_revisions" USING btree ("user_id","revision_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vault_note_revisions_note_parent_unique" ON "vault_note_revisions" USING btree ("user_id","note_id","parent_revision_ids");
--> statement-breakpoint
INSERT INTO "vault_note_revisions" (
	"revision_id",
	"user_id",
	"note_id",
	"parent_revision_ids",
	"operation",
	"content",
	"path",
	"schema_version",
	"created_at"
)
SELECT
	gen_random_uuid()::text,
	v."user_id",
	v."note_id",
	'[]',
	'create',
	v."content",
	v."path",
	1,
	coalesce(v."created_at", now())
FROM "vault_notes" v
WHERE NOT EXISTS (
	SELECT 1 FROM "vault_note_revisions" r
	WHERE r."user_id" = v."user_id" AND r."note_id" = v."note_id"
);
--> statement-breakpoint
UPDATE "vault_notes" v
SET "current_revision_id" = r."revision_id"
FROM (
	SELECT DISTINCT ON ("user_id", "note_id")
		"user_id",
		"note_id",
		"revision_id"
	FROM "vault_note_revisions"
	ORDER BY "user_id", "note_id", "created_at" DESC
) r
WHERE v."user_id" = r."user_id"
	AND v."note_id" = r."note_id"
	AND v."current_revision_id" IS NULL;