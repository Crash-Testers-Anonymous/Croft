CREATE TABLE IF NOT EXISTS "twitch_channel_point_rewards" (
	"id" serial PRIMARY KEY NOT NULL,
	"reward_id" varchar(255) NOT NULL,
	"title" varchar(255) NOT NULL,
	"cost" integer NOT NULL,
	"prompt" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"background_color" varchar(16),
	"is_user_input_required" boolean DEFAULT false NOT NULL,
	"linked_action_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "twitch_channel_point_rewards_reward_id_unique" UNIQUE("reward_id")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "twitch_channel_point_rewards" ADD CONSTRAINT "twitch_channel_point_rewards_linked_action_id_actions_id_fk" FOREIGN KEY ("linked_action_id") REFERENCES "public"."actions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
