CREATE TABLE IF NOT EXISTS "tip_cup_config" (
	"id" serial PRIMARY KEY NOT NULL,
	"reset_period" varchar(16) DEFAULT 'session' NOT NULL,
	"timezone" varchar(64) DEFAULT 'UTC' NOT NULL,
	"goal_units" real DEFAULT 100 NOT NULL,
	"unit_label" varchar(16) DEFAULT '$' NOT NULL,
	"conversion_rates" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tip_cup_totals" (
	"id" serial PRIMARY KEY NOT NULL,
	"period_key" varchar(64) NOT NULL,
	"total_units" real DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "tip_cup_totals_period_key_unique" UNIQUE("period_key")
);
