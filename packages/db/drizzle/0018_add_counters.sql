CREATE TABLE "counter_values" (
	"id" serial PRIMARY KEY NOT NULL,
	"counter_id" integer NOT NULL,
	"scope_key" varchar(255) DEFAULT 'global' NOT NULL,
	"value" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "counters" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(100) NOT NULL,
	"reset_on_game_change" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "counters_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "counter_values" ADD CONSTRAINT "counter_values_counter_id_counters_id_fk" FOREIGN KEY ("counter_id") REFERENCES "public"."counters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "counter_values_counter_scope_idx" ON "counter_values" USING btree ("counter_id","scope_key");