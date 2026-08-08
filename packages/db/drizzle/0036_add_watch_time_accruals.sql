CREATE TABLE "watch_time_accruals" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"viewer_count" integer NOT NULL,
	"rate_per_viewer" integer NOT NULL,
	"total_awarded" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "watch_time_accruals_platform_created_idx" ON "watch_time_accruals" USING btree ("platform","created_at");