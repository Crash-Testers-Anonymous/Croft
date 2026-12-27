CREATE TABLE "overlay_assets" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"kind" varchar(16) NOT NULL,
	"size" integer NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "overlay_assets_file_name_unique" UNIQUE("file_name")
);
--> statement-breakpoint
CREATE TABLE "overlay_settings" (
	"overlay" varchar(255) PRIMARY KEY NOT NULL,
	"settings" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "platform_accounts" ADD COLUMN "granted_scopes" jsonb;