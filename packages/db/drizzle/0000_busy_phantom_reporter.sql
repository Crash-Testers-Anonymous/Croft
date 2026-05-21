CREATE TABLE IF NOT EXISTS "action_steps" (
	"id" serial PRIMARY KEY NOT NULL,
	"action_id" integer NOT NULL,
	"position" integer NOT NULL,
	"step_type" varchar(64) NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "actions" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "active_viewers" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chat_messages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"session_id" integer,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255),
	"content" text NOT NULL,
	"timestamp" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"type" varchar(64) NOT NULL,
	"source_user_id" varchar(255),
	"source_username" varchar(255),
	"data" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "integrations" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(64) NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "integrations_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "loyalty_points" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"balance" bigserial NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "overlays" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"type" varchar(16) NOT NULL,
	"file_path" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "overlays_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "persona_memory" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"persona_id" integer NOT NULL,
	"scope_key" varchar(255) NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "personas" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"avatar_url" text,
	"system_prompt" text NOT NULL,
	"ollama_model" varchar(255) NOT NULL,
	"voice_profile_id" varchar(255),
	"memory_scope" varchar(16) DEFAULT 'session' NOT NULL,
	"trigger_config" jsonb,
	"cooldown_ms" integer DEFAULT 0 NOT NULL,
	"mood_modifiers" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "platform_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"role" varchar(16) NOT NULL,
	"oauth_client_id" text,
	"oauth_client_secret" text,
	"access_token" text,
	"refresh_token" text,
	"external_user_id" varchar(255),
	"username" varchar(255),
	"connected_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "plugins" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"type" varchar(16) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "plugins_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "redemption_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"item_id" integer NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"redeemed_at" timestamp DEFAULT now() NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "redemption_store_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"cost" integer NOT NULL,
	"description" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"fulfillment_type" varchar(16) DEFAULT 'manual' NOT NULL,
	"linked_action_id" integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduled_triggers" (
	"id" serial PRIMARY KEY NOT NULL,
	"action_id" integer NOT NULL,
	"interval_ms" integer,
	"cron_expr" varchar(128),
	"last_run_at" timestamp,
	"enabled" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sfx_library" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"file_path" text NOT NULL,
	"uploaded_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "stream_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"ended_at" timestamp,
	"peak_viewers" integer DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "triggers" (
	"id" serial PRIMARY KEY NOT NULL,
	"action_id" integer NOT NULL,
	"trigger_type" varchar(32) DEFAULT 'event' NOT NULL,
	"condition_tree" jsonb,
	"cooldown_ms" integer DEFAULT 0 NOT NULL,
	"cooldown_scope" varchar(16) DEFAULT 'global' NOT NULL,
	"channel_point_cost" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tts_queue_history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"item_type" varchar(16) NOT NULL,
	"payload" jsonb,
	"played_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
CREATE TABLE IF NOT EXISTS "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"username" varchar(255) NOT NULL,
	"password_hash" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "variables" (
	"id" serial PRIMARY KEY NOT NULL,
	"scope" varchar(16) NOT NULL,
	"key" varchar(255) NOT NULL,
	"user_id" varchar(255),
	"value" jsonb,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "youtube_timed_bans" (
	"id" serial PRIMARY KEY NOT NULL,
	"live_chat_id" varchar(255) NOT NULL,
	"ban_id" varchar(255) NOT NULL,
	"banned_user_id" varchar(255) NOT NULL,
	"banned_username" varchar(255),
	"expires_at" timestamp NOT NULL,
	"lifted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "action_steps" ADD CONSTRAINT "action_steps_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "persona_memory" ADD CONSTRAINT "persona_memory_persona_id_personas_id_fk" FOREIGN KEY ("persona_id") REFERENCES "public"."personas"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "redemption_log" ADD CONSTRAINT "redemption_log_item_id_redemption_store_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."redemption_store_items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "redemption_store_items" ADD CONSTRAINT "redemption_store_items_linked_action_id_actions_id_fk" FOREIGN KEY ("linked_action_id") REFERENCES "public"."actions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "scheduled_triggers" ADD CONSTRAINT "scheduled_triggers_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "triggers" ADD CONSTRAINT "triggers_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "twitch_channel_point_rewards" ADD CONSTRAINT "twitch_channel_point_rewards_linked_action_id_actions_id_fk" FOREIGN KEY ("linked_action_id") REFERENCES "public"."actions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "active_viewers_platform_user_idx" ON "active_viewers" USING btree ("platform","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_messages_session_idx" ON "chat_messages" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_type_idx" ON "events" USING btree ("type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_created_idx" ON "events" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "loyalty_points_platform_user_idx" ON "loyalty_points" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "variables_scope_key_user_idx" ON "variables" USING btree ("scope","key","user_id");