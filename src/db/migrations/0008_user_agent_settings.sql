CREATE TABLE IF NOT EXISTS "user_agent_settings" (
  "user_id" text PRIMARY KEY NOT NULL,
  "policy_json" text NOT NULL DEFAULT '{}',
  "context_disclosure_json" text NOT NULL DEFAULT '{}',
  "updated_at" timestamp DEFAULT now()
);