CREATE TABLE "automod_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"rule_type" varchar(32) NOT NULL,
	"pattern" text,
	"threshold" real,
	"action" varchar(16) DEFAULT 'warn' NOT NULL,
	"timeout_seconds" integer DEFAULT 600 NOT NULL,
	"exempt_at_level" varchar(16) DEFAULT 'moderator' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
