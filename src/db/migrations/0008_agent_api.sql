ALTER TABLE "settings" ADD COLUMN "agent_token_hash" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "agent_token_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "staging_url" text;