CREATE TABLE "action_history_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"keep_days" integer DEFAULT 7 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "action_queues" (
	"action_id" integer PRIMARY KEY NOT NULL,
	"queue" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "action_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"action_id" integer,
	"action_name" varchar(255) NOT NULL,
	"status" varchar(16) NOT NULL,
	"queue" varchar(64),
	"origin" varchar(16) NOT NULL,
	"event" jsonb NOT NULL,
	"live_event" jsonb,
	"chain" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"depth" integer DEFAULT 0 NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reports" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "timer_rules" (
	"action_id" integer PRIMARY KEY NOT NULL,
	"only_when_live" boolean DEFAULT false NOT NULL,
	"min_chat_lines" integer DEFAULT 0 NOT NULL,
	"chat_lines" integer DEFAULT 0 NOT NULL,
	"rotations" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stream_sessions" ADD COLUMN "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "action_queues" ADD CONSTRAINT "action_queues_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timer_rules" ADD CONSTRAINT "timer_rules_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_runs_created_idx" ON "action_runs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "action_runs_queue_status_idx" ON "action_runs" USING btree ("queue","status","id");--> statement-breakpoint
-- Starter command !moment (STREAM-36). Seeded switched OFF: an upgrade changes nothing until the
-- streamer turns it on. Skipped if a !moment action or command already exists.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!moment')
     AND NOT EXISTS (SELECT 1 FROM triggers WHERE condition_tree::text LIKE '%"pattern": "moment"%') THEN
    INSERT INTO actions (name, enabled)
    VALUES ('!moment', false)
    RETURNING id INTO new_action_id;

    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object('kind', 'clause', 'clause',
            jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
          jsonb_build_object('kind', 'clause', 'clause',
            jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'moment')),
          jsonb_build_object('kind', 'clause', 'clause',
            jsonb_build_object('kind', 'userLevel', 'min', 'moderator'))
        )
      ),
      30000,
      'global'
    );

    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'moment.mark', '{}'::jsonb);
  END IF;
END $$;
