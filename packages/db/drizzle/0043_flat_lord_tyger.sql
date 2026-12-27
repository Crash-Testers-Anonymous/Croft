CREATE TABLE "avatar_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"outfit" varchar(32) DEFAULT 'default' NOT NULL,
	"owned_outfits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"hugs_opt_out" boolean DEFAULT false NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catch_spawns" (
	"id" serial PRIMARY KEY NOT NULL,
	"pokemon_id" integer NOT NULL,
	"name" varchar(64) NOT NULL,
	"status" varchar(8) DEFAULT 'open' NOT NULL,
	"throws" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"caught_by" varchar(255),
	"spawned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drop_throws" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" varchar(12) NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) DEFAULT '' NOT NULL,
	"seed" bigint NOT NULL,
	"score" integer NOT NULL,
	"day" varchar(10) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_events" (
	"key" varchar(320) PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_players" (
	"id" serial PRIMARY KEY NOT NULL,
	"round_id" integer NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"screen_name" varchar(64) NOT NULL,
	"stake" integer DEFAULT 0 NOT NULL,
	"score" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_plays" (
	"id" serial PRIMARY KEY NOT NULL,
	"game" varchar(32) NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_rounds" (
	"id" serial PRIMARY KEY NOT NULL,
	"game" varchar(32) NOT NULL,
	"lane" varchar(16) NOT NULL,
	"status" varchar(16) NOT NULL,
	"state" jsonb NOT NULL,
	"secret" jsonb NOT NULL,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "game_settings" (
	"game" varchar(32) PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pokeapi_cache" (
	"key" varchar(64) PRIMARY KEY NOT NULL,
	"value" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pokedex_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) DEFAULT '' NOT NULL,
	"pokemon_id" integer NOT NULL,
	"name" varchar(64) NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"first_caught_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prize_wheels" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(100) NOT NULL,
	"source" varchar(16) DEFAULT 'entries' NOT NULL,
	"entries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"action_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prize_wheels_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "screen_blocks" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"viewer" varchar(255) NOT NULL,
	"name" varchar(255) DEFAULT '' NOT NULL,
	"source" varchar(8) DEFAULT 'manual' NOT NULL,
	"until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "screen_game_settings" (
	"game" varchar(16) PRIMARY KEY NOT NULL,
	"settings" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "game_players" ADD CONSTRAINT "game_players_round_id_game_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."game_rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prize_wheels" ADD CONSTRAINT "prize_wheels_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "avatar_profiles_viewer_idx" ON "avatar_profiles" USING btree ("platform","user_id");--> statement-breakpoint
CREATE INDEX "avatar_profiles_seen_idx" ON "avatar_profiles" USING btree ("last_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "catch_spawns_one_open_idx" ON "catch_spawns" USING btree ("status") WHERE "catch_spawns"."status" = 'open';--> statement-breakpoint
CREATE INDEX "catch_spawns_spawned_idx" ON "catch_spawns" USING btree ("spawned_at");--> statement-breakpoint
CREATE INDEX "drop_throws_day_idx" ON "drop_throws" USING btree ("day","kind","score");--> statement-breakpoint
CREATE INDEX "drop_throws_viewer_idx" ON "drop_throws" USING btree ("platform","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "game_players_round_user_idx" ON "game_players" USING btree ("round_id","platform","user_id");--> statement-breakpoint
CREATE INDEX "game_plays_viewer_idx" ON "game_plays" USING btree ("game","platform","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "game_rounds_one_open_idx" ON "game_rounds" USING btree ("lane") WHERE status = 'open';--> statement-breakpoint
CREATE INDEX "game_rounds_game_created_idx" ON "game_rounds" USING btree ("game","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pokedex_entries_viewer_species_idx" ON "pokedex_entries" USING btree ("platform","user_id","pokemon_id");--> statement-breakpoint
CREATE UNIQUE INDEX "screen_blocks_viewer_idx" ON "screen_blocks" USING btree ("platform","viewer");--> statement-breakpoint
-- Screen games starter commands (STREAM-42/43/44). All three games are off until enabled on the
-- dashboard, and every step stays silent while its game is off. A command is skipped when the
-- install already has an action of that name or any trigger on the same command word.
DO $$
DECLARE
  c RECORD;
  new_action_id INTEGER;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('!catch', 'catch', 'catch.throw', 3000),
    ('!pokedex', 'pokedex', 'catch.pokedex', 10000),
    ('!drop', 'drop', 'drop.parachute', 10000),
    ('!plinko', 'plinko', 'drop.plinko', 10000),
    ('!jump', 'jump', 'avatar.jump', 5000),
    ('!dance', 'dance', 'avatar.dance', 5000),
    ('!hug', 'hug', 'avatar.hug', 10000),
    ('!hugs', 'hugs', 'avatar.hugs', 5000),
    ('!outfit', 'outfit', 'avatar.outfit', 5000)
  ) AS v(action_name, command, step_type, cooldown_ms) LOOP
    IF NOT EXISTS (SELECT 1 FROM actions WHERE name = c.action_name)
      AND NOT EXISTS (
        SELECT 1 FROM triggers,
          LATERAL jsonb_path_query(condition_tree, '$.** ? (@.field == "command").pattern') AS p
        WHERE lower(p #>> '{}') = c.command
      )
    THEN
      INSERT INTO actions (name, enabled) VALUES (c.action_name, true) RETURNING id INTO new_action_id;
      INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
      VALUES (new_action_id, 'event', jsonb_build_object('kind', 'and', 'children', jsonb_build_array(
        jsonb_build_object('kind', 'clause', 'clause',
          jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
        jsonb_build_object('kind', 'clause', 'clause',
          jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', c.command))
      )), c.cooldown_ms, 'per-user');
      INSERT INTO action_steps (action_id, position, step_type, params)
      VALUES (new_action_id, 0, c.step_type, '{}'::jsonb);
    END IF;
  END LOOP;

  FOR c IN SELECT * FROM (VALUES
    ('Stream avatars: chat presence', 'avatar.seen', '["chat.message", "chat.command"]'),
    ('Screen games: hide banned viewers', 'screen.block', '["ban", "timeout", "unban"]')
  ) AS v(action_name, step_type, event_types) LOOP
    IF NOT EXISTS (SELECT 1 FROM actions WHERE name = c.action_name) THEN
      INSERT INTO actions (name, enabled) VALUES (c.action_name, true) RETURNING id INTO new_action_id;
      INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
      VALUES (new_action_id, 'event', jsonb_build_object('kind', 'and', 'children', jsonb_build_array(
        jsonb_build_object('kind', 'clause', 'clause',
          jsonb_build_object('kind', 'eventType', 'values', c.event_types::jsonb))
      )), 0, 'global');
      INSERT INTO action_steps (action_id, position, step_type, params)
      VALUES (new_action_id, 0, c.step_type, '{}'::jsonb);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
-- Points games starter commands, seeded DISABLED so an upgrade changes nothing on stream (and
-- adds nothing to !commands). Switching a game on in the dashboard enables its commands. Skips
-- any command name that already exists.
DO $$
DECLARE
  cmd record;
  new_action_id INTEGER;
  children jsonb;
BEGIN
  FOR cmd IN SELECT * FROM (VALUES
    ('spin', 'wheel.spin', true),
    ('boss', 'boss.start', true),
    ('attack', 'boss.attack', false),
    ('heist', 'heist.join', false),
    ('slots', 'slots.play', false),
    ('fish', 'fishing.cast', false),
    ('wordgame', 'word.start', true),
    ('trivia', 'trivia.start', true),
    ('emotegame', 'emote.start', true),
    ('whosthat', 'pokemon.start', true),
    ('guess', 'guess.submit', false)
  ) AS t(name, step_type, mod_only)
  LOOP
    IF EXISTS (SELECT 1 FROM actions WHERE name = '!' || cmd.name) THEN
      CONTINUE;
    END IF;

    INSERT INTO actions (name, enabled)
    VALUES ('!' || cmd.name, false)
    RETURNING id INTO new_action_id;

    children := jsonb_build_array(
      jsonb_build_object(
        'kind', 'clause',
        'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))
      ),
      jsonb_build_object(
        'kind', 'clause',
        'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', cmd.name)
      )
    );
    IF cmd.mod_only THEN
      children := children || jsonb_build_array(
        jsonb_build_object(
          'kind', 'clause',
          'clause', jsonb_build_object('kind', 'userLevel', 'min', 'moderator')
        )
      );
    END IF;

    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', jsonb_build_object('kind', 'and', 'children', children), 0, 'global');

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, cmd.step_type, '{}'::jsonb);
  END LOOP;
END $$;
