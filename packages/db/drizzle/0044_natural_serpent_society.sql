CREATE TABLE "ad_breaks" (
	"id" serial PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"duration_seconds" integer NOT NULL,
	"automatic" boolean DEFAULT false NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "alert_variants" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_type" varchar(32) NOT NULL,
	"name" varchar(80) NOT NULL,
	"min_amount" real DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_badge_grants" (
	"id" serial PRIMARY KEY NOT NULL,
	"badge_id" integer NOT NULL,
	"platform" varchar(32) NOT NULL,
	"username" varchar(255) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_badges" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(40) NOT NULL,
	"symbol" varchar(16) DEFAULT 'star' NOT NULL,
	"colour" varchar(7) DEFAULT '#38bdf8' NOT NULL,
	"image" varchar(255),
	CONSTRAINT "chat_badges_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "chat_recent" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"message_id" varchar(255),
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"content" text NOT NULL,
	"user_level" varchar(16) DEFAULT 'everyone' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_removed" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"kind" varchar(8) NOT NULL,
	"ref" varchar(255) NOT NULL,
	"removed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "counted_events" (
	"key" varchar(255) PRIMARY KEY NOT NULL,
	"counted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
CREATE TABLE "feature_settings" (
	"feature" varchar(64) PRIMARY KEY NOT NULL,
	"settings" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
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
CREATE TABLE "goal_state" (
	"kind" varchar(16) PRIMARY KEY NOT NULL,
	"after_id" integer DEFAULT 0 NOT NULL,
	"moves" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "highlight_state" (
	"id" integer PRIMARY KEY NOT NULL,
	"kind" varchar(16) NOT NULL,
	"platform" varchar(32) NOT NULL,
	"message_id" varchar(255),
	"user_id" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"content" text NOT NULL,
	"question_id" integer,
	"shown_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "light_snapshots" (
	"id" integer PRIMARY KEY NOT NULL,
	"lights" jsonb NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"restore_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "now_playing_config" (
	"id" integer PRIMARY KEY NOT NULL,
	"settings" jsonb NOT NULL,
	"spotify_refresh_token" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "now_playing_state" (
	"id" integer PRIMARY KEY NOT NULL,
	"track" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "obs_toy_restores" (
	"scene_name" varchar(255) NOT NULL,
	"source_name" varchar(255) NOT NULL,
	"transform" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "panic_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"panic_id" integer NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"reason" varchar(32) NOT NULL,
	"removed_at" timestamp with time zone,
	"removal" varchar(8),
	"pending" varchar(8),
	"error" text
);
--> statement-breakpoint
CREATE TABLE "panics" (
	"id" serial PRIMARY KEY NOT NULL,
	"reason" varchar(255) NOT NULL,
	"snapshot" jsonb NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "pixel_canvas" (
	"x" integer NOT NULL,
	"y" integer NOT NULL,
	"colour" varchar(7) NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "qna_questions" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"message_id" varchar(255),
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"content" text NOT NULL,
	"user_level" varchar(16) DEFAULT 'everyone' NOT NULL,
	"status" varchar(16) DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "raid_votes" (
	"id" serial PRIMARY KEY NOT NULL,
	"raid_id" integer NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"choice" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "raids" (
	"id" serial PRIMARY KEY NOT NULL,
	"status" varchar(16) NOT NULL,
	"candidates" jsonb NOT NULL,
	"target_login" varchar(64),
	"ends_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "screen_countdown" (
	"id" integer PRIMARY KEY NOT NULL,
	"ends_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "seen_viewers" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255),
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"privileged" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shoutout_friends" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shoutout_queue" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"login" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"avatar_url" text,
	"reason" varchar(16) NOT NULL,
	"status" varchar(16) DEFAULT 'queued' NOT NULL,
	"card" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "speech_config" (
	"id" integer PRIMARY KEY NOT NULL,
	"settings" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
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
CREATE TABLE "subathon_state" (
	"id" integer PRIMARY KEY NOT NULL,
	"status" varchar(16) DEFAULT 'idle' NOT NULL,
	"ends_at" timestamp with time zone,
	"remaining_ms" bigint DEFAULT 0 NOT NULL,
	"granted_ms" bigint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"carry_ms" double precision DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" varchar(255) NOT NULL,
	"platform" varchar(32) NOT NULL,
	"kind" varchar(16) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"tier" varchar(16),
	"money" real DEFAULT 0 NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"hidden_until" timestamp with time zone,
	"unrated_currency" varchar(8),
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_events_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "temp_vips" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"status" varchar(16) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"refund" jsonb,
	"last_error" text,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "viewer_checkins" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"streak" integer DEFAULT 0 NOT NULL,
	"best_streak" integer DEFAULT 0 NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"last_checkin_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "viewer_lurkers" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"on_screen" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "viewer_month_stats" (
	"id" serial PRIMARY KEY NOT NULL,
	"month" varchar(7) NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"minutes" integer DEFAULT 0 NOT NULL,
	"points" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "viewer_walkons" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"greeting" varchar(200) DEFAULT '' NOT NULL,
	"sound_file" varchar(64) DEFAULT '' NOT NULL,
	"image_file" varchar(64) DEFAULT '' NOT NULL,
	"say_in_chat" boolean DEFAULT false NOT NULL,
	"last_played_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "viewer_watch_time" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"minutes" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat_badge_grants" ADD CONSTRAINT "chat_badge_grants_badge_id_chat_badges_id_fk" FOREIGN KEY ("badge_id") REFERENCES "public"."chat_badges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "panic_accounts" ADD CONSTRAINT "panic_accounts_panic_id_panics_id_fk" FOREIGN KEY ("panic_id") REFERENCES "public"."panics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raid_votes" ADD CONSTRAINT "raid_votes_raid_id_raids_id_fk" FOREIGN KEY ("raid_id") REFERENCES "public"."raids"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_badge_grants_unique_idx" ON "chat_badge_grants" USING btree ("badge_id","platform","username");--> statement-breakpoint
CREATE INDEX "chat_recent_created_idx" ON "chat_recent" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "chat_removed_ref_idx" ON "chat_removed" USING btree ("platform","kind","ref");--> statement-breakpoint
CREATE INDEX "discord_mirror_lines_unsent_idx" ON "discord_mirror_lines" USING btree ("sent_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "go_live_posts_broadcast_network_idx" ON "go_live_posts" USING btree ("broadcast_id","network");--> statement-breakpoint
CREATE UNIQUE INDEX "obs_toy_restores_source_idx" ON "obs_toy_restores" USING btree ("scene_name","source_name");--> statement-breakpoint
CREATE UNIQUE INDEX "panic_accounts_user_idx" ON "panic_accounts" USING btree ("panic_id","platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "panics_one_active_idx" ON "panics" USING btree ((ended_at IS NULL)) WHERE ended_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "pixel_canvas_xy_idx" ON "pixel_canvas" USING btree ("x","y");--> statement-breakpoint
CREATE INDEX "qna_questions_status_idx" ON "qna_questions" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "raid_votes_voter_idx" ON "raid_votes" USING btree ("raid_id","platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "raids_one_voting_idx" ON "raids" USING btree ("status") WHERE status = 'voting';--> statement-breakpoint
CREATE UNIQUE INDEX "seen_viewers_platform_user_idx" ON "seen_viewers" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shoutout_friends_platform_user_idx" ON "shoutout_friends" USING btree ("platform","user_id");--> statement-breakpoint
CREATE INDEX "shoutout_queue_status_idx" ON "shoutout_queue" USING btree ("status","id");--> statement-breakpoint
CREATE UNIQUE INDEX "stream_title_results_batch_platform_idx" ON "stream_title_results" USING btree ("batch_id","platform");--> statement-breakpoint
CREATE INDEX "support_events_kind_idx" ON "support_events" USING btree ("kind","id");--> statement-breakpoint
CREATE UNIQUE INDEX "temp_vips_one_open_idx" ON "temp_vips" USING btree ("user_id") WHERE status IN ('pending', 'active');--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_checkins_platform_user_idx" ON "viewer_checkins" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_lurkers_platform_user_idx" ON "viewer_lurkers" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_month_stats_month_user_idx" ON "viewer_month_stats" USING btree ("month","platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_walkons_platform_user_idx" ON "viewer_walkons" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_watch_time_platform_user_idx" ON "viewer_watch_time" USING btree ("platform","user_id");--> statement-breakpoint
CREATE INDEX "loyalty_ledger_created_idx" ON "loyalty_ledger" USING btree ("created_at");--> statement-breakpoint
-- Starter command for raid out: !pick does nothing unless a raid vote is open. All three arrive switched off.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!pick') THEN
    INSERT INTO actions (name, enabled) VALUES ('!pick', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"pick"}}]}'::jsonb, 0, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params) VALUES (new_action_id, 0, 'raidout.vote', '{}'::jsonb);
  END IF;

  -- Moderators only; "!panic off" undoes it.
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!panic') THEN
    INSERT INTO actions (name, enabled) VALUES ('!panic', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"panic"}},{"kind":"clause","clause":{"kind":"userLevel","min":"moderator"}}]}'::jsonb, 5000, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params) VALUES (new_action_id, 0, 'panic.command', '{}'::jsonb);
  END IF;

  -- Says nothing until temporary VIP is switched on.
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!checkvip') THEN
    INSERT INTO actions (name, enabled) VALUES ('!checkvip', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"checkvip"}}]}'::jsonb, 10000, 'per-user');
    INSERT INTO action_steps (action_id, position, step_type, params) VALUES (new_action_id, 0, 'vip.check', '{}'::jsonb);
  END IF;
END $$;
--> statement-breakpoint
-- !kappagen starter command (STREAM-50): everyone, 30s cooldown, switched off. Skipped when an action of that name exists.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!kappagen') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!kappagen', false)
    RETURNING id INTO new_action_id;

    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))
          ),
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'kappagen')
          )
        )
      ),
      30000,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'fx.kappagen', '{}'::jsonb);
  END IF;
END $$;
--> statement-breakpoint
-- Viewer features (check-in, lurk, ranks, walk-ons). Every action is seeded DISABLED so an upgrade
-- changes nothing; the dashboard's Viewers page turns them on. Guarded by name, like every seed.
DO $$
DECLARE
  seed RECORD;
  new_action_id INTEGER;
  chat_command CONSTANT jsonb := '{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}}';
BEGIN
  FOR seed IN
    SELECT * FROM (VALUES
      ('!checkin', 'checkin.claim', 10000, 'per-user',
        jsonb_build_object('kind', 'and', 'children', jsonb_build_array(chat_command,
          '{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"checkin"}}'::jsonb))),
      ('Check-in channel point reward', 'checkin.claim', 0, 'global',
        '{"kind":"clause","clause":{"kind":"eventType","values":["redeem"]}}'::jsonb),
      ('!lurk', 'lurk.start', 10000, 'per-user',
        jsonb_build_object('kind', 'and', 'children', jsonb_build_array(chat_command,
          '{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"lurk"}}'::jsonb))),
      ('Lurker welcome back', 'lurk.return', 0, 'global',
        '{"kind":"clause","clause":{"kind":"eventType","values":["chat.message","chat.command"]}}'::jsonb),
      ('!rank', 'rank.show', 15000, 'per-user',
        jsonb_build_object('kind', 'and', 'children', jsonb_build_array(chat_command,
          '{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"rank"}}'::jsonb))),
      ('Walk-on for regulars', 'walkon.play', 0, 'global',
        '{"kind":"clause","clause":{"kind":"eventType","values":["chat.message","chat.command"]}}'::jsonb)
    ) AS s(name, step_type, cooldown_ms, cooldown_scope, condition_tree)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM actions WHERE name = seed.name) THEN
      INSERT INTO actions (name, enabled) VALUES (seed.name, false) RETURNING id INTO new_action_id;
      INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
      VALUES (new_action_id, 'event', seed.condition_tree, seed.cooldown_ms, seed.cooldown_scope);
      INSERT INTO action_steps (action_id, position, step_type, params)
      VALUES (new_action_id, 0, seed.step_type, '{}'::jsonb);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
-- !subathon (STREAM-29), mod-only. Skipped when an action of that name already exists.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!subathon') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!subathon', false)
    RETURNING id INTO new_action_id;

    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))
          ),
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'subathon')
          ),
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'userLevel', 'min', 'moderator')
          )
        )
      ),
      0,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'subathon.control', '{}'::jsonb);
  END IF;
END $$;
--> statement-breakpoint
-- !countdown (STREAM-49), mod-only. Skipped when an action of that name already exists.

DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!countdown') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!countdown', false)
    RETURNING id INTO new_action_id;

    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))
          ),
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'countdown')
          ),
          jsonb_build_object(
            'kind', 'clause',
            'clause', jsonb_build_object('kind', 'userLevel', 'min', 'moderator')
          )
        )
      ),
      0,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'countdown.control', '{}'::jsonb);
  END IF;
END $$;
--> statement-breakpoint
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE lower(name) = '!highlight')
    AND NOT EXISTS (
      SELECT 1 FROM triggers t, jsonb_path_query(t.condition_tree, '$.** ? (@.field == "command")') c
      WHERE (c->>'kind' = 'keyword' AND lower(c->>'pattern') IN ('highlight', '!highlight'))
        -- the word inside a regex pattern; the pattern itself is never run here
        OR (c->>'kind' = 'regex' AND lower(c->>'pattern') ~ '(^|[^a-z])highlight([^a-z]|$)')
    ) THEN
    INSERT INTO actions (name, enabled) VALUES ('!highlight', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'highlight')),
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'userLevel', 'min', 'moderator'))
        )
      ),
      0,
      'global'
    );
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'highlight.show', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE lower(name) = '!ask')
    AND NOT EXISTS (
      SELECT 1 FROM triggers t, jsonb_path_query(t.condition_tree, '$.** ? (@.field == "command")') c
      WHERE (c->>'kind' = 'keyword' AND lower(c->>'pattern') IN ('ask', '!ask'))
        -- the word inside a regex pattern; the pattern itself is never run here
        OR (c->>'kind' = 'regex' AND lower(c->>'pattern') ~ '(^|[^a-z])ask([^a-z]|$)')
    ) THEN
    INSERT INTO actions (name, enabled) VALUES ('!ask', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'ask'))
        )
      ),
      30000,
      'per-user'
    );
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'qna.ask', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE lower(name) = '!pixel')
    AND NOT EXISTS (
      SELECT 1 FROM triggers t, jsonb_path_query(t.condition_tree, '$.** ? (@.field == "command")') c
      WHERE (c->>'kind' = 'keyword' AND lower(c->>'pattern') IN ('pixel', '!pixel'))
        -- the word inside a regex pattern; the pattern itself is never run here
        OR (c->>'kind' = 'regex' AND lower(c->>'pattern') ~ '(^|[^a-z])pixel([^a-z]|$)')
    ) THEN
    INSERT INTO actions (name, enabled) VALUES ('!pixel', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'pixel'))
        )
      ),
      5000,
      'per-user'
    );
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'pixel.paint', '{}'::jsonb);
  END IF;
END $$;
--> statement-breakpoint
-- Starter actions. translate.auto does nothing until automatic translation is switched on.
-- Starter commands are seeded switched OFF: the streamer turns them on.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!translate')
     AND NOT EXISTS (SELECT 1 FROM triggers WHERE condition_tree::text LIKE '%"pattern": "translate"%') THEN
    INSERT INTO actions (name, enabled) VALUES ('!translate', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', jsonb_build_object('kind', 'and', 'children', jsonb_build_array(
        jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
        jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'translate'))
      )), 5000, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'translate.command', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = 'Auto-translate chat') THEN
    INSERT INTO actions (name, enabled) VALUES ('Auto-translate chat', true) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.message'))), 0, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'translate.auto', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!light')
     AND NOT EXISTS (SELECT 1 FROM triggers WHERE condition_tree::text LIKE '%"pattern": "light"%') THEN
    INSERT INTO actions (name, enabled) VALUES ('!light', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', jsonb_build_object('kind', 'and', 'children', jsonb_build_array(
        jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
        jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'light'))
      )), 30000, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'lights.colour', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!song')
     AND NOT EXISTS (SELECT 1 FROM triggers WHERE condition_tree::text LIKE '%"pattern": "song"%') THEN
    INSERT INTO actions (name, enabled) VALUES ('!song', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', jsonb_build_object('kind', 'and', 'children', jsonb_build_array(
        jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
        jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'song'))
      )), 10000, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'song.current', '{}'::jsonb);
  END IF;
END $$;
