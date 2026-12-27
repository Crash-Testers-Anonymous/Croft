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
CREATE TABLE "seen_chatters" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL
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
CREATE UNIQUE INDEX "seen_chatters_platform_user_idx" ON "seen_chatters" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shoutout_friends_platform_user_idx" ON "shoutout_friends" USING btree ("platform","user_id");--> statement-breakpoint
CREATE INDEX "shoutout_queue_status_idx" ON "shoutout_queue" USING btree ("status","id");--> statement-breakpoint
-- !kappagen starter command (STREAM-50): everyone, 30s cooldown. Shows nothing until the
-- emote-fx overlay is added to OBS. Skipped when an action of that name exists.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!kappagen') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!kappagen', true)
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
