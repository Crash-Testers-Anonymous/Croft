CREATE TABLE "discord_mirror_lines" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" varchar(64) NOT NULL,
	"dedupe_key" text,
	"line" text NOT NULL,
	"platform" varchar(32),
	"user_id" varchar(255),
	"username" varchar(255),
	"message_id" varchar(255),
	"discord_message_id" varchar(32),
	"edit_pending" boolean DEFAULT false NOT NULL,
	"refusals" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discord_mirror_lines_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "go_live_platforms" (
	"platform" varchar(32) PRIMARY KEY NOT NULL,
	"live" boolean DEFAULT false NOT NULL,
	"title" text,
	"category" text,
	"url" text,
	"started_at" timestamp with time zone,
	"online_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "go_live_posts" (
	"id" serial PRIMARY KEY NOT NULL,
	"broadcast_id" varchar(64) NOT NULL,
	"network" varchar(32) NOT NULL,
	"status" varchar(16) NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"record_key" varchar(64),
	"remote_id" text,
	"text" text,
	"link" text,
	"detail" text,
	"offline_since" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stream_title_results" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_id" varchar(64) NOT NULL,
	"platform" varchar(32) NOT NULL,
	"title" varchar(255) NOT NULL,
	"status" varchar(16) NOT NULL,
	"detail" text,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "discord_mirror_lines_unsent_idx" ON "discord_mirror_lines" USING btree ("sent_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "go_live_posts_broadcast_network_idx" ON "go_live_posts" USING btree ("broadcast_id","network");--> statement-breakpoint
CREATE UNIQUE INDEX "stream_title_results_batch_platform_idx" ON "stream_title_results" USING btree ("batch_id","platform");