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
ALTER TABLE "game_players" ADD CONSTRAINT "game_players_round_id_game_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."game_rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prize_wheels" ADD CONSTRAINT "prize_wheels_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "game_players_round_user_idx" ON "game_players" USING btree ("round_id","platform","user_id");--> statement-breakpoint
CREATE INDEX "game_plays_viewer_idx" ON "game_plays" USING btree ("game","platform","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "game_rounds_one_open_idx" ON "game_rounds" USING btree ("lane") WHERE status = 'open';--> statement-breakpoint
CREATE INDEX "game_rounds_game_created_idx" ON "game_rounds" USING btree ("game","created_at");--> statement-breakpoint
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

