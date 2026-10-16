CREATE TABLE "donor_drive_instances" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"domain" varchar(255) NOT NULL,
	"participant_id" varchar(255) NOT NULL,
	"poll_interval_ms" integer DEFAULT 30000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "donor_drive_instances_name_unique" UNIQUE("name")
);
