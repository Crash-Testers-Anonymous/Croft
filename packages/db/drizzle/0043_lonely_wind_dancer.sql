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
CREATE TABLE "viewer_feature_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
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
CREATE TABLE "viewer_names" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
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
CREATE UNIQUE INDEX "viewer_checkins_platform_user_idx" ON "viewer_checkins" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_lurkers_platform_user_idx" ON "viewer_lurkers" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_month_stats_month_user_idx" ON "viewer_month_stats" USING btree ("month","platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_names_platform_user_idx" ON "viewer_names" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_walkons_platform_user_idx" ON "viewer_walkons" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viewer_watch_time_platform_user_idx" ON "viewer_watch_time" USING btree ("platform","user_id");--> statement-breakpoint
CREATE INDEX "loyalty_ledger_created_idx" ON "loyalty_ledger" USING btree ("created_at");--> statement-breakpoint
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
