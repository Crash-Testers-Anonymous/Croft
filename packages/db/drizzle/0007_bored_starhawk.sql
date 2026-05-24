CREATE TABLE IF NOT EXISTS "loyalty_ledger" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"delta" integer NOT NULL,
	"reason" varchar(64) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "song_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"query" text NOT NULL,
	"status" varchar(16) DEFAULT 'queued' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "twitch_user_id" varchar(255);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "youtube_user_id" varchar(255);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "keycloak_sub" varchar(255);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "loyalty_ledger_platform_user_idx" ON "loyalty_ledger" USING btree ("platform","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "persona_memory_persona_scope_idx" ON "persona_memory" USING btree ("persona_id","scope_key");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_twitch_user_id_unique" UNIQUE("twitch_user_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_youtube_user_id_unique" UNIQUE("youtube_user_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_keycloak_sub_unique" UNIQUE("keycloak_sub");