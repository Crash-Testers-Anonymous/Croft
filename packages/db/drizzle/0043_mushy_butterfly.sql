CREATE TABLE "counted_events" (
	"key" varchar(255) PRIMARY KEY NOT NULL,
	"counted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "goal_state" (
	"kind" varchar(16) PRIMARY KEY NOT NULL,
	"after_id" integer DEFAULT 0 NOT NULL,
	"moves" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "screen_countdown" (
	"id" integer PRIMARY KEY NOT NULL,
	"ends_at" timestamp with time zone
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
CREATE INDEX "support_events_kind_idx" ON "support_events" USING btree ("kind","id");--> statement-breakpoint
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
