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
CREATE TABLE "speech_config" (
	"id" integer PRIMARY KEY NOT NULL,
	"settings" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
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
