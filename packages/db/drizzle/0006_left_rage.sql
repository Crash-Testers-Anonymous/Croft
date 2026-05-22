CREATE TABLE IF NOT EXISTS "voice_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255),
	"engine" varchar(32) NOT NULL,
	"voice_id" varchar(255) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sfx_library" ADD COLUMN "duration_ms" integer;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "voice_profiles_platform_user_idx" ON "voice_profiles" USING btree ("platform","user_id");