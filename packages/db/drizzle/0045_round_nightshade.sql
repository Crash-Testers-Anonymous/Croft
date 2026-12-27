CREATE TABLE "game_effect_blocks" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_effect_games" (
	"id" serial PRIMARY KEY NOT NULL,
	"pack_id" varchar(64) NOT NULL,
	"name" varchar(100) NOT NULL,
	"connector" varchar(16) NOT NULL,
	"connector_ref" varchar(100),
	"player_name" varchar(64),
	"link_token_hash" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "game_effect_games_link_token_hash_unique" UNIQUE("link_token_hash")
);
--> statement-breakpoint
CREATE TABLE "game_effect_requests" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"effect_id" integer NOT NULL,
	"game_id" integer NOT NULL,
	"effect_name" varchar(60) NOT NULL,
	"kind" varchar(8) NOT NULL,
	"status" varchar(16) NOT NULL,
	"method" varchar(16) NOT NULL,
	"payment_ref" varchar(200) NOT NULL,
	"paid_amount" real DEFAULT 0 NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"shown_name" varchar(64) NOT NULL,
	"guest_id" integer,
	"reply_to" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"duration_seconds" integer DEFAULT 0 NOT NULL,
	"group_key" varchar(64) NOT NULL,
	"plan" jsonb,
	"undo" jsonb,
	"undo_state" varchar(8) DEFAULT 'none' NOT NULL,
	"undo_tries" integer DEFAULT 0 NOT NULL,
	"undo_after" timestamp with time zone,
	"phase" varchar(8),
	"op_id" varchar(64),
	"op_sent_at" timestamp with time zone,
	"error" varchar(300),
	"refund_state" varchar(8) DEFAULT 'none' NOT NULL,
	"refund_kind" varchar(16),
	"refund_points" integer,
	"refund_op_id" varchar(64),
	"refund_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	"queued_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	CONSTRAINT "game_effect_requests_payment_ref_unique" UNIQUE("payment_ref")
);
--> statement-breakpoint
CREATE TABLE "game_effect_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"allow_offline" boolean DEFAULT false NOT NULL,
	"active_game_id" integer,
	"target" varchar(8) DEFAULT 'me' NOT NULL,
	"max_parallel" integer DEFAULT 3 NOT NULL,
	"max_queue" integer DEFAULT 50 NOT NULL,
	"max_wait_seconds" integer DEFAULT 900 NOT NULL,
	"points_per_bit" real DEFAULT 1 NOT NULL,
	"points_per_tip" real DEFAULT 100 NOT NULL,
	"points_per_sub" integer DEFAULT 500 NOT NULL,
	"chat_replies" boolean DEFAULT true NOT NULL,
	"public_url" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_effects" (
	"id" serial PRIMARY KEY NOT NULL,
	"game_id" integer NOT NULL,
	"key" varchar(32) NOT NULL,
	"name" varchar(60) NOT NULL,
	"description" varchar(200) DEFAULT '' NOT NULL,
	"kind" varchar(8) DEFAULT 'neutral' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"price_points" integer,
	"price_bits" integer,
	"price_tip" real,
	"reward_title" varchar(100),
	"gift_name" varchar(100),
	"on_sub" boolean DEFAULT false NOT NULL,
	"on_gift_subs" integer,
	"cooldown_seconds" integer DEFAULT 0 NOT NULL,
	"duration_seconds" integer DEFAULT 0 NOT NULL,
	"viewer_limit" integer,
	"min_level" varchar(16) DEFAULT 'everyone' NOT NULL,
	"guest_allowed" boolean DEFAULT true NOT NULL,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"definition" jsonb
);
--> statement-breakpoint
CREATE TABLE "guest_channels" (
	"id" serial PRIMARY KEY NOT NULL,
	"login" varchar(50) NOT NULL,
	"display_name" varchar(100),
	"twitch_user_id" varchar(64),
	"player_name" varchar(64),
	"regular" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"removing" boolean DEFAULT false NOT NULL,
	"ended_at" timestamp with time zone,
	"seen_live" boolean DEFAULT false NOT NULL,
	"invite_hash" varchar(64),
	"invite_expires_at" timestamp with time zone,
	"manage_hash" varchar(64),
	"access_token" text,
	"refresh_token" text,
	"sign_in_error" varchar(200),
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_channels_login_unique" UNIQUE("login"),
	CONSTRAINT "guest_channels_invite_hash_unique" UNIQUE("invite_hash"),
	CONSTRAINT "guest_channels_manage_hash_unique" UNIQUE("manage_hash")
);
--> statement-breakpoint
ALTER TABLE "game_effect_requests" ADD CONSTRAINT "game_effect_requests_effect_id_game_effects_id_fk" FOREIGN KEY ("effect_id") REFERENCES "public"."game_effects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_effect_requests" ADD CONSTRAINT "game_effect_requests_guest_id_guest_channels_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."guest_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_effects" ADD CONSTRAINT "game_effects_game_id_game_effect_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game_effect_games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "game_effect_blocks_viewer_idx" ON "game_effect_blocks" USING btree ("platform","user_id");--> statement-breakpoint
CREATE INDEX "game_effect_requests_status_idx" ON "game_effect_requests" USING btree ("status");--> statement-breakpoint
CREATE INDEX "game_effect_requests_effect_created_idx" ON "game_effect_requests" USING btree ("effect_id","created_at");--> statement-breakpoint
CREATE INDEX "game_effect_requests_viewer_idx" ON "game_effect_requests" USING btree ("platform","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "game_effects_game_key_idx" ON "game_effects" USING btree ("game_id","key");
--> statement-breakpoint
-- Game effects commands, switched OFF: the streamer turns them on.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!effect')
     AND NOT EXISTS (SELECT 1 FROM triggers WHERE condition_tree::text LIKE '%"pattern": "effect"%') THEN
    INSERT INTO actions (name, enabled) VALUES ('!effect', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"effect"}}]}'::jsonb, 0, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params) VALUES (new_action_id, 0, 'game.effect', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!pausefx')
     AND NOT EXISTS (SELECT 1 FROM triggers WHERE condition_tree::text LIKE '%"pattern": "pausefx"%') THEN
    INSERT INTO actions (name, enabled) VALUES ('!pausefx', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"pausefx"}},{"kind":"clause","clause":{"kind":"userLevel","min":"moderator"}}]}'::jsonb, 0, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params) VALUES (new_action_id, 0, 'game.effect.pause', '{}'::jsonb);
  END IF;
END $$;
