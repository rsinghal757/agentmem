CREATE TABLE IF NOT EXISTS "user_nostr_relay_settings" (
  "user_id" text PRIMARY KEY NOT NULL,
  "relay_urls" text DEFAULT '[]' NOT NULL,
  "sync_enabled" boolean DEFAULT false NOT NULL,
  "updated_at" timestamp DEFAULT now()
);