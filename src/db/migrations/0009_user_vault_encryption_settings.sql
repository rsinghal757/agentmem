CREATE TABLE IF NOT EXISTS "user_vault_encryption_settings" (
  "user_id" text PRIMARY KEY NOT NULL,
  "at_rest_encryption_enabled" boolean DEFAULT false NOT NULL,
  "updated_at" timestamp DEFAULT now()
);