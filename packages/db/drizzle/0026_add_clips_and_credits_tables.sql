CREATE TABLE "clip_uploads" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"file_path" text NOT NULL,
	"orientation" varchar(16) DEFAULT 'horizontal' NOT NULL,
	"duration_ms" integer,
	"uploaded_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credits_config" (
	"id" serial PRIMARY KEY NOT NULL,
	"top_points_count" integer DEFAULT 10 NOT NULL,
	"top_chatters_count" integer DEFAULT 10 NOT NULL,
	"recent_supporters_count" integer DEFAULT 15 NOT NULL,
	"scroll_speed_px_per_sec" integer DEFAULT 40 NOT NULL
);
