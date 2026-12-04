CREATE TABLE IF NOT EXISTS "user_inference_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"provider_id" text DEFAULT 'openrouter' NOT NULL,
	"model_id" text NOT NULL,
	"provider_consents" text DEFAULT '{}' NOT NULL,
	"updated_at" timestamp DEFAULT now()
);